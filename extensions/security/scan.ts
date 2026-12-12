/**
 * Repository security scan powered by the internal model server.
 *
 * The scanner inventories source files, sends them in batches to the configured
 * internal OpenAI-compatible model, and asks the model to report vulnerabilities
 * as structured JSON. Results are aggregated, severity-normalized, and written
 * to a scan directory (report.md, findings.json), mirroring the artifact layout
 * of OpenAI Codex Security without depending on it.
 */

import { mkdir, writeFile } from "node:fs/promises";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { extname, join, relative } from "node:path";
import { spawnSync } from "node:child_process";
import type { FindingLike } from "./format.ts";
import { parseBatch } from "./parse.ts";
import { chat, resolveInternalModel, type InternalModelConfig } from "./model.ts";

export interface ScanOptions {
	/** Repository/directory to scan. */
	path: string;
	/** Comma/space separated severity threshold to filter the summary (default low). */
	minSeverity?: string;
	/** Max bytes of a single file to read (default 256 KiB). */
	maxFileBytes?: number;
	/** Max files to read per batch (default 8). */
	batchSize?: number;
	/** Abort if total files exceed this. */
	maxFiles?: number;
	/** Extra glob-ish directory names to skip (e.g. "vendor"). */
	excludePaths?: string[];
	/** Output directory for scan artifacts. */
	outputDir?: string;
}

export interface ScanOutcome {
	findings: FindingLike[];
	reportPath: string;
	findingsPath: string;
	scanDir: string;
	model: string;
	filesScanned: number;
	batches: number;
	cost?: {
		model?: string;
		inputTokens?: number;
		outputTokens?: number;
	};
}

const DEFAULT_EXCLUDED_DIRS = [
	"node_modules",
	".git",
	".svn",
	".hg",
	"dist",
	"build",
	"out",
	".next",
	".nuxt",
	"target",
	".cache",
	"__pycache__",
	".venv",
	"venv",
	"coverage",
	"vendor",
	".terraform",
	"Pods",
];

const DEFAULT_EXCLUDED_EXTENSIONS = new Set([
	".png",
	".jpg",
	".jpeg",
	".gif",
	".webp",
	".ico",
	".pdf",
	".zip",
	".gz",
	".tar",
	".lock",
	".min.js",
	".min.css",
	".map",
	".woff",
	".woff2",
	".ttf",
	".eot",
	".wasm",
	".so",
	".dll",
	".dylib",
	".a",
	".o",
	".exe",
	".bin",
	".pyc",
	".pyo",
]);

function isBinary(path: string): boolean {
	try {
		const stat = statSync(path);
		if (stat.size === 0) return true;
		// Read the first 8 KB; if it contains NUL bytes, treat as binary.
		const fd = readFileSync(path).subarray(0, 8192);
		return fd.includes(0);
	} catch {
		return true;
	}
}

/**
 * Pure, path-only exclusion test for a root-relative path: true when a path
 * component is in the excluded set, the path itself is excluded, or the file
 * has an excluded extension. Binary detection happens separately (it needs to
 * touch the filesystem). Exported for unit testing.
 */
export function shouldExcludeRel(rel: string, excluded: Set<string>): boolean {
	const parts = rel.split(/[\\/]/);
	if (parts.some((p) => excluded.has(p))) return true;
	if (excluded.has(rel)) return true;
	const ext = extname(parts[parts.length - 1] ?? "").toLowerCase();
	return DEFAULT_EXCLUDED_EXTENSIONS.has(ext);
}

/** Inventory source files under root. Prefers git's own ignore-aware listing. */
export function inventoryFiles(root: string, opts: ScanOptions): string[] {
	const excluded = new Set([...DEFAULT_EXCLUDED_DIRS, ...(opts.excludePaths ?? [])]);
	const files = gitTrackedFiles(root);
	if (files) {
		return files.filter(
			(rel) => !shouldExcludeRel(rel, excluded) && !isBinary(join(root, rel)),
		);
	}

	const result: string[] = [];
	walk(root, root, excluded, result, opts.maxFiles);
	return result;
}

