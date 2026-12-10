# Jira extension: view-only refactor — Design

Date: 2026-10-09
Status: Approved (pending final review)

## Intent

Reduce `extensions/jira` to efficient, read-only Jira ticket viewing. Remove all
mutation flows and the entire jira-delivery virtual-model feature.

## Why

- The create/update/comment interactions are cumbersome (sequential prompt walks,
  no in-place editing of a single field) and not worth maintaining for this user.
- The jira-delivery virtual model pollutes the model picker and adds three modules
  plus settings-file handling for a latency optimization the user does not want.
- Integration research (2026-10-09) confirmed the official Atlassian Remote MCP
  server is the right transport for read-only access; no change of transport.

## Goals

- `/jira PROJ-123` and `/jira view <KEY>` view a ticket with the TUI overlay
  (interactive) or plain text fallback, exactly as today.
- `/jira search <natural language>` stays: read-only, and it is how a key is found.
- No virtual "jira-delivery" model ever registered; no `jira-delivery.json`.
- Roughly half the current non-test code; every remaining module fully tested.

## Non-goals

- No new features (no TWG/Teamwork Graph views, no improved create UX).
- No change to MCP server configuration (the deprecated `/v1/mcp/authv2` endpoint
  upgrade is a separate T3-settings task, not extension code).

## Anti-goals

- Silently changing view output format or overlay behavior.
- Keeping dead code "in case mutations return" — git history is the archive.

## Constraints

- The extension reaches MCP tools only through the MCP workflow bridge
  (`installMcpWorkflowBridge` → `McpExecution`). That mechanism is how Pi
  extensions call MCP at command time and is unrelated to delivery; it stays.
- Keep the existing module style: dependency injection, tab indent, no semicolons.

## Approach considered and chosen

**Deletion, not restructure.** Alternatives rejected: (a) restructure into
multiple extensions (view vs delivery) — pointless once delivery is deleted;
(b) deeper rewrite of the create UX — explicitly out of scope.

## Changes

### Remove (files)

- `delivery-settings.ts`, `delivery-routing.ts`, `delivery-timing.ts`
- `delivery-settings.test.ts`, `delivery-routing.test.ts`, `delivery-timing.test.ts`, `delivery-resume.test.ts`
- `inference.ts` (JQL conversion + all draft/infer model calls)
- `prompts.ts` (all collection/preview/confirm UI helpers — view needs none)

### Remove (partial)

- `workflow.ts` → delete; the view/search handling moves into the (slimmed)
  command handler. All create/update/comment cases, `productionModel`,
  `recentContext`/`recentJiraContext`, `recentJiraContext` export go away.
- `parser.ts` → keep `view`, `search`, `help`; drop create/update/comment cases
  and update `JIRA_HELP`.
- `client.ts` → `JiraClient` = `{ view, search }`; drop draft types re-exports.
- `types.ts` → keep `JiraAction` (help/view/search), `ParsedJiraCommand` (those
  three); drop all draft/proposal/model types.
- `atlassian-client.ts` → keep `view` and `search` paths, site resolution,
  `call()` wrapper; drop `resolveAssignee`, `rejectUnknown`, create/update/
  comment implementations, `TOOLS` entries for them, `metadata`/`lookup`/`user`
  tools, and the `labels()` helper.
- `jira-output.ts` → unchanged (view + search formatting only; mutation
  formatter removed).
- `jira.test.ts`, `jira-entrypoint.test.ts`, `atlassian-client.test.ts` →
  strip mutation/delivery cases; keep and adapt view/search/entrypoint cases.
- `index.ts` → keep bridge registration (view/search), `/jira` command,
  `session_start`-free slim setup; delete settings load, `registerWrapper`,
  `/jira-delivery` command, `DeliveryTimings`, delivery imports, and the
  `jira-delivery.json` path logic. `onClear` keeps clearing the site session.

### Keep unchanged

- `jira-overlay.ts`, `atlassian-results.ts`, `lib/mcp-workflow-bridge.ts`,
  `lib/mcp-execution.ts`.

## Calls left to the builder

- Whether the slimmed command handler lives in `index.ts` or a small
  `workflow.ts` replacement — builder's choice, tests decide.
- Exact test reorganization, as long as view/search/overlay behavior is covered.

## Verification

- `npm test` (or repo test runner) green with the trimmed suites.
- Manual: `/jira PROJ-123` opens overlay; `/jira search ...` lists results;
  `/jira-delivery` is unregistered; model picker shows no jira-delivery model.
