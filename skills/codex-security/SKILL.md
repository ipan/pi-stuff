---
name: codex-security
description: "Perform a security review of a repository or selected files using the internal AI model server — no OpenAI dependency. Use when the user asks to scan, audit, or review code for security vulnerabilities, secrets, or unsafe dependencies."
---

# Codex Security (internal)

Find, investigate, and fix security vulnerabilities in a codebase using your own
internal AI model server. This is the self-hosted equivalent of OpenAI Codex
Security: it scans the working tree, reports severity-ranked findings with source
evidence and remediation guidance, and offers to fix them — but every model call
goes to the configured internal endpoint, never to OpenAI's cloud.

## Model source

You run on the internal model server already (see `/security-status` or the
`security_scan` tool). No external API keys or cloud accounts are required. If a
scan needs to be more thorough, prefer the deterministic `security_scan` tool;
for a guided, read-only walkthrough, follow the manual workflow below.

## Workflow

### 1. Scope the target

- Default: the current working directory.
- Narrow when the user names files, a directory, a git diff, or a branch.
- For a git diff, gather changed files first: `git diff --name-only <base>`
  (or `git diff --name-only <base>...<head>`), then scan only those paths.

### 2. Inventory the code

List source files and ignore vendored/build/generated content:
`node_modules`, `.git`, `dist`, `build`, `target`, `__pycache__`, `vendor`,
`coverage`, `.terraform`, lockfiles, minified assets, and binary files.
Prefer `git ls-files` when the project is a git repo so ignored files are skipped.

### 3. Analyze for vulnerabilities

Read each file and reason about concrete, exploitable issues. Focus on:

- **Injection** — SQL, command, template, LDAP, and path traversal (CWE-89, 78, 94, 22)
- **Broken auth / authorization** — missing checks, IDOR, privilege escalation (CWE-287, 639)
- **Secrets & credentials** — hardcoded API keys, passwords, tokens, private keys (CWE-798, 522)
- **Insecure cryptography** — weak hashes, hardcoded keys, misuse of crypto (CWE-327, 329)
- **SSRF / unsafe requests** — server-side request forgery (CWE-918)
- **Insecure deserialization** (CWE-502)
- **XSS / CSRF / open redirects** (CWE-79, 352, 601)
- **Unsafe command execution / eval** (CWE-78, 95)
- **Insecure dependencies** — known-vulnerable versions (mention if obvious)

Only report issues with a clear attack path. Do not report style, missing tests,
or theoretical weaknesses. For each finding note: file, lines, severity,
confidence, summary, remediation, and a CWE id.

### 4. Rank and report

Group findings by severity (critical → high → medium → low → informational).
For each finding give:

- **Location** — `path:line-range`
- **Severity & confidence**
- **Summary** — what is vulnerable and how it can be exploited
- **Evidence** — the relevant code snippet
- **Remediation** — a concrete fix

### 5. Fix and verify

Offer to fix findings highest-severity first. Apply minimal, targeted edits.
After fixing, re-scan the affected files (or re-run `security_scan`) to confirm
the finding is gone and nothing regressed.

## Deterministic scanning

When the user wants a fast, structured scan (or asks for a report file), use the
`security_scan` tool instead of the manual walkthrough. It returns a
severity-ranked summary and writes `report.md` and `findings.json` under a scan
directory, mirroring Codex Security's artifact layout.

## Guidance

- Treat the internal model output as a starting point: verify each finding
  against the actual source before proposing fixes.
- Never exfiltrate secrets found in the scan; report their location and let the
  user rotate them.
- Keep the scan scoped to the repository. Do not scan outside the working tree
  unless the user explicitly asks.
