# Provider usage

> **Historical design:** The `/copilot` command and its `gh` fallback described
> below were removed. For current behavior and setup, see the
> [Provider usage documentation](../../../README.md#provider-usage).

Add a read-only Pi command, `/usage`, that reports quota using the credentials already configured for Codex and Copilot.

- Codex uses the current Pi profile's `openai-codex` OAuth login. Stock Pi stores one login per provider per profile. For additional accounts, accept an explicit list of labeled Pi profiles; report each separately. Do not discover accounts by scanning the filesystem or fall back to OMP or the Codex CLI.
- Copilot retains its existing account selection (configured `ghUser`, otherwise token environment variables and then the active `gh` account) and credit display. Keep `/copilot` working unchanged.
- Show the Codex plan, account or workspace identity where available, usage windows, spend cap, and reset times when returned. Missing figures are not zero. Report failures separately so a working provider or profile remains visible.
- No account routing, priority/reserve settings, quota resets, background polling, or new login flow. Don't display or log tokens.

## Approach

Extend the existing Copilot extension and use Pi's existing authentication resolver for Codex. This keeps one command for both providers without replacing working Copilot behavior. The Codex CLI login and OMP's store can report quota, but neither guarantees it belongs to Pi's login. Using Pi profiles supports multiple accounts without creating a second credential store.
