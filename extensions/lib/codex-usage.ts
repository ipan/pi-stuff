import { creditAmount, planLabel, resetsAt, usedCreditAmount } from "./usage-display.ts";

const ENDPOINT = "https://chatgpt.com/backend-api/wham/usage";
const UNSUPPORTED = "Codex returned an unsupported usage response.";
const ACCOUNT_ID = /^[A-Za-z0-9_-]{1,128}$/;

type JsonObject = Record<string, unknown>;

function record(value: unknown): JsonObject | undefined {
	return value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : undefined;
}

function label(value: unknown): string | undefined {
	if (typeof value !== "string") return;
	const clean = value.trim();
	return clean && clean.length <= 180 && !/[\p{Cc}\p{Cf}]/u.test(clean) ? clean : undefined;
}

function number(value: unknown): number | undefined {
	const n = typeof value === "string" && /^\d+(\.\d+)?$/.test(value.trim()) ? Number(value) : value;
	return typeof n === "number" && Number.isFinite(n) && n >= 0 ? n : undefined;
}

function percent(value: unknown): string | undefined {
	const n = number(value);
	if (n === undefined || n > 100) return;
	return `${Math.round(n * 10) / 10}%`;
}

function accountIdentity(accessToken: string): { accountId: string; email?: string } | undefined {
	const parts = accessToken.split(".");
	if (parts.length !== 3 || !parts.every((part) => /^[A-Za-z0-9_-]+$/.test(part))) return;
	try {
		// Read metadata only. OpenAI verifies the bearer token on the request.
		const claims = record(JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")));
		const id = record(claims?.["https://api.openai.com/auth"])?.chatgpt_account_id;
		// Stock Pi's Codex OAuth login requires this claim. Without it we cannot
		// scope the request to the same workspace as Pi.
		if (typeof id !== "string" || !ACCOUNT_ID.test(id)) return;
		return { accountId: id, email: label(record(claims?.["https://api.openai.com/profile"])?.email) };
	} catch {
		return;
	}
}

function reset(window: JsonObject): string | undefined {
	const at = number(window.reset_at);
	const after = number(window.reset_after_seconds);
	const millis = at ? at * 1000 : after === undefined ? NaN : Date.now() + after * 1000;
	return resetsAt(millis);
}

function duration(seconds: number | undefined): string | undefined {
	if (!seconds) return;
	if (seconds % 86400 === 0) return `${seconds / 86400}d`;
	if (seconds % 3600 === 0) return `${seconds / 3600}h`;
	if (seconds % 60 === 0) return `${seconds / 60}m`;
	return `${seconds}s`;
}

function windows(rate: unknown, name?: string): string[] {
	const limit = record(rate);
	const lines: string[] = [];
	for (const [key, fallback] of [["primary_window", "Primary"], ["secondary_window", "Secondary"]]) {
		const window = record(limit?.[key]);
		if (!window) continue;
		const used = percent(window.used_percent);
		const resets = reset(window);
		if (used === undefined && !resets) continue;
		const title = [name, duration(number(window.limit_window_seconds)) ?? fallback].filter(Boolean).join(" · ");
		lines.push([title, used !== undefined ? `${used} used` : undefined, resets].filter(Boolean).join(" · "));
	}
	return lines;
}

function spendCap(value: unknown): string | undefined {
	const control = record(value);
	const cap = record(control?.individual_limit);
	const reached = control?.reached === true ? "cap reached" : undefined;
	if (!cap) return reached ? `Spend cap · ${reached}` : undefined;
	const used = number(cap.used);
	const limit = number(cap.limit);
	const remaining = number(cap.remaining);
	const pct = percent(used !== undefined && limit ? Math.min(100, 100 * used / limit) : cap.used_percent);
	const unit = label(cap.unit) ?? "credits";
	const amounts = used !== undefined && limit !== undefined ? `${usedCreditAmount.format(used)} / ${creditAmount.format(limit)} ${unit}`
		: used !== undefined ? `${usedCreditAmount.format(used)} ${unit} used`
		: remaining !== undefined ? `${creditAmount.format(remaining)} ${unit} left`
		: limit !== undefined ? `limit ${creditAmount.format(limit)} ${unit}` : undefined;
	const details = [amounts, pct !== undefined ? `${pct} used` : undefined, reached, reset(cap)].filter(Boolean);
	return details.length ? ["Spend cap", ...details].join(" · ") : undefined;
}

export async function fetchCodexUsage(accessToken: string, profile?: string, fetchImpl: typeof fetch = fetch): Promise<string> {
	const identity = accountIdentity(accessToken);
	if (!identity) throw new Error("Pi did not return a usable Codex login. Run /login openai-codex.");
	let response: Response;
	try {
		response = await fetchImpl(ENDPOINT, {
			headers: {
				Authorization: `Bearer ${accessToken}`,
				"ChatGPT-Account-Id": identity.accountId,
				Accept: "application/json",
			},
			redirect: "error",
			signal: AbortSignal.timeout(10_000),
		});
	} catch {
		throw new Error("Could not reach Codex (network error, redirect or timeout).");
	}
	if (!response.ok) throw new Error(`Codex returned HTTP ${response.status}.`);
	const raw = record(await response.json().catch(() => undefined));
	if (!raw) throw new Error(UNSUPPORTED);
	const plan = label(raw.plan_type);
	const meters = windows(raw.rate_limit);
	if (Array.isArray(raw.additional_rate_limits)) {
		for (const value of raw.additional_rate_limits) {
			const item = record(value);
			meters.push(...windows(item?.rate_limit, label(item?.limit_name) ?? label(item?.metered_feature) ?? "Additional limit"));
		}
	}
	const spend = spendCap(raw.spend_control);
	if (spend) meters.push(spend);
	const credits = record(raw.credits);
	const creditStatus = credits?.unlimited === true ? "unlimited credits"
		: credits?.has_credits === true ? "credits available" : undefined;
	if (!plan && !meters.length && !creditStatus) throw new Error(UNSUPPORTED);
	const account = identity.email ? `${identity.email} (${identity.accountId})` : identity.accountId;
	const heading = `OpenAI Codex${plan ? ` (${planLabel(plan)})` : ""}: ${account}${profile ? ` · ${profile}` : ""}`;
	return [heading, ...(meters.length ? meters : [creditStatus ?? "No usage windows or spend cap reported."])]
		.join("\n")
		.replaceAll(accessToken, "[redacted]");
}
