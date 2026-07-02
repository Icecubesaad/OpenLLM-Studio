import { invoke } from '@tauri-apps/api/core';
import { CODING_TOOLS } from './tools';

export type ToolPermission = 'allow' | 'ask' | 'deny';

export const DEFAULT_PERMISSIONS: Record<string, ToolPermission> = {
  read_file: 'allow',
  list_directory: 'allow',
  edit_file: 'allow',
  write_file: 'allow',
  search_code: 'allow',
  semantic_search: 'allow',
  run_command: 'ask',
  create_directory: 'allow',
  delete_path: 'ask',
  rename_path: 'ask',
  glob: 'allow',
  grep: 'allow',
  run_tests: 'ask',
  attempt_completion: 'allow',
  apply_patch: 'ask',
  todowrite: 'allow',
  webfetch: 'ask',
  websearch: 'ask',
  task: 'ask',
  lsp: 'ask',
  start_process: 'allow',
  read_process_output: 'allow',
  kill_process: 'allow',
  list_processes: 'allow',
};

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

export type PermissionsMap = Record<string, ToolPermission>;

export async function loadPermissions(workspaceRoot: string): Promise<PermissionsMap> {
  try {
    const stored = await invoke<Record<string, string>>('load_permissions', {
      workspaceRoot,
    });
    const merged: PermissionsMap = { ...DEFAULT_PERMISSIONS };
    for (const [tool, value] of Object.entries(stored)) {
      if (value === 'allow' || value === 'ask' || value === 'deny') {
        merged[tool] = value;
      }
    }
    return merged;
  } catch {
    return { ...DEFAULT_PERMISSIONS };
  }
}

export async function savePermission(
  workspaceRoot: string,
  toolName: string,
  permission: ToolPermission,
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
): ToolPermission {
  return permissions[toolName] ?? DEFAULT_PERMISSIONS[toolName] ?? 'ask';
}
