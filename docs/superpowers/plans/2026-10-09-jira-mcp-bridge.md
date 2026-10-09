# Jira MCP Bridge Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace TWG with the configured Atlassian MCP server while keeping `/jira` deterministic and providing a reusable workflow bridge.

**Architecture:** A request-ID-only tool resumes trusted, queued workflows using Pi's supported nested tool executor. A reusable registry owns single-use tickets; a Jira adapter maps typed operations to Atlassian tools and normalizes responses. The slash command returns before bridge execution; the model delivers only an opaque ID.

**Tech Stack:** TypeScript, Node built-ins (`node:test`, `node:assert/strict`, `node:crypto`), TypeBox, Pi extension APIs, jiti for Pi imports in tests. No new runtime dependencies.

**Spec:** `docs/superpowers/specs/2026-10-09-jira-mcp-bridge-design.md`

## Global Constraints

- Preserve `/jira` parsing, manual prompts, AI drafting, editable previews, final write confirmations, search/JQL confirmation, and the TUI issue overlay.
- Use the existing `atlassian` MCP server; no new connection, CLI, private runner API, or OAuth management.
- The model is a delivery mechanism only; it cannot choose operations, replace stored arguments, or authorize writes.
- Single-use, session-scoped, expiring requests; clear on lifecycle changes; never retry a mutation automatically.
- Unsupported fields fail before mutation, never produce a partial update.
- Leave historical specs/plans unchanged; all automated verification uses mocks, never real Jira writes.

## Review Focus

- Aborted or delayed delivery must not run requests after their owning session changes (Task 1/2).
- A permission denial returned as `isError: true`, not a thrown exception, must block further calls (Task 3).
- Duplicate site/user display names must not cause selection of the wrong identity (Task 3).
- Structured/text MCP envelopes and empty successful search results must remain distinct from malformed output (Task 3).
- Concurrent `/jira` deliveries must not interleave interactive prompts or replay writes (Task 2/4).

## File Structure

- `extensions/lib/mcp-workflow-registry.ts`: generic typed registry, single-use ticket ownership and expiration.
- `extensions/lib/mcp-workflow-bridge.ts`: one-per-runtime tool installation, integration registration, executor and lifecycle wiring.
- `extensions/lib/mcp-workflow-registry.test.ts`, `extensions/lib/mcp-workflow-bridge.test.ts`: registry and Pi-boundary tests.
- `extensions/jira/client.ts`: provider-neutral client, executor types, safe error class.
- `extensions/jira/atlassian-results.ts`: protocol unwrapping and rendering-envelope normalization.
- `extensions/jira/atlassian-client.ts`: site/user resolution and exact Jira operation mapping.
- `extensions/jira/atlassian-client.test.ts`: mocked MCP contract tests.
- `extensions/jira/workflow.ts`: existing deterministic handler, formatted for maintainability, with required injected Jira client.
- `extensions/jira/index.ts`: small command/bridge registration entry point.
- Modify `extensions/jira/types.ts`, `parser.ts`, `jira.test.ts`, and `README.md`; remove `extensions/jira/twg.ts`.

---

### Task 1: Single-use workflow registry

**Files:** Create `extensions/lib/mcp-workflow-registry.ts`, `.test.ts`, and `extensions/lib/mcp-execution.ts`.

**Interfaces:** Export `WorkflowRegistry` with `register<T>(name: string, run: (request: T, execution: McpExecution) => Promise<void>): WorkflowHandle<T>`, `consume(id: string, execution: McpExecution): Promise<void>`, and `clear(): void`. `WorkflowHandle<T>` exposes `enqueue(request: T): string`. Define `McpExecution` in `extensions/lib/mcp-execution.ts` as `{ hasTool(name: string): boolean; call(name: string, args: Record<string, unknown>): Promise<unknown> }`; the Jira client imports this shared type. Registry accepts injected clock and ID generator for tests; production uses `randomUUID`. TTL 5 minutes, maximum 32 pending entries. Reject capacity overflow rather than dropping a request silently.

- [ ] **Step 1: Write failing registry tests.** Assert two registered integrations receive only their stored input; duplicate registration throws; unknown/expired IDs never invoke a callback; consume deletes before invoking, including when callback throws; the same ID concurrently consumed runs once; TTL boundary `now >= expiresAt` fails; enqueue prunes expired tickets; 33rd live ticket fails; `clear` invalidates all tickets.
- [ ] **Step 2: Run** `node --test extensions/lib/mcp-workflow-registry.test.ts`. Expect missing-module failure.
- [ ] **Step 3: Implement registry and execution interface.** Store callback/input privately, never accept a caller-supplied payload during consume. No timers or persisted storage. Use runtime-owned registry instances.
- [ ] **Step 4: Run registry tests.** Expect all pass.
- [ ] **Step 5: Commit** registry, tests, and shared execution interface with message `feat: add single-use MCP workflow registry`.

### Task 2: Supported Pi tool bridge

**Files:** Create `extensions/lib/mcp-workflow-bridge.ts` and `.test.ts`; consume the shared execution type from `extensions/lib/mcp-execution.ts`.

