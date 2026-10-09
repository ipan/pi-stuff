import test from "node:test";
import assert from "node:assert/strict";
import jiti from "jiti";

const load = jiti(import.meta.url, { alias: {
	"@earendil-works/pi-coding-agent": import.meta.resolve("@earendil-works/pi-coding-agent"),
	typebox: import.meta.resolve("typebox"),
} });
const { installMcpWorkflowBridge } = await load("./mcp-workflow-bridge.ts");
const api = () => {
	const tools: any[] = [];
	const handlers = new Map<string, (event: any) => void>();
	return { tools, handlers, pi: {
		registerTool: (tool: any) => tools.push(tool),
		on: (name: string, handler: (event: any) => void) => handlers.set(name, handler),
	} };
};
const executionContext = (names: string[], call: (...args: any[]) => Promise<any>, ui = {}) => ({
	tools: names.map((name) => ({ name })),
	executeTool: call,
	hasUI: true,
	mode: "tui",
	ui,
});
const invoke = (a: ReturnType<typeof api>, id: string, ctx = executionContext([], async () => ({})), signal?: AbortSignal) =>
	a.tools[0].execute("call", { requestId: id }, signal, undefined, ctx);

test("installs one bridge per extension runtime and isolates different runtimes", async () => {
	const a = api(), b = api();
	const a1 = installMcpWorkflowBridge(a.pi as any);
	const a2 = installMcpWorkflowBridge(a.pi as any);
	const b1 = installMcpWorkflowBridge(b.pi as any);
	assert.equal(a.tools.length, 1);
	assert.equal(b.tools.length, 1);
	const seen: unknown[] = [];
	const id = a1.register("one", async (request) => { seen.push(request); }).enqueue({ private: "first" });
	await assert.rejects(invoke(b, id), /unknown|expired/i);
	await invoke(a, id);
	assert.deepEqual(seen, [{ private: "first" }]);
	assert.equal(a2, a1);
	assert.notEqual(b1, a1);
});

test("restricts nested MCP calls to callable names and forwards the signal", async () => {
	const a = api();
	const bridge = installMcpWorkflowBridge(a.pi as any);
	let call: unknown[] = [];
	const controller = new AbortController();
	const id = bridge.register("jira", async (_request, execution) => {
		assert.equal(execution.context.ui, context.ui);
		assert.equal(execution.hasTool("mcp__atlassian__getJiraIssue"), true);
		await execution.call("mcp__atlassian__getJiraIssue", { issueIdOrKey: "P-1" });
		await assert.rejects(execution.call("mcp__other__write", {}), /unavailable|not available/i);
	}).enqueue({});
	const context = executionContext(["mcp__atlassian__getJiraIssue"], async (...args: any[]) => {
		call = args;
		return { result: { content: [{ type: "text", text: "{}" }] }, isError: false };
	});
	await invoke(a, id, context, controller.signal);
	assert.equal(call[0], "mcp__atlassian__getJiraIssue");
	assert.deepEqual(call[1], { issueIdOrKey: "P-1" });
	assert.equal(call[2].signal, controller.signal);
});

test("clears pending requests and integration state on shutdown, switch/fork, tree navigation, and new session", async () => {
	for (const [event, payload] of [["session_shutdown", { reason: "reload" }], ["session_before_switch", { reason: "resume" }], ["session_before_fork", { entryId: "x", position: "at" }], ["session_tree", { newLeafId: "new" }], ["session_start", { reason: "new" }]] as const) {
		const a = api();
		const bridge = installMcpWorkflowBridge(a.pi as any);
		let reset = 0;
		const id = bridge.register("test", async () => {}, { onClear: () => { reset++; } }).enqueue({});
		a.handlers.get(event)?.(payload);
		await assert.rejects(invoke(a, id), /unknown|expired/i, event);
		assert.equal(reset, 1, event);
	}
});

