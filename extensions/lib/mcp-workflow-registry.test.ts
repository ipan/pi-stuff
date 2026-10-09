import test from "node:test";
import assert from "node:assert/strict";
import { WorkflowRegistry } from "./mcp-workflow-registry.ts";

const execution = { hasTool: () => true, call: async () => ({}) };
const registry = (ids: string[], now = () => 0) => new WorkflowRegistry({ now, id: () => ids.shift()! });

test("dispatches each integration with only its own stored request", async () => {
	const r = registry(["id-one", "id-two"]);
	const seen: unknown[] = [];
	const one = r.register("one", async (request) => { seen.push(["one", request]); });
	const two = r.register("two", async (request) => { seen.push(["two", request]); });
	const idOne = one.enqueue({ private: "first" });
	const idTwo = two.enqueue({ private: "second" });
	await r.consume(idOne, execution);
	await r.consume(idTwo, execution);
	assert.deepEqual(seen, [["one", { private: "first" }], ["two", { private: "second" }]]);
});

test("rejects duplicate integration names", () => {
	const r = registry([]);
	r.register("jira", async () => {});
	assert.throws(() => r.register("jira", async () => {}), /already registered/i);
});

test("rejects unknown and expired tickets without running workflows", async () => {
	let now = 0;
	const r = registry(["expired"], () => now);
	let runs = 0;
	const handle = r.register("jira", async () => { runs++; });
	const id = handle.enqueue({});
	await assert.rejects(r.consume("unknown", execution), /unknown|expired/i);
	now = 5 * 60_000;
	await assert.rejects(r.consume(id, execution), /unknown|expired/i);
	assert.equal(runs, 0);
});

test("consumes before invoking even when the workflow throws", async () => {
	const r = registry(["one"]);
	let runs = 0;
	const id = r.register("jira", async () => { runs++; throw new Error("failure"); }).enqueue({});
	await assert.rejects(r.consume(id, execution), /failure/);
	await assert.rejects(r.consume(id, execution), /unknown|expired/i);
	assert.equal(runs, 1);
});

test("concurrent consumption of the same id runs only once", async () => {
	const r = registry(["one"]);
	let release!: () => void;
	let runs = 0;
	const gate = new Promise<void>((resolve) => { release = resolve; });
	const id = r.register("jira", async () => { runs++; await gate; }).enqueue({});
	const first = r.consume(id, execution);
	await Promise.resolve();
	await assert.rejects(r.consume(id, execution), /unknown|expired/i);
	release();
	await first;
	assert.equal(runs, 1);
});

test("prunes expired tickets before enqueue and enforces the live capacity", () => {
	let now = 0;
	const ids = Array.from({ length: 34 }, (_, i) => `id-${i}`);
	const r = registry(ids, () => now);
	const handle = r.register("jira", async () => {});
	for (let i = 0; i < 32; i++) handle.enqueue({ i });
	assert.throws(() => handle.enqueue({ overflow: true }), /capacity|pending/i);
	now = 5 * 60_000;
	assert.doesNotThrow(() => handle.enqueue({ fresh: true }));
});

test("clear invalidates pending tickets", async () => {
	const r = registry(["one"]);
	const id = r.register("jira", async () => {}).enqueue({});
	r.clear();
	await assert.rejects(r.consume(id, execution), /unknown|expired/i);
});
