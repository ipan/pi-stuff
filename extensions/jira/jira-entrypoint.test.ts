import test from "node:test";
import assert from "node:assert/strict";
import jiti from "jiti";

const load = jiti(import.meta.url, { alias: {
	"@earendil-works/pi-coding-agent": import.meta.resolve("@earendil-works/pi-coding-agent"),
	"@earendil-works/pi-tui": import.meta.resolve("@earendil-works/pi-tui"),
	typebox: import.meta.resolve("typebox"),
	"typebox/compile": import.meta.resolve("typebox/compile"),
	"typebox/value": import.meta.resolve("typebox/value"),
} });
const { registerJiraExtension } = await load("./index.ts");
async function setup() {
	const virtualModels: unknown[] = [];
	const commands = new Map<string, any>();
	const tools: any[] = [];
	const messages: Array<[string, unknown]> = [];
	const pi: any = {
		registerCommand: (name: string, command: any) => commands.set(name, command),
		registerTool: (tool: any) => tools.push(tool),
		on() {},
		sendUserMessage: (message: string, options: unknown) => messages.push([message, options]),
		registerVirtualModel: (definition: unknown) => virtualModels.push(definition),
	};
	await registerJiraExtension(pi);
	return { commands, tools, messages, virtualModels };
}
const ui = (notify: (message: string, level?: string) => void = () => {}) => ({
	select: async () => undefined,
	confirm: async () => true,
	notify,
});

test("registers the generic bridge and delivers only an opaque request ID", async () => {
	const app = await setup();
	assert.equal(app.commands.has("jira"), true);
	assert.equal(app.commands.has("jira-delivery"), false);
	assert.equal(app.virtualModels.length, 0);
	assert.equal(app.tools.length, 1);
	const notes: string[] = [];
	await app.commands.get("jira").handler("PROJ-123", { hasUI: true, ui: ui((message) => notes.push(message)) });
	assert.equal(app.messages.length, 1);
	const [message, options] = app.messages[0]!;
	assert.match(message, new RegExp(app.tools[0].name));
	assert.match(message, /requestId/);
	assert.doesNotMatch(message, /PROJ-123|jira.*get|operation/i);
	assert.equal((options as any).deliverAs, "followUp");
	assert.equal(app.tools[0].parameters.additionalProperties, false);
	assert.deepEqual(Object.keys(app.tools[0].parameters.properties), ["requestId"]);
	assert.deepEqual(notes, []);
});

test("keeps help immediate and rejects noninteractive command calls", async () => {
	const app = await setup();
	const notes: string[] = [];
	await app.commands.get("jira").handler("help", { hasUI: true, ui: ui((message) => notes.push(message)) });
	assert.equal(app.messages.length, 0);
	assert.match(notes.join("\n"), /\/jira search/);
	await app.commands.get("jira").handler("PROJ-123", { hasUI: false, ui: ui((message) => notes.push(message)) });
	assert.equal(app.messages.length, 0);
	assert.match(notes.join("\n"), /interactive/i);
});

test("executes the stored view through Atlassian MCP and rejects replay", async () => {
	const app = await setup();
	await app.commands.get("jira").handler("PROJ-123", { hasUI: true, ui: ui() });
	const delivery = app.messages[0]![0];
	const id = /requestId\s*[:=]\s*["']?([\w-]+)/u.exec(delivery)?.[1];
	assert.ok(id);
	let issueCalls = 0;
	let overlay: any;
	const context = {
		tools: ["mcp__atlassian__getAccessibleAtlassianResources", "mcp__atlassian__getJiraIssue"].map((name) => ({ name })),
		hasUI: true, mode: "tui",
		ui: { ...ui(), custom: async (factory: any, options: any) => { overlay = { options, view: factory({ requestRender() {} }, { fg: (_name: string, text: string) => text, bold: (text: string) => text }, {}, () => {}).render(60).join("\n") }; } },
		executeTool: async (name: string, args: any) => {
			if (name.endsWith("getAccessibleAtlassianResources")) return { result: { structuredContent: [{ id: "cloud", url: "https://example.atlassian.net", name: "Example" }] }, isError: false };
			if (name.endsWith("getJiraIssue")) { issueCalls++; assert.equal(args.issueIdOrKey, "PROJ-123"); return { result: { structuredContent: { key: "PROJ-123", fields: { summary: "Saved issue", description: "Body" } } }, isError: false }; }
			throw new Error(`Unexpected ${name}`);
		},
	};
	const result = await app.tools[0].execute("call", { requestId: id, args: "comment PROJ-123" }, undefined, undefined, context);
	assert.equal(issueCalls, 1);
	assert.equal(result.content[0].text, "Workflow completed.");
	assert.equal(overlay.options.overlay, true);
	assert.match(overlay.view, /Saved issue/);
	await assert.rejects(app.tools[0].execute("replay", { requestId: id }, undefined, undefined, context), /unknown|expired/i);
	assert.equal(issueCalls, 1);
});

test("submits generated JQL only after confirmation and displays the Jira results", async () => {
	const app = await setup();
	const notes: string[] = [];
	const dialogs: string[] = [];
	const searches: Array<{ confirmed: boolean; jql: unknown }> = [];
	const resources = "mcp__atlassian__getAccessibleAtlassianResources";
	const search = "mcp__atlassian__searchJiraIssuesUsingJql";
	const ctx = {
		hasUI: true,
		tools: [resources, search].map((name) => ({ name })),
		model: { provider: "fixture", id: "search-model" },
		modelRegistry: {
			streamSimple: () => ({
				result: async () => ({ stopReason: "stop", content: [
					{ type: "text", text: '{"jql":"project = PROJ AND status = Open","interpretation":"Open project issues"}' },
				] }),
			}),
		},
		ui: {
			...ui((message) => notes.push(message)),
			confirm: async (_title: string, preview: string) => {
				dialogs.push(preview);
				return true;
			},
		},
		executeTool: async (name: string, args: Record<string, unknown>) => {
			if (name === resources) return { result: { structuredContent: [{ id: "cloud", url: "https://example.atlassian.net", name: "Example" }] }, isError: false };
			if (name !== search) throw new Error(`Unexpected ${name}`);
			searches.push({ confirmed: dialogs.length > 0, jql: args.jql });
			return { result: { structuredContent: { issues: [{ key: "PROJ-42", fields: { summary: "Open issue", status: { name: "Open" } } }] } }, isError: false };
		},
	};
	await app.commands.get("jira").handler("search open project issues", ctx);
	const id = /requestId\s*[:=]\s*["']?([\w-]+)/u.exec(app.messages[0]?.[0] ?? "")?.[1];
	assert.ok(id);
	await app.tools[0].execute("call", { requestId: id }, undefined, undefined, ctx);

	assert.equal(dialogs.length, 1);
	assert.match(dialogs[0]!, /project = PROJ AND status = Open/);
	assert.deepEqual(searches, [{ confirmed: true, jql: "project = PROJ AND status = Open" }]);
	assert.match(notes.at(-1) ?? "", /PROJ-42: Open issue/);
});
