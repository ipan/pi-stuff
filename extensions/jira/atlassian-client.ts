import type { McpExecution } from "../lib/mcp-execution.ts";
import type { JiraUi } from "./prompts.ts";
import { JiraClientError } from "./client.ts";
import type { AtlassianSession, AtlassianSite, JiraClient } from "./client.ts";
import { normalizeIssue, normalizeSearch, unwrapMcpResult } from "./atlassian-results.ts";
export { JiraClientError } from "./client.ts";

type Obj = Record<string, any>;
const record = (value: unknown): Obj | undefined => value && typeof value === "object" && !Array.isArray(value) ? value as Obj : undefined;
const TOOLS = {
	resources: "mcp__atlassian__getAccessibleAtlassianResources",
	view: "mcp__atlassian__getJiraIssue",
	search: "mcp__atlassian__searchJiraIssuesUsingJql",
} as const;

function safeSite(value: unknown): AtlassianSite | null {
	const row = record(value);
	if (!row) return null;
	const id = typeof row.cloudId === "string" ? row.cloudId : typeof row.id === "string" ? row.id : "";
	if (Array.isArray(row.scopes) && !row.scopes.some((scope: unknown) => typeof scope === "string" && /jira/iu.test(scope))) return null;
	const rawUrl = typeof row.url === "string" ? row.url : typeof row.siteUrl === "string" ? row.siteUrl : "";
	try {
		const parsed = new URL(rawUrl);
		if (!id || parsed.protocol !== "https:" || parsed.username || parsed.password) return null;
		return { id, url: parsed.origin, name: typeof row.name === "string" && row.name.trim() ? row.name : parsed.hostname };
	} catch { return null; }
}
function siteRows(value: unknown): unknown[] {
	if (Array.isArray(value)) return value;
	const root = record(value);
	for (const candidate of [root?.resources, root?.sites, record(root?.data)?.resources, record(root?.data)?.sites, root?.data]) if (Array.isArray(candidate)) return candidate;
	return [];
}
export function createAtlassianClient(execution: McpExecution, ui: JiraUi, session: AtlassianSession): JiraClient {
	const call = async (name: string, args: Record<string, unknown>) => {
		execution.assertActive();
		if (!execution.hasTool(name)) throw new JiraClientError(`Atlassian MCP tool '${name}' is unavailable. Check /mcp.`);
		try { return unwrapMcpResult(await execution.call(name, args)); }
		catch (error) {
			if (error instanceof JiraClientError) throw error;
			throw new JiraClientError(`Atlassian MCP tool '${name}' failed. Check /mcp and your Jira permissions.`);
		}
	};
	const getSite = async (): Promise<AtlassianSite> => {
		execution.assertActive();
		if (session.selected) return session.selected;
		const resources = siteRows(await call(TOOLS.resources, {})).map(safeSite).filter((site): site is AtlassianSite => !!site);
		if (!resources.length) throw new JiraClientError("No accessible HTTPS Atlassian site was found for Jira.");
		let site: AtlassianSite;
		if (resources.length === 1) site = resources[0]!;
		else {
			const options = resources.map((item) => `${item.name} (${new URL(item.url).hostname}; ${item.id})`);
			execution.assertActive();
			const choice = await ui.select("Choose an Atlassian site for Jira", options);
			execution.assertActive();
			const index = options.indexOf(choice ?? "");
			if (index < 0) throw new JiraClientError("Atlassian site selection was cancelled.");
			site = resources[index]!;
		}
		session.selected = site;
		return site;
	};
	const normalize = (value: unknown, site: AtlassianSite, key?: string) => normalizeIssue(value, site.url, key);

	return {
		view: async (key) => {
			const site = await getSite();
			const value = await call(TOOLS.view, { cloudId: site.id, issueIdOrKey: key, fields: ["summary", "description", "status", "issuetype", "priority", "labels", "components", "assignee", "reporter", "created", "updated", "resolution", "project", "comment"], responseContentFormat: "markdown" });
			return { data: { item: normalize(value, site, key) } };
		},
		search: async (jql) => {
			const site = await getSite();
			const value = await call(TOOLS.search, { cloudId: site.id, jql, maxResults: 50, searchResultMode: "issues", responseContentFormat: "markdown" });
			return normalizeSearch(value, site.url, 20);
		},
	};
}