function walk(
	dir: string,
	root: string,
	excluded: Set<string>,
	out: string[],
	maxFiles?: number,
): void {
	let entries: { name: string; isDirectory: () => boolean }[];
	try {
		entries = readdirSync(dir, { withFileTypes: true });
	} catch {
		return;
	}
	for (const entry of entries) {
		if (maxFiles !== undefined && out.length >= maxFiles) return;
		const name = entry.name;
		if (excluded.has(name)) continue;
		if (name.startsWith(".") && !entry.isDirectory()) {
			// Skip dotfiles in the fallback walk: they are frequently secrets or
			// tool state (.env, .npmrc, token caches) we don't want to ship to the
			// model. Git-tracked dotfiles still make it in via gitTrackedFiles().
			continue;
		}
		const full = join(dir, name);
		if (entry.isDirectory()) {
			walk(full, root, excluded, out, maxFiles);
			continue;
		}
		const rel = relative(root, full);
		if (excluded.has(rel)) continue;
		if (isBinary(full)) continue;
		const ext = extname(name).toLowerCase();
		if (DEFAULT_EXCLUDED_EXTENSIONS.has(ext)) continue;
		out.push(rel);
	}
}

function gitTrackedFiles(root: string): string[] | null {
	const result = spawnSync(
		"git",
		["-C", root, "ls-files", "-z", "--cached", "--others", "--exclude-standard"],
		{ encoding: "utf8", maxBuffer: 32 * 1024 * 1024 },
	);
	if (result.status !== 0) return null;
	return result.stdout.split("\0").filter(Boolean);
}

/** Read a file's text, truncating at maxFileBytes. Returns null when unreadable. */
function readFileText(root: string, rel: string, maxFileBytes: number): string | null {
	try {
		const buffer = readFileSync(join(root, rel));
		if (buffer.length > maxFileBytes) {
			return buffer.subarray(0, maxFileBytes).toString("utf8") + "\n…(truncated)";
		}
		return buffer.toString("utf8");
	} catch {
		return null;
	}
}

const SYSTEM_PROMPT = [
	"You are a senior application security engineer reviewing source code for vulnerabilities.",
	"Analyze each file carefully for real, exploitable security issues such as injection, broken authentication and authorization, insecure deserialization, SSRF, path traversal, secrets and hardcoded credentials, insecure crypto, XSS, CSRF, open redirects, and unsafe command execution.",
	"Do NOT report style issues, missing tests, or theoretical weaknesses without a concrete path. Only report genuine vulnerabilities with a clear attack surface.",
	"For every finding you are confident about, include: title, severity (critical|high|medium|low|informational), file, startLine, endLine, summary, remediation, and cwe (a CWE id like CWE-79).",
	'Reply with a single JSON object and nothing else, shaped exactly like: {"findings":[...]}.',
	"If a file has no vulnerabilities, return {\"findings\":[]}.",
].join("\n");

function batchPrompt(files: { rel: string; code: string }[]): string {
	const blocks = files
		.map(
			(f) =>
				`--- FILE: ${f.rel} ---\n${f.code}\n--- END FILE: ${f.rel} ---`,
		)
		.join("\n\n");
	return `Review the following source files for security vulnerabilities and return findings as JSON.

${blocks}

Respond with JSON only.`;
}

