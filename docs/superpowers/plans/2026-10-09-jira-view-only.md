# Jira Extension: View-Only Refactor Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Reduce `extensions/jira` to read-only ticket viewing (`/jira view`, `/jira search`, TUI overlay) and remove the jira-delivery virtual-model feature entirely.

**Architecture:** Deletion-first refactor of an existing extension. The MCP workflow bridge stays (it is how Pi extensions call MCP tools at command time); the view/search handling moves into a slimmed command handler. All mutation flows, model-drafting inference, UI collection prompts, and the delivery virtual model (settings, routing, timing) are deleted.

**Tech Stack:** TypeScript, Node built-ins, `node:test`, jiti, Pi extension API, Atlassian Remote MCP server via `lib/mcp-workflow-bridge.ts`. No new dependencies.

**Spec:** `docs/superpowers/specs/2026-10-09-jira-view-only-design.md`

## Global Constraints

- Style: tab indent, no semicolons, existing naming conventions.
- The MCP workflow bridge (`installMcpWorkflowBridge`, `McpExecution`) remains the only MCP access path.
- View and search behavior (output text, overlay options, normalization) must not change.
- No virtual model is registered at any point; no file is read from `~/.pi/agent/jira-delivery.json`.
- Run tests with `node --test extensions/jira/<file>.ts` from the repo root.

## Review Focus

- Unknown `/jira` verbs (e.g. `/jira create ...`) must show help, not error — pinned by parser test in Task 1.
- `/jira` with no args shows help — pinned in Task 1 and the entrypoint test in Task 4.
- View of a malformed MCP payload still raises a readable `JiraOutputError` — existing `jira.test.ts` cases must survive trimming (Task 3).
- Site selection with multiple Atlassian sites still prompts and caches the choice — existing `atlassian-client.test.ts` case survives trimming (Task 2).
- `/jira-delivery` must be absent after registration — new entrypoint assertion in Task 4.

---

### Task 1: Slim parser and types to view/search/help

**Files:**
- Modify: `extensions/jira/parser.ts`
- Modify: `extensions/jira/types.ts` (natural-language search stays per user decision: `ModelJson` and the JQL-conversion path survive)
- Test: `extensions/jira/jira.test.ts` (parser cases only in this task)

**Interfaces:**
- Consumes: nothing new.
- Produces: `parseJiraCommand(args: string): ParsedJiraCommand` where `ParsedJiraCommand = { action: "help" } | { action: "view"; key: string } | { action: "search"; text: string }`; `isIssueKey(value: string): boolean`; `JIRA_HELP` listing only view and search.

- [ ] **Step 1: Write the failing tests**

In `jira.test.ts`, replace the parser describe block with cases asserting:

```ts
parseJiraCommand("PROJ-123") // { action: "view", key: "PROJ-123" }
parseJiraCommand("view proj-7") // { action: "view", key: "PROJ-7" }
parseJiraCommand("search my open bugs") // { action: "search", text: "my open bugs" }
parseJiraCommand("") // { action: "help" }
parseJiraCommand("create PROJ-123 add a field") // { action: "help" }
parseJiraCommand("update PROJ-123 fix summary") // { action: "help" }
parseJiraCommand("comment PROJ-123 nice work") // { action: "help" }
parseJiraCommand("view") // { action: "help" }
parseJiraCommand("search") // { action: "help" }
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test extensions/jira/jira.test.ts`
Expected: FAIL — create/update/comment currently parse to non-help actions.

- [ ] **Step 3: Implement**

