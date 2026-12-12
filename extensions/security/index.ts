/**
 * Security scanning for Pi, powered by the internal model server.
 *
 * Registers:
 * - `security_scan` tool: scan a repository for vulnerabilities with the
 *   internal model, return a severity-ranked summary plus report/findings paths.
 * - `security_status` tool: report which internal model is configured to scan.
 * - `/security-scan` command: ask the agent to scan.
 * - `/security-status` command: show the internal model used for scanning.
 *
 * The tool surface mirrors OpenAI Codex Security's `security_scan` for
 * compatibility, but scanning runs on the user's own internal model endpoint —
 * no OpenAI cloud dependency.
 */

import { StringEnum, Type } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
	formatCost,
	formatScanReport,
	SEVERITY_LEVELS,
	type Severity,
} from "./format.ts";
import { resolveInternalModel } from "./model.ts";
import { runScan, type ScanOutcome } from "./scan.ts";

function normalizeSeverityArg(value: unknown): Severity {
	const v = String(value ?? "low").toLowerCase();
	return (SEVERITY_LEVELS as readonly string[]).includes(v)
		? (v as Severity)
		: "low";
}

function scanOutcomeToText(outcome: ScanOutcome, minSeverity: Severity): string {
	return formatScanReport({
		findings: outcome.findings,
		minSeverity,
		reportPath: outcome.reportPath,
		findingsPath: outcome.findingsPath,
		sarifPath: null,
		scanDir: outcome.scanDir,
		costText: formatCost(outcome.cost),
	});
}

