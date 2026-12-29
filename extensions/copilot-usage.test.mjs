import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { default: register, fetchUsage, formatUsage, getToken, normalize, readAccount } = await import("./copilot-usage.ts");

const HEAD = "Copilot business (ivan-pan-tfs)";
const sample = (snap = {}, top = {}) => ({
	login: "ivan-pan-tfs",
	copilot_plan: "business",
	token_based_billing: true,
	quota_reset_date: "2027-01-01",
	quota_snapshots: {
		premium_interactions: {
			entitlement: 3000, remaining: 1993, credits_used: 1006, percent_remaining: 66.4,
			unlimited: false, overage_count: 0, ...snap,
		},
	},
	...top,
});
const text = (snap, top) => formatUsage(normalize(sample(snap, top)));

test("formats the verified response", () => {
	assert.equal(text(), `${HEAD}\n1006 / 3000 AI credits used, 66% left\nresets Jan 1`);
});

test("no limit, unlimited and overage", () => {
	assert.equal(text({ entitlement: 0 }), `${HEAD}\n1006 AI credits used (no personal limit)\nresets Jan 1`);
	assert.equal(text({ unlimited: true }), `${HEAD}\nunlimited AI credits\nresets Jan 1`);
	assert.match(text({ percent_remaining: 66.5 }), /67% left/);
	assert.match(text({ overage_count: 25 }), /\n25 credits over the limit\n/);
});

test("unsupported responses give no numbers", () => {
	for (const raw of [
		null,
		{},
		sample({}, { token_based_billing: false }),
		sample({}, { login: undefined }),
		sample({}, { quota_reset_date: "soon" }),
		sample({ credits_used: undefined }),
		sample({ percent_remaining: "x" }),
		sample({ entitlement: null }),
	]) {
		assert.throws(() => normalize(raw), /unsupported/);
	}
});

test("a configured account ignores env tokens", async () => {
	const saved = process.env.GH_TOKEN;
	process.env.GH_TOKEN = "env-tok";
	try {
		let seen;
		const token = await getToken("a", async (args, env) => {
			seen = { args, env };
			return { code: 0, stdout: "gh-tok\n" };
		});
		assert.equal(token, "gh-tok");
		assert.deepEqual(seen.args, ["auth", "token", "--hostname", "github.com", "--user", "a"]);
		for (const name of ["COPILOT_GITHUB_TOKEN", "GH_TOKEN", "GITHUB_TOKEN"]) assert.equal(name in seen.env, false);
		await assert.rejects(getToken("a", async () => ({ code: 1, stdout: "" })), /account a.*keyring/);
		delete process.env.COPILOT_GITHUB_TOKEN;
		assert.equal(await getToken(undefined, async () => assert.fail("gh not needed")), "env-tok");
	} finally {
		if (saved === undefined) delete process.env.GH_TOKEN;
		else process.env.GH_TOKEN = saved;
	}
});

test("fetchUsage maps HTTP and network failures without leaking the token", async () => {
	for (const status of [401, 403, 404]) {
		await assert.rejects(fetchUsage("secret", async () => new Response("", { status })), /no Copilot access or token rejected/);
	}
	await assert.rejects(fetchUsage("secret", async () => new Response("<html>")), /unsupported/);
	await assert.rejects(
		fetchUsage("secret", async () => { throw new Error("secret"); }),
		(error) => /reach GitHub/.test(error.message) && !error.message.includes("secret"),
	);
});

test("readAccount", async () => {
	const dir = await mkdtemp(join(tmpdir(), "pi-copilot-"));
	try {
		assert.equal(await readAccount(dir), undefined);
		await writeFile(join(dir, "copilot-usage.json"), '{"ghUser":"a"}');
		assert.equal(await readAccount(dir), "a");
		await writeFile(join(dir, "copilot-usage.json"), '{"gh_user":"a"}');
		await assert.rejects(readAccount(dir), /ghUser/);
		await writeFile(join(dir, "copilot-usage.json"), "{nope");
		await assert.rejects(readAccount(dir), /copilot-usage\.json/);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test("registers /copilot and reports errors as notifications", async () => {
	const dir = await mkdtemp(join(tmpdir(), "pi-copilot-"));
	const saved = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = dir;
	try {
		await writeFile(join(dir, "copilot-usage.json"), "{nope");
		const commands = {};
		register({ registerCommand: (name, options) => { commands[name] = options; } });
		const notes = [];
		await commands.copilot.handler("", { ui: { notify: (...note) => notes.push(note) } });
		assert.equal(notes[0][1], "error");
		assert.match(notes[0][0], /Copilot usage unavailable: .*copilot-usage\.json/);
	} finally {
		if (saved === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = saved;
		await rm(dir, { recursive: true, force: true });
	}
});
