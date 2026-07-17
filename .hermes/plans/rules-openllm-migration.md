# P0 brand fix — RulesPanel → .openllm/rules

From grok-implementation-gaps.md P0 #1: "Rules still `.kimchi/rules`".

## Finding
- Agent side (`src/lib/coding/rules.ts`) already OpenLLM-native (`.openllm/AGENTS.md`, `.openllm/CLAUDE.md`, `~/.config/openllm/global-rules.md`). No `.kimchi/rules` there.
- Only the UI (`src/components/AgentTab/RulesPanel.tsx:18`) defaults PROJECT_RULES_DIR to `.kimchi/rules`. Pure branding gap.

## Change
- `PROJECT_RULES_DIR = '.openllm/rules'` (primary, matches agent + skills convention).
- Keep `.kimchi/rules` as legacy read-only source (label "kimchi (legacy)") so existing users' rules still display.
- Update empty-state copy to name `.openllm/rules` first.
- Legacy `.kimchi/rules` stays in load order after openllm (openllm wins on name clash via sort).

## Verify
- `npm run build` (tsc) green.
- `RulesPanel.test.tsx` asserts rules load from `.kimchi/rules` — still passes (kimchi kept as legacy source).
- EFFECTIVE_CTX live-derivation (P1) deferred to its own plan (settings-threading, higher blast radius).
