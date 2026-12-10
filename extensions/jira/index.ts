import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { installMcpWorkflowBridge } from "../lib/mcp-workflow-bridge.ts";
import { createAtlassianClient } from "./atlassian-client.ts";
import type { AtlassianSession } from "./client.ts";
import { JIRA_HELP, parseJiraCommand } from "./parser.ts";
import type { JiraUi } from "./types.ts";
import { createJiraCommandHandler, type JiraWorkflowContext } from "./workflow.ts";

type JiraRequest = { args: string };
export async function registerJiraExtension(pi: ExtensionAPI): Promise<void> {
	const session: AtlassianSession = { selected: undefined, clear() { this.selected = undefined; } };
	const bridge = installMcpWorkflowBridge(pi);
	const integration = bridge.register<JiraRequest>("jira", async (request, execution) => {
		const ctx = execution.context as unknown as JiraWorkflowContext;
		const jira = createAtlassianClient(execution, ctx.ui as JiraUi, session);
		await createJiraCommandHandler({ jira })(request.args, ctx);
	}, {
		onClear: () => { session.clear(); },
	});

	pi.registerCommand("jira", {
		description: "View Jira work items through the configured Atlassian MCP server.",
		handler: async (args, rawContext) => {
			const ctx = rawContext as any;
			if (!ctx.hasUI) { ctx.ui.notify("The Jira command requires an interactive Pi UI.", "error"); return; }
			if (parseJiraCommand(args).action === "help") { ctx.ui.notify(JIRA_HELP); return; }
			pi.sendUserMessage(`Invoke mcp_workflow_bridge exactly once with requestId: ${integration.enqueue({ args })}`, { deliverAs: "followUp" });
		},
	});
}

export default function (pi: ExtensionAPI): Promise<void> { return registerJiraExtension(pi); }
export { createJiraCommandHandler } from "./workflow.ts";
