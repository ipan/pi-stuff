import type { McpExecution } from "../lib/mcp-execution.ts";
import type { JiraUi } from "./prompts.ts";
import type { CreateDraft, UpdateDraft } from "./types.ts";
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
	create: "mcp__atlassian__createJiraIssue",
	update: "mcp__atlassian__editJiraIssue",
	comment: "mcp__atlassian__addCommentToJiraIssue",
	lookup: "mcp__atlassian__lookupJiraAccountId",
	user: "mcp__atlassian__atlassianUserInfo",
	metadata: "mcp__atlassian__getJiraIssueTypeMetaWithFields",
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
function findAccountId(value: unknown, seen = new Set<unknown>()): string | undefined {
	if (!value || typeof value !== "object" || seen.has(value)) return undefined;
	seen.add(value);
	const row = record(value);
	if (row && typeof row.accountId === "string" && row.accountId.trim()) return row.accountId;
	for (const child of Object.values(row ?? {})) {
		const found = findAccountId(child, seen);
		if (found) return found;
	}
	return undefined;
}
function arrays(value: unknown, keys: string[], seen = new Set<unknown>()): Obj[] {
	if (!value || typeof value !== "object" || seen.has(value)) return [];
	seen.add(value);
	if (Array.isArray(value)) return value.map(record).filter((item): item is Obj => !!item);
	const row = record(value)!;
	for (const key of keys) if (Array.isArray(row[key])) return row[key].map(record).filter((item: Obj | undefined): item is Obj => !!item);
	for (const child of Object.values(row)) {
		const found = arrays(child, keys, seen);
		if (found.length) return found;
	}
	return [];
}
function labels(value: string | undefined): string[] | undefined {
	const items = value?.split(",").map((item) => item.trim()).filter(Boolean);
	return items?.length ? items : undefined;
}
function rejectUnknown(draft: Record<string, unknown>, allowed: string[]): void {
	const unknown = Object.keys(draft).filter((key) => !allowed.includes(key));
	if (unknown.length) throw new JiraClientError(`Unsupported Jira field: ${unknown.join(", ")}. No changes were made.`);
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
	const resolveAssignee = async (query: string, cloudId: string): Promise<string> => {
		if (query.trim().toLowerCase() === "me") {
			const user = await call(TOOLS.user, {});
			const accountId = findAccountId(user);
			if (!accountId) throw new JiraClientError("Could not resolve your Jira account ID.");
			return accountId;
		}
		const results = arrays(await call(TOOLS.lookup, { cloudId, searchString: query.trim() }), ["users", "results", "values"]);
		const candidates = results.map((user) => ({
			id: typeof user.accountId === "string" ? user.accountId : "",
			name: typeof user.displayName === "string" ? user.displayName : typeof user.name === "string" ? user.name : typeof user.emailAddress === "string" ? user.emailAddress : "",
			aliases: [user.accountId, user.displayName, user.name, user.emailAddress].filter((x): x is string => typeof x === "string"),
		})).filter((user) => user.id);
		const normalized = query.trim().toLocaleLowerCase();
		const exact = candidates.filter((user) => user.aliases.some((alias) => alias.toLocaleLowerCase() === normalized));
		const pool = exact.length ? exact : candidates.length === 1 ? candidates : candidates;
		if (!pool.length) throw new JiraClientError(`No Jira user matched '${query}'.`);
		if (pool.length === 1) return pool[0]!.id;
		const options = pool.map((user) => `${user.name || "Jira user"} (${user.id})`);
		execution.assertActive();
		const choice = await ui.select(`Choose the Jira user for '${query}'`, options);
		execution.assertActive();
		const index = options.indexOf(choice ?? "");
		if (index < 0) throw new JiraClientError("Assignee selection was cancelled.");
		return pool[index]!.id;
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
		create: async (draft: CreateDraft) => {
			rejectUnknown(draft as unknown as Record<string, unknown>, ["project", "type", "summary", "description", "assignee", "priority", "labels", "parent", "rationale"]);
			if (!draft.project.trim() || !draft.type.trim() || !draft.summary.trim() || !draft.description.trim()) throw new JiraClientError("Project, issue type, summary, and description are required.");
			const site = await getSite();
			const args: Record<string, unknown> = { cloudId: site.id, projectKey: draft.project, issueTypeName: draft.type, summary: draft.summary.trim(), description: draft.description.trim(), contentFormat: "markdown", responseContentFormat: "markdown" };
			if (draft.parent?.trim()) args.parent = draft.parent.trim();
			const additional: Record<string, unknown> = {};
			if (draft.priority?.trim()) additional.priority = { name: draft.priority.trim() };
			const labelValues = labels(draft.labels);
			if (labelValues) additional.labels = labelValues;
			if (Object.keys(additional).length) args.additional_fields = additional;
			if (draft.assignee?.trim()) args.assignee_account_id = await resolveAssignee(draft.assignee, site.id);
			const value = await call(TOOLS.create, args);
			return { data: { item: normalize(value, site) } };
		},
		update: async (draft: UpdateDraft & { rationale?: string }) => {
			rejectUnknown(draft as unknown as Record<string, unknown>, ["key", "summary", "description", "priority", "assignee", "sprint", "rationale"]);
			if (!draft.key.trim()) throw new JiraClientError("A Jira issue key is required.");
			const fields: Record<string, unknown> = {};
			if (draft.summary?.trim()) fields.summary = draft.summary.trim();
			if (draft.description?.trim()) fields.description = draft.description.trim();
			if (draft.priority?.trim()) fields.priority = { name: draft.priority.trim() };
			if (draft.assignee?.trim()) fields.assignee = { accountId: await resolveAssignee(draft.assignee, (await getSite()).id) };
			if (draft.sprint?.trim()) {
				const site = await getSite();
				const issue = await call(TOOLS.view, { cloudId: site.id, issueIdOrKey: draft.key, fields: ["project", "issuetype"], responseContentFormat: "markdown" });
				const issueFields = normalize(issue, site, draft.key);
				const project = record(issueFields?.project);
				const issueType = record(issueFields?.issuetype);
				if (!project?.key || !issueType?.id || !execution.hasTool(TOOLS.metadata)) throw new JiraClientError("Sprint updates are unavailable through the configured MCP metadata.");
				const metadata = await call(TOOLS.metadata, { cloudId: site.id, projectIdOrKey: project.key, issueTypeId: String(issueType.id), requiredFieldsOnly: false });
				const fieldsList = arrays(metadata, ["fields", "values"]);
				const sprintFields = fieldsList.filter((field) => typeof field.name === "string" && field.name.toLowerCase() === "sprint");
				const allowed = sprintFields.length === 1 ? arrays(sprintFields[0], ["allowedValues"]) : [];
				const match = allowed.find((item) => String(item.id ?? item.value ?? "") === draft.sprint!.trim());
				if (sprintFields.length !== 1 || typeof (sprintFields[0]?.key ?? sprintFields[0]?.fieldId) !== "string" || !String(sprintFields[0]?.schema?.custom ?? "").toLowerCase().includes("sprint") || !match || !/^\d+$/u.test(String(match.id ?? ""))) {
					throw new JiraClientError("Sprint updates are unavailable through the configured MCP metadata.");
				}
				fields[sprintFields[0]!.key ?? sprintFields[0]!.fieldId] = [{ id: Number(match.id) }];
			}
			if (!Object.keys(fields).length) throw new JiraClientError("Choose at least one supported field to update.");
			const site = await getSite();
			const value = await call(TOOLS.update, { cloudId: site.id, issueIdOrKey: draft.key, fields, contentFormat: "markdown", responseContentFormat: "markdown" });
			return { data: { item: normalize(value, site, draft.key) } };
		},
		comment: async (key, body) => {
			if (!key.trim() || !body.trim()) throw new JiraClientError("Issue key and comment are required.");
			const site = await getSite();
			const value = await call(TOOLS.comment, { cloudId: site.id, issueIdOrKey: key, commentBody: body, contentFormat: "markdown", responseContentFormat: "markdown" });
			return { data: { item: normalize(value, site, key) } };
		},
	};
}
