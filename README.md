# pi-stuff

Ivan's personal [Pi](https://buildwithpi.ai/) coding agent package. It bundles my
extensions, skills, prompt commands, and themes into one package that Pi loads
from my user settings.

## Layout

Resources live in conventional directories and are declared in the `pi` key of
[`package.json`](package.json):

- `extensions/` - Pi extensions (`*.ts`)
- `skills/` - agent skills (`SKILL.md` folders)
- `prompts/` - prompt command templates (`*.md`); currently empty, kept for future prompt commands
- `themes/` - theme definitions (`*.json`)
- `extensions/lib/` - internal shared helpers (MCP workflow bridge/execution) used by extensions such as `jira`; not an extension entry point

## Bootstrap

On a new machine, run `scripts/bootstrap.sh`. It installs this package, superpowers, diagram-design, and toolsmith with `pi install`. It also clones Greenfield and Iterative Development into `~/Github` if their checkouts are missing, then installs their Pi extensions and skills from those local checkouts. Rerunning bootstrap does not update the checkouts or configure worker policies.

If the `roborev` CLI is present, bootstrap also installs its skills into `~/.agents/skills`.

## Extensions

- [`btw.ts`](extensions/btw.ts) - `/btw` opens a separate, context-aware side-chat overlay for focused questions, planning, debugging, and quick exploration. `/btw-edit` enables file editing only for an explicitly requested change; the side thread can be summarized back into the main conversation.
- [`token-rate.ts`](extensions/token-rate.ts) - replaces the built-in footer: drops the cumulative cache R/W totals, adds per-turn deltas (Δ↑ prompt incl. cache, Δ↓ output of the latest request), and shows the live output token rate (tokens/sec) in front of the model name while streaming. The rate uses provider-reported usage mid-stream when available, otherwise estimates tokens from streamed text (`chars/4`).
- [`usage.ts`](extensions/usage.ts) - `/usage` shows GitHub Copilot and OpenAI Codex account quotas. See [Provider usage](#provider-usage).
- [`diff.ts`](extensions/diff.ts) - `/diff` opens a GitHub-style viewer for staged and unstaged tracked changes.
- [`edit.ts`](extensions/edit.ts) - `/edit recent` or `/edit @path...` opens files and folders in `$EDITOR` from the current terminal.
- [`plan-mode`](extensions/plan-mode/) - session-scoped read-only planning and explicit plan export; see [Plan mode](#plan-mode).
- [`review.ts`](extensions/review.ts) - `/review` reviews a pull request, branch, commit, uncommitted changes, or selected paths; `/end-review` returns from a review session. Originally authored by [Armin Ronacher](https://github.com/mitsuhiko) and imported from [agent-stuff](https://github.com/mitsuhiko/agent-stuff).
- [`security`](extensions/security/) - `/security-scan` scans a repository for
  security vulnerabilities using the configured **internal AI model server** — no
  OpenAI dependency. Registers the `security_scan` and `security_status` tools
  plus `/security-scan` and `/security-status`, mirroring OpenAI Codex Security's
  tool surface but powered by your own model endpoint (`ml3`).
- [`jira`](extensions/jira/) - `/jira` views Jira Cloud work items through
  the configured Atlassian MCP server (read-only). Connect/sign in with `/mcp`
  first. The deterministic `/jira` workflow is delivered through Pi's
  model/tool runtime using an opaque one-time request ID; the model does not
  choose Jira operations. Use `/jira PROJ-123` to open a scrollable TUI view
  (60% terminal height; mouse wheel scrolls the description, Tab toggles
  additional fields in the dynamic footer, Esc closes it, and the full Jira URL
  is clickable when supported); non-TUI modes use compact output. Use
  `/jira search open bugs assigned to me` to generate and confirm JQL. If the
  server is unavailable, check its connection and sign-in state in `/mcp`.

  If Jira delivery is enabled in an older version, run `/jira-delivery disable`
  before upgrading to restore your underlying model. The read-only extension
  no longer registers the Jira delivery model or command.

### Provider usage

`/usage` replaces the standalone `/copilot` command. Package installs pick up the renamed extension on `/reload`; if you load it by filename, use `extensions/usage.ts` instead of `extensions/copilot-usage.ts`.

Run `/usage` for Copilot AI credits and Codex usage windows or spend caps. Each account shows credits used and total, or just the percentage used if the provider doesn't report credit amounts. Reset countdowns include the local date and time only when the provider supplies an exact timestamp within five days. The Codex report uses the current Pi profile's `/login openai-codex` login, not the Codex CLI or OMP login. Copilot appears only when GitHub Copilot credentials are configured in Pi, for example with `/login github-copilot` for github.com. `/usage` ignores the old `copilot-usage.json` file and does not fall back to `gh`. `<agent-dir>` defaults to `~/.pi/agent`.

Pi stores one Codex login per agent directory. To include another login, sign in with a separate Pi profile, for example `PI_CODING_AGENT_DIR=/absolute/path/to/work-pi pi auth login openai-codex`. In the current profile's `<agent-dir>/usage.json`, list each **additional** profile you want to check:

```json
{"codexProfiles":[{"label":"Work","agentDir":"/absolute/path/to/work-pi"}]}
```

Additional profiles require `pi` on `PATH` with `pi auth print-bearer-token` support (provided by Pi 1.12). Each profile is shown separately; a failed check does not hide the others. The providers' undocumented usage endpoints may change. `/usage` does not make a model request or change quotas; Pi may refresh its OAuth login as usual.

### Footer stats (`token-rate.ts`)

The custom footer renders two lines:

```
~/projects/pi-stuff (main) • my-session
↑12.3k ↓4.5k Δ↑56.7k Δ↓1.2k CH94% $0.123 78.5%/200k (auto)      ▸ 42.3 tok/s · glm53-flash
```

| Symbol | Meaning | How to interpret it |
|---|---|---|
| `↑` / `↓` | Cumulative input / output tokens for the whole session (cache tokens excluded) | Grows monotonically. `↓` is billed at output rates, so it dominates cost on long sessions. |
| `Δ↑` / `Δ↓` | The latest assistant request's prompt (input **+ cache reads + cache writes**) and output | Per-turn view. `Δ↑` is normally much larger than `↑` because the whole conversation prefix is re-sent every turn — that's expected, not a bug. |
| `CH%` | Cache hit rate of the latest request: cache reads ÷ `Δ↑` | Higher is cheaper and faster. Color-coded conservatively: green (success) at ≥ 80%, warning below 50%, muted otherwise; a cold-start turn (cache writes but no reads yet) stays muted since 0% is expected there. Only shown once the provider reports cache usage. |
| `$` | Cumulative session cost | From provider-reported usage; hidden until non-zero. |
| `ctx%` | Context window used / size | Color-coded: dim below 70%, warning above 70%, red above 90%. Near red, expect compaction or truncation soon. `(auto)` means Pi manages compaction automatically. |
| `▸ tok/s` | Live output rate while streaming | Smoothed instantaneous rate (exponential moving average), visible only mid-stream. Uses provider-reported usage when available, otherwise estimates `chars/4`. |
| model name | Active model and thinking level | `• off` or `• high` etc. after the name; the provider is shown in parens only when more than one is available. |

Reading tips:

- **A healthy long session** keeps `CH%` in the 80–100% range. A sudden drop means the shared prompt prefix changed — large tool results, a system-prompt edit, or a compaction — so the provider had to re-cache (more expensive `Δ↑`).
- **`Δ↑` growing every turn is normal**; watch `CH%` and `ctx%` instead. When `ctx%` crosses ~90% (red), start a fresh session or let compaction run rather than fighting it.
- **`▸ tok/s` is a live gauge, not an average** — it dips while tools run between text deltas and recovers during generation. Compare it across models to gauge endpoint speed.

### Theme

[`themes/halcyon-rivet.json`](themes/halcyon-rivet.json) defines the `halcyon-rivet` theme: a dark theme (near-black `#060910` background) built around halcyon teal, rivet steel, and arc lilac accents. It is picked up automatically from `themes/` and selected via `/settings` → **Theme** (or `pi --use-theme halcyon-rivet` for a single invocation).

### Plan mode

Load `extensions/plan-mode/index.ts` (or install this package) and use `/plan`, `/plan on`, `/plan off`, or `Ctrl+Shift+P` to control the session-scoped mode. Start a session in it with `pi --plan`.

Plan mode leaves only `read`, `grep`, `find`, and `ls` active. It blocks all LLM mutation tools and every user shell command (`!` and `!!`); it does not try to infer whether a shell command is safe. Use `/save-plan [docs/plans/name.md]` to edit and explicitly confirm a Markdown export. The export refuses paths outside the workspace and refuses to overwrite an existing file.

## Skills

- [`codex-security`](skills/codex-security/SKILL.md) - guided security review
  of a repository or selected files using the internal AI model server (no OpenAI
  cloud dependency); complements the `security_scan` tool.
- [`github`](skills/github/SKILL.md) - use the `gh` CLI for GitHub issues, pull requests, Actions runs, and API queries.
- [`native-web-search`](skills/native-web-search/SKILL.md) - run concise web research with source URLs through the native search helper.
- [`summarize`](skills/summarize/SKILL.md) - convert URLs and local documents such as PDF, DOCX, and HTML into Markdown, optionally with a summary.
- [`uv`](skills/uv/SKILL.md) - use `uv` for Python scripts, dependencies, and virtual-environment-free workflows instead of `pip` or `venv`.

## Adding a resource

1. Drop the file/folder in the right directory above (themes go in `themes/`, prompt commands in `prompts/`).
2. Reload Pi (`/reload`) so it picks up the change.
3. Commit it so the package stays reproducible.

## Install / enable

This package is registered as a local path in the user settings:

```sh
pi install /Users/ivan.pan/Projects/pi-stuff
pi list   # verify it shows up
```

To pin/uninstall later:

```sh
pi remove /Users/ivan.pan/Projects/pi-stuff
```
