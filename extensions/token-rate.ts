/**
 * Custom footer - replaces the built-in footer with:
 *
 *   Line 1: pwd (branch) [• session name]
 *   Line 2: ↑total ↓total Δ↑turn Δ↓turn CH% $cost ctx%    ▸ rate tok/s · model
 *
 * Differences from the built-in footer:
 * - No cumulative R/W (cache read/write) totals.
 * - Per-turn deltas: the latest assistant request's prompt (input + cache)
 *   and output tokens, shown as Δ↑/Δ↓.
 * - Live tokens/sec while streaming, computed as a sliding-window moving
 *   average (5 s) so the number stays readable, rendered in front of the
 *   provider/model name.
 * - After each turn (agent run) ends, its final tokens/sec (total output
 *   tokens / total streaming time) stays on screen until the next turn.
 */

import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";

function formatTokens(count: number): string {
	if (count < 1000) return count.toString();
	if (count < 10000) return `${(count / 1000).toFixed(1)}k`;
	if (count < 1000000) return `${Math.round(count / 1000)}k`;
	if (count < 10000000) return `${(count / 1000000).toFixed(1)}M`;
	return `${Math.round(count / 1000000)}M`;
}

function formatRate(tokensPerSec: number): string {
	const tps = tokensPerSec < 0 ? 0 : tokensPerSec;
	if (tps < 100) return `${tps.toFixed(1)} tok/s`;
	if (tps < 1000) return `${Math.round(tps)} tok/s`;
	return `${(tps / 1000).toFixed(1)}k tok/s`;
}

/**
 * Color for the CH% readout. Two levels, cold-start-aware:
 * - Cold start (writes but no reads yet, e.g. the first turn of a session or
 *   right after the prefix changed): stay muted — 0% is expected, not a problem.
 * - >= 80% hit: success (cache is working well).
 * - < 50% hit with actual cache reads: warning (a real miss, not turn one).
 * - In between: muted, the quiet default.
 */
function cacheHitColor(cacheRead: number, hitPercent: number): string {
	if (cacheRead === 0) return "muted";
	if (hitPercent >= 80) return "success";
	if (hitPercent < 50) return "warning";
	return "muted";
}

interface TurnUsage {
	prompt: number; // input + cacheRead + cacheWrite for the request
	output: number;
	cacheRead: number;
	cacheWrite: number;
	cost: number;
}

