# Deterministic /jira workflows through an extensible MCP bridge

## Intent and approved constraints

Replace the removed TWG CLI backend with the existing authenticated Atlassian MCP server. Preserve `/jira` parsing, manual prompts, AI drafting, editable previews, final write confirmations, search/JQL confirmation, and the TUI issue overlay. The user explicitly requires deterministic workflows and a bridge extensible to future integrations.

Do not reinstall TWG, create another MCP connection, manage OAuth credentials, change historical design documents, or give the model control over operation selection or authorization.

## Runtime boundary

Pi command contexts do not expose `executeTool`; tool execution contexts do. `/jira` therefore cannot call MCP directly through a supported command API.

Use a registered bridge tool and an in-memory request registry. `/jira` parses/validates its input and queues a request under an unpredictable opaque ID. It sends a narrowly scoped instruction asking the model to invoke the bridge with that ID, then returns immediately. Do not await bridge completion in the command handler: that could prevent the agent turn needed to execute the tool.

The bridge accepts only a request ID, not an operation name, tool name, Jira payload, or user instruction. It consumes the request exactly once and runs the existing deterministic command handler with an MCP-backed client supplied from its tool execution context. The stored request carries the command's UI/context needed for prompts and the existing model drafting helpers. All operation decisions and arguments remain in code. The model is a delivery mechanism only; it can fail to deliver a request, but cannot change its arguments or authorize it. Document this delivery limitation rather than claiming fully model-independent execution.

MCP calls use `ctx.executeTool` and retain Pi's validation, permission hooks, and error handling. No private runner APIs or direct HTTP fallbacks.

## Reusable bridge contract

Create a focused shared module under `extensions/lib/` (not an auto-loaded extension entry point) with:

- A typed request registry supporting integrations registered by trusted extension code.
- Each integration supplies a workflow callback receiving its stored request and a restricted MCP executor.
- Request IDs are single-use, session-scoped, bounded in number, and expire. Clear pending requests on session shutdown, session replacement, and reload; reject stale or unknown IDs.
- Explicit integration registration prevents duplicate names. The model cannot register integrations.
- An injected execution interface for tests; MCP protocol parsing and safe error handling do not depend on Jira UI.

Register one generic `mcp_workflow_bridge` tool through a shared installer, with a descriptive request-ID-only schema. The installer must support multiple trusted integrations without duplicate tool registration. Adding another workflow requires registration and its own adapter, not changes to bridge dispatch.

Do not expose a generic arbitrary-MCP-call tool. Do not allow replay of a consumed mutation request, automatic mutation retries, or persistent storage of drafted issue data.

## Jira adapter

Replace `twg.ts` and `TwgRunner` with a provider-neutral `JiraClient` contract and an Atlassian adapter. Preserve `view`, `search`, `create`, `update`, and `comment` methods, with typed draft inputs.

Use only the existing `atlassian` server's registered tools:

| Operation | MCP tool |
| --- | --- |
| Sites | `getAccessibleAtlassianResources` |
| View | `getJiraIssue` |
| JQL search | `searchJiraIssuesUsingJql` |
| Create | `createJiraIssue` |
| Update | `editJiraIssue` |
| Comment | `addCommentToJiraIssue` |
| Resolve assignee | `lookupJiraAccountId`, or current user information for `me` |
| Discover field metadata | Jira project/type metadata tools where supported |

Use JQL explicitly for the existing confirmed JQL workflow; do not replace it with relationship/Teamwork Graph calls. Request Markdown descriptions and normalize server results into the existing rendering contracts, including issue URLs derived from the selected site.

Choose the sole accessible Jira site automatically. When multiple eligible sites exist, ask the user to select; cache only for the current session. Never silently choose the first site. Fail clearly if none are accessible or required tools are unavailable. Site discovery is read-only and does not bypass mutation confirmation.

Map priority names, labels, parent, and assignee account IDs to the documented MCP schema. Resolve names only when unambiguous; ambiguous users require selection. Sprint is a Jira custom field: discover a supported field mapping without inventing IDs. If MCP metadata cannot establish the mapping, reject the sprint update with a clear message and perform no partial update. Unsupported fields must fail before mutation rather than being silently dropped.

Strip proposal-only fields such as rationale. Empty updates remain invalid. Writes occur only after the existing final confirmation, and a mutation is never retried automatically after timeout/error because its remote outcome may be unknown.

## Interaction and failures

Keep `/jira help` local and immediate. Preserve TUI overlay behavior and the existing non-TUI fallback. Guard interactive workflows with `hasUI` as today.

Missing/disconnected MCP tools, site selection cancellation, malformed results, permission denial, authentication failures, and expired requests produce actionable safe errors. Direct users to `/mcp` for connection/sign-in problems, never `twg login`. Do not echo credentials or raw sensitive provider errors.

Avoid injecting Jira response content as bridge delivery instructions. Drafting continues through validated model JSON and the existing preview/confirmation gates; issue content cannot authorize tool calls.

## Files and migration

- Add shared bridge/request-registry module(s) under `extensions/lib/`.
- Add Jira MCP adapter and provider-neutral client types under `extensions/jira/`.
- Update `extensions/jira/index.ts` to register the integration and queue command requests.
- Update parser help and README to describe Atlassian MCP setup and the model delivery requirement.
- Remove the TWG adapter and subprocess-specific tests/types; retain and adapt workflow and rendering tests.
- Leave historical specs/plans unchanged.

## Verification

Use mocked MCP/tool execution, no network credentials or real Jira writes.

Cover request isolation, opaque IDs, expiration, replay rejection, lifecycle cleanup, duplicate registration, two independent integrations, missing tools, MCP error outcomes/content envelopes, site discovery and multi-site cancellation, field mapping, assignee ambiguity, and unsupported sprint handling.

Retain parsing, overlay, inference, manual-flow, and AI-flow tests. Assert that cancelled previews/prompts/final confirmation, failed reads, invalid drafts, and denied bridge requests invoke no mutations. Assert each confirmed operation dispatches exactly once to the expected server tool with exact validated arguments.

Test that `/jira` returns before bridge execution, that delivery accepts only an ID, and that the model cannot replace stored operation inputs. Run the full available test suite and diff checks. Any optional live verification is read-only and separately authorized.

## Spec self-review

Intent, runtime constraints, security boundary, extension points, migration scope, and verification requirements are explicit. No placeholder API or unverified direct-command MCP execution is assumed. Metadata-dependent optional fields fail closed rather than assuming server capabilities. The model-delivery limitation is acknowledged.
