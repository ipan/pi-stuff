import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
// Permit checking the running Pi installation when local peer dependencies are older.
const sdkModule = process.env.PI_JIRA_SDK_MODULE ?? import.meta.resolve("@earendil-works/pi-coding-agent");
const { createAgentSessionFromServices, createAgentSessionServices, ModelRuntime, SessionManager, SettingsManager } = await import(sdkModule);
import jiti from "jiti";
const load = jiti(import.meta.url, { alias: { typebox: import.meta.resolve("typebox"), "typebox/compile": import.meta.resolve("typebox/compile"), "typebox/value": import.meta.resolve("typebox/value"), "@earendil-works/pi-coding-agent": sdkModule } });
const { registerJiraExtension } = await load("./index.ts");

test("public CLI-style SDK restores the saved Jira wrapper and high reasoning", async () => {
	const dir = await mkdtemp(join(tmpdir(), "jira-wrapper-resume-"));
	let session: any;
	try {
		const path = join(dir, "delivery.json");
		await writeFile(path, JSON.stringify({ version: 1, target: { provider: "fixture", id: "physical" }, capabilities: { name: "Physical", thinkingLevels: ["off", "low", "high"], contextWindow: 100000, maxTokens: 1000, input: ["text"] } }));
		const runtime = await ModelRuntime.create({ authPath: join(dir, "auth.json"), modelsPath: null, modelsStorePath: join(dir, "models-cache.json"), refreshOnCreate: false });
		runtime.registerProvider("fixture", { api: "openai-completions", baseUrl: "https://example.invalid/v1", apiKey: "fixture-not-real", models: [{ id: "physical", name: "Physical", reasoning: true, input: ["text"], contextWindow: 100000, maxTokens: 1000, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }] });
		const manager = SessionManager.inMemory(dir);
		manager.appendModelChange("fixture", "physical");
		manager.appendThinkingLevelChange("high");
		manager.appendMessage({ role: "user", content: "Fixture session", timestamp: 1 });
		manager.appendModelChange("jira-delivery", "same-model");
		const settings = SettingsManager.inMemory({ defaultProvider: "fixture", defaultModel: "physical" });
		const services = await createAgentSessionServices({ cwd: dir, agentDir: dir, settingsManager: settings, modelRuntime: runtime, resourceLoaderOptions: { noSkills: true, noPromptTemplates: true, noThemes: true, extensionFactories: [(pi) => registerJiraExtension(pi, { settingsPath: path })] } });
		assert.deepEqual(services.diagnostics, []);
		const result = await createAgentSessionFromServices({ services, sessionManager: manager, tools: [], noTools: true });
		session = result.session;
		await session.bindExtensions({});
		assert.equal(session.model.provider, "jira-delivery");
		assert.equal(session.model.id, "same-model");
		assert.equal(session.thinkingLevel, "high");
		const route = await runtime.resolveModel(session.model, [], { reason: "direct", thinkingLevel: "low" });
		assert.equal(route.model.id, "physical");
		assert.equal(route.thinkingLevel, "low");
		await session.reload();
		assert.equal(session.model.provider, "jira-delivery");
		assert.equal(session.thinkingLevel, "high");
	} finally {
		session?.dispose();
		await rm(dir, { recursive: true, force: true });
	}
});
