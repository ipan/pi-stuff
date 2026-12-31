# Security scanning for Pi (internal model)

A self-hosted security scanner for Pi. It scans a repository for vulnerabilities
using your **internal AI model server** — no OpenAI cloud dependency. It mirrors
the tool surface of OpenAI Codex Security (`security_scan`) so existing workflows
stay compatible, but every model call goes to your own endpoint.

## What it registers

| Piece | Name | What it does |
|-------|------|--------------|
| Tool | `security_scan` | Scans a repository with the internal model, returns a severity-ranked summary plus `report.md` / `findings.json` paths |
| Tool | `security_status` | Reports which internal model endpoint is configured for scanning |
| Command | `/security-scan` | Ask the agent to scan: `/security-scan [path] [--min-severity high] [--exclude dir]` |
| Command | `/security-status` | Show the internal model used for scanning |
| Skill | `codex-security` | Guided manual security-review workflow (see `skills/codex-security/SKILL.md`) |

## Model configuration

The scanner resolves the internal model in this order:

1. Use environment overrides when both `SECURITY_MODEL_BASE_URL` (for example,
   `http://127.0.0.1:18083/v1`) and `SECURITY_MODEL` (for example,
   `deepseek-v4-flash`) are set. `SECURITY_MODEL_API_KEY` is optional and defaults to `local`.
2. Otherwise, use the first `openai-completions` provider with a base URL and a
   model ID on its first model entry in Pi's `models.json` (`~/.pi/agent/models.json`,
   or `$PI_CODING_AGENT_DIR/models.json`).

## Usage

From a pi session:

```
/security-scan                          # scan the current repo
/security-scan ./packages/api           # scan a subdirectory
/security-scan --min-severity high      # list only high+ findings
```

Or ask naturally: "Scan this repo for security vulnerabilities", then offer to
fix findings highest-severity first and re-scan to verify.

## Artifacts

Each scan writes to `<path>/.codex-security/` (override with `outputDir`):

- `report.md` — human-readable severity-ranked report
- `findings.json` — machine-readable findings (title, severity, location, CWE, remediation)

## Notes

- In a Git worktree, the scanner inventories tracked files and untracked files
  that Git does not ignore, then applies its own filters. It batches the selected
  source files and sends them to the configured endpoint for structured JSON findings.
- Its own output directory is excluded from re-scanning.
- Model output is a starting point — verify findings against source before fixing.

## Development

```bash
node --test extensions/security/security.test.mjs   # unit tests (pure logic)
```