In `types.ts`: reduce `JiraAction` to `"help" | "view" | "search"` and `ParsedJiraCommand` to those three variants; delete `DraftPreview`, `CreateDraft`, `UpdateDraft`, `JiraDraftContext`, and the `*Proposal` types; keep `ModelJson`.
In `parser.ts`: keep help/shorthand/view/search cases and `isIssueKey`; delete the `create`, `update`, `comment` cases; rewrite `JIRA_HELP` to list only view and search and drop the "fixed MCP workflow request" phrasing in favor of "The server must be connected in /mcp."

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test extensions/jira/jira.test.ts`
Expected: PASS (workflow/client tests may still fail until Task 3 — in that case scope this check to the parser describe: `node --test --test-name-pattern "parser" extensions/jira/jira.test.ts` if the runner supports it, otherwise note the failing non-parser cases as expected).

- [ ] **Step 5: Commit**

```bash
git add extensions/jira/parser.ts extensions/jira/types.ts extensions/jira/jira.test.ts
git commit -m "refactor(jira): restrict parser and types to view, search, help"
```

### Task 2: Slim Atlassian client to view and search

**Files:**
- Modify: `extensions/jira/client.ts`
- Modify: `extensions/jira/atlassian-client.ts`
- Test: `extensions/jira/atlassian-client.test.ts`

**Interfaces:**
- Consumes: `McpExecution` from `../lib/mcp-execution.ts`, `AtlassianSession`/`JiraClientError` from `client.ts`, normalizers from `atlassian-results.ts`.
- Produces: `createAtlassianClient(execution: McpExecution, ui: JiraUi, session: AtlassianSession): JiraClient` with `JiraClient = { view(key: string): Promise<unknown>; search(jql: string): Promise<unknown> }`; `AtlassianSite`, `AtlassianSession` types unchanged.

- [ ] **Step 1: Write the failing tests**

In `atlassian-client.test.ts`, delete every create/update/comment/assignee/sprint describe block. Add one case asserting `client.create` is `undefined` and one asserting the `TOOLS` surface indirectly: calling `view` when the MCP execution lacks `getJiraIssue` throws `JiraClientError` mentioning the tool name (existing pattern). Keep all view/search/site-selection cases untouched.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test extensions/jira/atlassian-client.test.ts`
Expected: FAIL — `client.create` still exists as a function.

- [ ] **Step 3: Implement**

In `client.ts`: reduce `JiraClient` to `{ view, search }`; remove `CreateDraft`/`UpdateDraft` imports and the `CreateDraft`/`UpdateDraft` members.
In `atlassian-client.ts`: reduce `TOOLS` to `resources`, `view`, `search`; delete `resolveAssignee`, `rejectUnknown`, `labels`, `findAccountId`, `arrays` (verify `atlassian-results.ts` does not import it — it does not; `arrays` is local), and the `create`, `update`, `comment` implementations. Keep `record`, `safeSite`, `siteRows`, `getSite`, `call`, and the `normalize` wrapper.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test extensions/jira/atlassian-client.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add extensions/jira/client.ts extensions/jira/atlassian-client.ts extensions/jira/atlassian-client.test.ts
git commit -m "refactor(jira): reduce Atlassian client to view and search"
```

### Task 3: Replace workflow with a slim view/search handler; delete prompts, trim inference

**Files:**
- Modify: `extensions/jira/workflow.ts` (rewritten in place, same file name and export)
- Delete: `extensions/jira/prompts.ts`
- Modify: `extensions/jira/inference.ts` (keep only `convertNaturalLanguageToJql` and `ModelOutputError`)
- Test: `extensions/jira/jira.test.ts`

**Interfaces:**
- Consumes: `JiraClient` (Task 2), `parseJiraCommand`/`JIRA_HELP` (Task 1), `formatViewResult`/`formatSearchResult`/`parseViewResult`/`JiraOutputError` from `jira-output.ts`, `JiraIssueOverlay` from `jira-overlay.ts`.
- Produces: `createJiraCommandHandler(deps: { jira: JiraClient; convertJql?: typeof convertNaturalLanguageToJql; model?: (ctx: JiraWorkflowContext) => ModelJson | null }): (args: string, ctx: JiraWorkflowContext) => Promise<void>` where `JiraWorkflowContext = { hasUI: boolean; mode?: string; ui: JiraUi & { custom?: (factory: any, options?: any) => Promise<unknown> }; model?: unknown; modelRegistry?: any }`. Only `view` and `search` cases remain; unknown actions notify `JIRA_HELP`. Search keeps the natural-language flow verbatim (convert → notify interpretation+JQL → confirm → run).

- [ ] **Step 1: Write the failing tests**

In `jira.test.ts`, delete all create/update/comment and draft-inference test blocks. Keep view, overlay, and the natural-language JQL conversion tests. Add:

```ts
// handler with action "create" notifies JIRA_HELP text and never calls jira
// handler notifies JIRA_HELP when args parse to help and hasUI is false path errors as today
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test extensions/jira/jira.test.ts`
Expected: FAIL — unknown actions currently fall through the switch silently.

- [ ] **Step 3: Implement**

Rewrite `workflow.ts`: keep `JiraWorkflowContext` (minus `sessionManager`, `preHandoffContext`), the `notify`/`text` helpers, `productionModel`, `modelFor`, and the try/catch known-error mapping (`JiraClientError`, `JiraOutputError`, `ModelOutputError`). The handler switch keeps `help`, `view` (overlay branch verbatim), and `search` verbatim from today (convert NL → notify → confirm → notify results). Trailing `default: notify(ctx, JIRA_HELP)`. Delete `recentJiraContext`, `recentContext`, and all draft-related code.
Delete `prompts.ts`; trim `inference.ts` to `convertNaturalLanguageToJql` and `ModelOutputError` (delete `draftCreateFields`, `draftUpdateFields`, `draftComment`, `inferCreateFields`, and the `request`/`references` helpers).

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test extensions/jira/jira.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add -A extensions/jira
git commit -m "refactor(jira): view/search-only command handler; drop prompts and inference"
```

