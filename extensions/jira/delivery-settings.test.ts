import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, stat, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readDeliverySettings, writeDeliverySettings, registerJiraDeliveryModel } from "./delivery-settings.ts";
const settings: any = { version: 1, target: { provider: "fixture", id: "physical" }, capabilities: { name: "Physical", thinkingLevels: ["off", "low", "high"], input: ["text"], contextWindow: 100000, maxTokens: 1000 } };
async function temporary(run: (dir: string) => Promise<void>) {
	const dir = await mkdtemp(join(tmpdir(), "jira-delivery-test-"));
	try { await run(dir); } finally { await rm(dir, { recursive: true, force: true }); }
}

test("settings round-trip atomically with restrictive permissions", async () => temporary(async (dir) => {
	const path = join(dir, "nested", "config.json");
	assert.equal(await readDeliverySettings(path), undefined);
	await writeDeliverySettings(path, settings);
	assert.deepEqual(await readDeliverySettings(path), settings);
	assert.equal((await stat(path)).mode & 0o777, 0o600);
	assert.deepEqual(await readdir(join(dir, "nested")), ["config.json"]);
	await writeDeliverySettings(path, { ...settings, target: { provider: "fixture", id: "new" } });
	assert.equal((await readDeliverySettings(path))?.target.id, "new");
}));

test("malformed oversized and invalid settings are rejected safely", async () => temporary(async (dir) => {
	const path = join(dir, "config.json");
	for (const content of ["SECRET broken JSON", "x".repeat(8193), JSON.stringify({ ...settings, version: 2 }), JSON.stringify({ ...settings, capabilities: { ...settings.capabilities, thinkingLevels: ["invented"] } }), JSON.stringify({ ...settings, target: { provider: "", id: "x" } })]) {
		await writeFile(path, content);
		await assert.rejects(readDeliverySettings(path), (error: any) => /Jira delivery settings/.test(error.message) && !error.message.includes("SECRET"));
	}
	await assert.rejects(writeDeliverySettings(path, { ...settings, version: 2 }), /settings/);
}));

test("failed atomic replacement cleans temporary files without deleting destination", async () => temporary(async (dir) => {
	const path = join(dir, "config.json");
	await mkdir(path);
	await writeFile(join(path, "sentinel"), "keep");
	await assert.rejects(writeDeliverySettings(path, settings));
	assert.equal(await readFile(join(path, "sentinel"), "utf8"), "keep");
	assert.deepEqual(await readdir(dir), ["config.json"]);
}));

test("registered wrapper resolves a physical target and preserves routing preferences", () => {
	let definition: any;
	let target: any = { provider: "fixture", id: "physical", api: "openai-completions" };
	registerJiraDeliveryModel({ registerVirtualModel: (d: any) => { definition = d; } } as any, settings, { hasPending: () => false, onDelivery: () => {} });
	assert.equal(definition.provider, "jira-delivery");
	assert.equal(definition.id, "same-model");
	assert.deepEqual(definition.thinkingLevels, ["off", "low", "high"]);
	const ctx = { modelRegistry: { find: (provider: string, id: string) => { assert.equal(provider, "fixture"); assert.equal(id, "physical"); return target; } } };
	assert.deepEqual(definition.route({ reason: "direct", thinkingLevel: "low", messages: [] }, ctx), { model: target, thinkingLevel: "low" });
	target = undefined;
	assert.throws(() => definition.route({ reason: "user", thinkingLevel: "high", messages: [] }, ctx), /unavailable/);
	target = { api: "pi-virtual" };
	assert.throws(() => definition.route({ reason: "user", thinkingLevel: "high", messages: [] }, ctx), /physical/);
});