export default function (pi: ExtensionAPI) {
	pi.registerTool({
		name: "security_scan",
		label: "Security Scan (internal model)",
		description:
			"Scan a repository or directory for security vulnerabilities using the configured internal AI model server. " +
			"Returns a severity-ranked findings summary plus paths to report.md and findings.json. " +
			"Scanning runs on your own model endpoint (no OpenAI dependency). Use security_status to check the model.",
		promptSnippet: "Scan the repo for security vulnerabilities",
		promptGuidelines: [
			"Use security_scan when the user asks to audit, scan, or review code for security vulnerabilities.",
			"Use security_scan with a scoped path or excludePaths to review only part of a repository.",
			"After fixing findings, re-run security_scan on the same target to verify the fixes.",
		],
		parameters: Type.Object({
			path: Type.Optional(
				Type.String({
					description:
						"Repository or directory to scan. Defaults to the current working directory.",
				}),
			),
			minSeverity: Type.Optional(
				StringEnum(SEVERITY_LEVELS, {
					description:
						'Minimum severity to list individually: "critical", "high", "medium", "low" (default), or "informational".',
				}),
			),
			maxFiles: Type.Optional(
				Type.Number({
					description:
						"Abort if the repository has more than this many source files.",
				}),
			),
			excludePaths: Type.Optional(
				Type.Array(Type.String(), {
					description:
						"Directory names to skip (e.g. \"vendor\", \"legacy\"). Combined with built-in excludes.",
				}),
			),
			outputDir: Type.Optional(
				Type.String({
					description:
						"Directory for scan artifacts (report.md, findings.json). Defaults to <path>/.codex-security.",
				}),
			),
		}),
		async execute(_toolCallId, params, signal, onUpdate, ctx) {
			const targetPath = params.path ?? ctx.cwd;
			const minSeverity = normalizeSeverityArg(params.minSeverity);
			try {
				const outcome = await runScan(
					{
						path: targetPath,
						...(params.minSeverity !== undefined
							? { minSeverity: params.minSeverity }
							: {}),
						...(params.maxFiles !== undefined
							? { maxFiles: params.maxFiles }
							: {}),
						...(params.excludePaths !== undefined
							? { excludePaths: params.excludePaths }
							: {}),
						...(params.outputDir !== undefined
							? { outputDir: params.outputDir }
							: {}),
					},
					(message) =>
						onUpdate?.({
							content: [{ type: "text", text: message }],
							details: {},
						}),
					signal,
				);

				return {
					content: [{ type: "text", text: scanOutcomeToText(outcome, minSeverity) }],
					details: {
						scanDir: outcome.scanDir,
						reportPath: outcome.reportPath,
						findingsPath: outcome.findingsPath,
						findingCount: outcome.findings.length,
						filesScanned: outcome.filesScanned,
						batches: outcome.batches,
						model: outcome.model,
					},
				};
			} catch (error) {
				const message =
					error instanceof Error ? error.message : String(error);
				return {
					content: [
						{
							type: "text",
							text: `Security scan failed: ${message}`,
						},
					],
					isError: true,
					details: {},
				};
			}
		},
	});

	pi.registerTool({
		name: "security_status",
		label: "Security Status",
		description:
			"Report which internal model server is configured to run security scans. " +
			"Call this before security_scan to confirm the model endpoint, or when a scan fails with a model-configuration error.",
		promptSnippet: "Check the internal model configured for security scanning",
		parameters: Type.Object({}),
		async execute() {
			try {
				const model = resolveInternalModel();
				const lines = [
					`Security scanning model: ${model.label ?? model.model}`,
					`Endpoint: ${model.baseUrl}`,
					`Provider: ${model.providerId ?? "environment override"}`,
					"Scanning runs on this internal model server; no OpenAI dependency.",
				];
				return {
					content: [{ type: "text", text: lines.join("\n") }],
					details: { configured: true, model: model.model, baseUrl: model.baseUrl },
				};
			} catch (error) {
				const message =
					error instanceof Error ? error.message : String(error);
				return {
					content: [
						{
							type: "text",
							text: `No internal model configured for security scanning: ${message}`,
						},
					],
					isError: true,
					details: { configured: false },
				};
			}
		},
	});

	pi.registerCommand("security-scan", {
		description:
			"Scan the repository for vulnerabilities with the internal model. Usage: /security-scan [path] [--min-severity low] [--exclude dir]",
		handler: async (args, ctx) => {
			pi.sendUserMessage(buildScanInstruction(args.trim(), ctx.cwd));
		},
	});

	pi.registerCommand("security-status", {
		description: "Show the internal model configured for security scanning",
		handler: async (_args, ctx) => {
			try {
				const model = resolveInternalModel();
				ctx.ui.notify(
					`Security scanning model: ${model.label ?? model.model} (${model.baseUrl})`,
					"info",
				);
			} catch (error) {
				ctx.ui.notify(
					`No internal model configured: ${error instanceof Error ? error.message : String(error)}`,
					"warning",
				);
			}
		},
	});
}

/** Turn /security-scan args into a precise instruction for the agent. */
export function buildScanInstruction(args: string, cwd: string): string {
	const tokens = args.split(/\s+/).filter(Boolean);
	let path: string | undefined;
	let minSeverity: string | undefined;
	const excludes: string[] = [];

	for (let i = 0; i < tokens.length; i += 1) {
		const token = tokens[i];
		const next = tokens[i + 1];
		if (token === "--min-severity") {
			minSeverity = next;
			i += 1;
		} else if (token === "--exclude" || token === "--exclude-path") {
			// Guard against a dangling flag with no value (e.g. `--exclude` last).
			if (next !== undefined && !next.startsWith("--")) excludes.push(next);
			i += 1;
		} else if (token !== undefined && !token.startsWith("--")) {
			path = token;
		}
	}

	const parts = [
		"Run a security scan with the security_scan tool",
		path !== undefined ? `on ${path}` : `on the current repository (${cwd})`,
	];
	if (minSeverity !== undefined) parts.push(`listing findings at or above ${minSeverity} severity`);
	if (excludes.length > 0) parts.push(`excluding directories: ${excludes.join(", ")}`);
	parts.push(
		"When it finishes, summarize the findings by severity and offer to fix them, starting with the highest severity.",
	);
	return `${parts.join(".")}.`;
}
