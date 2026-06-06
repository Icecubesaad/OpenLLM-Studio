# Plan: Smooth & Clicky Coding Window (Zed-inspired Feel)

> **Keep current color scheme.** Only the *feel* changes — transitions, animations, interaction micro-polish, and chrome reduction.

---

## Core Philosophy

Zed's "feel" comes from: **instant visual feedback**, **zero latency perception**, **minimal chrome**, and **buttery transitions**. Since you're on Monaco/React (not native GPU), we optimize *perceived* smoothness through animations, transitions, and interaction design.

---

## Phase 1 — Instant Visual Feedback ("Clicky" Feel)

These give immediate tactile response on every interaction:

### 1.1 Button Press Scale Effect
Add a subtle `active:scale-[0.97]` to ALL clickable elements — tabs, buttons, activity bar icons, file tree items. Zed responds instantly on click-down, not click-up.

**Files:** `CodingWindow.tsx` (all buttons/tabs), `FileExplorer.tsx` (tree items), `AgentChatPanel.tsx` (buttons), `TerminalPanel.tsx` (tabs/buttons)

### 1.2 Tab Click Ripple
Add a 150ms background flash on tab click — when you click a tab, the background briefly brightens then settles. This bridges the perceived gap between click and file load.

**Files:** `CodingWindow.tsx` (tab bar)

### 1.3 Resize Handle Snap-Drag
Replace raw `mousemove` resize with a CSS `transition: width 40ms linear` during drag so the panel follows the cursor without lag. Use `will-change: width` on resizable panels.

**Files:** `CodingWindow.tsx` (lines 291-328)

### 1.4 File Explorer Click Response
On file click: immediately highlight the row (no delay), show a brief 100ms pulse on the active indicator, then load content. Don't wait for file read to change UI.

**Files:** `FileExplorer.tsx` (line 696-710)

---

## Phase 2 — Silky Transitions (Smoothness)

### 2.1 Panel Open/Close Spring Animation
Replace instant show/hide for terminal and agent panel with a CSS `transition: all 250ms cubic-bezier(0.22, 0.61, 0.36, 1)` + `max-height`/`width` animation. Use `overflow: hidden` during transition.

**Files:** `CodingWindow.tsx` (terminal panel, agent panel)

### 2.2 Tab Slide Animation
When switching tabs, animate the old content out (fade + slight slide left) and new content in (fade + slide right). Use `transition: opacity 150ms ease, transform 150ms ease`.

**Files:** `CodingWindow.tsx` (tab bar to editor area)

### 2.3 Breadcrumb Hover Reveal
Breadcrumb segments should smoothly expand underline/highlight on hover with a 200ms ease transition.

**Files:** `CodingWindow.tsx` (lines 531-549)