**Interfaces:** `installMcpWorkflowBridge(pi: ExtensionAPI): { register<T>(name: string, run: (request: T, execution: McpExecution) => Promise<void>): WorkflowHandle<T> }`. Cache installations in a module-local `WeakMap<ExtensionAPI, ...>`; distinct runtimes do not share state. Register `mcp_workflow_bridge` with schema `Type.Object({ requestId: Type.String() }, { additionalProperties: false })`, direct exposure, and no arbitrary tool/operation arguments. Import `McpExecution` from `extensions/lib/mcp-execution.ts`.

- [ ] **Step 1: Write failing bridge tests using jiti and a fake ExtensionAPI.** Two installers on the same API register one tool; separate APIs isolate tickets. Invoke captured `execute` with mocked tool context: exact registered names are checked; nested `executeTool` receives arguments and signal. Simulate session start/shutdown/switch/fork and verify queued IDs become invalid; examine actual Pi lifecycle declarations before selecting event names. Simulate lifecycle change during a workflow and assert further executor calls fail. Concurrency: second active workflow is refused with a safe retry message rather than interleaving dialogs. Wrong schemas/unknown IDs cannot reach nested tools.
- [ ] **Step 2: Run** `node --test extensions/lib/mcp-workflow-bridge.test.ts`. Expect missing bridge module failure.
- [ ] **Step 3: Implement bridge.** In tool execution, check abort and owning-session generation before every nested call. Build the restricted executor from current `ctx.tools` and `ctx.executeTool`; recognize `AgentToolCallOutcome` error flags and use safe errors without provider response dumps. Avoid snapshotting startup MCP tools because they connect asynchronously. Use lifecycle clearing and current session identity checks; reload creates a fresh registry. Return standard Pi tool result content/details; do not expose issue payloads or request registry contents. Clear site caches through an integration reset hook: add `reset?: () => void` to registration if required.
- [ ] **Step 4: Run registry and bridge tests.** Expect all pass; use installed Pi type declarations to verify tool execute signature and nested outcome shape.
- [ ] **Step 5: Commit** with message `feat: add extensible MCP workflow delivery bridge`.

### Task 3: Atlassian Jira adapter

**Files:** Create `extensions/jira/client.ts` (complete), `atlassian-results.ts`, `atlassian-client.ts`, and `atlassian-client.test.ts`.

**Interfaces:** `JiraClient` exposes `view(key: string): Promise<unknown>`, `search(jql: string): Promise<unknown>`, `create(draft: CreateDraft): Promise<unknown>`, `update(draft: UpdateDraft): Promise<unknown>`, `comment(key: string, body: string): Promise<unknown>`. Export `JiraClientError`. `createAtlassianClient(execution: McpExecution, ui: JiraUi, session: AtlassianSession): JiraClient`; session stores selected `{ id, url }` and has `clear(): void`. `unwrapMcpResult(value: unknown): unknown` prefers `structuredContent`, otherwise parses a JSON text content block; rejects protocol errors or malformed JSON. `normalizeIssue(value: unknown, siteUrl: string): Record<string, unknown>` flattens `fields`, retaining top-level key and derived browse URL. Search returns `{ data: { items: [...] } }`; view returns `{ data: { item: ... } }`; mutation results carry the affected issue key, not an invented summary.

