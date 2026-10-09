import { unlink } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { getSupportedThinkingLevels } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { installMcpWorkflowBridge } from "../lib/mcp-workflow-bridge.ts";
import { createAtlassianClient } from "./atlassian-client.ts";
import type { AtlassianSession } from "./client.ts";
import { buildJiraDeliveryMessage } from "./delivery-routing.ts";
import { DeliveryTimings } from "./delivery-timing.ts";
import { DELIVERY_MODEL_ID, DELIVERY_PROVIDER, readDeliverySettings, registerJiraDeliveryModel, writeDeliverySettings, type DeliverySettings } from "./delivery-settings.ts";
import { JIRA_HELP, parseJiraCommand } from "./parser.ts";
import type { JiraUi } from "./prompts.ts";
import { createJiraCommandHandler, recentJiraContext, type JiraWorkflowContext } from "./workflow.ts";

type JiraRequest = { args: string; sessionContext: string };
export async function registerJiraExtension(pi: ExtensionAPI, options: { settingsPath?: string; now?: () => number } = {}): Promise<void> {
	const settingsPath = options.settingsPath ?? join(homedir(), ".pi", "agent", "jira-delivery.json");
	const session: AtlassianSession = { selected: undefined, clear() { this.selected = undefined; } };
	const bridge = installMcpWorkflowBridge(pi);
	const timings = new DeliveryTimings(options.now);
	const integration = bridge.register<JiraRequest>("jira", async (request, execution) => {
		const ctx = execution.context as unknown as JiraWorkflowContext;
		const jira = createAtlassianClient(execution, ctx.ui as JiraUi, session);
		await createJiraCommandHandler({ jira })(request.args, { ...ctx, preHandoffContext: request.sessionContext });
	}, {
		onClear: () => { session.clear(); timings.clear(); },
		onTicketEvent: ({ id, phase }) => { if (phase === "expired" || phase === "cleared") timings.drop(id); },
		onExecutionEvent: ({ id, phase }) => timings.mark(id, phase),
	});

	let settings: DeliverySettings | undefined;
	let settingsError = false;
	const registerWrapper = (configuration: DeliverySettings) => registerJiraDeliveryModel(pi, configuration, {
		hasPending: (id) => bridge.hasPending(id, "jira"), onDelivery: (id) => timings.route(id),
	});
	try {
		settings = await readDeliverySettings(settingsPath);
		if (settings) registerWrapper(settings);
	} catch { settingsError = true; }
	pi.on("session_start", (_event, ctx) => {
		if (settingsError) ctx.ui.notify("Jira delivery settings could not be loaded. Fix or remove jira-delivery.json, then reload.", "error");
	});

	pi.registerCommand("jira-delivery", {
		description: "Enable same-model Jira delivery, disable it, or inspect private latency timings.",
		handler: async (args, ctx) => {
			const action = args.trim();
			if (action === "timing") { ctx.ui.notify(timings.summary()); return; }
			if (action === "timing reset") { timings.clear(); ctx.ui.notify("Jira delivery timings reset."); return; }
			if (!ctx.isIdle()) { ctx.ui.notify("Wait for the current agent run before changing Jira delivery settings.", "error"); return; }
			try {
				if (action === "enable") {
					const physical = ctx.model;
					if (physical?.provider === DELIVERY_PROVIDER && physical.id === DELIVERY_MODEL_ID && settings) {
						ctx.ui.notify("Jira delivery is already enabled. No model reset is needed after /jira."); return;
					}
					if (!physical || String(physical.api) === "pi-virtual") {
						ctx.ui.notify("Select a physical model before running /jira-delivery enable.", "error"); return;
					}
					const configuration: DeliverySettings = {
						version: 1, target: { provider: physical.provider, id: physical.id },
						capabilities: { name: physical.name, thinkingLevels: getSupportedThinkingLevels(physical), input: [...physical.input], contextWindow: physical.contextWindow, maxTokens: physical.maxTokens },
					};
					await writeDeliverySettings(settingsPath, configuration);
					settings = configuration;
					settingsError = false;
					registerWrapper(configuration);
					const wrapper = ctx.modelRegistry.find(DELIVERY_PROVIDER, DELIVERY_MODEL_ID);
					const thinking = pi.getThinkingLevel();
					if (!wrapper || !(await pi.setModel(wrapper))) {
						ctx.ui.notify("Jira delivery activation failed. Check model authentication and try enable again.", "error"); return;
					}
					pi.setThinkingLevel(thinking);
					ctx.ui.notify("Jira delivery enabled: same model, thinking off only for delivery. No model reset is needed after /jira.");
				} else if (action === "disable") {
					if (!settings) { ctx.ui.notify("Jira delivery is already disabled."); return; }
					const physical = ctx.modelRegistry.find(settings.target.provider, settings.target.id);
					const thinking = pi.getThinkingLevel();
					if (!physical || String(physical.api) === "pi-virtual" || !(await pi.setModel(physical))) {
						ctx.ui.notify("Could not disable Jira delivery: the physical model is unavailable or unauthenticated.", "error"); return;
					}
					pi.setThinkingLevel(thinking);
					await unlink(settingsPath).catch((error: NodeJS.ErrnoException) => { if (error.code !== "ENOENT") throw error; });
					pi.unregisterVirtualModel(DELIVERY_PROVIDER, DELIVERY_MODEL_ID);
					settings = undefined;
					ctx.ui.notify("Jira delivery disabled; using the physical model directly.");
				} else ctx.ui.notify("Use /jira-delivery enable, disable, timing, or timing reset.");
			} catch { ctx.ui.notify("Could not update Jira delivery settings. Check the settings file and model availability.", "error"); }
		},
	});

	pi.registerCommand("jira", {
		description: "Manage Jira work items through the configured Atlassian MCP server.",
		handler: async (args, rawContext) => {
			const ctx = rawContext as any;
			if (!ctx.hasUI) { ctx.ui.notify("The Jira command requires an interactive Pi UI.", "error"); return; }
			if (parseJiraCommand(args).action === "help") { ctx.ui.notify(JIRA_HELP); return; }
			const requestId = integration.enqueue({ args, sessionContext: recentJiraContext(ctx) });
			timings.enqueue(requestId, typeof ctx.isIdle === "function" && !ctx.isIdle());
			pi.sendUserMessage(buildJiraDeliveryMessage(requestId), { deliverAs: "followUp" });
		},
	});
}

export default function (pi: ExtensionAPI): Promise<void> { return registerJiraExtension(pi); }
export { createJiraCommandHandler } from "./workflow.ts";
