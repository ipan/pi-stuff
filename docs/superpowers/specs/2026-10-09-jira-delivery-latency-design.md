# Jira delivery latency optimization

## Intent and approval boundary

Reduce the delay before `/jira` begins MCP work. The user chose the same physical model with thinking off for delivery, rather than switching to a faster model. They require no manual `/model` restoration after using `/jira`.

Use an opt-in virtual-model wrapper selected once when enabling the optimization. It stays selected across Jira and ordinary conversation; no per-command selection or restoration is needed. This one-time setup requirement must be made explicit. This spec does not authorize implementation until the user reviews it and the implementation plan.

## Constraints

- Keep the configured Atlassian MCP connection and supported nested tool executor.
- Do not call MCP directly from command handlers or capture private runner internals.
- Preserve confirmations, session invalidation, ticket expiry, single consumption, and mutation failure semantics.
- Keep the physical model unchanged between delivery and ordinary requests.
- Do not globally toggle thinking settings around an asynchronous queued message.
- Keep existing Jira drafting behavior: its separate nested model request currently specifies low reasoning. Delivery optimization must not change that request.
- Queue as a follow-up when the agent is busy. Do not interrupt unrelated work to improve latency.

## Alternatives

1. Recommended: same-model virtual wrapper that returns thinking off only for a verified pending delivery request. Maintains the selected thinking level for all other requests without restoration races.
2. Temporarily set session thinking off and restore later. Rejected: queued work, unrelated turns, cancellation, and session changes make restoration fragile.
3. Direct command execution. Not available through the installed public command context; would require a Pi API enhancement.

## Routing design

Register an opt-in wrapper bound to a concrete physical model. The physical target is fixed for that wrapper, not inferred from the latest assistant response. Virtual targets are not supported. Expose the underlying model's supported thinking levels so the user's normal reasoning preference remains selectable.

The user selects the wrapper once. Selecting a different physical model later intentionally disables this optimization; no extension silently overrides that choice. Reload/resume must re-register wrapper definitions needed to resolve the saved selection. The implementation plan must choose a deterministic, durable registration mechanism from public APIs; do not rely on an ephemeral closure containing a formerly selected model.

For each request:

- On user delivery requests or their retries, recognize the exact fixed bridge message shape and check its ticket against runtime-owned pending registry state, including expiry and Jira integration ownership.
- Only matching, still-pending Jira tickets qualify for thinking off. Matching prompt text alone is insufficient.
- Ticket inspection is read-only: never consume or expose stored inputs while routing.
- Route ordinary conversation, continuation requests, and direct nested model requests to the same physical model with the requested thinking level.
- Keep failed-delivery retries off only while the verified ticket remains pending. Never recreate a consumed ticket or automatically repeat a workflow.
- If routing metadata is unavailable or ambiguous, use normal reasoning rather than relaxing the workflow's safety boundary.

The bridge continues to consume the ticket and execute the deterministic workflow. Its existing tool validation and permission hooks remain authoritative. The optimization changes reasoning effort, not authorization or operation selection.

## Measurement

Use monotonic timing associated with private ticket metadata. Record command enqueue, delivery request routing, bridge execution start, and first nested MCP call. Report queue/dispatch wait separately from route-to-bridge latency and bridge-to-first-call overhead; do not describe all enqueue-to-routing time as busy-queue time without an idle/busy signal.

Metrics must not include issue keys, command arguments, prompts, user identities, or ticket IDs in exported output. Keep storage bounded and clear it on lifecycle changes and expiry. A help/cancelled/unexecuted command must not create misleading success measurements. Provide opt-in diagnostic summaries rather than persistent notifications for every call.

Timing instrumentation must not insert awaited network work into the delivery path. Measurements establish observed improvements; no numerical speedup is promised before testing.

## Components

- Registry: safe pending-ticket ownership/expiry inspection and minimal timing metadata or a separate bounded metadata store.
- Jira entrypoint: enqueue timestamps and stable delivery message construction/recognition.
- Routing helper: physical-model wrapper registration and pure request classification.
- Bridge: execution and first nested-call timestamps without changing call semantics.
- README: one-time enablement, no restoration after Jira, limitations, and timing diagnostics.

Keep reusable bridge behavior integration-neutral; Jira-specific classification belongs in Jira code. Do not change unrelated model routing extensions or MCP exposure settings.

## Verification

Mock routing and workflow boundaries; no live Jira writes.

- Valid pending Jira delivery routes to the same physical model with thinking off.
- Ordinary turns retain selected reasoning before and after Jira; direct AI drafting keeps existing behavior.
- Forged delivery text, foreign integration tickets, expired/consumed IDs, and session-cleared state do not qualify.
- Retry, cancellation, busy follow-up queueing, reload, and saved wrapper selection do not require model restoration.
- Existing write confirmations, replay protection, and all Jira/MCP regression tests remain passing.
- Fake-clock timings distinguish intervals and clear safely; diagnostics contain no payloads or IDs.
- Compare observed route-to-bridge latency with normal reasoning under comparable conditions before claiming improvement.

## Limitations

A model round trip is still required. Thinking off may still be clamped by the physical model's capabilities. Follow-up delivery waits behind an active agent run. Large conversation context and provider latency can remain substantial. The opt-in wrapper requires one-time selection, but `/jira` never requires a subsequent manual model reset.
