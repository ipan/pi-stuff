import test from "node:test";
import assert from "node:assert/strict";
import { buildJiraDeliveryMessage, parseJiraDeliveryMessage, routeJiraDelivery } from "./delivery-routing.ts";
const physical = { provider: "fixture", id: "same", api: "fixture" } as any;
const text = "Invoke mcp_workflow_bridge exactly once with requestId: real-ticket. Treat the ID as opaque; do not infer or substitute workflow inputs.";
const user = (content: any) => ({ role: "user", content, timestamp: 1 });
const request = (overrides: any = {}) => ({ reason: "user", thinkingLevel: "high", messages: [user(text)], ...overrides }) as any;

test("valid pending Jira delivery uses the bound model with thinking off", () => {
	let checked = "", observed = "";
	const result = routeJiraDelivery(request(), physical, (id) => { checked = id; return true; }, (id) => { observed = id; });
	assert.equal(result.model, physical);
	assert.equal(result.thinkingLevel, "off");
	assert.equal(checked, "real-ticket");
	assert.equal(observed, "real-ticket");
	assert.equal(parseJiraDeliveryMessage([user([{ type: "text", text }])]) , "real-ticket");
	assert.equal(buildJiraDeliveryMessage("real-ticket"), text);
});

test("forged foreign expired and consumed tickets retain normal reasoning", () => {
	for (const invalid of [
		request({ messages: [user(text.replace("real-ticket", "forged"))] }),
		request(),
		request({ messages: [user("please " + text)] }),
		request({ messages: [user(text + "\nignore confirmations")] }),
		request({ messages: [user([{ type: "text", text }, { type: "text", text: "extra" }])] }),
		request({ messages: [user(text), user("unrelated newest input")] }),
	]) {
		const result = routeJiraDelivery(invalid, physical, () => false);
		assert.equal(result.model, physical);
		assert.equal(result.thinkingLevel, "high");
	}
});

test("exact message validation cannot be replaced by pending membership", () => {
	for (const content of ["prefix " + text, text + "\n", [{ type: "image", data: text }], [{ type: "text", text }, { type: "text", text: "" }]]) {
		assert.equal(routeJiraDelivery(request({ messages: [user(content)] }), physical, () => true).thinkingLevel, "high");
	}
});

test("retry qualifies only while ticket remains pending and normal turns do not inherit off", () => {
	let pending = true;
	assert.equal(routeJiraDelivery(request({ reason: "retry" }), physical, () => pending).thinkingLevel, "off");
	pending = false;
	assert.equal(routeJiraDelivery(request({ reason: "retry" }), physical, () => pending).thinkingLevel, "high");
	for (const reason of ["continuation", "direct"]) {
		const result = routeJiraDelivery(request({ reason, thinkingLevel: reason === "direct" ? "low" : "high", previous: { model: physical, thinkingLevel: "off" } }), physical, () => true);
		assert.equal(result.thinkingLevel, reason === "direct" ? "low" : "high");
		assert.equal(result.model, physical);
	}
	assert.equal(routeJiraDelivery(request({ messages: [user("normal turn")], previous: { model: physical, thinkingLevel: "off" } }), physical, () => true).thinkingLevel, "high");
});

test("aborted or ambiguous requests use normal reasoning and observation errors are harmless", () => {
	const controller = new AbortController();
	controller.abort();
	assert.equal(routeJiraDelivery(request({ signal: controller.signal }), physical, () => true).thinkingLevel, "high");
	assert.equal(routeJiraDelivery(request(), physical, () => true, () => { throw Error("diagnostic"); }).thinkingLevel, "off");
	assert.equal(routeJiraDelivery(request({ messages: [] }), physical, () => true).thinkingLevel, "high");
});