/** Run the scan. */
export async function runScan(
	opts: ScanOptions,
	onProgress: (message: string) => void,
	signal?: AbortSignal,
): Promise<ScanOutcome> {
	const model = resolveInternalModel();
	const root = opts.path;
	const scanDir = opts.outputDir ?? join(root, ".codex-security");
	// Never re-scan our own output directory.
	const excludePaths = [...(opts.excludePaths ?? [])];
	if (scanDir.startsWith(root)) {
		const rel = relative(root, scanDir);
		if (rel && !rel.includes("..")) excludePaths.push(rel.split(/[\\/]/)[0]);
	}
	const files = inventoryFiles(root, { ...opts, excludePaths });

	if (files.length === 0) {
		throw new Error(`No source files found to scan under ${root}.`);
	}
	if (opts.maxFiles !== undefined && files.length > opts.maxFiles) {
		throw new Error(
			`Repository has ${files.length} files, exceeding the maxFiles limit of ${opts.maxFiles}. ` +
				"Exclude directories or narrow the scan path.",
		);
	}

	const maxFileBytes = opts.maxFileBytes ?? 256 * 1024;
	const batchSize = opts.batchSize ?? 8;

	onProgress(
		`Scanning ${files.length} file(s) with internal model ${model.label ?? model.model} (${Math.ceil(files.length / batchSize)} batch(es))…`,
	);

	const findings: FindingLike[] = [];
	let inputTokens = 0;
	let outputTokens = 0;
	let batches = 0;

	for (let i = 0; i < files.length; i += batchSize) {
		if (signal?.aborted) throw new Error("Scan aborted.");
		const slice = files.slice(i, i + batchSize);
		const loaded = slice
			.map((rel) => ({ rel, code: readFileText(root, rel, maxFileBytes) }))
			.filter((f): f is { rel: string; code: string } => f.code !== null);
		if (loaded.length === 0) continue;

		batches += 1;
		onProgress(
			`Analyzing ${loaded.length} file(s) (${i + loaded.length}/${files.length})…`,
		);
		const result = await chat(
			model,
			[
				{ role: "system", content: SYSTEM_PROMPT },
				{ role: "user", content: batchPrompt(loaded) },
			],
			{ maxTokens: 4096, temperature: 0 },
			signal,
		);

		if (result.inputTokens !== undefined) inputTokens += result.inputTokens;
		if (result.outputTokens !== undefined) outputTokens += result.outputTokens;

		const batch = parseBatch(result.content);
		if (batch.findings.length > 0) {
			findings.push(...batch.findings);
			onProgress(`Found ${batch.findings.length} candidate finding(s) in this batch.`);
		}
	}

	// Deduplicate by title+file+startLine.
	const seen = new Set<string>();
	const unique: FindingLike[] = [];
	for (const f of findings) {
		const key = `${f.title ?? ""}|${f.locations?.[0]?.path ?? ""}|${f.locations?.[0]?.startLine ?? ""}`;
		if (seen.has(key)) continue;
		seen.add(key);
		unique.push(f);
	}

	await mkdir(scanDir, { recursive: true });
	await writeFile(join(scanDir, "findings.json"), JSON.stringify({ findings: unique }, null, 2));
	const report = buildReport(unique, model, files.length);
	await writeFile(join(scanDir, "report.md"), report);

	return {
		findings: unique,
		reportPath: join(scanDir, "report.md"),
		findingsPath: join(scanDir, "findings.json"),
		scanDir,
		model: model.model,
		filesScanned: files.length,
		batches,
		cost: {
			model: model.model,
			inputTokens: inputTokens || undefined,
			outputTokens: outputTokens || undefined,
		},
	};
}

/** Build a human-readable markdown report. */
export function buildReport(
	findings: FindingLike[],
	model: InternalModelConfig,
	filesScanned: number,
): string {
	const lines: string[] = [];
	lines.push("# Security Scan Report");
	lines.push("");
	lines.push(`- Scanned by internal model: \`${model.label ?? model.model}\``);
	lines.push(`- Files scanned: ${filesScanned}`);
	lines.push(`- Findings: ${findings.length}`);
	lines.push("");
	if (findings.length === 0) {
		lines.push("No vulnerabilities reported.");
		return lines.join("\n");
	}
	for (const [index, f] of findings.entries()) {
		const severity = f.severity?.level ?? "informational";
		const loc = f.locations?.[0];
		lines.push(`## ${index + 1}. [${severity.toUpperCase()}] ${f.title ?? "Finding"}`);
		lines.push("");
		if (loc) {
			const range = loc.endLine !== undefined && loc.endLine !== loc.startLine
				? `${loc.startLine}-${loc.endLine}`
				: String(loc.startLine ?? "");
			lines.push(`- **File:** \`${loc.path}\`${range ? ` (lines ${range})` : ""}`);
		}
		if (f.taxonomy?.cwe?.length) lines.push(`- **CWE:** ${f.taxonomy.cwe.join(", ")}`);
		if (f.summary) lines.push(`- **Summary:** ${f.summary}`);
		if (f.remediation) lines.push(`- **Remediation:** ${f.remediation}`);
		lines.push("");
	}
	return lines.join("\n");
}

