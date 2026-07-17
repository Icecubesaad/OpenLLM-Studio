# Phase 5 Research: Checkpointing, Diff UX, and MCP Marketplace Entries
> Date: 2026-07-03  
> Scope: Pre-edit checkpointing/undo, diff viewer UX, and MCP marketplace schema for a Tauri + TypeScript/React coding agent.  
> Note: Live web search was not available, so findings below combine established patterns with the current local codebase. Verify July 2026 upstream names and versions before implementation.

## 1. Pre-edit checkpointing and undo
Production AI coding agents rely on Git-backed undo:
- **WIP commits** — `git add -A && git commit -m "checkpoint: ..." --allow-empty` creates a named recovery point before any agent edit. It is durable, branch-safe, and easy to expose in the UI.
- **`git stash create`** — records index + working tree and returns a SHA without changing `HEAD`. Lighter than a commit and avoids polluting history, but the app must store the SHA itself.
- **Reflog fallback** — `git reflog` preserves previous `HEAD` values after resets/rebases, so the app can offer "undo last destructive action" by walking `HEAD@{1}`, `HEAD@{2}`, etc.
- **Branch-per-task** — create `agent/<task-id>` before editing. Undo is just `checkout <original-branch>`, giving clean isolation.

The local codebase already has WIP-commit commands in `src-tauri/src/coding_commands.rs` (`git_checkpoint` and `git_undo_checkpoint`).

### Recommendations
- Call `git_checkpoint` immediately before the first file write and store the checkpoint SHA in the session record.
- Add an "Undo last agent edits" toolbar button wired to `git_undo_checkpoint`; show it only when `HEAD` matches the stored checkpoint.
- Add a `git_stash_checkpoint` command returning a SHA for intra-session save points.
- Guard destructive undo: warn if the user has manually committed since the checkpoint.

Sources: local `src-tauri/src/coding_commands.rs:897-932`; Git docs (verify live: https://git-scm.com/docs/git-stash, https://git-scm.com/docs/git-reflog).

## 2. Diff UX patterns
Common diff-presentations in AI coding tools:
- **Side-by-side** — original left, proposed right; good for large files and desktop screens.
- **Unified/inline** — additions and removals in one stream; compact for small edits and narrow viewports.
- **Hunk-level accept/reject** — split a diff into hunks and let the user accept or reject each independently (GitHub, Cursor, Continue.dev pattern).
- **File-level accept/reject** — simpler fallback for the whole proposed file.

The app already uses Monaco `DiffEditor` in side-by-side mode (`src/components/CodingWindow/DiffViewer.tsx`) and file-level accept/reject via `onAccept`/`onReject`. `PendingEdit` (`src/lib/coding/types.ts:17-22`) stores `original` and `proposed`, which is sufficient to compute hunks.

### Recommendations
- Compute hunks from `original`/`proposed` and extend `PendingEdit` with a `hunks` array: `{ id, startLine, endLine, oldText, newText, status }`.
- Render each hunk with inline Accept/Reject buttons; keep file-level buttons as a batch fallback.
- Add a side-by-side / unified toggle in the diff header.
- Add keyboard shortcuts: accept hunk (`Ctrl/Cmd+Y`), reject hunk (`Ctrl/Cmd+N`), accept all (`Ctrl/Cmd+Shift+Y`).

Sources: local `src/components/CodingWindow/DiffViewer.tsx`, `src/lib/coding/types.ts:17-22`; Monaco docs (verify live: https://microsoft.github.io/monaco-editor/docs.html).

## 3. MCP marketplace entries
The marketplace is defined in `src/data/mcpMarketplace.json`. Each entry has `id`, `name`, `description`, `longDescription`, `category`, `tags`, `transport`, `command`, `args`, `envSchema`, `homepage`, `official`, and `popularity`.

### Recommendations
- **Playwright** — already present as `playwright` using `@playwright/mcp@latest`. Verify the current package name/version in July 2026 and optionally add a `PLAYWRIGHT_BROWSERS_PATH` env field.
- **Docs fetch** — add a `docs-fetch` entry. Likely package is `@modelcontextprotocol/server-fetch` or equivalent (verify live). Category `knowledge`, tags `["docs", "web", "fetch"]`, with optional `allowedDomains` and `timeout` env fields.
- **CI / GitHub** — GitHub is already present. If a dedicated CI server exists, add `github-actions` exposing workflow run, job log, and rerun tools; otherwise extend the existing entry's env help text with required token scopes (`repo`, `workflow`).
- **Schema hardening** — add optional fields the UI can consume: `minLicenseTier`, `pathArgs`, `requiresConfirm`, and `examples`.

Sources: local `src/data/mcpMarketplace.json`, `src-tauri/src/mcp/protocol.rs:57-86`, `src-tauri/src/mcp/mcp_manager.rs:11-53`; MCP server registry (verify live: https://github.com/modelcontextprotocol/servers).

## 4. Suggested implementation order
1. Return checkpoint SHA from `git_checkpoint` and add stash-based snapshots.
2. Add undo affordance to the coding-window toolbar.
3. Extend `DiffViewer` with hunks, hunk actions, and unified mode.
4. Update `mcpMarketplace.json` with docs-fetch and CI entries plus schema metadata.

## 5. Verify live before build
- Current Playwright/docs-fetch/CI MCP package names and versions.
- Monaco `DiffEditor` hunk-action or inline-mode APIs.
- Latest MCP protocol version and any new `tools/list` annotations (e.g., destructive/read-only flags).
