# M1 — Per-project MCP config overlay (the remaining M1 gap)

Status: signed off ("proceed to M1"). M1.2/3 (permission model) already implemented in `permissions.ts` + `load_permissions`/`save_permission`/gate.

## Goal
Project `<workspace>/.openllm/mcp.json` overlays the user `~/.openllm/mcp.json`. Project servers win on same `name`. Surfaced in the MCP UI so users see which servers are project-scoped.

## Changes
1. `src-tauri/src/mcp/config.rs`
   - `project_config_path(workspace_root) -> PathBuf`
   - `load_merged_config(workspace_root: Option<&str>) -> Result<McpConfig>` (user config, then project overrides win on `name`).
   - `project_override_names(workspace_root) -> Vec<String>` (for UI badge).
   - `#[cfg(test)]` unit tests for merge rules.

2. `src-tauri/src/mcp/manager.rs`
   - `start_all` + `ensure_server_started`: use `load_merged_config(workspace_root)` instead of `load_config()`.

3. `src-tauri/src/mcp/commands.rs`
   - `mcp_get_config(workspace_root: Option<String>)` returns merged config.

4. `src/lib/coding/tauri.ts`
   - `mcpGetConfig(workspaceRoot?: string)` wrapper.

5. `src/components/.../McpInstalledTab.tsx`
   - Tag project-overridden servers with a "project" badge (load via new wrapper).

## Verify
- `cargo check` + new `config` unit test (merge wins).
- `npm run build` (tsc + vite).
- `npx vitest run src/lib/coding/mcpManager.test.ts --no-file-parallelism`.
- Nothing runtime-exercisable without a live MCP server; logic-level only.

## Caveats
- Saving stays user-level (v1); project overlay is read-merge (edit the file directly). Documented.
- Does NOT add a project-save command (KISS; deferred to M3 import work).
