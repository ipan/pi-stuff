/** `/copilot` checks Copilot credits; `/usage` also checks configured Pi Codex logins. */
import { getAgentDir, type ExtensionAPI, type ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { fetchCodexUsage } from "./lib/codex-usage.ts";
import { creditAmount, planLabel, resetsOn, usedCreditAmount } from "./lib/usage-display.ts";

// Undocumented endpoint; it can change without notice.
const ENDPOINT = "https://api.github.com/copilot_internal/user";
const TOKEN_VARS = ["COPILOT_GITHUB_TOKEN", "GH_TOKEN", "GITHUB_TOKEN"];
const SHAPE = "GitHub's response changed or is unsupported (expected AI credit billing); no numbers shown.";
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

type Exec = (args: string[], env: NodeJS.ProcessEnv) => Promise<{ code: number; stdout: string }>;

export interface Usage {
	plan: string;
	login: string;
	accountId?: string;
	resetDate: string;
	unlimited: boolean;
	used: number;
	entitlement: number;
	percentLeft: number;
	overage: number;
}

const runGh: Exec = (args, env) =>
	new Promise((resolve) => {
		execFile("gh", args, { env, timeout: 5000 }, (error, stdout) => resolve({ code: error ? 1 : 0, stdout }));
	});

export async function readAccount(agentDir: string): Promise<string | undefined> {
	const path = join(agentDir, "copilot-usage.json");
	let content: string;
	try {
		content = await readFile(path, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
		throw new Error(`Cannot read ${path}.`);
	}
	let config: any;
	try {
		config = JSON.parse(content);
	} catch {
		throw new Error(`Invalid JSON in ${path}.`);
	}
	// A misspelled key must not silently fall back to another account.
	if (!config?.ghUser) throw new Error(`No "ghUser" in ${path}.`);
	return String(config.ghUser);
}

export async function getToken(account: string | undefined, exec: Exec): Promise<string> {
	const env = { ...process.env };
	if (account) {
		// Env tokens would override --user and report someone else's usage.
		for (const name of TOKEN_VARS) delete env[name];
	} else {
		for (const name of TOKEN_VARS) if (env[name]) return env[name]!.trim();
	}
	const result = await exec(["auth", "token", "--hostname", "github.com", ...(account ? ["--user", account] : [])], env);
	const token = result.code === 0 ? result.stdout.trim() : "";
	if (token) return token;
	throw new Error(
		account
			? `gh returned no token for account ${account}: gh missing, not logged in, keyring locked or unreachable, or timed out. Check \`gh auth status\`.`
			: "No GitHub token found. Set GH_TOKEN or run `gh auth login`.",
	);
}

export function normalize(raw: any, combined = false): Usage {
	const text = (value: unknown): string => {
		if (typeof value !== "string" || !value) throw new Error(SHAPE);
		return value;
	};
	const number = (value: unknown): number => {
		if (typeof value !== "number") throw new Error(SHAPE);
		return value;
	};
	const snap = raw?.quota_snapshots?.premium_interactions;
	if (raw?.token_based_billing !== true || !snap) throw new Error(SHAPE);
	const usage: Usage = {
		plan: text(raw.copilot_plan),
		login: text(raw.login),
		resetDate: combined ? (typeof raw.quota_reset_date === "string" ? raw.quota_reset_date : "") : text(raw.quota_reset_date),
		unlimited: snap.unlimited === true,
		used: 0,
		entitlement: 0,
		percentLeft: 0,
		overage: 0,
	};
	if (!combined && !/^\d{4}-(0[1-9]|1[0-2])-\d{2}$/.test(usage.resetDate)) throw new Error(SHAPE);
	const id = raw.account_id;
	if ((typeof id === "string" || typeof id === "number") && /^[A-Za-z0-9_-]{1,128}$/.test(String(id))) usage.accountId = String(id);
	if (usage.unlimited) return usage;
	usage.used = number(snap.credits_used);
	usage.entitlement = number(snap.entitlement);
	usage.overage = number(snap.overage_count);
	if (usage.entitlement) usage.percentLeft = Math.round(number(snap.percent_remaining));
	return usage;
}

export function formatUsage(data: Usage): string {
	const lines = [`Copilot ${data.plan} (${data.login})`];
	if (data.unlimited) lines.push("unlimited AI credits");
	else if (!data.entitlement) lines.push(`${data.used} AI credits used (no personal limit)`);
	else lines.push(`${data.used} / ${data.entitlement} AI credits used, ${data.percentLeft}% left`);
	if (data.overage) lines.push(`${data.overage} credits over the limit`);
	const [, month, day] = data.resetDate.split("-").map(Number);
	lines.push(`resets ${MONTHS[month - 1]} ${day}`);
	return lines.join("\n");
}

function formatCombinedCopilot(data: Usage): string {
	const title = `GitHub Copilot (${planLabel(data.plan)}): ${data.login}${data.accountId ? ` (${data.accountId})` : ""}`;
	const used = usedCreditAmount.format(data.used);
	const pct = Math.round(1000 * data.used / data.entitlement) / 10;
	const amounts = data.unlimited ? "unlimited credits" : data.entitlement
		? `${used} / ${creditAmount.format(data.entitlement)} credits · ${pct}% used`
		: `${used} credits used (no personal limit)`;
	const overage = data.overage ? `${creditAmount.format(data.overage)} credits over the limit` : undefined;
	const details = [amounts, overage, resetsOn(data.resetDate)].filter(Boolean).join(" · ");
	return `${title}\n${details}`;
}

export async function fetchUsage(token: string, fetchImpl: typeof fetch = fetch, combined = false): Promise<Usage> {
	let response: Response;
	let body: string;
	try {
		response = await fetchImpl(ENDPOINT, {
			headers: {
				Authorization: `token ${token}`,
				Accept: "application/json",
				"User-Agent": "GitHubCopilotChat/0.26.7",
				"Editor-Version": "vscode/1.99.0",
				"Editor-Plugin-Version": "copilot-chat/0.26.7",
			},
			signal: AbortSignal.timeout(10_000),
		});
		body = await response.text();
	} catch {
		throw new Error("Could not reach GitHub (network error or timeout).");
	}
	if ([401, 403, 404].includes(response.status)) {
		throw new Error(`GitHub: no Copilot access or token rejected (HTTP ${response.status}).`);
	}
	if (!response.ok) throw new Error(`GitHub returned HTTP ${response.status}.`);
	let raw: unknown;
	try {
		raw = JSON.parse(body);
	} catch {
		throw new Error(SHAPE);
	}
	return normalize(raw, combined);
}

function agentDirectory(): string {
	return process.env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent");
}

async function copilotReport(agentDir: string, combined = false): Promise<string> {
	const token = await getToken(await readAccount(agentDir), runGh);
	const usage = await fetchUsage(token, fetch, combined);
	return combined ? formatCombinedCopilot(usage).replaceAll(token, "[redacted]") : formatUsage(usage);
}

interface CodexProfile {
	label: string;
	agentDir?: string;
}

async function codexProfiles(agentDir: string): Promise<CodexProfile[]> {
	let contents: string;
	try {
		contents = await readFile(join(agentDir, "usage.json"), "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
		throw new Error("Unable to read usage.json.");
	}
	let config: unknown;
	try {
		config = JSON.parse(contents);
	} catch {
		throw new Error("Invalid JSON in usage.json.");
	}
	const profiles = (config as { codexProfiles?: unknown } | null)?.codexProfiles;
	if (profiles === undefined) return [];
	if (!Array.isArray(profiles)) throw new Error("Expected a codexProfiles array in usage.json.");
	return profiles.map((entry, index) => {
		const name = typeof entry?.label === "string" ? entry.label.trim() : "";
		const dir = typeof entry?.agentDir === "string" ? entry.agentDir.trim() : "";
		return {
			label: name && name.length <= 100 && !/[\p{Cc}\p{Cf}]/u.test(name) ? name : `Profile ${index + 1}`,
			agentDir: isAbsolute(dir) && !dir.includes("\0") ? dir : undefined,
		};
	});
}

async function currentCodexToken(ctx: ExtensionCommandContext): Promise<string> {
	let resolved;
	try {
		resolved = await ctx.modelRegistry.getProviderAuth("openai-codex");
	} catch {
		throw new Error("Could not resolve the Pi Codex login. Check /login openai-codex.");
	}
	if (resolved?.source !== "OAuth" || !resolved.auth.apiKey) {
		throw new Error("No Codex OAuth login in this Pi profile. Use /login openai-codex.");
	}
	return resolved.auth.apiKey;
}

function profileCodexToken(agentDir: string | undefined): Promise<string> {
	if (!agentDir) return Promise.reject(new Error("Set an absolute agentDir in usage.json."));
	return new Promise((resolve, reject) => {
		execFile("pi", ["auth", "print-bearer-token", "--provider", "openai-codex"], {
			cwd: homedir(),
			env: { ...process.env, PI_CODING_AGENT_DIR: agentDir },
			// Pi bounds its own refresh; don't interrupt it while rotated tokens are being saved.
			maxBuffer: 64 * 1024,
		}, (error, stdout) => {
			const token = !error && stdout.trim();
			if (token) resolve(token);
			else reject(new Error("Could not resolve this Pi profile's Codex OAuth login. Check the path and sign in with Pi."));
		});
	});
}

async function report(label: string, getReport: () => Promise<string>): Promise<{ text: string; available: boolean }> {
	try {
		return { text: await getReport(), available: true };
	} catch (error) {
		return { text: `${label} usage unavailable: ${(error as Error).message}`, available: false };
	}
}

export default function copilotUsage(pi: ExtensionAPI): void {
	pi.registerCommand("copilot", {
		description: "Show GitHub Copilot AI credit usage",
		handler: async (_args, ctx) => {
			try {
				ctx.ui.notify(await copilotReport(agentDirectory()), "info");
			} catch (error) {
				ctx.ui.notify(`Copilot usage unavailable: ${(error as Error).message}`, "error");
			}
		},
	});
	pi.registerCommand("usage", {
		description: "Show GitHub Copilot and OpenAI Codex account usage",
		handler: async (_args, ctx) => {
			const dir = getAgentDir();
			const codex = (name: string | undefined, getToken: () => Promise<string>) => {
				return report(`Codex (${name ?? "Current Pi profile"})`, async () => fetchCodexUsage(await getToken(), name));
			};
			const [copilot, current, extra] = await Promise.all([
				report("Copilot", () => copilotReport(dir, true)),
				codex(undefined, () => currentCodexToken(ctx)),
				codexProfiles(dir).then(
					(profiles) => Promise.all(profiles.map(({ label, agentDir }, index) =>
						codex(`${label} #${index + 1}`, () => profileCodexToken(agentDir)))),
					(error) => [{ text: `Codex profile configuration unavailable: ${(error as Error).message}`, available: false }],
				),
			]);
			const results = [copilot, current, ...extra];
			ctx.ui.notify(results.map(({ text }) => text).join("\n\n"), results.some(({ available }) => available) ? "info" : "error");
		},
	});
}
