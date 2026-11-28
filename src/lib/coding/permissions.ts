import { invoke } from '../tauriInvoke';
import { CODING_TOOLS } from './tools';

export type TrustLevel = 'low' | 'medium' | 'high';
export const TRUST_LEVELS: TrustLevel[] = ['low', 'medium', 'high'];

// ── P-2: Permission modes (Claude Code / Codex parity) ──
// plan:          read-only, no mutations allowed
// workspace-write: default — writes allowed in workspace, ask for terminal/destructive
// untrusted:     ask for EVERYTHING (B2B default)
// never-ask:     auto-approve all (only safe inside sandbox)
// NOTE: the runtime uses trust tiers (getPermissionsForTrustLevel), not these
// modes. The mode functions were dead code and have been removed.

export interface ToolPermission {
  tool: string;
  allow: boolean;
  confirm: boolean;
}

export type ToolPermissionValue = 'allow' | 'ask' | 'deny';

export const DEFAULT_PERMISSIONS: Record<string, ToolPermissionValue> = {
  read_file: 'allow',
  list_directory: 'allow',
  edit_file: 'allow',
  write_file: 'allow',
  search_code: 'allow',
  search_codebase: 'allow',
  find_symbol: 'allow',
  get_callers: 'allow',
  get_callees: 'allow',
  get_implementations: 'allow',
  blast_radius: 'allow',
  run_command: 'ask',
  create_directory: 'allow',
  delete_path: 'ask',
  rename_path: 'ask',
  glob: 'allow',
  grep: 'allow',
  run_tests: 'ask',
  attempt_completion: 'allow',
  apply_patch: 'ask',
  batch_patch: 'ask',
  todowrite: 'allow',
  webfetch: 'ask',
  websearch: 'ask',
  search_mcp_tools: 'allow',
  task: 'ask',
  batch_task: 'ask',
  check_subagent: 'allow',
  list_subagents: 'allow',
  wait_tasks: 'allow',
  lsp: 'ask',
  // SEC: start_process spawns an arbitrary shell command just like run_command
  // (see terminal_start_process). It MUST default to 'ask'; leaving it on
  // 'allow' let the agent bypass the run_command approval gate entirely by
  // routing the same command through start_process. This map is the fallback
  // used by checkPermission() whenever a tool is missing from the effective
  // permissions map — including the window before applyAccessPermissions()
  // resolves on a freshly constructed ToolExecutor (permissions starts as {}).
  start_process: 'ask',
  read_process_output: 'allow',
  // kill_process only terminates ids in the agent's own process registry
  // (terminal_kill_process validates against the workspace root), so it is
  // not a privilege boundary — keep it friction-free.
  kill_process: 'allow',
  list_processes: 'allow',
  monitor: 'ask',
  skill: 'allow',
  git_status: 'allow',
  git_diff: 'allow',
  git_branch: 'ask',
  git_commit: 'ask',
  create_checkpoint: 'ask',
  undo_checkpoint: 'ask',
  memory_store: 'ask',
  memory_recall: 'allow',
  memory_forget: 'ask',
};

/** Tools that mutate the workspace or run side effects — denied in true read-only mode. */
export const READONLY_DENIED_TOOLS: string[] = [
  'write_file',
  'edit_file',
  'apply_patch',
  'batch_patch',
  'create_directory',
  'delete_path',
  'rename_path',
  'run_command',
  'run_tests',
  'start_process',
  'kill_process',
  'monitor',
  'git_commit',
  'git_branch',
  'create_checkpoint',
  'undo_checkpoint',
  'memory_store',
  'memory_forget',
  'webfetch',
  'websearch',
  'task',
  'lsp',
];

// Verify every CODING_TOOLS entry has a DEFAULT_PERMISSIONS entry
{
  const toolNames = new Set(CODING_TOOLS.map(t => t.name));
  for (const key of Object.keys(DEFAULT_PERMISSIONS)) {
    toolNames.delete(key);
  }
  if (toolNames.size > 0) {
    console.warn(`[Permission] Missing DEFAULT_PERMISSIONS entries: ${[...toolNames].join(', ')}`);
  }
}

export type PermissionsMap = Record<string, ToolPermissionValue>;

function trustMapToPermissionsMap(
  trustMap: Record<string, ToolPermission>,
): PermissionsMap {
  const map: PermissionsMap = {};
  for (const [tool, perm] of Object.entries(trustMap)) {
    if (!perm.allow) {
      map[tool] = 'deny';
    } else if (perm.confirm) {
      map[tool] = 'ask';
    } else {
      map[tool] = 'allow';
    }
  }
  return map;
}

