import test from "node:test";
import assert from "node:assert/strict";
import jiti from "jiti";

const load = jiti(import.meta.url, { alias: {
	"@earendil-works/pi-coding-agent": import.meta.resolve("@earendil-works/pi-coding-agent"),
	"@earendil-works/pi-tui": import.meta.resolve("@earendil-works/pi-tui"),
} });
const { createAtlassianClient, JiraClientError } = await load("./atlassian-client.ts");
const { formatSearchResult, formatViewResult } = await load("./jira-output.ts");
const site = { id: "cloud-1", url: "https://example.atlassian.net", name: "Example" };
const mcp = (outputs: Record<string, unknown>) => {
	const calls: Array<[string, Record<string, unknown>]> = [];
	return {
		calls,
		execution: {
			hasTool: (name: string) => Object.hasOwn(outputs, name),
			assertActive: () => {}, context: { hasUI: true, ui: { select: async () => undefined } },
			call: async (name: string, args: Record<string, unknown>) => {
				calls.push([name, args]);
				if (!Object.hasOwn(outputs, name)) throw new Error(`missing mock for ${name}`);
				const value = outputs[name];
				return typeof value === "function" ? value(args) : value;
			},
		},
	};
};
const session = (initial?: any) => ({ selected: initial, clear() { this.selected = undefined; } });
const textResult = (value: unknown) => ({ content: [{ type: "text", text: JSON.stringify(value) }] });

 test("unwraps structured and text MCP envelopes and safely rejects errors or malformed text", async () => {
	const { unwrapMcpResult } = await load("./atlassian-results.ts");
	assert.deepEqual(unwrapMcpResult({ structuredContent: { ok: true } }), { ok: true });
	assert.deepEqual(unwrapMcpResult(textResult({ ok: true })), { ok: true });
	assert.throws(() => unwrapMcpResult({ isError: true, content: [{ type: "text", text: "Bearer secret" }] }), (error: any) => error instanceof JiraClientError && !error.message.includes("secret"));
	assert.throws(() => unwrapMcpResult({ content: [{ type: "text", text: "not-json" }] }), /malformed/i);
});

test("selects a sole accessible Jira site and normalizes issue fields and URL", async () => {
	const mock = mcp({
		mcp__atlassian__getAccessibleAtlassianResources: [{ id: "cloud-1", url: site.url, name: "Example" }],
		mcp__atlassian__getJiraIssue: { key: "PROJ-1", fields: { summary: "Issue", description: "Markdown", issuetype: { name: "Task" }, project: { key: "PROJ" } } },
	});
	const siteSession = session();
	const client = createAtlassianClient(mock.execution, mock.execution.context.ui, siteSession);
	const result = await client.view("PROJ-1");
	assert.equal((result as any).data.item.url, "https://example.atlassian.net/browse/PROJ-1");
	assert.deepEqual((result as any).data.item.issuetype, { name: "Task" });
	assert.deepEqual(mock.calls[0], ["mcp__atlassian__getAccessibleAtlassianResources", {}]);
	assert.deepEqual(mock.calls[1], ["mcp__atlassian__getJiraIssue", {
		cloudId: "cloud-1", issueIdOrKey: "PROJ-1", fields: ["summary", "description", "status", "issuetype", "priority", "labels", "components", "assignee", "reporter", "created", "updated", "resolution", "project", "comment"], responseContentFormat: "markdown",
	}]);
	assert.match(formatViewResult(result), /PROJ-1: Issue/);
	siteSession.clear();
	await client.view("PROJ-1");
	assert.equal(mock.calls.filter(([name]) => name === "mcp__atlassian__getAccessibleAtlassianResources").length, 2);
});

test("does not treat a non-Jira-only Atlassian resource as a Jira site", async () => {
	const mock = mcp({ mcp__atlassian__getAccessibleAtlassianResources: [{ ...site, scopes: ["read:confluence-content.all"] }], mcp__atlassian__getJiraIssue: { key: "P-1", fields: { summary: "x" } } });
	await assert.rejects(createAtlassianClient(mock.execution, mock.execution.context.ui, session()).view("P-1"), /no accessible HTTPS Atlassian site/i);
	assert.equal(mock.calls.length, 1);
});

