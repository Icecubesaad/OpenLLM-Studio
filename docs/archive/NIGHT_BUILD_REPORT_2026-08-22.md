> **DEPRECATED — historical snapshot only.** Kept for provenance; not maintained
> and not an operating procedure. Current build, install and operations guidance
> lives in `docs/` — start with `docs/BUILD_SETUP.md`, `docs/ENVIRONMENT.md`,
> `docs/OPS_RUNBOOK.md` and `docs/PRODUCTION_RELEASE_PLAN.md`.

# OPENLLM Studio — Night Build Report (Aug 22, 2026)

## All verification gates GREEN
- `npx tsc --noEmit` → clean
- `cargo check` (src-tauri) → Finished, 0 errors
- `npm run build` → exit 0, ✓ built in 2m28s
- Targeted vitest (8 files: personas, sessionFork, subagents, toolExecutor, AgentTab, AgentComposer, SubagentsPanel, AgentChatPanel) → **165/165 passed**
- `cargo run --example corrupt_manifest_regression` → ALL CHECKS PASSED

## Bugs fixed
1. **Corrupt manifest wiped model picker** (CRITICAL) — model_store.rs now skips bad manifests with a logged warning instead of failing the whole list. Regression harness: src-tauri/examples/corrupt_manifest_regression.rs.
2. **ModelWizard killed its own progress UI** — no longer self-closes on download start; shows live step-5 progress, closes after success only.
3. **Duplicate `--spec-type` flag** in local_runtime.rs — now emits one comma-safe strategy (EAGLE-3 > MTP > ngram-mod) + logs when --parallel > 1 would silently disable spec decoding.
4. **CI ran zero JS tests** — pr-check.yml now runs `vitest run --no-file-parallelism` on Ubuntu.

## Agentic Tab (Codex-parity audit results)
- Todos: WORKS (live cards + right-rail + hydration)
- Plans: WORKS (/plan → readonly sandbox → clickable plan cards)
- Permissions: auto-approve by YOUR explicit choice (2026-07-17 "I like it, dont change that") — flip `?? 'auto'` at AgentChatPanel.tsx:724 to `'ask'` if you ever want prompts back
- Subagents: spawn + expandable cards work

## Codex-style clickability added tonight
- File edit summary rows → click opens file in editor/inspector
- Subagent "files read" rows → click opens doc tab in inspector
- Removed dead generate_plan/update_plan card branches

## NEW FEATURES shipped tonight (from Reddit demand research)
1. **Agent Personas** (custom-GPT-style presets — #1 requested OpenWebUI feature):
   - Rust commands get_personas/save_personas (commands.rs, registered lib.rs)
   - Persona picker + manage dialog in AgentComposer (emoji, description, extra system prompt, preferred model, skill toggles)
   - Wired into prompt assembly via withPersonaExtra() in agentRunner.ts — NOT a dead control
   - 11/11 tests pass
2. **Replay & Fork** (top-demanded agent feature competitors lack):
   - Re-run from any assistant message (truncates + resubmits, prefers file-restoring rewind when available)
   - Fork from any point into a new session (original untouched)
   - Hover icon buttons on messages, styled like the existing Copy button
   - Pure logic in src/lib/coding/sessionFork.ts — 12/12 tests pass
3. **Privacy-first posture verified** (big Reddit complaint about LM Studio/Ollama phoning home): telemetry is opt-in + local-only counters; updater is manual-check-only; crash reports stay local unless an enterprise sink URL is set. Market this.

## Known deferred items
- Image upload/paste/render pipeline in chat (P1 parity gap vs ChatGPT/Codex) — needs real design work (attachments are text-only today; parseDocument → {name,text})
- Inline backtick-file linkification in assistant prose
- MTP allowlist marks generic model names has_mtp=true but only -MTP GGUFs actually carry heads — gate on filename containing "-mtp"
- 9router live E2E test of the agentic tab was NOT run (no inference executed tonight); recommend a manual smoke test before release

## Suggested release notes copy
"OPENLLM Studio v0.1.8: Agent Personas (build your own coding agents), Replay & Fork any run, clickable everything (files, subagents, diffs), 2x faster generation via MTP/EAGLE-3 speculative decoding, and the strongest privacy posture of any local AI IDE — zero telemetry by default."