test("invalidates nested execution after lifecycle change and forwards the tool signal", async () => {
	const a = api();
	const bridge = installMcpWorkflowBridge(a.pi as any);
	let calls = 0;
	const id = bridge.register("test", async (_request, execution) => {
		await execution.call("mcp__atlassian__getJiraIssue", {});
		await execution.call("mcp__atlassian__getJiraIssue", {});
	}).enqueue({});
	const controller = new AbortController();
	const context = executionContext(["mcp__atlassian__getJiraIssue"], async (...args: any[]) => {
		calls++;
		assert.equal(args[2].signal, controller.signal);
		a.handlers.get("session_shutdown")?.({ reason: "reload" });
		return { result: { content: [] }, isError: false };
	});
	await assert.rejects(invoke(a, id, context, controller.signal), /session|expired|cancel/i);
	assert.equal(calls, 1);
});

test("refuses overlapping workflow interactions", async () => {
	const a = api();
	const bridge = installMcpWorkflowBridge(a.pi as any);
	let release!: () => void;
	let started!: () => void;
	const start = new Promise<void>((resolve) => { started = resolve; });
	const gate = new Promise<void>((resolve) => { release = resolve; });
	let runs = 0;
	const handle = bridge.register("test", async () => { runs++; started(); await gate; });
	const one = handle.enqueue({});
	const two = handle.enqueue({});
	const first = invoke(a, one);
	await start;
	await assert.rejects(invoke(a, two), /busy|another request|already running/i);
	release();
	await first;
	assert.equal(runs, 1);
});

test("rejects unknown tickets without making arbitrary tool calls", async () => {
	const a = api();
	installMcpWorkflowBridge(a.pi as any);
	let calls = 0;
	await assert.rejects(invoke(a, "forged", executionContext(["mcp__atlassian__createJiraIssue"], async () => { calls++; return {}; })), /unknown|expired/i);
	assert.equal(calls, 0);
	assert.equal(a.tools[0].parameters.additionalProperties, false);
});

test("turns nested MCP isError results into safe workflow failures", async () => {
	const a = api();
	const bridge = installMcpWorkflowBridge(a.pi as any);
	let called = false;
	const id = bridge.register("test", async (_request, execution) => execution.call("mcp__atlassian__getJiraIssue", {})).enqueue({});
	const context = executionContext(["mcp__atlassian__getJiraIssue"], async () => { called = true; return { result: { content: [{ type: "text", text: "sensitive payload" }] }, isError: true }; });
	await assert.rejects(invoke(a, id, context), /MCP tool.*failed/i);
	assert.equal(called, true);
});

test("execution milestones occur once and membership is scoped", async () => {
	const a = api();
	const bridge = installMcpWorkflowBridge(a.pi as any);
	const events: any[] = [];
	const h = bridge.register("jira", async (_request, e) => {
		await e.call("mcp_read", {});
		await e.call("mcp_read", {});
	}, { onExecutionEvent: (event) => events.push(event) });
	const id = h.enqueue({});
	assert.equal(bridge.hasPending(id, "jira"), true);
	assert.equal(bridge.hasPending(id, "other"), false);
	await invoke(a, id, executionContext(["mcp_read"], async () => ({ result: { content: [] }, isError: false })));
	assert.equal(bridge.hasPending(id, "jira"), false);
	assert.deepEqual(events.map((e) => e.phase), ["started", "firstCall", "completed"]);
	assert.ok(events.every((e) => e.id === id && Object.keys(e).length === 2));
	await assert.rejects(invoke(a, id), /unknown|expired/);
	assert.equal(events.length, 3);
});

test("observation cannot turn missing tools or cancellation into calls", async () => {
	for (const abort of [false, true]) {
		const a = api();
		const bridge = installMcpWorkflowBridge(a.pi as any);
		const events: string[] = [];
		const id = bridge.register("jira", async (_r, e) => e.call("missing", {}), {
			onExecutionEvent: ({ phase }) => { events.push(phase); throw new Error("observer"); },
		}).enqueue({});
		const controller = new AbortController();
		if (abort) controller.abort();
		await assert.rejects(invoke(a, id, executionContext([], async () => { throw new Error("must not call"); }), controller.signal));
		assert.equal(events.includes("firstCall"), false);
		if (!abort) assert.deepEqual(events, ["started", "failed"]);
	}
});
