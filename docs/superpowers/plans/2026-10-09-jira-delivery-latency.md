# Jira Delivery Latency Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Route verified Jira bridge delivery to the same model with thinking off, without a manual model reset after Jira.

**Architecture:** A persisted, opt-in virtual-model definition wraps one physical model. Runtime-owned pending-ticket inspection qualifies delivery requests; all other requests preserve their requested reasoning. Bounded local timing separates dispatch wait, delivery, and first-call overhead.

**Tech Stack:** Existing TypeScript, Node built-ins, node:test, jiti, Pi public extension and virtual-model APIs; no new dependencies.

**Spec:** `docs/superpowers/specs/2026-10-09-jira-delivery-latency-design.md`

## Global Constraints

- Same physical model for every wrapper route; no global thinking toggle or model restoration around queued commands.
- Keep existing nested drafting reasoning (`low`) and permission/confirmation/replay semantics.
- Keep follow-up delivery while busy; do not interrupt an active agent.
- Persist only model identity and wrapper display/capability metadata, never prompts, credentials, ticket IDs, or issue inputs.
- No live Jira writes; benchmark claims require measurements, not assumptions.
- Use the running Pi 1.1.0 public types, not older root dependency declarations, as the API authority.

## Review Focus

- Unrelated user input after a queued Jira request must not accidentally use thinking off (Task 2).
- Retry after ticket consumption must not qualify or replay work (Tasks 1–2).
- A wrapper must resolve on startup/resume before selection restoration, not only after session_start (Task 3).
- Cancelling, reload, or switching session must not leave timing state or require model restoration (Tasks 1, 3–4).
- Direct drafting must retain explicit low reasoning rather than inherit delivery off (Tasks 2–4).

## Files and ownership

- Modify `extensions/lib/mcp-workflow-registry.ts` and tests: non-consuming membership and optional neutral lifecycle observers.
- Modify `extensions/lib/mcp-workflow-bridge.ts` and tests: expose membership/observer registration, execution and nested-call milestones.
- Create `extensions/jira/delivery-routing.ts` and `.test.ts`: exact message parsing and pure route choice.
- Create `extensions/jira/delivery-settings.ts` and `.test.ts`: validated local configuration, atomic persistence, wrapper registration metadata.
- Create `extensions/jira/delivery-timing.ts` and `.test.ts`: bounded private measurements and redacted diagnostic aggregates.
- Modify `extensions/jira/index.ts`, `jira-entrypoint.test.ts`, and `README.md`: setup command, registration, delivery construction, timing wiring and help.

### Task 1: Pending-ticket inspection and lifecycle seams

**Interfaces:** Add `WorkflowRegistry.hasPending(id: string, integration: string): boolean`, exposed as the same method on the installed bridge. Extend registration options with `onTicketEvent?: (event: { id: string; phase: 'enqueued' | 'consumed' | 'expired' | 'cleared' }) => void`. Extend bridge registration with `onExecutionEvent?: (event: { id: string; phase: 'started' | 'firstCall' | 'completed' | 'failed' }) => void`. Observers receive no input payload. Observer failures must never fail a workflow or skip deletion/cleanup. `firstCall` means the first actual nested executeTool invocation, not an attempted unavailable call.

- [ ] **Step 1: Add failing tests** named `inspection preserves single consumption`, `inspection rejects foreign expired and cleared tickets`, `observer errors do not change execution`, and `execution milestones occur once`. Assert the five-minute expiry boundary, replay rejection, missing-tool failure, no firstCall on early cancellation, and lifecycle invalidation during a nested call.
- [ ] **Step 2: Run** `node --test extensions/lib/mcp-workflow-registry.test.ts extensions/lib/mcp-workflow-bridge.test.ts`; expect new API assertions to fail.
- [ ] **Step 3: Implement interfaces** in the registry and bridge without changing TTL 300000 ms, capacity 32, concurrency policy, or permission/error checks. Do not expose pending payloads. Dispatch clear/expiry observations before dropping private timing references; keep observers synchronous and guarded.
- [ ] **Step 4: Run** the same tests; require zero failures and unchanged single-use behavior.
- [ ] **Step 5: Commit** as `feat: expose safe MCP workflow delivery observations`.

