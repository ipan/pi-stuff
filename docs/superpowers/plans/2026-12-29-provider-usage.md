# Provider Usage Implementation Plan

> **Historical plan:** The `/copilot` command and its `gh` fallback described
> below were removed. For current behavior and setup, see the
> [Provider usage documentation](../../../README.md#provider-usage).

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a read-only `/usage` report for Codex and Copilot.

**Architecture:** Extend `extensions/copilot-usage.ts` from `mino` commit `7bd8187`, reusing Copilot's existing lookup. Put Codex fetch/format logic in a helper under `extensions/lib/` so Pi only auto-loads the command entrypoint.

**Tech Stack:** Pi TypeScript extension API, Node fetch and node:test; no new dependencies.

**Spec:** `docs/superpowers/specs/2026-12-29-provider-usage-design.md`

## Global Constraints

Use Pi OAuth for Codex only; keep `/copilot` and its configuration unchanged. No background polling, credential logging, OMP/CLI login fallback, or writes to quota state. Run tests with Node 24 via asdf.

## Review Focus

- Missing, rejected, or malformed Codex responses must not leak tokens or hide Copilot.
- Missing quota fields must not render as zero; spend-only Business responses must render.
- Same-email workspaces and a failed extra profile must remain distinguishable.
- Never send a Pi bearer token to a configurable host or follow a redirect.
- Existing `/copilot` output and `ghUser` precedence stay intact.

### Task 1: Wire Codex and Copilot into /usage

**Files:** Create `extensions/lib/codex-usage.ts`; modify `extensions/copilot-usage.ts`, `extensions/copilot-usage.test.mjs`, and `README.md`.

**Interfaces:** `fetchCodexUsage(accessToken: string, fetchImpl?: typeof fetch): Promise<string>` returns one formatted account report. The extension registers `/usage` and keeps `/copilot`. Optional `usage.json` in the active Pi agent directory has `codexProfiles: [{label, agentDir}]`; credentials stay in each Pi profile.

- [ ] Add tests for the combined report, a Codex spend-only response (`1800 / 3600` credits, `50%` used), rate windows and reset time, workspace labels, wrong/missing credentials, malformed/denied responses, and independent profile/provider failures. Assert requests use only ChatGPT's fixed usage URL with redirects disabled.
- [ ] Run `ASDF_NODEJS_VERSION=24.22.2 node --test extensions/copilot-usage.test.mjs`; confirm new assertions fail before writing the implementation.
- [ ] Implement the Codex read using the current Pi model registry's OAuth auth result. Resolve explicitly configured extra Pi profiles using Pi's `auth print-bearer-token` with the profile's `PI_CODING_AGENT_DIR`, capturing stdout privately. Use a bounded GET to ChatGPT's `/backend-api/wham/usage`, optional account ID header, and sanitized errors. Render known fields only and keep each account's result separate. Document configuration and the endpoint's undocumented status.
- [ ] Re-run focused tests, then the repository's full Node test suite and `git diff --check`. Verify the extension loads in Pi and, if authorized credentials are available, query Codex without emitting credentials.
- [ ] Commit the feature on the feature branch and review the diff before handoff; do not push or merge automatically.
