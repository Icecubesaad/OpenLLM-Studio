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

A public-trust office, not a tech dashboard. The interface is a ledger of proof: dark leaves, grey ink, 1px rules, and one bright neutral fill reserved for actions and evidence. There is no hue in the system. Depth comes from surface hierarchy, never glow or glass.

## Palette

| Role | Token | Value |
|---|---|---|
| Ground | `--canvas` | `#101010` |
| Sunken rail | `--canvas-raised` | `#1A1A1A` |
| Leaf / card | `--canvas-surface` | `#232323` |
| Raised leaf | `--canvas-elevated` | `#2E2E2E` |
| Input well | `--canvas-inset` | `#0A0A0A` |
| Navigation rail | `--ledger-rail` | `#0A0A0A` |
| Ink | `--ink` | `#F5F5F5` |
| Ink soft / muted / faint | `--ink-soft` / `--ink-muted` / `--ink-faint` | `#D0D0D0` / `#9E9E9E` / `#747474` |
| Rule / strong rule | `--hairline` / `--hairline-strong` | `#363636` / `#4D4D4D` |
| Primary fill (proof, actions) | `--accent-crail` | `#EDEDED` |
| Ink on primary fill | `--accent-ink` | `#101010` |
| Primary tint | `--accent-crail-tint` | `rgba(255,255,255,0.09)` |
| Verified | `--signal` | `#C6C6C6` |
| Warning / warning ink | `--warning` / `--warning-ink` | `#D2D2D2` / `#D2D2D2` |
| Error | `--error` | `#F2F2F2` |

No hues. State reads through value, weight and borders, never colour. Semantic token names are kept as aliases so existing components migrate without loss.

## Type

One workhorse humanist sans: **Public Sans**, self-hosted via `@fontsource/public-sans` (400/500/600/700). Mono: **JetBrains Mono**, reserved for hashes, paths, code and telemetry. Fixed rem scale; no fluid display type. Headings use `text-wrap: balance`; tracking stops at -0.02em. No serif display face.

## Structure

- Left ink navigation rail (72px), standard web buttons with visible labels on hover/focus.
- Dark work area with a page title, one primary action, and dense tables/panels below. Empty states and gates centre in the work area rather than sitting top-left with dead space around them.
- Right **proof rail** (60px, desktop): signed chain shown as stamped grommets, current receipt punched in bright neutral, root hash in mono, one "Verify" action. This is the signature move.
- Cards use a 1px rule and a 10px radius. No shadows as depth. No gradients, glass, or decorative motion.

## Motion

One authored moment: `ledger-stamp`, a 180ms exponential ease-out when a receipt enters the proof rail. All other transitions are 150ms state changes (colour only). `prefers-reduced-motion` rests everything.

## Accessibility

Focus-visible appears instantly with a bright neutral ring, except on programmatically focused headings where a box would read as decoration; contrast at least 4.5:1 for body text; touch targets min 44px in onboarding; ARIA roles on tablists and the proof rail; no colour-only status.

## Provenance

Built from the Impeccable replacement-world roll (`e754c787`, assigned candidate 7, seed `b25d7a4da5b82997`), confirmed by the user. Hallmark modern-minimal floor applied with one documented waiver (token-role contrast warning 41). Tasteskill software-kind rules applied to the earlier marketing surface.
