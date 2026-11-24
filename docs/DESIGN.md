---
version: 1
name: The Notary's Ledger
world: notarys-ledger
seed: b25d7a4da5b82997
genre: modern-minimal
mode: operate
posture: restrained
stamp: "Hallmark | world: notarys-ledger | genre: modern-minimal | mode: operate | posture: restrained | surface: absolute | nav: ink-rail | footer: paper | hero: settled | shape: app screen | theme: custom by request | seed: b25d7a4da5b82997 | code-led"
---

# The Notary's Ledger

The previous Claude-design-analysis system is retired. This file records the visual world built in this run; no prior design document was used as reference.

## Idea

A public-trust office, not a tech dashboard. The interface is a ledger of proof: paper leaves, ink type, 1px rules, and one oxblood signal reserved for actions and evidence. Depth comes from surface hierarchy, never glow or glass.

## Palette

| Role | Token | Value |
|---|---|---|
| Paper ground | `--canvas` | `#EDEBE5` |
| Sunken rail | `--canvas-raised` | `#E2DFD7` |
| Leaf / card | `--canvas-surface` | `#F2EFE7` |
| Raised leaf | `--canvas-elevated` | `#FFFDF8` |
| Input well | `--canvas-inset` | `#E7E3DB` |
| Navigation rail | `--ledger-rail` | `#22211E` |
| Ink | `--ink` | `#1B1A17` |
| Ink soft / muted / faint | `--ink-soft` / `--ink-muted` / `--ink-faint` | `#4A463E` / `#6E685D` / `#8A8275` |
| Rule / strong rule | `--hairline` / `--hairline-strong` | `#C9C4B8` / `#AFA899` |
| Signal (proof, primary) | `--accent-crail` | `#8E2B25` |
| Signal tint | `--accent-crail-tint` | `#F1E2DF` |
| Verified | `--signal` | `#2F6B4F` |
| Warning / warning ink | `--warning` / `--warning-ink` | `#91661C` / `#6B4A10` |

Only one accent. State colours appear only where they carry meaning.

## Type

One workhorse humanist sans: **Public Sans**, self-hosted via `@fontsource/public-sans` (400/500/600/700). Mono: **JetBrains Mono**, reserved for hashes, paths, code and telemetry. Fixed rem scale; no fluid display type. Headings use `text-wrap: balance`; tracking stops at -0.02em. No serif display face.

## Structure

- Left ink navigation rail (72px), standard web buttons with visible labels on hover/focus.
- Paper work area with a page title, one primary action, and dense tables/panels below.
- Right **proof rail** (60px, desktop): signed chain shown as stamped grommets, current receipt punched in oxblood, root hash in mono, one "Verify" action. This is the signature move.
- Cards use a 1px rule and a 10px radius. No shadows as depth. No gradients, glass, or decorative motion.

## Motion

One authored moment: `ledger-stamp`, a 180ms exponential ease-out when a receipt enters the proof rail. All other transitions are 150ms state changes (colour only). `prefers-reduced-motion` rests everything.

## Accessibility

Focus-visible appears instantly with an oxblood ring; contrast at least 4.5:1 for body text; touch targets min 44px in onboarding; ARIA roles on tablists and the proof rail; no colour-only status.

## Provenance

Built from the Impeccable replacement-world roll (`e754c787`, assigned candidate 7, seed `b25d7a4da5b82997`), confirmed by the user. Hallmark modern-minimal floor applied with one documented waiver (token-role contrast warning 41). Tasteskill software-kind rules applied to the earlier marketing surface.
