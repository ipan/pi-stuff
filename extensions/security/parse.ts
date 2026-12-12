/**
 * Parses the internal model's security-analysis JSON into normalized findings.
 *
 * The model is asked to reply with a strict JSON object shaped like:
 *   { "findings": [ { "title", "severity", "file", "startLine", "endLine",
 *                      "summary", "remediation", "cwe" } ] }
 *
 * This module is dependency-free so it can be unit-tested in isolation.
 */

import type { FindingLike } from "./format.ts";

/** Extract a JSON object from model text that may include markdown fences or prose. */
export function extractJsonObject(text: string): Record<string, unknown> {
	const trimmed = text.trim();
	// Strip a ```json ... ``` fence if present.
	const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
	const candidate = fenced ? fenced[1] : trimmed;

	// Prefer the first balanced JSON object in the remaining text.
	const start = candidate.search(/\{/);
	if (start !== -1) {
		for (let end = start + 1; end < candidate.length; end++) {
			const slice = candidate.slice(start, end + 1);
			try {
				const parsed = JSON.parse(slice);
				if (
					parsed !== null &&
					typeof parsed === "object" &&
					!Array.isArray(parsed)
				) {
					return parsed as Record<string, unknown>;
				}
			} catch {
				// keep extending until a balanced object parses
			}
		}
	}
	throw new Error("The model did not return parseable JSON for the scan.");
}

function asRecord(value: unknown): Record<string, unknown> | null {
	return value !== null && typeof value === "object"
		? (value as Record<string, unknown>)
		: null;
}

function readString(value: Record<string, unknown>, key: string): string | undefined {
	const v = value[key];
	return typeof v === "string" ? v : undefined;
}

function readNumber(value: Record<string, unknown>, key: string): number | undefined {
	const v = value[key];
	return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}

const SEVERITY_MAP: Record<string, string> = {
	critical: "critical",
	high: "high",
	medium: "medium",
	moderate: "medium",
	low: "low",
	info: "informational",
	informational: "informational",
};

/** Normalize a single model finding into FindingLike. */
export function normalizeFinding(raw: unknown): FindingLike | null {
	const record = asRecord(raw);
	if (!record) return null;
	const title = readString(record, "title");
	const summary = readString(record, "summary");
	if (!title && !summary) return null;

	const severityLevel = SEVERITY_MAP[
		readString(record, "severity")?.toLowerCase() ?? ""
	] ?? "informational";
	const file = readString(record, "file") ?? readString(record, "path");
	const startLine = readNumber(record, "startLine") ?? readNumber(record, "line");
	const endLine = readNumber(record, "endLine");

	const finding: FindingLike = {
		findingId: readString(record, "findingId"),
		title,
		summary,
		severity: { level: severityLevel },
		remediation: readString(record, "remediation"),
	};

	const confidence = readString(record, "confidence");
	if (confidence) finding.confidence = { level: confidence };

	const cwe = readString(record, "cwe");
	const category = readString(record, "category");
	if (cwe || category) {
		finding.taxonomy = {
			...(category ? { category } : {}),
			cwe: cwe ? [cwe] : [],
		};
	}

	if (file) {
		finding.locations = [
			{
				path: file,
				startLine: startLine ?? 0,
				...(endLine !== undefined ? { endLine } : {}),
			},
		];
	}
	return finding;
}

/** Parse a batch response into normalized findings. */
export function parseBatchFindings(text: string): FindingLike[] {
	const json = extractJsonObject(text);
	const rawFindings = json.findings ?? json.results ?? json;
	if (Array.isArray(rawFindings)) {
		return rawFindings
			.map(normalizeFinding)
			.filter((f): f is FindingLike => f !== null);
	}
	const single = normalizeFinding(rawFindings);
	return single ? [single] : [];
}

/** Parse a batch response, returning findings and any model-reported coverage note. */
export interface BatchParseResult {
	findings: FindingLike[];
	note?: string;
}

export function parseBatch(text: string): BatchParseResult {
	const json = extractJsonObject(text);
	const note = readString(json, "note");
	return { findings: parseBatchFindings(text), note };
}