export default function (pi: ExtensionAPI) {
	// Live streaming rate: sliding-window moving average. 5 s is a good
	// duration: deltas arrive every ~50-200 ms, so the window holds ~25-100
	// samples (jitter stays within a few percent) while still reacting to
	// real speed changes within a few seconds, and the digits move slowly
	// enough to be readable.
	const WINDOW_MS = 5000;
	const MIN_WINDOW_S = 0.5; // don't show a rate until this much data exists
	const GAP_MS = 1000; // a pause longer than this restarts the window so stalls don't drag the average down

	// Live rate state (per assistant message).
	let samples: { t: number; tokens: number }[] = [];
	let currentOutputTokens = 0;
	let liveRate: number | undefined;

	// Per-turn (agent run) totals; turnRate stays displayed after the turn.
	let turnOutputTokens = 0;
	let turnFirstTimestamp = 0;
	let turnLastTimestamp = 0;
	let turnRate: number | undefined;
	let tuiRef: { requestRender(): void } | undefined;

	const resetLiveRate = () => {
		samples = [];
		currentOutputTokens = 0;
		liveRate = undefined;
	};

	const updateTurnRate = (endTimestamp: number) => {
		if (turnLastTimestamp < endTimestamp) turnLastTimestamp = endTimestamp;
		if (turnOutputTokens > 0 && turnFirstTimestamp > 0 && turnLastTimestamp > turnFirstTimestamp) {
			turnRate = turnOutputTokens / ((turnLastTimestamp - turnFirstTimestamp) / 1000);
		}
	};

	pi.on("message_update", async (event) => {
		if (event.message.role !== "assistant") return;
		const now = Date.now();
		const usage = event.message.usage;

		if (usage && usage.output > currentOutputTokens) {
			currentOutputTokens = usage.output;
		} else {
			const ev = event.assistantMessageEvent;
			const delta =
				ev.type === "text_delta" || ev.type === "thinking_delta" ? ev.delta : "";
			currentOutputTokens += delta.length / 4;
		}

		// Record a cumulative sample and prune everything outside the window
		// (keeping one older sample so the window always spans its full width).
		const lastSample = samples[samples.length - 1];
		if (lastSample && now - lastSample.t > GAP_MS) samples = [];
		samples.push({ t: now, tokens: currentOutputTokens });
		const cutoff = now - WINDOW_MS;
		let keepIdx = 0;
		while (keepIdx < samples.length - 1 && samples[keepIdx + 1].t <= cutoff) keepIdx++;
		samples = samples.slice(keepIdx);

		const dt = (samples[samples.length - 1].t - samples[0].t) / 1000;
		const dTokens = samples[samples.length - 1].tokens - samples[0].tokens;
		if (dt >= MIN_WINDOW_S && dTokens > 0) {
			liveRate = dTokens / dt;
		}

		if (turnFirstTimestamp === 0) turnFirstTimestamp = now;
		turnLastTimestamp = now;
		tuiRef?.requestRender();
	});

	pi.on("message_start", async (event) => {
		if (event.message.role === "assistant") resetLiveRate();
	});

	pi.on("message_end", async (event) => {
		if (event.message.role !== "assistant") return;
		// Fold the final usage into the per-turn totals, refresh the interim
		// turn rate (shown during tool execution between messages), then
		// reset the live window.
		const u = (event.message as AssistantMessage).usage;
		if (u?.output) turnOutputTokens += u.output;
		updateTurnRate(Date.now());
		resetLiveRate();
		tuiRef?.requestRender();
	});

	pi.on("agent_start", async () => {
		turnOutputTokens = 0;
		turnFirstTimestamp = 0;
		turnLastTimestamp = 0;
		turnRate = undefined;
		resetLiveRate();
	});

	pi.on("agent_end", async () => {
		updateTurnRate(Date.now());
		resetLiveRate();
		tuiRef?.requestRender();
	});

	pi.on("session_start", async (_event, ctx) => {
		ctx.ui.setFooter((tui, theme, footerData) => {
			tuiRef = tui;
			const unsub = footerData.onBranchChange(() => tui.requestRender());
			return {
				dispose() {
					unsub();
					tuiRef = undefined;
				},
				invalidate() {},
				render(width: number): string[] {
					// Scan session entries: cumulative totals + latest assistant usage.
					let input = 0,
						output = 0,
						cost = 0;
					let latest: TurnUsage | undefined;
					for (const e of ctx.sessionManager.getEntries()) {
						if (e.type === "usage") {
							const u = e.usage;
							input += u.input;
							output += u.output;
							cost += u.cost.total;
						} else if (e.type === "message" && e.message.role === "assistant") {
							const u = (e.message as AssistantMessage).usage;
							input += u.input;
							output += u.output;
							cost += u.cost.total;
							latest = {
								prompt: u.input + u.cacheRead + u.cacheWrite,
								output: u.output,
								cacheRead: u.cacheRead,
								cacheWrite: u.cacheWrite,
								cost: u.cost.total,
							};
						} else if (
							e.type === "message" &&
							e.message.role === "toolResult" &&
							e.message.usage
						) {
							const u = e.message.usage;
							input += u.input;
							output += u.output;
							cost += u.cost.total;
						} else if ((e.type === "branch_summary" || e.type === "compaction") && e.usage) {
							const u = e.usage;
							input += u.input;
							output += u.output;
							cost += u.cost.total;
						}
					}

					// Line 1: pwd (branch) • session name
					let pwd = ctx.sessionManager.getCwd();
					const branch = footerData.getGitBranch();
					if (branch) pwd += ` (${branch})`;
					const sessionName = ctx.sessionManager.getSessionName();
					if (sessionName) pwd += ` • ${sessionName}`;

					// Line 2 left: totals, per-turn deltas, cache hit, cost, context.
					const parts: string[] = [];
					parts.push(`↑${formatTokens(input)}`);
					parts.push(`↓${formatTokens(output)}`);
					if (latest) {
						parts.push(theme.fg("muted", `Δ↑${formatTokens(latest.prompt)}`));
						parts.push(theme.fg("muted", `Δ↓${formatTokens(latest.output)}`));
						const promptTokens = latest.prompt;
						if (promptTokens > 0 && (latest.cacheRead > 0 || latest.cacheWrite > 0)) {
							const hit = (latest.cacheRead / promptTokens) * 100;
							parts.push(theme.fg(cacheHitColor(latest.cacheRead, hit), `CH${hit.toFixed(0)}%`));
						}
					}
					if (cost) parts.push(`$${cost.toFixed(3)}`);

					const contextUsage = ctx.getContextUsage();
					const contextWindow = contextUsage?.contextWindow ?? ctx.model?.contextWindow ?? 0;
					const percentValue = contextUsage?.percent ?? 0;
					const autoIndicator = " (auto)";
					const contextDisplay =
						contextUsage?.percent == null
							? `?/${formatTokens(contextWindow)}${autoIndicator}`
							: `${percentValue.toFixed(1)}%/${formatTokens(contextWindow)}${autoIndicator}`;
					const contextColor =
						percentValue > 90 ? "error" : percentValue > 70 ? "warning" : "dim";
					parts.push(theme.fg(contextColor, contextDisplay));

					let statsLeft = parts.join(" ");

					// Line 2 right: rate in front of the provider/model name.
					// Live rate while streaming; otherwise the last turn's final rate.
					const rate = liveRate ?? turnRate;
					let modelPart = "";
					if (footerData.getAvailableProviderCount() > 1 && ctx.model) {
						modelPart += `(${ctx.model.provider}) `;
					}
					modelPart += ctx.model?.id || "no-model";
					if (ctx.model?.reasoning) {
						const level = ctx.thinkingLevel || "off";
						modelPart += level === "off" ? " • thinking off" : ` • ${level}`;
					}
					let right = "";
					if (rate !== undefined) {
						right += `${theme.fg("accent", "▸ " + formatRate(rate))} `;
					}
					right += modelPart;

					// Fit and pad.
					let leftWidth = visibleWidth(statsLeft);
					if (leftWidth > width) {
						statsLeft = truncateToWidth(statsLeft, width, "...");
						leftWidth = visibleWidth(statsLeft);
					}
					const minPadding = 2;
					const rightWidth = visibleWidth(right);
					let line2: string;
					if (leftWidth + minPadding + rightWidth <= width) {
						const padding = " ".repeat(width - leftWidth - rightWidth);
						line2 = statsLeft + padding + right;
					} else {
						const avail = width - leftWidth - minPadding;
						if (avail > 0) {
							const truncRight = truncateToWidth(right, avail, "");
							const truncWidth = visibleWidth(truncRight);
							const padding = " ".repeat(Math.max(0, width - leftWidth - truncWidth));
							line2 = statsLeft + padding + truncRight;
						} else {
							line2 = statsLeft;
						}
					}

					const line1 = truncateToWidth(theme.fg("dim", pwd), width, theme.fg("dim", "..."));
					const dimLeft = theme.fg("dim", statsLeft);
					const remainder = line2.slice(statsLeft.length);
					return [line1, dimLeft + theme.fg("dim", remainder)];
				},
			};
		});
	});
}
