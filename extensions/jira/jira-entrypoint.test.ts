import test from "node:test";
import assert from "node:assert/strict";
import jiti from "jiti";
import { mkdtemp, rm, readFile, writeFile } from "node:fs/promises";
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
async function setup(t: any, configuration?: any) {
	const dir = await mkdtemp(join(tmpdir(), "jira-entry-test-"));
	t.after(() => rm(dir, { recursive: true, force: true }));
	const settingsPath = join(dir, "delivery.json");
	if (configuration) await writeFile(settingsPath, JSON.stringify(configuration));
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
	await registerJiraExtension(pi, { settingsPath });
	const context = (notify = (_message: string) => {}) => ({ model, modelRegistry: { find: (p: string, id: string) => models.get(`${p}/${id}`) }, hasUI: true, ui: ui(notify), isIdle: () => true, sessionManager: { getEntries: () => [], getLeafId: () => null } });
	return { commands, tools, events, messages, pi, models, physical, settingsPath, context, selected: () => model, thinking: () => thinking, selections: () => selections };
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

const saved = { version: 1, target: { provider: "fixture", id: "physical" }, capabilities: { name: "Physical", thinkingLevels: ["off", "low", "high"], input: ["text"], contextWindow: 100000, maxTokens: 1000 } };

test("enable once preserves selection and reasoning across Jira and ordinary turns", async (t) => {
	const app = await setup(t);
	const notes: string[] = [];
	const setupCommand = app.commands.get("jira-delivery");
	await setupCommand.handler("enable", app.context((note) => notes.push(note)));
	assert.equal(app.selected().api, "pi-virtual");
	assert.equal(app.selected().provider, "jira-delivery");
	assert.equal(app.thinking(), "high");
	assert.equal(JSON.parse(await readFile(app.settingsPath, "utf8")).target.id, "physical");
	const count = app.selections();
	await setupCommand.handler("enable", app.context());
	assert.equal(app.selections(), count);
	await app.commands.get("jira").handler("PROJ-1", app.context());
	const route = app.selected().route;
	assert.equal(route({ reason: "user", thinkingLevel: "high", messages: [{ role: "user", content: app.messages[0][0] }] }, app.context()).thinkingLevel, "off");
	assert.equal(route({ reason: "user", thinkingLevel: "high", messages: [{ role: "user", content: "normal input" }] }, app.context()).thinkingLevel, "high");
	assert.equal(route({ reason: "direct", thinkingLevel: "low", messages: [] }, app.context()).thinkingLevel, "low");
	assert.equal(app.selections(), count);
	assert.equal(app.thinking(), "high");
	await setupCommand.handler("disable", app.context());
	assert.equal(app.selected(), app.physical);
	assert.equal(app.thinking(), "high");
	await assert.rejects(readFile(app.settingsPath), { code: "ENOENT" });
	await setupCommand.handler("disable", app.context());
});

test("saved wrapper registers during loading without overriding physical selection", async (t) => {
	const app = await setup(t, saved);
	assert.ok(app.models.has("jira-delivery/same-model"));
	assert.equal(app.selections(), 0);
	assert.equal(app.selected(), app.physical);
	await app.commands.get("jira").handler("help", app.context());
	assert.equal(app.selections(), 0);
});

test("invalid config notifies safely and setup refuses other virtual models or unavailable targets", async (t) => {
	const app = await setup(t, { secret: "bad config" });
	const notes: string[] = [];
	await app.events.get("session_start")?.({ reason: "resume" }, app.context((note) => notes.push(note)));
	assert.equal(app.models.has("jira-delivery/same-model"), false);
	assert.match(notes.join("\n"), /settings/i);
	assert.doesNotMatch(notes.join("\n"), /bad config/);
	const ctx = { ...app.context((note) => notes.push(note)), model: { api: "pi-virtual", provider: "other", id: "router" } };
	await app.commands.get("jira-delivery").handler("enable", ctx);
	assert.equal(app.selections(), 0);
	assert.match(notes.join("\n"), /physical/i);
	const missing = await setup(t, saved);
	missing.models.delete("fixture/physical");
	await missing.commands.get("jira-delivery").handler("disable", missing.context((note) => notes.push(note)));
	assert.equal(missing.selections(), 0);
	assert.equal(JSON.parse(await readFile(missing.settingsPath, "utf8")).version, 1);
});

test("selection failure never claims activation or deletes settings on disable", async (t) => {
	const app = await setup(t);
	const notes: string[] = [];
	app.pi.setModel = async () => false;
	await app.commands.get("jira-delivery").handler("enable", app.context((note) => notes.push(note)));
	assert.equal(app.selected(), app.physical);
	assert.match(notes.join("\n"), /failed|could not/i);
	assert.doesNotMatch(notes.join("\n"), /enabled/i);
	assert.equal(JSON.parse(await readFile(app.settingsPath, "utf8")).target.id, "physical");
	await app.commands.get("jira-delivery").handler("disable", app.context());
	assert.equal(JSON.parse(await readFile(app.settingsPath, "utf8")).version, 1);
});

test("two confirmed comments and a cancelled comment preserve the wrapper without replay or model reset", async (t) => {
	const app = await setup(t);
	await app.commands.get("jira-delivery").handler("enable", app.context());
	const selectionCount = app.selections();
	const wrapper = app.selected();
	let confirmations = 0, writes = 0, calls = 0;
	const ordering: string[] = [];
	const tools = ["mcp__atlassian__getAccessibleAtlassianResources", "mcp__atlassian__addCommentToJiraIssue"].map((name) => ({ name }));
	for (const approve of [true, true, false]) {
		const commandCtx = { ...app.context(), isIdle: () => false };
		await app.commands.get("jira").handler("comment PROJ-123", commandCtx);
		const message = app.messages.at(-1)![0];
		const route = wrapper.route({ reason: "user", thinkingLevel: "high", messages: [{ role: "user", content: message }] }, app.context());
		assert.equal(route.model, app.physical);
		assert.equal(route.thinkingLevel, "off");
		const id = /requestId: ([\w-]+)/.exec(message)![1];
		const context = { ...app.context(), mode: "rpc", tools,
			ui: { ...ui(), editor: async () => "A confirmed comment", confirm: async () => { confirmations++; ordering.push("confirm"); return approve; } },
			executeTool: async (name: string, args: any) => {
				calls++;
				if (name.endsWith("getAccessibleAtlassianResources")) return { result: { structuredContent: [{ id: "cloud", url: "https://example.atlassian.net" }] }, isError: false };
				assert.equal(approve, true);
				assert.equal(ordering.at(-1), "confirm");
				assert.equal(args.issueIdOrKey, "PROJ-123");
				assert.equal(args.commentBody, "A confirmed comment");
				ordering.push("write"); writes++;
				return { result: { structuredContent: { key: "PROJ-123" } }, isError: false };
			},
		};
		await app.tools[0].execute("call", { requestId: id }, undefined, undefined, context);
		await assert.rejects(app.tools[0].execute("replay", { requestId: id }, undefined, undefined, context), /unknown|expired/);
		assert.equal(wrapper.route({ reason: "user", thinkingLevel: "high", messages: [{ role: "user", content: "Normal conversation" }] }, app.context()).thinkingLevel, "high");
		assert.equal(app.selected(), wrapper);
		assert.equal(app.selections(), selectionCount);
		assert.equal(app.thinking(), "high");
	}
	assert.equal(writes, 2);
	assert.equal(calls, 3);
	assert.equal(confirmations, 3);
	const notes: string[] = [];
	await app.commands.get("jira-delivery").handler("timing", app.context((note) => notes.push(note)));
	assert.match(notes.join("\n"), /initially busy.*2 samples/);
	assert.match(notes.join("\n"), /unexecuted\/no-call: 1/);
	assert.doesNotMatch(notes.join("\n"), /PROJ-123|A confirmed comment|requestId/);
	await app.events.get("session_before_switch")?.({ reason: "resume" });
	await app.commands.get("jira-delivery").handler("timing", app.context((note) => notes.push(note)));
	assert.match(notes.at(-1)!, /retained: 0/);
	await app.commands.get("jira-delivery").handler("timing reset", app.context());
});
