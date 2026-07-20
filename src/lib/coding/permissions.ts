import { invoke } from '@tauri-apps/api/core';
import { CODING_TOOLS } from './tools';

export type TrustLevel = 'low' | 'medium' | 'high';
export const TRUST_LEVELS: TrustLevel[] = ['low', 'medium', 'high'];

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
  lsp: 'ask',
  start_process: 'allow',
  read_process_output: 'allow',
  kill_process: 'allow',
  list_processes: 'allow',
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
          map[tool] = allowAll(tool, false);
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
        // True read-only: allow exploration tools only; deny all mutations.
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
  return permissions[toolName] ?? DEFAULT_PERMISSIONS[toolName] ?? 'ask';
}