### Task 2: Verified same-model routing

**Interfaces:** Export `buildJiraDeliveryMessage(id: string): string`, retaining the existing exact message text; `parseJiraDeliveryMessage(messages: readonly Message[]): string | undefined`, accepting only the latest user message consisting solely of that text (string or a single text block); and `routeJiraDelivery(request: ModelRouteRequest, physical: Model<Api>, hasPending: (id: string) => boolean, onDelivery?: (id: string) => void): ModelRoute`.

**Decision:** Only reasons `user` and `retry` qualify. Request signal must not be aborted. Require exact fixed message shape plus pending Jira ownership; reject extra text/blocks. Always return the bound physical target. Return `thinkingLevel: 'off'` only for verified delivery; otherwise return `request.thinkingLevel`. Never use previous/failed thinking as the normal preference because it may be the delivery's off value. No router state or transcript rewriting is needed.

- [ ] **Step 1: Add failing pure tests** for valid pending delivery, forged text, foreign ticket, expired/consumed ticket, extra blocks, newest unrelated user message, aborted request, continuation, retry before/after consumption, and direct drafting. Assert physical model identity is unchanged and normal `high` returns after a delivery `off`; direct request with `low` stays low. Classification never calls consume or a Jira tool.
- [ ] **Step 2: Run** `node --test extensions/jira/delivery-routing.test.ts`; expect missing module/new function failures.
- [ ] **Step 3: Implement routing helper** and message builder. Diagnostic callback runs only for a qualifying route and cannot change its result if it throws.
- [ ] **Step 4: Run** routing plus registry/bridge tests; require zero failures.
- [ ] **Step 5: Commit** as `feat: route verified Jira delivery with reasoning off`.

### Task 3: Durable opt-in wrapper and one-time activation

**Interfaces:** `DeliverySettings = { version: 1; target: { provider: string; id: string }; capabilities: { name: string; thinkingLevels: ModelThinkingLevel[]; contextWindow: number; maxTokens: number; input: ('text' | 'image')[] } }`. `readDeliverySettings(path: string): Promise<DeliverySettings | undefined>` validates bounded JSON; missing file is disabled, invalid data produces a safe notification and no registration. `writeDeliverySettings(path: string, settings: DeliverySettings): Promise<void>` uses atomic replacement with restrictive permissions. Settings path: `~/.pi/agent/jira-delivery.json`. Export `registerJiraDeliveryModel(pi: ExtensionAPI, settings: DeliverySettings, dependencies: { hasPending(id: string): boolean; onDelivery(id: string): void }): void`.

**Decision:** Fixed wrapper provider/id `jira-delivery/same-model`. Read saved settings in the asynchronous Jira extension factory and register before it returns, so reload/resume can resolve the selected wrapper. Find the physical target in route context via `modelRegistry.find`; reject missing targets and virtual targets without silently selecting another model. Copy supported levels with `getSupportedThinkingLevels(model)` from `@earendil-works/pi-ai`; never offer unsupported levels.

Add `/jira-delivery enable` for one-time setup: capture the currently selected physical model and capability metadata, persist config, register wrapper, then select it through `pi.setModel`. Preserve current thinking through `pi.getThinkingLevel`/`setThinkingLevel` at this explicit setup boundary only. If setModel returns false, report activation failure; do not claim enabled selection. If already on this wrapper, enable is idempotent. Reject other virtual models with an actionable instruction to select a physical model first. `/jira-delivery disable` explicitly selects the configured physical model, preserves thinking, removes settings only after successful selection, and unregisters wrapper. These setup commands are user-requested selection changes, not temporary changes during Jira execution.