export function getPermissionsForTrustLevel(
  level: TrustLevel,
): Record<string, ToolPermission> {
  const tools = new Set([
    ...CODING_TOOLS.map((t) => t.name),
    ...Object.keys(DEFAULT_PERMISSIONS),
  ]);

  const allowAll = (tool: string, confirm = false): ToolPermission => ({
    tool,
    allow: true,
    confirm,
  });
  const deny = (tool: string): ToolPermission => ({
    tool,
    allow: false,
    confirm: false,
  });
  const ask = (tool: string): ToolPermission => ({
    tool,
    allow: true,
    confirm: true,
  });

  const map: Record<string, ToolPermission> = {};

  for (const tool of tools) {
    switch (level) {
      case 'high':
        map[tool] = allowAll(tool, false);
        break;
      case 'medium': {
        if (
          tool.startsWith('read_') ||
          tool === 'list_directory' ||
          tool === 'search_code' ||
          tool === 'search_codebase' ||
          tool === 'find_symbol' ||
          tool === 'get_callers' ||
          tool === 'get_callees' ||
          tool === 'get_implementations' ||
          tool === 'blast_radius' ||
          tool === 'glob' ||
          tool === 'grep' ||
          tool === 'git_status' ||
          tool === 'git_diff' ||
          tool === 'memory_recall' ||
          tool === 'search_mcp_tools' ||
          tool === 'attempt_completion' ||
          tool === 'skill' ||
          tool === 'todowrite'
        ) {
          map[tool] = allowAll(tool, false);
        } else if (
          tool === 'write_file' ||
          tool === 'edit_file' ||
          tool === 'apply_patch' ||
          tool === 'batch_patch' ||
          tool === 'create_directory' ||
          tool === 'rename_path'
        ) {
          // Workspace mutations are previews until the user explicitly
          // approves the replay. Never let the normal "ask" tier write first.
          map[tool] = ask(tool);
        } else if (
          tool === 'run_command' ||
          tool === 'run_tests' ||
          tool === 'delete_path' ||
          tool === 'git_commit' ||
          tool === 'git_branch' ||
          tool === 'webfetch' ||
          tool === 'websearch' ||
          tool === 'task' ||
          tool === 'lsp'
        ) {
          map[tool] = ask(tool);
        } else {
          map[tool] = ask(tool);
        }
        break;
      }
      case 'low':
            default: {
              // Low trust: reads are free, writes require confirmation, terminal/destructive denied.
              if (
                tool.startsWith('read_') ||
                tool === 'list_directory' ||
                tool === 'search_code' ||
                tool === 'search_codebase' ||
                tool === 'find_symbol' ||
                tool === 'get_callers' ||
                tool === 'get_callees' ||
                tool === 'get_implementations' ||
                tool === 'blast_radius' ||
                tool === 'glob' ||
                tool === 'grep' ||
                tool === 'git_status' ||
                tool === 'git_diff' ||
                tool === 'memory_recall' ||
                tool === 'search_mcp_tools' ||
                tool === 'list_processes' ||
                tool === 'attempt_completion' ||
                tool === 'skill' ||
                tool === 'todowrite'
              ) {
                map[tool] = allowAll(tool, false);
              } else if (
                tool === 'write_file' ||
                tool === 'edit_file' ||
                tool === 'apply_patch' ||
                tool === 'batch_patch' ||
                tool === 'create_directory' ||
                tool === 'rename_path' ||
                tool === 'memory_store'
              ) {
                map[tool] = ask(tool);
              } else {
                map[tool] = deny(tool);
              }
              break;
            }
    }
  }

  return map;
}

export async function loadPermissions(
  workspaceRoot: string,
  defaultTrustLevel: TrustLevel = 'low',
): Promise<PermissionsMap> {
  try {
    const stored = await invoke<Record<string, string>>('load_permissions', {
      workspaceRoot,
    });
    const storedKeys = Object.keys(stored);
    if (storedKeys.length === 0) {
      return trustMapToPermissionsMap(
        getPermissionsForTrustLevel(defaultTrustLevel),
      );
    }
    const merged: PermissionsMap = trustMapToPermissionsMap(
      getPermissionsForTrustLevel(defaultTrustLevel),
    );
    for (const [tool, value] of Object.entries(stored)) {
      if (value === 'allow' || value === 'ask' || value === 'deny') {
        merged[tool] = value;
      }
    }
    return merged;
  } catch {
    return trustMapToPermissionsMap(
      getPermissionsForTrustLevel(defaultTrustLevel),
    );
  }
}

export async function savePermission(
  workspaceRoot: string,
  toolName: string,
  permission: ToolPermissionValue,
): Promise<void> {
  await invoke('save_permission', {
    workspaceRoot,
    toolName,
    permission,
  });
}

export function checkPermission(
  toolName: string,
  permissions: PermissionsMap,
): ToolPermissionValue {
  // SEC (B4): a freshly constructed ToolExecutor starts with permissions={}
  // and fills it async via loadPermissions. Falling back to the permissive
  // DEFAULT_PERMISSIONS ('allow' for writes) in that window silently ran
  // write_file/edit_file/apply_patch without approval. A missing entry means
  // "not yet resolved" — treat it as ask, never allow.
  return permissions[toolName] ?? 'ask';
}

/**
 * Get tool permissions for a given permission mode.
 * - plan: read-only, all mutations denied
 * - workspace-write: reads + writes allowed, terminal/destructive ask
 * - untrusted: everything asks (B2B default)
 * - never-ask: everything allowed (sandbox-only)
 * NOTE: removed — the runtime uses trust tiers, not these modes.
 */
