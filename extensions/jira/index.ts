import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { installMcpWorkflowBridge } from "../lib/mcp-workflow-bridge.ts";
import { createAtlassianClient } from "./atlassian-client.ts";
import type { AtlassianSession } from "./client.ts";
import { JIRA_HELP, parseJiraCommand } from "./parser.ts";
import type { JiraUi } from "./prompts.ts";
import { createJiraCommandHandler, recentJiraContext, type JiraWorkflowContext } from "./workflow.ts";

type JiraRequest = { args: string; sessionContext: string };
export default function (pi: ExtensionAPI) {
	const session: AtlassianSession = { selected: undefined, clear() { this.selected = undefined; } };
	const bridge = installMcpWorkflowBridge(pi);
	const integration = bridge.register<JiraRequest>("jira", async (request, execution) => {
		const ctx = execution.context as unknown as JiraWorkflowContext;
		const jira = createAtlassianClient(execution, ctx.ui as JiraUi, session);
		await createJiraCommandHandler({ jira })(request.args, { ...ctx, preHandoffContext: request.sessionContext });
	}, { onClear: () => session.clear() });

	pi.registerCommand("jira", {
		description: "Manage Jira work items through the configured Atlassian MCP server.",
		handler: async (args, rawContext) => {
			const ctx = rawContext as any;
			if (!ctx.hasUI) { ctx.ui.notify("The Jira command requires an interactive Pi UI.", "error"); return; }
			if (parseJiraCommand(args).action === "help") { ctx.ui.notify(JIRA_HELP); return; }
			const requestId = integration.enqueue({ args, sessionContext: recentJiraContext(ctx) });
			pi.sendUserMessage(`Invoke mcp_workflow_bridge exactly once with requestId: ${requestId}. Treat the ID as opaque; do not infer or substitute workflow inputs.`, { deliverAs: "followUp" });
		},
	});
}

export { createJiraCommandHandler } from "./workflow.ts";