test("fails without an accessible Jira site and prompts instead of choosing when several exist", async () => {
	const empty = mcp({ mcp__atlassian__getAccessibleAtlassianResources: [] });
	await assert.rejects(createAtlassianClient(empty.execution, empty.execution.context.ui, session()).view("P-1"), /no accessible HTTPS Atlassian site/i);
	let labels: string[] = [];
	const ui = { select: async (_title: string, options: string[]) => { labels = options; return undefined; } };
	const multiple = mcp({ mcp__atlassian__getAccessibleAtlassianResources: [site, { ...site, id: "cloud-2" }] });
	await assert.rejects(createAtlassianClient(multiple.execution, ui, session()).view("P-1"), /cancel/i);
	assert.equal(labels.length, 2);
	assert.notEqual(labels[0], labels[1]);
	assert.equal(multiple.calls.length, 1);
});

test("searches with JQL, bounds visible results to twenty and accepts empty success", async () => {
	const issues = Array.from({ length: 26 }, (_, i) => ({ key: `P-${i + 1}`, fields: { summary: `Issue ${i + 1}`, status: { name: "Open" } } }));
	const mock = mcp({
		mcp__atlassian__getAccessibleAtlassianResources: [site],
		mcp__atlassian__searchJiraIssuesUsingJql: { issues },
	});
	const result = await createAtlassianClient(mock.execution, mock.execution.context.ui, session(site)).search("status = Open");
	assert.equal(mock.calls[0][0], "mcp__atlassian__searchJiraIssuesUsingJql");
	assert.deepEqual(mock.calls[0][1], { cloudId: "cloud-1", jql: "status = Open", maxResults: 50, searchResultMode: "issues", responseContentFormat: "markdown" });
	assert.equal((result as any).data.items.length, 20);
	assert.match(formatSearchResult(result), /P-1: Issue 1/);
	const empty = mcp({ mcp__atlassian__searchJiraIssuesUsingJql: { issues: [] } });
	assert.equal(formatSearchResult(await createAtlassianClient(empty.execution, empty.execution.context.ui, session(site)).search("project = P")), "No Jira work items found.");
	const malformed = mcp({ mcp__atlassian__searchJiraIssuesUsingJql: {} });
	await assert.rejects(createAtlassianClient(malformed.execution, malformed.execution.context.ui, session(site)).search("project = P"), /malformed/i);
});

test("maps create fields and resolves assignee IDs without guessing or dropping invalid values", async () => {
	const mock = mcp({
		mcp__atlassian__lookupJiraAccountId: { users: [{ accountId: "ada-id", displayName: "Ada Lovelace" }] },
		mcp__atlassian__createJiraIssue: { key: "P-99", fields: { summary: "New" } },
	});
	const client = createAtlassianClient(mock.execution, mock.execution.context.ui, session(site));
	const result = await client.create({ project: "PROJ", type: "Task", summary: "New", description: "Body", parent: "P-1", assignee: "Ada Lovelace", priority: "High", labels: "one, two", rationale: "do not send" } as any);
	assert.deepEqual(mock.calls[1], ["mcp__atlassian__createJiraIssue", {
		cloudId: "cloud-1", projectKey: "PROJ", issueTypeName: "Task", summary: "New", description: "Body", contentFormat: "markdown", parent: "P-1", assignee_account_id: "ada-id", additional_fields: { priority: { name: "High" }, labels: ["one", "two"] }, responseContentFormat: "markdown",
	}]);
	assert.equal((result as any).data.item.key, "P-99");
	assert.equal((result as any).data.item.summary, "New");
});

