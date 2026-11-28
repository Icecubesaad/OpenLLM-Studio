import { describe, expect, it } from 'vitest';
import {
  autoModeFastPath,
  isAutoModeAllowlistedToolName,
  HeuristicPermissionClassifier,
} from './permissionClassifier';

// Regression for B1: the auto-mode allowlist must use the REAL tool names
// (tools.ts registry), not foreign names like list_dir/grep_search/todo_write
// which silently disabled the fast-path for every safe read-only tool.

const REAL_READ_TOOLS = [
  'read_file',
  'list_directory',
  'search_code',
  'search_codebase',
  'find_symbol',
  'get_callers',
  'get_callees',
  'get_implementations',
  'blast_radius',
  'glob',
  'grep',
  'lsp',
  'git_status',
  'git_diff',
  'memory_recall',
  'search_mcp_tools',
  'todowrite',
];

const FOREIGN_NAMES = ['list_dir', 'grep_search', 'glob_search', 'code_graph', 'memory_read', 'search_memory', 'todo_write'];

describe('autoModeFastPath allowlist (B1)', () => {
  it('allowlists every real read-only tool name', () => {
    for (const name of REAL_READ_TOOLS) {
      expect(isAutoModeAllowlistedToolName(name), name).toBe(true);
      const outcome = autoModeFastPath({ toolName: name, args: {}, workspaceRoot: '/ws' });
      expect(outcome?.verdict, name).toBe('allow');
    }
  });

  it('does not match foreign (non-real) tool names', () => {
    for (const name of FOREIGN_NAMES) {
      expect(isAutoModeAllowlistedToolName(name), name).toBe(false);
    }
  });

  it('does not auto-allow mutating tools via the allowlist', () => {
    for (const name of ['run_command', 'write_file', 'edit_file', 'delete_path', 'git_commit', 'task', 'batch_task']) {
      expect(isAutoModeAllowlistedToolName(name), name).toBe(false);
    }
  });
});

describe('HeuristicPermissionClassifier (B1)', () => {
  it('allows read-only tools without an LLM call', async () => {
    const c = new HeuristicPermissionClassifier();
    const out = await c.classify({ toolName: 'grep', args: { pattern: 'x' }, workspaceRoot: '/ws' });
    expect(out.verdict).toBe('allow');
  });

  it('requires approval for real workspace mutation tools', async () => {
    const c = new HeuristicPermissionClassifier();
    for (const name of ['write_file', 'edit_file', 'apply_patch', 'batch_patch']) {
      const out = await c.classify({ toolName: name, args: { path: '/ws/a.ts' }, workspaceRoot: '/ws' });
      expect(out.verdict, name).toBe('ask');
    }
  });

  it('requires approval when git_branch creates a branch', async () => {
    const c = new HeuristicPermissionClassifier();
    expect(isAutoModeAllowlistedToolName('git_branch')).toBe(false);
    await expect(c.classify({
      toolName: 'git_branch',
      args: { name: 'feature/safe' },
      workspaceRoot: '/ws',
    })).resolves.toMatchObject({ verdict: 'ask' });
    await expect(c.classify({
      toolName: 'git_branch',
      args: {},
      workspaceRoot: '/ws',
    })).resolves.toMatchObject({ verdict: 'allow' });
  });
});
