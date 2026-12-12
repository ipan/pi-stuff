import test from "node:test";
import assert from "node:assert/strict";
import jiti from "jiti";

const load = jiti(import.meta.url, {
	alias: {
		"@earendil-works/pi-coding-agent": import.meta.resolve("@earendil-works/pi-coding-agent"),
	},
});
const { countBySeverity, sortFindings, normalizeSeverity, formatLocation, formatScanReport, formatCost } =
	await load("./format.ts");
const { parseBatchFindings, extractJsonObject, normalizeFinding } = await load("./parse.ts");
const { shouldExcludeRel } = await load("./scan.ts");

test("normalizeSeverity maps unknown levels to informational", () => {
	assert.equal(normalizeSeverity("high"), "high");
	assert.equal(normalizeSeverity("CRITICAL"), "critical");
	assert.equal(normalizeSeverity("nonsense"), "informational");
});

test("countBySeverity tallies findings", () => {
	const counts = countBySeverity([
		{ severity: { level: "critical" } },
		{ severity: { level: "high" } },
		{ severity: { level: "high" } },
		{ severity: { level: "low" } },
	]);
	assert.equal(counts.critical, 1);
	assert.equal(counts.high, 2);
	assert.equal(counts.low, 1);
	assert.equal(counts.medium, 0);
});

test("sortFindings orders by severity then title", () => {
	const sorted = sortFindings([
		{ title: "b", severity: { level: "low" } },
		{ title: "a", severity: { level: "high" } },
		{ title: "c", severity: { level: "high" } },
	]);
	assert.deepEqual(
		sorted.map((f) => f.title),
		["a", "c", "b"],
	);
});

test("formatLocation renders a range and a single line", () => {
	assert.equal(
		formatLocation({ locations: [{ path: "app.ts", startLine: 3, endLine: 5 }] }),
		"app.ts:3-5",
	);
	assert.equal(
		formatLocation({ locations: [{ path: "app.ts", startLine: 3 }] }),
		"app.ts:3",
	);
	assert.equal(formatLocation({}), "(no location)");
});

test("extractJsonObject handles markdown fences", () => {
	const obj = extractJsonObject('Here you go:\n```json\n{"findings":[]}\n```\nDone.');
	assert.deepEqual(obj, { findings: [] });
});

test("normalizeFinding maps severity and location", () => {
	const f = normalizeFinding({
		title: "SQL injection",
		severity: "high",
		file: "db.ts",
		startLine: 10,
		endLine: 12,
		cwe: "CWE-89",
		remediation: "Use parameterized queries",
	});
	assert.equal(f.severity.level, "high");
	assert.equal(f.locations[0].path, "db.ts");
	assert.equal(f.locations[0].startLine, 10);
	assert.equal(f.taxonomy.cwe[0], "CWE-89");
	assert.equal(f.remediation, "Use parameterized queries");
});

test("normalizeFinding drops empty entries", () => {
	assert.equal(normalizeFinding({}), null);
	assert.equal(normalizeFinding({ summary: "" }), null);
});

test("parseBatchFindings parses a findings array and tolerates prose", () => {
	const findings = parseBatchFindings(
		'{"findings":[{"title":"XSS","severity":"medium","file":"a.js","summary":"reflected"}]}',
	);
	assert.equal(findings.length, 1);
	assert.equal(findings[0].severity.level, "medium");
});

test("shouldExcludeRel filters excluded dirs and extensions", () => {
	const excluded = new Set(["node_modules", "vendor", ".codex-security"]);
	assert.equal(shouldExcludeRel("src/app.ts", excluded), false);
	assert.equal(shouldExcludeRel("node_modules/pkg/index.js", excluded), true);
	assert.equal(shouldExcludeRel("vendor/lib.py", excluded), true);
	assert.equal(shouldExcludeRel(".codex-security/report.md", excluded), true);
	assert.equal(shouldExcludeRel("assets/logo.png", excluded), true);
	assert.equal(shouldExcludeRel("Cargo.lock", new Set()), true);
	assert.equal(shouldExcludeRel("package-lock.json", new Set()), false);
});

test("formatCost falls back to token counts without estimatedUsd", () => {
	assert.equal(formatCost({ inputTokens: 100, outputTokens: 50, model: "m1" }), "150 tokens on m1 (100 in / 50 out)");
	assert.equal(formatCost({}), undefined);
	assert.equal(formatCost({ estimatedUsd: 0.5, inputTokens: 10, outputTokens: 5 }), "$0.5000 (15 tokens)");
});


test("formatScanReport lists artifacts and count summary", () => {
	const text = formatScanReport({
		findings: [{ title: "Bug", severity: { level: "high" } }],
		minSeverity: "low",
		reportPath: "/r/report.md",
		findingsPath: "/r/findings.json",
		sarifPath: null,
		scanDir: "/r",
	});
	assert.match(text, /1 finding\(s\)/);
	assert.match(text, /\[HIGH\] Bug/);
	assert.match(text, /Report: \/r\/report.md/);
	assert.match(text, /Findings JSON: \/r\/findings.json/);
});
