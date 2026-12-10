import test from "node:test";
import assert from "node:assert/strict";
import jiti from "jiti";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const load = jiti(import.meta.url, { alias: {
	"@earendil-works/pi-coding-agent": import.meta.resolve("@earendil-works/pi-coding-agent"),
	"@earendil-works/pi-tui": import.meta.resolve("@earendil-works/pi-tui"),
	typebox: import.meta.resolve("typebox"),
	"typebox/compile": import.meta.resolve("typebox/compile"),
	"typebox/value": import.meta.resolve("typebox/value"),
} });
const { registerJiraExtension } = await load("./index.ts");
async function setup(t: any) {
	const dir = await mkdtemp(join(tmpdir(), "jira-entry-test-"));
	t.after(() => rm(dir, { recursive: true, force: true }));
	const models = new Map<string, any>();
	const physical = { provider: "fixture", id: "physical", name: "Physical", api: "openai-completions", reasoning: true, input: ["text"], contextWindow: 100000, maxTokens: 1000 };
	models.set("fixture/physical", physical);
	let model: any = physical;
	let thinking: any = "high";
	let selections = 0;
	const commands = new Map<string, any>();
	const tools: any[] = [];
	const events = new Map<string, (event: any, ctx?: any) => any>();
	const messages: Array<[string, unknown]> = [];
	const pi: any = {
		registerCommand: (name: string, command: any) => commands.set(name, command),
		registerTool: (tool: any) => tools.push(tool),
		on: (name: string, handler: (event: any, ctx?: any) => any) => {
			const previous = events.get(name);
			events.set(name, async (event: any, ctx?: any) => { await previous?.(event, ctx); return handler(event, ctx); });
		},
		sendUserMessage: (message: string, options: unknown) => messages.push([message, options]),
		registerVirtualModel: (definition: any) => models.set(`${definition.provider}/${definition.id}`, { ...definition, api: "pi-virtual" }),
		unregisterVirtualModel: (provider: string, id: string) => models.delete(`${provider}/${id}`),
		setModel: async (next: any) => { selections++; model = next; return true; },
		getThinkingLevel: () => thinking,
		setThinkingLevel: (level: string) => { thinking = level; },
	};
	await registerJiraExtension(pi);
	const context = (notify = (_message: string) => {}) => ({ model, modelRegistry: { find: (p: string, id: string) => models.get(`${p}/${id}`) }, hasUI: true, ui: ui(notify), isIdle: () => true, sessionManager: { getEntries: () => [], getLeafId: () => null } });
	return { commands, tools, events, messages, pi, models, physical, context, selected: () => model, thinking: () => thinking, selections: () => selections };
}
const ui = (notify: (message: string, level?: string) => void = () => {}) => ({
	input: async () => undefined,
	editor: async (_title: string, initial: string) => initial,
	select: async () => undefined,
	confirm: async () => true,
	notify,
});

test("registers the generic bridge and delivers only an opaque request ID", async (t) => {
	const app = await setup(t);
	assert.equal(app.commands.has("jira"), true);
	assert.equal(app.commands.has("jira-delivery"), false);
	assert.equal(app.models.size, 1);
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

test("keeps help immediate and rejects noninteractive command calls", async (t) => {
	const app = await setup(t);
	const notes: string[] = [];
	await app.commands.get("jira").handler("help", { hasUI: true, ui: ui((message) => notes.push(message)) });
	assert.equal(app.messages.length, 0);
	assert.match(notes.join("\n"), /\/jira search/);
	await app.commands.get("jira").handler("PROJ-123", { hasUI: false, ui: ui((message) => notes.push(message)) });
	assert.equal(app.messages.length, 0);
	assert.match(notes.join("\n"), /interactive/i);
});

test("executes the stored view through Atlassian MCP and rejects replay", async (t) => {
	const app = await setup(t);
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