- [ ] **Step 1: Write failing protocol/site tests.** Structured and text envelopes yield the same parsed payload; errors and non-JSON text reject safely; empty `issues: []` search formats as no results while missing `issues` rejects. Sole Jira-scoped resource is selected; zero fails; multiple resources prompt with IDs/URLs included in labels; cancellation calls no issue tool; same display names select exact IDs; cached site clears on reset.
- [ ] **Step 2: Run** `node --test extensions/jira/atlassian-client.test.ts`. Expect missing-module failure.
- [ ] **Step 3: Implement protocol normalization and site discovery.** Only HTTPS accessible resource URLs supply browse links. Request `responseContentFormat: "markdown"`, include `comment` in view fields to retain comment UI. Recognize Pi nested outcomes and raw MCP envelopes without silently treating an error as data. Missing tools direct users to `/mcp`.
- [ ] **Step 4: Add operation/identity/metadata tests.** Assert exact calls to `mcp__atlassian__getJiraIssue`, `searchJiraIssuesUsingJql` (`maxResults: 50`, the MCP schema's supported minimum; normalize visible results to the prior 20-item limit, `searchResultMode: "issues"`), `createJiraIssue`, `editJiraIssue`, and `addCommentToJiraIssue`. Create maps project/type/summary/Markdown description, parent, priority `{ name }`, comma-separated labels array, and resolved account ID; rationale is absent. Updates map fields and reject key-only drafts. Mock `lookupJiraAccountId` candidates: unique match, ambiguous selection, duplicate names, cancellation, and zero candidates. `me` resolves through current-user info. Assignee IDs must come from resolved identity data, not arbitrary name-as-ID guessing. Permission denial/abort invokes no further calls; unknown remote mutation outcomes are not retried.
- [ ] **Step 5: Run operation tests and see expected assertions fail, then implement mapping.** Inspect actual tool schemas with codemode `describeTool`, without calling Jira writes. Support only known draft properties. Use read-only metadata calls for optional fields. Sprint mapping must prove a unique custom field and allowed numeric sprint ID from available metadata; otherwise throw `Sprint updates are unavailable through the configured MCP metadata.` before `editJiraIssue`. Test unsupported/ambiguous metadata yields zero mutations and no dropped fields. Resolve all needed fields before the single mutation call.
- [ ] **Step 6: Run** `node --test extensions/jira/atlassian-client.test.ts extensions/lib/*.test.ts`. Expect pass.
- [ ] **Step 7: Commit** with message `feat: add Atlassian MCP Jira client`.

### Task 4: Wire deterministic /jira and retire TWG

**Files:** Create `extensions/jira/workflow.ts`; modify `index.ts`, `types.ts`, `parser.ts`, `jira.test.ts`, `README.md`; delete `twg.ts`.

**Interfaces:** Export `createJiraCommandHandler(deps: { jira: JiraClient; ...existing inference overrides }): (args: string, ctx: JiraWorkflowContext) => Promise<void>` from `workflow.ts`, and preserve exported test access if needed. `JiraWorkflowContext` retains existing UI/model/session members. Entry point registers `jira` integration with stored `{ args: string; sessionContext: string }`; bridge callback uses its live `ExtensionToolContext` for UI/model runtime, creates the MCP client, and invokes the deterministic handler. The pre-handoff session text is snapshotted before delivery to avoid drafting against the bridge message. No workflow context or Jira payload is included in delivery messages. `/jira help` is immediate and does not queue.

- [ ] **Step 1: Adapt existing workflow tests to injected `jira` clients and add failing entrypoint tests.** Mock Pi registration/sendUserMessage: `/jira PROJ-1` returns before any MCP call; delivery contains only opaque ID and fixed instructions; executing that ID runs the original stored request. Additional caller fields cannot replace args. Help and non-interactive rejection do not request delivery. Verify callback preserves overlay dimensions and non-TUI notifications.
- [ ] **Step 2: Run** `node --test extensions/jira/jira.test.ts`. Expect integration/rename assertions fail before implementation.
- [ ] **Step 3: Move/format workflow handler and wire entrypoint.** Replace only backend dependency/error references; retain UI sequencing and model validation. Capture pre-handoff session text before delivery so the delivery turn does not contaminate drafting context; use the live model runtime and UI from the bridge tool context instead of storing stale context handles. Send a request-ID-only instruction through `pi.sendUserMessage`, using documented delivery behavior for busy sessions rather than dropping a queued request. Do not await execution or expose general bridge inputs. Session reset clears Atlassian site cache. Remove TWG code/types, update help and README to `/mcp` connection/sign-in and model-mediated delivery. Historical docs remain unchanged.
- [ ] **Step 4: Add regression tests for all write paths.** Manual create/update/comment and instructed create/update/comment each send exactly one confirmed operation. Edit uses edited values; preview cancel, editor cancel, optional-field cancel, final-confirm decline, invalid model output, failed issue read, stale ticket, bridge replay, and concurrent bridge refusal send zero writes. Search decline sends zero search calls. Issue data containing tool-like instructions cannot change stored operation or bypass confirmation. Confirm tests use truly undefined cancellation responses, not a mock that substitutes a default editor value.
- [ ] **Step 5: Run** `node --test extensions/jira/*.test.ts extensions/lib/*.test.ts`. Expect pass.
- [ ] **Step 6: Commit** with message `feat: migrate deterministic Jira command to MCP workflows`.

### Task 5: Whole-package verification and review

**Files:** No intended product changes; fix only demonstrated defects in the preceding tasks and update this plan's checkboxes.

- [ ] **Step 1: Discover all tests** with `rg --files extensions | rg '\.test\.ts$'`; run `node --test` with that explicit file list. Record baseline/environment failures separately from regressions; do not claim all pass if any fail.
- [ ] **Step 2: Verify migration** with `rg -n 'twg|Twg|spawnTwg' extensions/jira README.md`; expect no active TWG references. Run `git diff --check` and inspect the branch diff against its starting commit.
- [ ] **Step 3: Exercise a mocked end-to-end command → delivery → tool → MCP call** and assert the command does not deadlock, read/UI rendering succeeds, and a confirmed write occurs only once. Do not perform a live write; optional live read requires separate authorization.
- [ ] **Step 4: Obtain independent branch review** using the execution method selected by the user; focus on request replay, lifecycle invalidation, MCP failure envelopes, mutation permission hooks, and unsupported-field behavior. Verify fixes with the relevant tests.
- [ ] **Step 5: Report verification evidence and integration choices.** State remaining limitations explicitly: model delivery required, MCP connection needed, and unsupported sprint metadata fails closed.

## Plan self-review

All spec sections map to Tasks 1–5. Registry ownership, bridge extensibility, lifecycle invalidation, exact MCP mapping, UI preservation, safe failures, TWG removal, and review-focus cases have explicit tests. Shared types live outside Jira from Task 1 onward. No task uses an undocumented command-to-MCP API or requires live writes.