### Task 4: Slim index.ts and delete delivery modules

**Files:**
- Modify: `extensions/jira/index.ts`
- Delete: `extensions/jira/delivery-settings.ts`, `delivery-settings.test.ts`, `delivery-routing.ts`, `delivery-routing.test.ts`, `delivery-timing.ts`, `delivery-timing.test.ts`, `delivery-resume.test.ts`
- Test: `extensions/jira/jira-entrypoint.test.ts`

**Interfaces:**
- Consumes: `installMcpWorkflowBridge`, `createAtlassianClient`, `createJiraCommandHandler`. `recentJiraContext` was deleted in Task 3 and JQL conversion never used session context, so the bridge request payload drops `sessionContext` entirely and `JiraRequest` becomes `{ args: string }`.
- Produces: `registerJiraExtension(pi, options?): Promise<void>` and default export. Options object becomes empty (drop `settingsPath` and `now`); keep the parameter for API stability, ignored.

- [ ] **Step 1: Write the failing tests**

In `jira-entrypoint.test.ts`: delete all delivery settings/virtual-model/timing cases. Keep the bridge round-trip view case. Add assertions after registering:

```ts
// pi registered commands include "jira" but not "jira-delivery"
// registering with a stray jira-delivery.json on disk never reads it (no settings error notify on session_start)
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test extensions/jira/jira-entrypoint.test.ts`
Expected: FAIL — `jira-delivery` is still registered.

- [ ] **Step 3: Implement**

Rewrite `index.ts`: keep `unlink`? — no; drop `node:fs/promises`, `node:os`, `node:path` imports, `getSupportedThinkingLevels`, and every `delivery-*` import. Keep `installMcpWorkflowBridge`, `createAtlassianClient`, `createJiraCommandHandler`. The bridge registration keeps `onClear: () => session.clear()` and drops `onTicketEvent`/`onExecutionEvent` and the `JiraRequest.sessionContext` field. Delete the settings block, `registerWrapper`, the entire `jira-delivery` command, and `DeliveryTimings`. The `/jira` command handler keeps the `hasUI` guard, help shortcut, `integration.enqueue({ args })`, and `pi.sendUserMessage(...)` — with the delivery message builder gone, what should the follow-up message be? **Decision:** enqueueing a bridge request already triggers execution; the sendUserMessage follow-up existed to route through the delivery model. Without it, notify nothing and rely on the bridge execution (verify against `jira-entrypoint.test.ts`'s existing round-trip case; if that case shows the message is required to trigger the run, keep a plain `pi.sendUserMessage("Run the queued Jira request.", { deliverAs: "followUp" })` — follow the test's evidence).

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test extensions/jira/jira-entrypoint.test.ts && node --test extensions/jira/jira.test.ts && node --test extensions/jira/atlassian-client.test.ts`
Expected: PASS, all suites.

- [ ] **Step 5: Commit**

```bash
git add -A extensions/jira
git commit -m "refactor(jira): remove jira-delivery feature and slim entrypoint to view/search"
```

### Task 5: Final verification and docs

**Files:**
- Modify: `README.md` (only if it mentions `/jira-delivery` or jira mutations)
- Test: full suite

**Interfaces:** none.

- [ ] **Step 1: Grep for stragglers**

Run: `rg -n "jira-delivery|DeliveryTimings|delivery-settings|draftCreateFields|CreateDraft|jira-delivery.json" extensions/ README.md docs/superpowers/plans docs/superpowers/specs --glob '!2026-10-09-jira-*'`
Expected: no hits outside dated historical plan/spec docs and the new spec/plan pair.

- [ ] **Step 2: Run the whole extension suite**

Run: `node --test extensions/jira/`
Expected: PASS

- [ ] **Step 3: Manual smoke in a running Pi**

- `/jira <real-key>` opens the overlay; `/jira search <jql>` lists results; `/jira create x` shows help; the model picker contains no jira-delivery model.

- [ ] **Step 4: Commit**

```bash
git add -A
git commit -m "docs(jira): update docs for view-only extension"
```
