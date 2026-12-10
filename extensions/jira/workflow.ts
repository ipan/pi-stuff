import { convertNaturalLanguageToJql, ModelOutputError } from "./inference.ts";
import { formatSearchResult, formatViewResult, parseViewResult, JiraOutputError } from "./jira-output.ts";
import { JiraIssueOverlay } from "./jira-overlay.ts";
import { JIRA_HELP, parseJiraCommand } from "./parser.ts";
import { JiraClientError, type JiraClient } from "./client.ts";
import type { JiraUi, ModelJson } from "./types.ts";

export type JiraWorkflowContext = {
	hasUI: boolean;
	mode?: string;
	ui: JiraUi & { custom?: (factory: any, options?: any) => Promise<unknown> };
	model?: unknown;
	modelRegistry?: any;
};
type Deps = {
	jira: JiraClient;
	convertJql?: typeof convertNaturalLanguageToJql;
	model?: (ctx: JiraWorkflowContext) => ModelJson | null;
};
const notify = (ctx: JiraWorkflowContext, message: string, level: "info" | "warning" | "error" = "info") => ctx.ui.notify(message, level);
const text = (content: any) => Array.isArray(content) ? content.filter((part) => part?.type === "text").map((part) => part.text).join("\n") : "";
function productionModel(ctx: JiraWorkflowContext): ModelJson | null {
	if (!ctx.model || !ctx.modelRegistry) return null;
	return async (prompt) => {
		const stream = ctx.modelRegistry.streamSimple(ctx.model, { messages: [{ role: "user", content: prompt, timestamp: Date.now() }] }, { reasoning: "low" });
		const result = await stream.result();
		if (result.stopReason === "error" || result.stopReason === "aborted") throw new ModelOutputError(result.errorMessage || "Model request failed.");
		const response = text(result.content);
		if (!response) throw new ModelOutputError("Model returned no text.");
		return response;
	};
}

export function createJiraCommandHandler(deps: Deps) {
	const jira = deps.jira;
	const modelFor = (ctx: JiraWorkflowContext) => deps.model?.(ctx) ?? productionModel(ctx);
	return async (args: string, ctx: JiraWorkflowContext) => {
		if (!ctx.hasUI) { notify(ctx, "The Jira command requires an interactive Pi UI.", "error"); return; }
		const parsed = parseJiraCommand(args);
		try {
			switch (parsed.action) {
				case "help": notify(ctx, JIRA_HELP); return;
				case "view": {
					const payload = await jira.view(parsed.key);
					if (ctx.mode === "tui" && typeof ctx.ui.custom === "function") {
						const view = parseViewResult(payload);
						await ctx.ui.custom((tui, theme, _keybindings, done) => new JiraIssueOverlay(view, theme, tui, done), { overlay: true, overlayOptions: { anchor: "center", width: "80%", minWidth: 60, maxHeight: "60%" } });
						return;
					}
					notify(ctx, formatViewResult(payload)); return;
				}
				case "search": {
					const model = modelFor(ctx);
					if (!model && !deps.convertJql) throw new ModelOutputError("Select an active model to convert Jira searches.");
					const converted = deps.convertJql ? await deps.convertJql(parsed.text, model as ModelJson) : await convertNaturalLanguageToJql(parsed.text, model as ModelJson);
					notify(ctx, `${converted.interpretation}\nJQL: ${converted.jql}`);
					if (!await ctx.ui.confirm("Confirm Jira operation", `Search Jira: ${converted.interpretation}\n${converted.jql}`)) return;
					notify(ctx, formatSearchResult(await jira.search(converted.jql))); return;
				}
				default: notify(ctx, JIRA_HELP);
			}
		} catch (error) {
			const known = error instanceof JiraClientError || error instanceof JiraOutputError || error instanceof ModelOutputError || (error instanceof Error && ["JiraClientError", "JiraOutputError", "ModelOutputError"].includes(error.name));
			notify(ctx, known && error instanceof Error ? error.message : "Jira command failed.", "error");
		}
	};
}
