> **DEPRECATED — historical note only.** This file described an earlier
> free-all phase. Gating is now controlled by `OPENLLM_ENFORCE_GATING`
> (`1`/`true`/`yes`, default OFF) with a DB fallback; see `docs/ENVIRONMENT.md`,
> `docs/OPS_RUNBOOK.md` and `.env.example` for current behaviour. Do not use
> this document as an operating procedure.

# Subscription / License Tier Gating — Temporarily Disabled

## Status
**All subscription and license-tier feature gates are currently commented out.**
The application is running as a fully-free product while we refine the UX, pricing, and billing infrastructure.

## What was disabled
The following Rust command-level feature checks have been commented out (not removed) so that every user can access every feature regardless of license tier:

| Feature | Where it was gated | Why it was gated |
|---------|-------------------|------------------|
| `AgentSessions` | `src-tauri/src/coding_commands.rs` | Originally allowed on all tiers; usage-count limited on Free. |
| `CloudProviders` | `src-tauri/src/coding_commands.rs`, `src-tauri/src/commands.rs` | OpenRouter / OpenAI / Claude access was originally Pro-tier only. |
| `AgentSessions` usage limit | `src-tauri/src/coding_commands.rs` | Monthly session cap was enforced for Free tier. |
| `McpServers` | `src-tauri/src/mcp/commands.rs` | Starting MCP servers was originally gated by tier and limited by active-server count. |

## How to re-enable gating later
1. Remove the `// Subscription gating disabled ...` comment blocks.
2. Uncomment the `license_manager.require_feature(...)` and `license_manager.check_usage(...)` calls.
3. Make sure the `LicenseManager` returns the correct tier for each user (Free / Pro / Team / Enterprise).
4. Update the frontend (`src/components/UpgradeModal.tsx`, license activation flows) to surface upgrade prompts when a gate fires.

## Why this is safe for now
- No billing or license activation path is currently active in the UI.
- All cloud-provider API keys are still user-supplied in Settings, so there is no paid vendor cost being fronted by us.
- MCP servers are user-configured; the previous tier limit only controlled how many could run at once.

## Files touched
- `src-tauri/src/coding_commands.rs`
- `src-tauri/src/commands.rs`
- `src-tauri/src/mcp/commands.rs`
- `SUBSCRIPTION_GATING.md` (this file)
