import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

const { default: register, fetchUsage, normalize } = await import("./usage.ts");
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

const jwt = (id) => `eyJhbGciOiJSUzI1NiJ9.${Buffer.from(JSON.stringify({
	"https://api.openai.com/auth": { chatgpt_account_id: id },
	"https://api.openai.com/profile": { email: "person@example.test" },
})).toString("base64url")}.signature`;
const oauth = (id) => ({ source: "OAuth", auth: { apiKey: jwt(id), baseUrl: "https://proxy.example.test" } });
const windows = {
	plan_type: "plus",
	rate_limit: {
		primary_window: { limit_window_seconds: 18000, used_percent: 12.5, reset_at: 1798761600 },
		secondary_window: { limit_window_seconds: 604800, used_percent: 100 },
	},
};
const spendOnly = {
	plan_type: "business", credits: { has_credits: true },
	spend_control: { reached: false, individual_limit: { unit: "credits", used: "1800", limit: "3600" } },
};

async function runUsage(t, {
	auth = oauth("workspace-a"), codex = () => Response.json(windows), copilot = () => Response.json(sample()), configure,
	copilotStatus = { configured: true, source: "environment" }, copilotAuth = { auth: { apiKey: "pi-github-secret" } },
} = {}) {
	const dir = await mkdtemp(join(tmpdir(), "pi-usage-"));
	const keys = ["PI_CODING_AGENT_DIR", "COPILOT_GITHUB_TOKEN", "PATH", "HOME", "TZ"];
	const saved = new Map(keys.map((key) => [key, process.env[key]]));
	t.after(async () => {
		for (const [key, value] of saved) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
		await rm(dir, { recursive: true, force: true });
	});
	process.env.PI_CODING_AGENT_DIR = dir;
	process.env.COPILOT_GITHUB_TOKEN = "copilot-secret";
	await configure?.(dir);

	const requests = [];
	t.mock.method(globalThis, "fetch", async (url, options) => {
		requests.push({ url, options });
		if (url === "https://chatgpt.com/backend-api/wham/usage") return codex(options);
		if (url === "https://api.github.com/copilot_internal/user") return copilot(options);
		throw new Error("Unexpected origin");
	});
	const commands = {};
	register({ registerCommand(name, options) { commands[name] = options; } });
	assert.deepEqual(Object.keys(commands), ["usage"], "registers only /usage");
	const notes = [];
	await commands.usage.handler("", {
		modelRegistry: {
			getProviderAuthStatus(provider) {
				assert.equal(provider, "github-copilot");
				return copilotStatus;
			},
			async getProviderAuth(provider) {
				if (provider === "github-copilot") return copilotAuth;
				assert.equal(provider, "openai-codex");
				if (auth instanceof Error) throw auth;
				return auth;
			},
		},
		ui: { notify: (...note) => notes.push(note) },
	});
	return { requests, output: notes.map(([message]) => message).join("\n") };
}

test("/usage reports both providers and sends Pi OAuth only to the fixed Codex origin", async (t) => {
	const { requests, output } = await runUsage(t);
	assert.match(output, /GitHub Copilot \(Business\): ivan-pan-tfs\n1,006\.0 \/ 3,000 credits · 33\.5% used/);
	assert.match(output, /OpenAI Codex \(Personal\): person@example\.test \(workspace-a\)/);
	assert.match(output, /5h.*12\.5% used/);
	assert.match(output, /7d.*100% used/);
	const codex = requests.find(({ url }) => url === "https://chatgpt.com/backend-api/wham/usage");
	assert.ok(codex);
	const headers = new Headers(codex.options.headers);
	assert.equal(headers.get("authorization"), `Bearer ${jwt("workspace-a")}`);
	assert.equal(headers.get("chatgpt-account-id"), "workspace-a");
	assert.equal(codex.options.redirect, "error");
	assert.doesNotMatch(output, /signature|copilot-secret/);
});

test("/usage makes no GitHub request or report when Pi Copilot is unconfigured", async (t) => {
	const { requests, output } = await runUsage(t, {
		copilotStatus: { configured: false },
		async configure(dir) { await writeFile(join(dir, "copilot-usage.json"), '{"ghUser":"unused"}'); },
	});
	assert.deepEqual(requests.map(({ url }) => url), ["https://chatgpt.com/backend-api/wham/usage"]);
	assert.doesNotMatch(output, /copilot/i);
	assert.match(output, /workspace-a/);
});

test("/usage uses Pi's GitHub OAuth credential rather than its temporary model token", async (t) => {
	const { requests, output } = await runUsage(t, {
		copilotStatus: { configured: true, source: "stored" },
		copilotAuth: { source: "OAuth", auth: { apiKey: "temporary-model-secret" } },
		async configure(dir) {
			await writeFile(join(dir, "auth.json"), JSON.stringify({ "github-copilot": {
				type: "oauth", refresh: "pi-oauth-secret", access: "temporary-model-secret", expires: 1,
			} }));
		},
	});
	const request = requests.find(({ url }) => url === "https://api.github.com/copilot_internal/user");
	assert.equal(new Headers(request?.options.headers).get("authorization"), "token pi-oauth-secret");
	assert.equal(request?.options.redirect, "error");
	assert.match(output, /GitHub Copilot \(Business\): ivan-pan-tfs/);
	assert.doesNotMatch(output, /pi-oauth-secret|temporary-model-secret/);
});

