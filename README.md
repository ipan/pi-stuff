# pi-stuff

Ivan's personal [Pi](https://buildwithpi.ai/) coding agent package. It bundles my
extensions, skills, prompt commands, and themes into one package that Pi loads
from my user settings.

## Layout

Resources live in conventional directories and are declared in the `pi` key of
[`package.json`](package.json):

- `extensions/` - Pi extensions (`*.ts`)
- `skills/` - agent skills (`SKILL.md` folders)
- `prompts/` - prompt command templates (`*.md`)
- `themes/` - theme definitions (`*.json`)

## Extensions

- [`btw.ts`](extensions/btw.ts) - `/btw` opens a separate, context-aware side-chat overlay for focused questions, planning, debugging, and quick exploration. `/btw-edit` enables file editing only for an explicitly requested change; the side thread can be summarized back into the main conversation.
- [`diff.ts`](extensions/diff.ts) - `/diff` opens a GitHub-style viewer for staged and unstaged tracked changes.
- [`edit.ts`](extensions/edit.ts) - `/edit recent` or `/edit @path...` opens files and folders in `$EDITOR` from the current terminal.
- [`zed.ts`](extensions/zed.ts) - `/zed` opens the current session working
  directory (or one explicit directory) in [Zed](https://zed.dev). Launched
  detached so the agent keeps control; add `--wait` to block until the editor
  closes.
- [`plan-mode`](extensions/plan-mode/) - session-scoped read-only planning and explicit plan export; see [Plan mode](#plan-mode).
- [`review.ts`](extensions/review.ts) - `/review` reviews a pull request, branch, commit, uncommitted changes, or selected paths; `/end-review` returns from a review session. Originally authored by [Armin Ronacher](https://github.com/mitsuhiko) and imported from [agent-stuff](https://github.com/mitsuhiko/agent-stuff).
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

### Faster Jira delivery

Removed. The extension is view-only; no virtual model is registered.
Route-to-bridge timings are available only when the wrapper routed the delivery. Session changes and reload clear all measurements.

This still requires a model round trip. Thinking levels are clamped to model
capabilities, and busy runs, large context, and provider latency can still delay
Jira. No measured speedup is claimed yet. MCP confirmations and replay protection
are unchanged.

SDK embedders must create services with `createAgentSessionServices()` before
`createAgentSessionFromServices()` so factory-registered virtual models exist
before saved model selection is restored, as in Pi's CLI. The plain SDK shortcut
can register them too late. To run the SDK resume test against a current Pi when
local peer dependencies are older, set `PI_JIRA_SDK_MODULE` to that installation's
`@earendil-works/pi-coding-agent/dist/index.js`; otherwise the test uses local
peer dependencies.

### Plan mode

Load `extensions/plan-mode/index.ts` (or install this package) and use `/plan`, `/plan on`, `/plan off`, or `Ctrl+Shift+P` to control the session-scoped mode. Start a session in it with `pi --plan`.

Plan mode leaves only `read`, `grep`, `find`, and `ls` active. It blocks all LLM mutation tools and every user shell command (`!` and `!!`); it does not try to infer whether a shell command is safe. Use `/save-plan [docs/plans/name.md]` to edit and explicitly confirm a Markdown export. The export refuses paths outside the workspace and refuses to overwrite an existing file.

## Skills

- [`github`](skills/github/SKILL.md) - use the `gh` CLI for GitHub issues, pull requests, Actions runs, and API queries.
- [`native-web-search`](skills/native-web-search/SKILL.md) - run concise web research with source URLs through the native search helper.
- [`summarize`](skills/summarize/SKILL.md) - convert URLs and local documents such as PDF, DOCX, and HTML into Markdown, optionally with a summary.
- [`uv`](skills/uv/SKILL.md) - use `uv` for Python scripts, dependencies, and virtual-environment-free workflows instead of `pip` or `venv`.

## Adding a resource

1. Drop the file/folder in the right directory above.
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