### 2.4 Monaco Editor Enhancements
Improve Monaco's feel:
- `cursorSmoothCaretAnimation: 'on'` (already set — good)
- `smoothScrolling: true` (already set — good)
- Reduce minimap scale to 0.5, make it more transparent (like Zed's subtle minimap)
- Enable `fontLigatures: true` for `=>`, `!=`, etc.
- Set `cursorBlinking: 'expand'` for a more unique cursor feel
- Add `cursorWidth: 2` for a slightly thicker cursor

**Files:** `CodeEditor.tsx` (lines 54-72)

### 2.5 File Explorer Expand Animation
Directory collapse/expand should use `transition: max-height 200ms ease, opacity 150ms ease` instead of instant show/hide.

**Files:** `FileExplorer.tsx` (line 628)

### 2.6 Terminal Panel Slide
Terminal opening should slide up from bottom with a 200ms cubic-bezier transition, not instant appear.

**Files:** `CodingWindow.tsx` (line 663)

---

## Phase 3 — UI Chrome Reduction

Zed's UI "fades into the background." Minimize visual noise:

### 3.1 Tab Bar Compactification
- Reduce tab height from `h-[40px]` to `h-[34px]`
- Reduce tab font size from `text-[12px]` to `text-[11px]`
- Make close button (X) always visible at 30% opacity, not hidden until hover
- Reduce tab min-width from `min-w-[120px]` to `min-w-[90px]`
- Remove the top `border-t-2` active indicator; use a thinner 1px bottom border instead

**Files:** `CodingWindow.tsx` (lines 433-468)

### 3.2 Activity Bar Refinement
- Reduce width from `w-[52px]` to `w-[44px]`
- Reduce icon button size from `w-[44px] h-[44px]` to `w-[36px] h-[36px]`
- Make icons slightly smaller (16px to 14px)
- Change border from `border-r` to a more subtle `shadow-[inset_-1px_0_0_rgba(250,249,245,0.04)]`

**Files:** `CodingWindow.tsx` (lines 373-405)

### 3.3 Scrollbar Styling
Make scrollbars even thinner (6px to 4px) and auto-hide until hover in the scrollbar track area. Matches Zed's minimal scrollbar.

**Files:** `index.css` (lines 119-142)

### 3.4 Reduce Border Noise
Replace visible `border-[#242424]` borders with more subtle `border-[rgba(250,249,245,0.06)]`. Remove panel borders where possible — use subtle box-shadows instead.

**Files:** `CodingWindow.tsx` (various border classes)

---

## Phase 4 — Interaction Micro-Polish

### 4.1 Cursor Position Display
Add a small smooth animation when line/column numbers change (brief scale pulse). Makes the editor feel alive.

**Files:** `CodeEditor.tsx`

### 4.2 File Save Indicator
When saving (`Ctrl+S`), show a brief subtle flash on the tab (green checkmark appears for 1.5s then fades). Like Zed's save indicator.

**Files:** `CodingWindow.tsx` (handleSave)

### 4.3 Selection Highlight Pulse
When selection changes, briefly flash the selection area with a slightly brighter color before settling. Gives tactile feedback on selection changes.

**Files:** `CodeEditor.tsx` (onSelectionChange)

### 4.4 Breadcrumb Path Update
When active file changes, animate the breadcrumb text with a subtle fade-slide transition instead of instant swap.

**Files:** `CodingWindow.tsx` (lines 530-550)

### 4.5 Modal Open Animation
Use `animate-rise-in` for all modals (shortcuts, inline edit, context menu) — keyframe already exists in tailwind config.

**Files:** `CodingWindow.tsx` (shortcuts modal), `FileExplorer.tsx` (context menu), `InlineEditModal.tsx`

---

## Phase 5 — Performance Perception

### 5.1 File Loading Skeleton
Instead of showing "Loading editor..." text, show a subtle shimmer skeleton that matches Monaco's dimensions. Makes file switching feel instant even when it's not.

**Files:** `CodeEditor.tsx`

### 5.2 Panel Resize Throttle
Throttle resize handle movement to 60fps using `requestAnimationFrame` instead of raw event handler. Prevents jank during resize.

**Files:** `CodingWindow.tsx` (mouse move handler)

### 5.3 Monaco tabFocusMode
Set `tabFocusMode: true` to reduce Monaco internal repaints when not focused. Reduces perceived lag.

**File:** `CodeEditor.tsx`

---

## Implementation Order

| Step | Effort | Impact | File(s) |
|------|--------|--------|---------|
| 1.1 Button scale effects | 15min | High | All CodingWindow components |
| 1.2 Tab click response | 10min | High | `CodingWindow.tsx` |
| 2.4 Monaco enhancements | 10min | High | `CodeEditor.tsx` |
| 3.1 Compact tab bar | 15min | Medium | `CodingWindow.tsx` |
| 3.2 Activity bar refine | 10min | Medium | `CodingWindow.tsx` |
| 2.1 Panel spring anim | 30min | Medium | `CodingWindow.tsx` |
| 3.3 Thinner scrollbars | 5min | Low | `index.css` |
| 2.5 File explorer anim | 20min | Low | `FileExplorer.tsx` |
| 5.1 Loading skeleton | 20min | Low | `CodeEditor.tsx` |
| 4.2 Save indicator | 15min | Low | `CodingWindow.tsx` |

---

## Key CSS to Add

### `index.css`
```css
/* Scale-down on active click — instant tactile feedback */
.click-scale {
  transition: transform 80ms cubic-bezier(0.22, 0.61, 0.36, 1);
}
.click-scale:active {
  transform: scale(0.96);
}

/* Tab slide animation */
@keyframes tab-in {
  from { opacity: 0; transform: translateX(8px); }
  to   { opacity: 1; transform: translateX(0); }
}
.tab-enter { animation: tab-in 150ms ease both; }
```

### `tailwind.config.js` additions
```js
animation: {
  'tab-in': 'tab-in 150ms ease both',
},
keyframes: {
  'tab-in': {
    '0%':   { opacity: '0', transform: 'translateX(8px)' },
    '100%': { opacity: '1', transform: 'translateX(0)' },
  },
},
```

---

**Total implementation time:** ~2.5 hours for a polished result. The biggest impact per minute is **Phase 1** (click-scale effects) + **Phase 3** (tab/activity bar compacting) — those alone make it feel 70% like Zed.