test("/usage reports a spend-only Business account even if Copilot fails", async (t) => {
	const { output } = await runUsage(t, { codex: () => Response.json(spendOnly), copilot: () => new Response("", { status: 403 }) });
	assert.match(output, /OpenAI Codex \(Business\): person@example\.test \(workspace-a\)/);
	assert.match(output, /1,800\.0 \/ 3,600 credits.*50% used/);
	assert.doesNotMatch(output, /resets/);
	assert.match(output, /Copilot usage unavailable:.*403/);
	assert.doesNotMatch(output, /Primary|Secondary/);
});

test("/usage skips Codex when Pi has no OAuth login", async (t) => {
	const { requests, output } = await runUsage(t, { auth: { source: "OPENAI_API_KEY", auth: { apiKey: "not-oauth" } } });
	assert.equal(requests.length, 1);
	assert.match(output, /Codex.*\/login openai-codex/);
	assert.match(output, /1,006\.0 \/ 3,000 credits/);
});

test("/usage hides raw credential resolver failures", async (t) => {
	const { output } = await runUsage(t, { auth: new Error("resolver-secret") });
	assert.match(output, /Codex.*unavailable/);
	assert.match(output, /1,006\.0 \/ 3,000 credits/);
	assert.doesNotMatch(output, /resolver-secret/);
});

test("/usage reports malformed Codex payloads without inventing a quota or echoing the body", async (t) => {
	const { output } = await runUsage(t, { codex: () => Response.json({ rate_limit: { primary_window: {} }, raw: "private-body" }) });
	assert.match(output, /Codex.*unsupported/);
	assert.doesNotMatch(output, /private-body|0% left/);
	assert.match(output, /1,006\.0 \/ 3,000 credits/);
});

test("/usage reads usage.json from Pi's tilde-expanded agent directory", { skip: process.platform === "win32" }, async (t) => {
	const { output } = await runUsage(t, { async configure(dir) {
		process.env.HOME = dir;
		process.env.PI_CODING_AGENT_DIR = "~/";
		await writeFile(join(dir, "usage.json"), '{"codexProfiles":[{"label":"Other profile","agentDir":"invalid-relative-path"}]}');
	} });
	assert.match(output, /Other profile.*Set an absolute agentDir/);
	assert.match(output, /OpenAI Codex \(Personal\).*workspace-a/);
});

test("/usage waits for Pi to finish resolving a profile login that takes over ten seconds", { skip: process.platform === "win32" }, async (t) => {
	const { output } = await runUsage(t, { async configure(dir) {
		await writeFile(join(dir, "usage.json"), JSON.stringify({ codexProfiles: [{ label: "Slow profile", agentDir: join(dir, "slow") }] }));
		await writeFile(join(dir, "pi"), `#!/bin/sh\nsleep 10.25\necho '${jwt("workspace-slow")}'\n`, { mode: 0o700 });
		process.env.PATH = `${dir}${delimiter}${process.env.PATH}`;
	} });
	assert.match(output, /workspace-slow.*Slow profile/);
});

