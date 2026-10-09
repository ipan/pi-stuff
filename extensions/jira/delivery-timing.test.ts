import test from "node:test";
import assert from "node:assert/strict";
import { DeliveryTimings } from "./delivery-timing.ts";

test("known intervals separate dispatch delivery and setup with first retry timestamp", () => {
	let now = 0;
	const t = new DeliveryTimings(() => now);
	t.enqueue("private-ticket", true);
	now = 10; t.route("private-ticket");
	now = 15; t.route("private-ticket");
	now = 30; t.mark("private-ticket", "started");
	now = 35; t.mark("private-ticket", "firstCall");
	now = 45; t.mark("private-ticket", "firstCall");
	now = 50; t.mark("private-ticket", "completed");
	const summary = t.summary();
	assert.match(summary, /initially busy.*1 sample/);
	assert.match(summary, /dispatch wait: median 10\.0 ms \(n=1\)/);
	assert.match(summary, /delivery latency: median 20\.0 ms \(n=1\)/);
	assert.match(summary, /setup overhead: median 5\.0 ms \(n=1\)/);
	assert.doesNotMatch(summary, /private-ticket/);
});

test("zero intervals are valid and no-call cancelled failed and expired work is separate", () => {
	let now = 0;
	const t = new DeliveryTimings(() => now);
	t.enqueue("zero", false); t.route("zero"); t.mark("zero", "started"); t.mark("zero", "firstCall"); t.mark("zero", "completed");
	t.enqueue("cancel", false); t.route("cancel"); t.mark("cancel", "started"); t.mark("cancel", "completed");
	t.enqueue("fail", false); t.mark("fail", "started"); t.mark("fail", "failed");
	t.enqueue("dropped", false); t.drop("dropped");
	t.enqueue("expire", false);
	now = 300000;
	const summary = t.summary();
	assert.match(summary, /initially idle.*1 sample/);
	assert.match(summary, /delivery latency: median 0\.0 ms \(n=1\)/);
	assert.match(summary, /failed: 1/);
	assert.match(summary, /unexecuted\/no-call: 3/);
	assert.doesNotMatch(summary, /zero|cancel|expire|dropped/);
	t.clear();
	assert.match(t.summary(), /retained: 0/);
});

test("records and completed samples are bounded and active workflows do not expire as pending tickets", () => {
	let now = 0;
	const t = new DeliveryTimings(() => now);
	for (let i = 0; i < 40; i++) t.enqueue("pending-" + i, false);
	assert.match(t.summary(), /pending\/active: 32/);
	for (let i = 8; i < 40; i++) { t.mark("pending-" + i, "started"); t.mark("pending-" + i, "firstCall"); t.mark("pending-" + i, "completed"); }
	for (let i = 0; i < 40; i++) { t.enqueue("done-" + i, false); t.mark("done-" + i, "started"); t.mark("done-" + i, "firstCall"); t.mark("done-" + i, "completed"); }
	assert.match(t.summary(), /retained: 32/);
	assert.match(t.summary(), /initially idle.*32 samples/);
	t.enqueue("active", true); t.mark("active", "started");
	now = 600000; t.mark("active", "firstCall"); t.mark("active", "completed");
	assert.match(t.summary(), /initially busy.*1 sample/);
	assert.doesNotMatch(t.summary(), /done-|pending-|active$/);
});
