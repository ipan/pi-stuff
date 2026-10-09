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
const { default: extension } = await load("./index.ts");
function setup() {
	const commands = new Map<string, any>();
	const tools: any[] = [];
	const events = new Map<string, (event: any) => void>();
	const messages: Array<[string, unknown]> = [];
	const pi: any = {
		registerCommand: (name: string, command: any) => commands.set(name, command),
		registerTool: (tool: any) => tools.push(tool),
		on: (name: string, handler: (event: any) => void) => events.set(name, handler),
		sendUserMessage: (message: string, options: unknown) => messages.push([message, options]),
	};
	extension(pi);
	return { commands, tools, events, messages, pi };
}
const ui = (notify: (message: string, level?: string) => void = () => {}) => ({
	input: async () => undefined,
	editor: async (_title: string, initial: string) => initial,
	select: async () => undefined,
	confirm: async () => true,
	notify,
});

test("registers the generic bridge and delivers only an opaque request ID", async () => {
	const app = setup();
	assert.equal(app.commands.has("jira"), true);
	assert.equal(app.tools.length, 1);
	const notes: string[] = [];
	await app.commands.get("jira").handler("PROJ-123", { hasUI: true, ui: ui((message) => notes.push(message)), sessionManager: { getEntries: () => [], getLeafId: () => null } });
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
	const app = setup();
	const notes: string[] = [];
	await app.commands.get("jira").handler("help", { hasUI: true, ui: ui((message) => notes.push(message)) });
	assert.equal(app.messages.length, 0);
	assert.match(notes.join("\n"), /\/jira search/);
	await app.commands.get("jira").handler("PROJ-123", { hasUI: false, ui: ui((message) => notes.push(message)) });
	assert.equal(app.messages.length, 0);
	assert.match(notes.join("\n"), /interactive/i);
});

test("executes the stored view through Atlassian MCP and rejects replay", async () => {
	const app = setup();
	await app.commands.get("jira").handler("PROJ-123", { hasUI: true, ui: ui(), sessionManager: { getEntries: () => [], getLeafId: () => null } });
	const delivery = app.messages[0]![0];
	const id = /requestId\s*[:=]\s*["']?([\w-]+)/u.exec(delivery)?.[1];
	assert.ok(id);
	let issueCalls = 0;
	let overlay: any;
	const context = {
		tools: ["mcp__atlassian__getAccessibleAtlassianResources", "mcp__atlassian__getJiraIssue"].map((name) => ({ name })),
		model: undefined, modelRegistry: undefined, sessionManager: { getEntries: () => [], getLeafId: () => null }, hasUI: true, mode: "tui",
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
