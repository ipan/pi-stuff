import { buildSessionContext } from "@earendil-works/pi-coding-agent";
import { convertNaturalLanguageToJql, draftComment, draftCreateFields, draftUpdateFields, inferCreateFields, ModelOutputError } from "./inference.ts";
import { formatMutationResult, formatSearchResult, formatViewResult, parseViewResult, JiraOutputError } from "./jira-output.ts";
import { JiraIssueOverlay } from "./jira-overlay.ts";
import { JIRA_HELP, parseJiraCommand } from "./parser.ts";
import { collectComment, collectCreateDraft, collectUpdateDraft, confirmOperation, previewDraft, type JiraUi } from "./prompts.ts";
import { JiraClientError, type JiraClient } from "./client.ts";
import type { CommentDraftProposal, CreateDraftProposal, JiraDraftContext, ModelJson, UpdateDraftProposal } from "./types.ts";

export type JiraWorkflowContext = {
	hasUI: boolean;
	mode?: string;
	ui: JiraUi & { custom?: (factory: any, options?: any) => Promise<unknown> };
	model?: unknown;
	modelRegistry?: any;
	sessionManager?: any;
	preHandoffContext?: string;
};
type Deps = {
	jira: JiraClient;
	convertJql?: typeof convertNaturalLanguageToJql;
	infer?: typeof inferCreateFields;
	draftCreate?: (context: JiraDraftContext, model: ModelJson) => Promise<CreateDraftProposal>;
	draftUpdate?: (context: JiraDraftContext, model: ModelJson) => Promise<UpdateDraftProposal>;
	draftComment?: (context: JiraDraftContext, model: ModelJson) => Promise<CommentDraftProposal>;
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
function recentContext(ctx: JiraWorkflowContext): string {
	if (ctx.preHandoffContext !== undefined) return ctx.preHandoffContext;
	try { return buildSessionContext(ctx.sessionManager.getEntries(), ctx.sessionManager.getLeafId()).messages.slice(-40).map((message: any) => `${message.role}: ${typeof message.content === "string" ? message.content : text(message.content)}`).filter(Boolean).join("\n"); }
	catch { return ""; }
}
const lines = (value: Record<string, unknown>, skip: string[] = ["rationale"]) => Object.entries(value).filter(([key]) => !skip.includes(key)).map(([key, field]) => `${key[0]!.toUpperCase()}${key.slice(1)}: ${field}`).join("\n");

export function createJiraCommandHandler(deps: Deps) {
	const jira = deps.jira;
	const modelFor = (ctx: JiraWorkflowContext) => deps.model?.(ctx) ?? productionModel(ctx);
	const draftModel = (ctx: JiraWorkflowContext, provided: boolean) => {
		const model = modelFor(ctx);
		if (!model && !provided) notify(ctx, "Select an active model to draft this Jira change.", "error");
		return model;
	};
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
					if (!await confirmOperation(ctx.ui, `Search Jira: ${converted.interpretation}\n${converted.jql}`)) return;
					notify(ctx, formatSearchResult(await jira.search(converted.jql))); return;
				}
				case "create": {
					if (!parsed.instruction) {
						const model = modelFor(ctx);
					const inferred = model ? (deps.infer ? await deps.infer(recentContext(ctx), model) : await inferCreateFields(recentContext(ctx), model)) : {};
					const draft = await collectCreateDraft(ctx.ui, inferred, parsed.project);
					if (!draft || !await confirmOperation(ctx.ui, `Create ${draft.type} in ${draft.project}: ${draft.summary}`)) return;
						notify(ctx, formatMutationResult("create", await jira.create(draft))); return;
					}
					const model = draftModel(ctx, Boolean(deps.draftCreate)); if (!model && !deps.draftCreate) return;
					const proposal = await (deps.draftCreate ?? draftCreateFields)({ instruction: parsed.instruction, session: recentContext(ctx) }, model as ModelJson);
					const decision = await previewDraft(ctx.ui, { title: "Create Jira issue", content: lines(proposal), rationale: proposal.rationale });
					if (decision === "cancel") return;
					const draft = decision === "edit" ? await collectCreateDraft(ctx.ui, proposal, parsed.project) : proposal;
					if (!draft || !await confirmOperation(ctx.ui, `Create ${draft.type} in ${draft.project}: ${draft.summary}`)) return;
					notify(ctx, formatMutationResult("create", await jira.create(draft))); return;
				}
				case "update": {
					if (!parsed.instruction) {
						const draft = await collectUpdateDraft(ctx.ui, parsed.key);
						if (!draft || !await confirmOperation(ctx.ui, `Update ${draft.key}: ${JSON.stringify(draft)}`)) return;
						notify(ctx, formatMutationResult("update", await jira.update(draft))); return;
					}
					if (!parsed.key) return;
					const payload = await jira.view(parsed.key);
					const model = draftModel(ctx, Boolean(deps.draftUpdate)); if (!model && !deps.draftUpdate) return;
					const proposal = await (deps.draftUpdate ?? draftUpdateFields)({ instruction: parsed.instruction, session: recentContext(ctx), issue: JSON.stringify(payload) }, model as ModelJson);
					const decision = await previewDraft(ctx.ui, { title: `Update ${parsed.key}`, content: lines(proposal), rationale: proposal.rationale });
					if (decision === "cancel") return;
					const draft = decision === "edit" ? await collectUpdateDraft(ctx.ui, parsed.key, proposal) : { ...proposal, key: parsed.key };
					if (!draft || !await confirmOperation(ctx.ui, `Update ${draft.key}: ${JSON.stringify(draft)}`)) return;
					notify(ctx, formatMutationResult("update", await jira.update(draft))); return;
				}
				case "comment": {
					if (!parsed.instruction) {
						const comment = await collectComment(ctx.ui, parsed.key);
						if (!comment || !await confirmOperation(ctx.ui, `Comment on ${comment.key}: ${comment.body}`)) return;
						notify(ctx, formatMutationResult("comment", await jira.comment(comment.key, comment.body))); return;
					}
					if (!parsed.key) return;
					const payload = await jira.view(parsed.key);
					const model = draftModel(ctx, Boolean(deps.draftComment)); if (!model && !deps.draftComment) return;
					const proposal = await (deps.draftComment ?? draftComment)({ instruction: parsed.instruction, session: recentContext(ctx), issue: JSON.stringify(payload) }, model as ModelJson);
					const decision = await previewDraft(ctx.ui, { title: `Comment on ${parsed.key}`, content: proposal.body, rationale: proposal.rationale });
					if (decision === "cancel") return;
					const comment = decision === "edit" ? await collectComment(ctx.ui, parsed.key, proposal.body) : { key: parsed.key, body: proposal.body };
					if (!comment || !await confirmOperation(ctx.ui, `Comment on ${comment.key}: ${comment.body}`)) return;
					notify(ctx, formatMutationResult("comment", await jira.comment(comment.key, comment.body))); return;
				}
			}
		} catch (error) {
			const known = error instanceof JiraClientError || error instanceof JiraOutputError || error instanceof ModelOutputError || (error instanceof Error && ["JiraClientError", "JiraOutputError", "ModelOutputError"].includes(error.name));
			notify(ctx, known && error instanceof Error ? error.message : "Jira command failed.", "error");
		}
	};
}

export function recentJiraContext(ctx: Pick<JiraWorkflowContext, "sessionManager">): string {
	try { return buildSessionContext(ctx.sessionManager.getEntries(), ctx.sessionManager.getLeafId()).messages.slice(-40).map((message: any) => `${message.role}: ${typeof message.content === "string" ? message.content : text(message.content)}`).filter(Boolean).join("\n"); }
	catch { return ""; }
}