- [ ] **Step 1: Add failing settings/entrypoint tests** for valid config, absent/malformed/oversized config, atomic write failure, startup registration before factory resolves, saved selection reload, enable/disable idempotence, missing target, another virtual target, failed authentication/selection, and physical model manually selected later. Verify Jira itself never calls setModel or setThinkingLevel.
- [ ] **Step 2: Run** `node --test extensions/jira/delivery-settings.test.ts extensions/jira/jira-entrypoint.test.ts`; expect new registration/commands to fail.
- [ ] **Step 3: Implement settings, registration and commands** with the Task 2 route helper, Task 1 pending inspection, and safe config error messages. Document one-time `/jira-delivery enable` as the convenient wrapper selection; never require `/model` after a Jira command. Do not edit Pi's global settings file. Use test-injected paths to avoid altering real user settings.
- [ ] **Step 4: Verify through a minimal Pi SDK/resource-loader test** that factory registration precedes saved model restoration. If the public lifecycle cannot satisfy this, stop and report the exact blocker rather than adding private runner hooks. Run settings, routing and entrypoint tests with zero failures.
- [ ] **Step 5: Commit** as `feat: persist opt-in same-model Jira delivery wrapper`.

### Task 4: Bounded timings, regression gate and documentation

**Interfaces:** `DeliveryTimings` accepts injected monotonic `now` and exposes `enqueue(id: string, busy: boolean): void`, `route(id: string): void`, `mark(id: string, phase: 'started' | 'firstCall' | 'completed' | 'failed'): void`, `drop(id: string): void`, `clear(): void`, and `summary(): string`. No summary includes IDs or payloads. Retain at most 32 pending records and 32 completed samples, with pending expiry matching ticket expiry; clear on lifecycle changes. Keep the first route timestamp across retries. Count failed/unexecuted records separately from successful samples.

**Decision:** Diagnostics are opt-in on `/jira-delivery timing` (and reset via `/jira-delivery timing reset`), with count and median milliseconds per interval. Name enqueue→route `dispatch wait`, not exact queue time; separate initially busy/idle groups. Route→bridge is delivery latency; bridge→first actual nested call is setup overhead. A warm cache/no metadata workflow with no nested call has no first-call interval, not zero. Hook private timestamps into the entrypoint/route and neutral Task 1 observer callbacks; no awaited work in routing or nested-call dispatch.

- [ ] **Step 1: Add failing fake-clock tests** asserting intervals for known times, retry timestamp stability, zero duration validity, expiry/clear/cancel/error behavior, record caps, no-call behavior, busy grouping, and redaction. Extend entrypoint end-to-end tests: enable once, execute two Jira workflows with a normal turn between them; selected wrapper and normal thinking never require restoration, writes still occur only after confirmation once.
- [ ] **Step 2: Run** `node --test extensions/jira/delivery-timing.test.ts extensions/jira/jira-entrypoint.test.ts`; expect new diagnostics/tests to fail.
- [ ] **Step 3: Implement timing and update README** with setup, fixed physical target, preserved drafting behavior, disable/diagnostics commands, resume behavior, model capability clamping, and the remaining busy-queue/context/provider latency. Do not promise measured speedups.
- [ ] **Step 4: Discover all extension test files** using `rg --files extensions | rg '\.test\.(ts|mjs)$'` and run Node tests against that explicit list. Record unrelated baseline failures rather than dropping them. Also run the focused Jira/bridge suite and `git diff --check`; require zero regressions. No live Jira writes. An optional live-read timing comparison requires separate authorization; otherwise report speedup unmeasured.
- [ ] **Step 5: Commit** as `feat: add private Jira delivery latency diagnostics`.
- [ ] **Step 6: Obtain independent whole-branch review** using the chosen execution method; export exact committed diffs for read-only reviewers. Address evidenced findings and rerun gates. Report test results and limitations, then ask how to integrate the branch.

## Plan self-review

All spec requirements map to Tasks 1–4. No global model/thinking mutation happens during delivery; setup alone changes selection. Persisted factory-time wrapper registration avoids ephemeral target closures. Direct drafting reasoning, expiry, foreign/forged input, retries, cancellation, reload, permission hooks and no-reset behavior have explicit tests. Timings are diagnostic, bounded and payload-free. Potential SDK/lifecycle incompatibility is a stop gate, not permission for a private fallback.