test("requires explicit selection for ambiguous assignees and supports the current user", async () => {
	let options: string[] = [];
	const ui = { select: async (_title: string, values: string[]) => { options = values; return values[1]; } };
	const mock = mcp({
		mcp__atlassian__lookupJiraAccountId: { users: [{ accountId: "ada-1", displayName: "Ada" }, { accountId: "ada-2", displayName: "Ada" }] },
		mcp__atlassian__atlassianUserInfo: { accountId: "self-id" },
		mcp__atlassian__createJiraIssue: { key: "P-1", fields: {} },
	});
	const client = createAtlassianClient(mock.execution, ui, session(site));
	await client.create({ project: "P", type: "Task", summary: "A", description: "D", assignee: "Ada" });
	assert.equal(options.length, 2);
	assert.equal(mock.calls[1][1].assignee_account_id, "ada-2");
	await client.create({ project: "P", type: "Task", summary: "B", description: "D", assignee: "me" });
	assert.ok(mock.calls.some(([name]) => name === "mcp__atlassian__atlassianUserInfo"));
	assert.equal(mock.calls.at(-1)?.[1].assignee_account_id, "self-id");
});

test("rejects ambiguous assignee cancellation and unsupported sprint before any update", async () => {
	const ui = { select: async () => undefined };
	const ambiguous = mcp({ mcp__atlassian__lookupJiraAccountId: { users: [{ accountId: "a", displayName: "Ada" }, { accountId: "b", displayName: "Ada" }] }, mcp__atlassian__createJiraIssue: { key: "P-1" } });
	await assert.rejects(createAtlassianClient(ambiguous.execution, ui, session(site)).create({ project: "P", type: "Task", summary: "A", description: "D", assignee: "Ada" }), /cancel/i);
	assert.equal(ambiguous.calls.some(([name]) => name === "mcp__atlassian__createJiraIssue"), false);
	const sprint = mcp({ mcp__atlassian__getJiraIssue: { key: "P-1", fields: { project: { key: "P" }, issuetype: { id: "3" } } }, mcp__atlassian__getJiraIssueTypeMetaWithFields: { fields: [] }, mcp__atlassian__editJiraIssue: { key: "P-1" } });
	await assert.rejects(createAtlassianClient(sprint.execution, sprint.execution.context.ui, session(site)).update({ key: "P-1", sprint: "Sprint 1", summary: "Changed" }), /Sprint updates are unavailable/i);
	assert.equal(sprint.calls.some(([name]) => name === "mcp__atlassian__editJiraIssue"), false);
	assert.equal(sprint.calls.some(([name]) => name === "mcp__atlassian__getJiraIssueTypeMetaWithFields"), true);
});

test("rejects unknown fields before any mutation", async () => {
	const mock = mcp({ mcp__atlassian__createJiraIssue: { key: "P-1" }, mcp__atlassian__editJiraIssue: { key: "P-1" } });
	const client = createAtlassianClient(mock.execution, mock.execution.context.ui, session(site));
	await assert.rejects(client.create({ project: "P", type: "Task", summary: "A", description: "D", privateField: "x" } as any), /Unsupported Jira field/);
	await assert.rejects(client.update({ key: "P-1", transition: "Done" } as any), /Unsupported Jira field/);
	assert.equal(mock.calls.length, 0);
});

test("maps validated updates and comments exactly once", async () => {
	const mock = mcp({
		mcp__atlassian__editJiraIssue: { key: "P-1", fields: { summary: "Changed" } },
		mcp__atlassian__addCommentToJiraIssue: { id: "comment-1" },
	});
	const client = createAtlassianClient(mock.execution, mock.execution.context.ui, session(site));
	await client.update({ key: "P-1", summary: "Changed", description: "Details", priority: "High" });
	assert.deepEqual(mock.calls[0], ["mcp__atlassian__editJiraIssue", { cloudId: "cloud-1", issueIdOrKey: "P-1", fields: { summary: "Changed", description: "Details", priority: { name: "High" } }, contentFormat: "markdown", responseContentFormat: "markdown" }]);
	await client.comment("P-1", "A note");
	assert.deepEqual(mock.calls[1], ["mcp__atlassian__addCommentToJiraIssue", { cloudId: "cloud-1", issueIdOrKey: "P-1", commentBody: "A note", contentFormat: "markdown", responseContentFormat: "markdown" }]);
	assert.match(formatViewResult({ data: { item: { key: "P-1", summary: "S" } } }), /P-1: S/);
});
