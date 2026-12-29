/** `/copilot`: GitHub Copilot AI credit usage for the gh account named in copilot-usage.json. */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

// Undocumented endpoint; it can change without notice.
const ENDPOINT = "https://api.github.com/copilot_internal/user";
const TOKEN_VARS = ["COPILOT_GITHUB_TOKEN", "GH_TOKEN", "GITHUB_TOKEN"];
const SHAPE = "GitHub's response changed or is unsupported (expected AI credit billing); no numbers shown.";
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

type Exec = (args: string[], env: NodeJS.ProcessEnv) => Promise<{ code: number; stdout: string }>;

export interface Usage {
	plan: string;
	login: string;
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

export function normalize(raw: any): Usage {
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
		resetDate: text(raw.quota_reset_date),
		unlimited: snap.unlimited === true,
		used: 0,
		entitlement: 0,
		percentLeft: 0,
		overage: 0,
	};
	if (!/^\d{4}-(0[1-9]|1[0-2])-\d{2}$/.test(usage.resetDate)) throw new Error(SHAPE);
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

export async function fetchUsage(token: string, fetchImpl: typeof fetch = fetch): Promise<Usage> {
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
	return normalize(raw);
}

export default function copilotUsage(pi: ExtensionAPI): void {
	pi.registerCommand("copilot", {
		description: "Show GitHub Copilot AI credit usage",
		handler: async (_args, ctx) => {
			try {
				const agentDir = process.env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent");
				const token = await getToken(await readAccount(agentDir), runGh);
				ctx.ui.notify(formatUsage(await fetchUsage(token)), "info");
			} catch (error) {
				ctx.ui.notify(`Copilot usage unavailable: ${(error as Error).message}`, "error");
			}
		},
	});
}
