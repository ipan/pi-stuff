/** `/usage` reports Copilot credits and quota for configured Pi Codex logins. */
import { getAgentDir, readStoredCredential, type ExtensionAPI, type ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { fetchCodexUsage } from "./lib/codex-usage.ts";
import { creditAmount, planLabel, resetsOn, usedCreditAmount } from "./lib/usage-display.ts";

// Undocumented endpoint; it can change without notice.
const ENDPOINT = "https://api.github.com/copilot_internal/user";
const COPILOT_PROVIDER = "github-copilot";
const SHAPE = "GitHub's response changed or is unsupported (expected AI credit billing); no numbers shown.";

export interface Usage {
	plan: string;
	login: string;
	accountId?: string;
	resetDate: string;
	unlimited: boolean;
	used: number;
	entitlement: number;
	overage: number;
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
		resetDate: typeof raw.quota_reset_date === "string" ? raw.quota_reset_date : "",
		unlimited: snap.unlimited === true,
		used: 0,
		entitlement: 0,
		overage: 0,
	};
	const id = raw.account_id;
	if ((typeof id === "string" || typeof id === "number") && /^[A-Za-z0-9_-]{1,128}$/.test(String(id))) usage.accountId = String(id);
	if (usage.unlimited) return usage;
	usage.used = number(snap.credits_used);
	usage.entitlement = number(snap.entitlement);
	usage.overage = number(snap.overage_count);
	return usage;
}

function formatCopilotUsage(data: Usage): string {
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
			redirect: "error",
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

async function copilotToken(ctx: ExtensionCommandContext, fromStore: boolean): Promise<string> {
	const unavailable = "Could not resolve the Pi Copilot credential. Check /login github-copilot.";
	const stored = fromStore ? readStoredCredential(COPILOT_PROVIDER) : undefined;
	if (stored?.type === "oauth") {
		// Pi exchanges this GitHub OAuth token for a short-lived model token.
		// The quota endpoint takes the original GitHub token, not the model token.
		if (stored.enterpriseUrl && stored.enterpriseUrl !== "github.com") {
			throw new Error("Copilot quota is only supported for github.com logins.");
		}
		if (typeof stored.refresh === "string" && stored.refresh.trim()) return stored.refresh.trim();
		throw new Error(unavailable);
	}
	let resolved;
	try {
		resolved = await ctx.modelRegistry.getProviderAuth(COPILOT_PROVIDER);
	} catch {
		throw new Error(unavailable);
	}
	const token = resolved?.auth.apiKey?.trim();
	if (resolved?.source === "OAuth" || !token) throw new Error(unavailable);
	return token;
}

async function copilotReport(ctx: ExtensionCommandContext) {
	const status = ctx.modelRegistry.getProviderAuthStatus(COPILOT_PROVIDER);
	if (!status.configured && status.source !== "stored") return undefined;
	return report("Copilot", async () => {
		const token = await copilotToken(ctx, status.source === "stored");
		return formatCopilotUsage(await fetchUsage(token)).replaceAll(token, "[redacted]");
	});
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

export default function usage(pi: ExtensionAPI): void {
	pi.registerCommand("usage", {
		description: "Show GitHub Copilot and OpenAI Codex account usage",
		handler: async (_args, ctx) => {
			const dir = getAgentDir();
			const codex = (name: string | undefined, getToken: () => Promise<string>) => {
				return report(`Codex (${name ?? "Current Pi profile"})`, async () => fetchCodexUsage(await getToken(), name));
			};
			const [copilot, current, extra] = await Promise.all([
				copilotReport(ctx),
				codex(undefined, () => currentCodexToken(ctx)),
				codexProfiles(dir).then(
					(profiles) => Promise.all(profiles.map(({ label, agentDir }, index) =>
						codex(`${label} #${index + 1}`, () => profileCodexToken(agentDir)))),
					(error) => [{ text: `Codex profile configuration unavailable: ${(error as Error).message}`, available: false }],
				),
			]);
			const results = [...(copilot ? [copilot] : []), current, ...extra];
			ctx.ui.notify(results.map(({ text }) => text).join("\n\n"), results.some(({ available }) => available) ? "info" : "error");
		},
	});
}