test("/usage distinguishes failed profiles with identical labels", async (t) => {
	const { output } = await runUsage(t, { async configure(dir) {
		await writeFile(join(dir, "usage.json"), JSON.stringify({ codexProfiles: [
			{ label: "Work", agentDir: "first-profile" },
			{ label: "Work", agentDir: "second-profile" },
		] }));
	} });
	assert.match(output, /Codex \(Work #1\) usage unavailable/);
	assert.match(output, /Codex \(Work #2\) usage unavailable/);
});

test("/usage redacts the bearer even if Codex echoes it as an otherwise valid plan", async (t) => {
	const token = `e30.${Buffer.from('{"https://api.openai.com/auth":{"chatgpt_account_id":"x"}}').toString("base64url")}.sig`;
	const { output } = await runUsage(t, {
		auth: { source: "OAuth", auth: { apiKey: token } },
		codex: () => Response.json({ ...windows, plan_type: token }),
	});
	assert.ok(!output.includes(token), "bearer must not appear in the report");
	assert.match(output, /5h.*12\.5% used/);
	assert.match(output, /1,006\.0 \/ 3,000 credits/);
});

test("/usage reports distinct Pi profiles and isolates a failed login and a denied quota request", { skip: process.platform === "win32" }, async (t) => {
	const { output } = await runUsage(t, {
		async configure(dir) {
			const profiles = ["secondary", "denied", "signed-out"].map((label) => ({ label, agentDir: join(dir, label) }));
			await writeFile(join(dir, "usage.json"), JSON.stringify({ codexProfiles: profiles }));
			await writeFile(join(dir, "pi"), `#!/bin/sh\n[ "$*" = 'auth print-bearer-token --provider openai-codex' ] || exit 2\ncase "$PI_CODING_AGENT_DIR" in\n*/secondary) echo '${jwt("workspace-b")}' ;;\n*/denied) echo '${jwt("workspace-c")}' ;;\n*) echo 'child-secret' >&2; exit 1 ;;\nesac\n`, { mode: 0o700 });
			process.env.PATH = `${dir}${delimiter}${process.env.PATH}`;
		},
		codex(options) {
			return new Headers(options.headers).get("chatgpt-account-id") === "workspace-c"
				? new Response("private-body", { status: 401 }) : Response.json(spendOnly);
		},
	});
	assert.match(output, /OpenAI Codex \(Business\): person@example\.test \(workspace-a\)/);
	assert.match(output, /person@example\.test \(workspace-b\).*secondary/);
	assert.match(output, /denied.*401/);
	assert.match(output, /signed-out.*unavailable/);
	assert.match(output, /1,006\.0 \/ 3,000 credits/);
	assert.doesNotMatch(output, /child-secret|private-body|signature/);
});

test("/usage shows local timestamps through five days, and only a countdown beyond that", async (t) => {
	t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-29T20:00:00Z") });
	const { output } = await runUsage(t, {
		configure() { process.env.TZ = "America/Los_Angeles"; },
		copilot: () => Response.json(sample({}, { quota_reset_date: "2027-01-01", account_id: 42 })),
		codex: () => Response.json({ ...windows, rate_limit: {
			primary_window: { limit_window_seconds: 18000, used_percent: 12.5, reset_at: 1799006400 },
			secondary_window: { limit_window_seconds: 604800, used_percent: 100, reset_after_seconds: 432001 },
		} }),
	});
	assert.match(output, /ivan-pan-tfs \(42\)\n[^\n]*resets in 3d\n/);
	assert.match(output, /5h · 12\.5% used · resets in 5d 0h \(Jan 3, 12:00 PM PST\)/);
	assert.match(output, /7d · 100% used · resets in 5d 0h$/);
});

test("/usage reports Copilot credits when the reset date is unavailable", async (t) => {
	const { output } = await runUsage(t, { copilot: () => Response.json(sample({}, { quota_reset_date: undefined })) });
	assert.match(output, /1,006\.0 \/ 3,000 credits · 33\.5% used\n\n/);
	assert.doesNotMatch(output, /Copilot usage unavailable/);
});

test("/usage rounds fractional credits used without rounding the credit limits", async (t) => {
	const { output } = await runUsage(t, {
		copilot: () => Response.json(sample({ credits_used: 1006.24, entitlement: 3000.125 })),
		codex: () => Response.json({
			...spendOnly,
			spend_control: { individual_limit: { unit: "credits", used: "1800.26", limit: "3600.125" } },
		}),
	});
	assert.match(output, /1,006\.2 \/ 3,000\.125 credits/);
	assert.match(output, /1,800\.3 \/ 3,600\.125 credits/);
});

test("/usage reports Copilot credits without a personal limit", async (t) => {
	const { output } = await runUsage(t, { copilot: () => Response.json(sample({ entitlement: 0 })) });
	assert.match(output, /1,006\.0 credits used \(no personal limit\)/);
});

test("/usage reports unlimited Copilot credits even if no credit amounts are present", async (t) => {
	const { output } = await runUsage(t, { copilot: () => Response.json(sample({ unlimited: true, credits_used: undefined })) });
	assert.match(output, /GitHub Copilot[^\n]*\nunlimited credits/);
});

test("/usage reports Copilot overage without requiring percent remaining", async (t) => {
	const { output } = await runUsage(t, { copilot: () => Response.json(sample({ credits_used: 3025, overage_count: 25, percent_remaining: undefined })) });
	assert.match(output, /3,025\.0 \/ 3,000 credits · 100\.8% used · 25 credits over the limit/);
});

test("unsupported responses give no numbers", () => {
	for (const raw of [
		null,
		{},
		sample({}, { token_based_billing: false }),
		sample({}, { login: undefined }),
		sample({ credits_used: undefined }),
		sample({ entitlement: null }),
	]) {
		assert.throws(() => normalize(raw), /unsupported/);
	}
});

test("/usage honors Pi's resolved Copilot token without falling back to environment tokens", async (t) => {
	const { requests } = await runUsage(t);
	const request = requests.find(({ url }) => url === "https://api.github.com/copilot_internal/user");
	assert.equal(new Headers(request?.options.headers).get("authorization"), "token pi-github-secret");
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

test("/usage keeps Copilot errors local when configured auth cannot resolve", async (t) => {
	const { requests, output } = await runUsage(t, { copilotAuth: undefined, copilotStatus: { configured: false, source: "stored" },
		async configure(dir) { await writeFile(join(dir, "auth.json"), '{"github-copilot":{"type":"oauth","refresh":""}}'); },
	});
	assert.deepEqual(requests.map(({ url }) => url), ["https://chatgpt.com/backend-api/wham/usage"]);
	assert.match(output, /Copilot usage unavailable/);
	assert.match(output, /workspace-a/);
});
