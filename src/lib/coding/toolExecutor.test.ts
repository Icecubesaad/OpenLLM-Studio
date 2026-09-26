import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ToolExecutor } from './toolExecutor';
import { SessionFileRegistry } from './sessionFileRegistry';
import type { Skill } from './skills';

const writeWorkspaceFile = vi.fn().mockResolvedValue(undefined);
const readWorkspaceFile = vi.fn().mockResolvedValue('');
const deleteWorkspacePath = vi.fn().mockResolvedValue(undefined);
const renameWorkspacePath = vi.fn().mockResolvedValue(undefined);
const createWorkspaceDirectory = vi.fn().mockResolvedValue(undefined);
const listWorkspaceFiles = vi.fn().mockRejectedValue(new Error('not a dir'));
const runLinter = vi.fn().mockResolvedValue([]);
const gitCheckpoint = vi.fn().mockResolvedValue(undefined);
const gitCommitWorkspace = vi.fn().mockResolvedValue('');
const applyDiff = vi.fn().mockImplementation((_search: string, replace: string) => Promise.resolve(replace));
const runGitCommand = vi.fn().mockResolvedValue('');
const loadPermissions = vi.fn().mockResolvedValue({});
const savePermission = vi.fn().mockResolvedValue(undefined);
const mcpCallTool = vi.fn().mockResolvedValue('');
const mcpAuthorizeToolOnce = vi.fn().mockResolvedValue('approval-token');
const mcpListTools = vi.fn().mockResolvedValue([]);

vi.mock('./tauri', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./tauri')>();
  return {
    ...actual,
    writeWorkspaceFile: (...args: unknown[]) => writeWorkspaceFile(...args),
    readWorkspaceFile: (...args: unknown[]) => readWorkspaceFile(...args),
    deleteWorkspacePath: (...args: unknown[]) => deleteWorkspacePath(...args),
    renameWorkspacePath: (...args: unknown[]) => renameWorkspacePath(...args),
    createWorkspaceDirectory: (...args: unknown[]) => createWorkspaceDirectory(...args),
    listWorkspaceFiles: (...args: unknown[]) => listWorkspaceFiles(...args),
    runLinter: (...args: unknown[]) => runLinter(...args),
    gitCheckpoint: (...args: unknown[]) => gitCheckpoint(...args),
    gitCommitWorkspace: (...args: unknown[]) => gitCommitWorkspace(...args),
    applyDiff: (...args: unknown[]) => applyDiff(...args),
    runGitCommand: (...args: unknown[]) => runGitCommand(...args),
    loadPermissions: (...args: unknown[]) => loadPermissions(...args),
    savePermission: (...args: unknown[]) => savePermission(...args),
    mcpCallTool: (...args: unknown[]) => mcpCallTool(...args),
    mcpAuthorizeToolOnce: (...args: unknown[]) => mcpAuthorizeToolOnce(...args),
    mcpListTools: (...args: unknown[]) => mcpListTools(...args),
  };
});

describe('ToolExecutor file registry integration', () => {
  const workspaceRoot = '/workspace';
  let executor: ToolExecutor;

  beforeEach(() => {
    vi.clearAllMocks();
    readWorkspaceFile.mockResolvedValue('');
    listWorkspaceFiles.mockRejectedValue(new Error('not a dir'));
    executor = new ToolExecutor(workspaceRoot);
  });

  it('exposes a SessionFileRegistry instance', () => {
    expect(executor.fileRegistry).toBeInstanceOf(SessionFileRegistry);
  });

  it('defaults step number to 0', () => {
    expect(executor.getStepNumber()).toBe(0);
  });

  it('setStepNumber updates the step number', () => {
    executor.setStepNumber(7);
    expect(executor.getStepNumber()).toBe(7);
  });

  it('beginStep optionally sets the step number', () => {
    executor.beginStep(3);
    expect(executor.getStepNumber()).toBe(3);
  });

  it('records write_file events after a successful write', async () => {
    executor.setStepNumber(2);
    await executor.executeTool('write_file', { path: 'src/foo.txt', content: 'hello;\n', overwrite: true }, { applyMutations: true });
    expect(executor.fileRegistry.getFileHistory('/workspace/src/foo.txt')).toEqual([
      { step: 2, action: 'write' },
    ]);
  });

  it('records edit_file events after a successful edit', async () => {
    executor.setStepNumber(4);
    readWorkspaceFile.mockResolvedValue('old content');
    await executor.executeTool('edit_file', {
      path: 'foo.txt',
      search: 'old content',
      replace: 'new content',
    }, { applyMutations: true });
    expect(executor.fileRegistry.getFileHistory('/workspace/foo.txt')).toEqual([
      { step: 4, action: 'edit' },
    ]);
  });

  it('records apply_patch events after a successful patch', async () => {
    executor.setStepNumber(5);
    readWorkspaceFile.mockResolvedValue('old content');
    await executor.executeTool('apply_patch', {
      path: 'foo.txt',
      diff: '===search===\nold content\n===replace===\nnew content',
    }, { applyMutations: true });
    expect(executor.fileRegistry.getFileHistory('/workspace/foo.txt')).toEqual([
      { step: 5, action: 'edit' },
    ]);
  });

  it('records batch_patch events after successful atomic writes', async () => {
    executor.setStepNumber(6);
    readWorkspaceFile.mockResolvedValue('original');
    await executor.executeTool('batch_patch', {
      patches: JSON.stringify([
        {
          path: 'a.txt',
          diff: '===search===\noriginal\n===replace===\nupdated',
          description: 'update a',
        },
        {
          path: 'b.txt',
          diff: '===search===\noriginal\n===replace===\nupdated',
          description: 'update b',
        },
      ]),
    }, { applyMutations: true });
    expect(executor.fileRegistry.getFileHistory('/workspace/a.txt')).toEqual([
      { step: 6, action: 'edit' },
    ]);
    expect(executor.fileRegistry.getFileHistory('/workspace/b.txt')).toEqual([
      { step: 6, action: 'edit' },
    ]);
  });

  it('records delete_path events when permission is allow', async () => {
    executor.setStepNumber(7);
    executor.setPermissions({ delete_path: 'allow' });
    await executor.executeToolWithLimits('delete_path', { path: 'old.txt' });
    expect(executor.fileRegistry.getFileHistory('/workspace/old.txt')).toEqual([
      { step: 7, action: 'delete' },
    ]);
  });

  it('records rename_path events when permission is allow', async () => {
    executor.setStepNumber(8);
    executor.setPermissions({ rename_path: 'allow' });
    await executor.executeToolWithLimits('rename_path', {
      old_path: 'old.txt',
      new_path: 'new.txt',
    });
    expect(executor.fileRegistry.getFileHistory('/workspace/old.txt')).toEqual([
      { step: 8, action: 'rename', newPath: '/workspace/new.txt' },
    ]);
  });

  it('records approved delete operations', async () => {
    executor.setStepNumber(9);
    await executor.runApprovedFileOperation('__DELETE__/workspace/approved.txt');
    expect(executor.fileRegistry.getFileHistory('/workspace/approved.txt')).toEqual([
      { step: 9, action: 'delete' },
    ]);
  });

  it('records approved rename operations', async () => {
    executor.setStepNumber(10);
    await executor.runApprovedFileOperation('__RENAME__/workspace/from.txt::/workspace/to.txt');
    expect(executor.fileRegistry.getFileHistory('/workspace/from.txt')).toEqual([
      { step: 10, action: 'rename', newPath: '/workspace/to.txt' },
    ]);
  });
});

describe('ToolExecutor git tools', () => {
  const workspaceRoot = '/workspace';
  let executor: ToolExecutor;

  beforeEach(() => {
    vi.clearAllMocks();
    runGitCommand.mockResolvedValue('');
    executor = new ToolExecutor(workspaceRoot);
  });

  it('git_status runs status and formats the result', async () => {
    runGitCommand.mockResolvedValue('## main\n M src/foo.ts\n?? src/bar.ts');
    const out = await executor.executeTool('git_status', {});
    expect(runGitCommand).toHaveBeenCalledWith(workspaceRoot, ['status', '--porcelain=v1', '-b']);
    expect(out.result).toContain('main');
    expect(out.result).toContain('src/foo.ts');
    expect(out.result).toContain('src/bar.ts');
  });

  it('git_diff runs diff for a specific file', async () => {
    runGitCommand.mockResolvedValue('diff --git a/foo.ts b/foo.ts\n+change');
    const out = await executor.executeTool('git_diff', { file_path: 'src/foo.ts' });
    expect(runGitCommand).toHaveBeenCalledWith(workspaceRoot, ['diff', 'src/foo.ts']);
    expect(out.result).toContain('foo.ts');
    expect(out.result).toContain('change');
  });

  it('git_diff runs full diff when no file_path is provided', async () => {
    runGitCommand.mockResolvedValue('diff output');
    const out = await executor.executeTool('git_diff', {});
    expect(runGitCommand).toHaveBeenCalledWith(workspaceRoot, ['diff']);
    expect(out.result).toContain('diff output');
  });

  it('git_commit requires a message', async () => {
    const out = await executor.executeTool('git_commit', { message: '' });
    expect(out.result).toMatch(/Error: commit requires a non-empty message/);
    expect(runGitCommand).not.toHaveBeenCalled();
  });

  it('git_commit stages and commits with the provided message', async () => {
    gitCommitWorkspace.mockResolvedValue('[main abc123] commit msg');
    const out = await executor.executeTool('git_commit', { message: 'commit msg' });
    expect(gitCommitWorkspace).toHaveBeenCalledWith(workspaceRoot, 'commit msg');
    expect(out.result).toContain('[main abc123]');
  });

  it('git_commit sanitizes multiline messages', async () => {
    gitCommitWorkspace.mockResolvedValue('committed');
    await executor.executeTool('git_commit', { message: 'line1\nline2' });
    expect(gitCommitWorkspace).toHaveBeenCalledWith(workspaceRoot, 'line1 line2');
  });

  it('git_branch lists branches when no name is provided', async () => {
    runGitCommand.mockResolvedValue('* main                abc123 [origin/main] message');
    const out = await executor.executeTool('git_branch', {});
    expect(runGitCommand).toHaveBeenCalledWith(workspaceRoot, ['branch', '-vv']);
    expect(out.result).toContain('* main');
  });

  it('git_branch creates and checks out a new branch', async () => {
    runGitCommand.mockResolvedValue('');
    const out = await executor.executeTool('git_branch', { name: 'feature-x' });
    expect(runGitCommand).toHaveBeenCalledWith(workspaceRoot, ['checkout', '-b', 'feature-x']);
    expect(out.result).toContain('Created and checked out branch feature-x');
  });
});

describe('ToolExecutor skill execution', () => {
  const workspaceRoot = '/workspace';
  let executor: ToolExecutor;

  beforeEach(() => {
    vi.clearAllMocks();
    executor = new ToolExecutor(workspaceRoot);
  });

  const sampleSkill: Skill = {
    id: 'refactor/move-helper',
    name: 'Move helper function',
    description: 'Moves a helper between files and updates imports.',
    content: '1. Read the source file.\n2. Move the helper.\n3. Update imports.',
  };

  it('returns an error when skill_id is missing', async () => {
    const out = await executor.executeTool('skill', {});
    expect(out.result).toMatch(/Error: skill requires a "skill_id" argument/);
  });

  it('returns an error when the skill is unknown', async () => {
    executor.setAvailableSkills([sampleSkill]);
    const out = await executor.executeTool('skill', { skill_id: 'unknown/skill' });
    expect(out.result).toMatch(/Error: Unknown skill "unknown\/skill"/);
    expect(out.result).toContain('refactor/move-helper');
  });

  it('returns skill content when skill is found', async () => {
    executor.setAvailableSkills([sampleSkill]);
    const out = await executor.executeTool('skill', { skill_id: 'refactor/move-helper' });
    expect(out.result).toContain('[skill: refactor/move-helper]');
    expect(out.result).toContain(sampleSkill.name);
    expect(out.result).toContain(sampleSkill.description);
    expect(out.result).toContain(sampleSkill.content);
  });

  it('parses JSON string parameters and includes them in the result', async () => {
    executor.setAvailableSkills([sampleSkill]);
    const parameters = { old_path: 'src/helpers.ts', new_path: 'src/utils.ts' };
    const out = await executor.executeTool('skill', {
      skill_id: 'refactor/move-helper',
      parameters: JSON.stringify(parameters),
    });
    expect(out.result).toContain('Parameters:');
    expect(out.result).toContain('old_path');
    expect(out.result).toContain('src/helpers.ts');
  });

  it('accepts parameters as an object', async () => {
    executor.setAvailableSkills([sampleSkill]);
    const parameters = { old_path: 'src/helpers.ts', new_path: 'src/utils.ts' };
    const out = await executor.executeTool('skill', {
      skill_id: 'refactor/move-helper',
      parameters,
    });
    expect(out.result).toContain('Parameters:');
    expect(out.result).toContain('src/helpers.ts');
  });

  it('returns an error for invalid JSON parameters', async () => {
    executor.setAvailableSkills([sampleSkill]);
    const out = await executor.executeTool('skill', {
      skill_id: 'refactor/move-helper',
      parameters: '{not valid json}',
    });
    expect(out.result).toMatch(/Error: skill "refactor\/move-helper" received invalid JSON parameters/);
  });

  it('replaces previously available skills on each call', async () => {
    executor.setAvailableSkills([sampleSkill]);
    executor.setAvailableSkills([]);
    const out = await executor.executeTool('skill', { skill_id: 'refactor/move-helper' });
    expect(out.result).toMatch(/Error: Unknown skill/);
  });
});

describe('ToolExecutor step lifecycle', () => {
  const workspaceRoot = '/workspace';
  let executor: ToolExecutor;

  beforeEach(() => {
    vi.clearAllMocks();
    readWorkspaceFile.mockResolvedValue('original content');
    listWorkspaceFiles.mockRejectedValue(new Error('not a dir'));
    executor = new ToolExecutor(workspaceRoot);
    // Default is deny-until-loaded (B4); these tests exercise the write path.
    executor.setPermissions({ write_file: 'allow', edit_file: 'allow' });
  });

  it('beginStep clears current step edit tracking and optionally sets step number', async () => {
    await executor.executeToolWithLimits('write_file', { path: 'src/foo.txt', content: 'new content;\n', overwrite: true });
    // Writes auto-apply (accepted) — no Accept gate; tracked via getAllEdits.
    expect(executor.getPendingEdits()).toHaveLength(0);
    expect(executor.getAllEdits()).toHaveLength(1);
    expect(executor.getAllEdits()[0].status).toBe('accepted');

    executor.beginStep(5);
    expect(executor.getStepNumber()).toBe(5);
    const reverted = await executor.rollbackStep();
    expect(reverted).toBe(0);
    expect(executor.getAllEdits()).toHaveLength(1);
  });

  it('endStep finalizes edits so they are no longer rolled back by rollbackStep', async () => {
    await executor.executeToolWithLimits('write_file', { path: 'src/foo.txt', content: 'new content;\n', overwrite: true });
    const edit = executor.getAllEdits()[0];
    expect(edit).toBeDefined();

    executor.endStep();
    const reverted = await executor.rollbackStep();
    expect(reverted).toBe(0);
    expect(executor.getAllEdits()).toHaveLength(1);
    expect(executor.getAllEdits()[0].id).toBe(edit.id);
  });

  it('rollbackStep reverts edits created during the current step and clears tracking', async () => {
    await executor.executeToolWithLimits('write_file', { path: 'src/foo.txt', content: 'new content;\n', overwrite: true });
    expect(executor.getAllEdits()).toHaveLength(1);
    expect(writeWorkspaceFile).toHaveBeenLastCalledWith('/workspace/src/foo.txt', 'new content;\n', '/workspace');

    const reverted = await executor.rollbackStep();
    expect(reverted).toBe(1);
    expect(executor.getAllEdits()).toHaveLength(0);
    expect(writeWorkspaceFile).toHaveBeenLastCalledWith('/workspace/src/foo.txt', 'original content', '/workspace');
  });

  it('rollbackStep only reverts edits from the current step', async () => {
    await executor.executeToolWithLimits('write_file', { path: 'src/a.txt', content: 'a new;\n', overwrite: true });
    executor.beginStep(2);
    readWorkspaceFile.mockResolvedValue('b original');
    await executor.executeToolWithLimits('write_file', { path: 'src/b.txt', content: 'b new;\n', overwrite: true });

    const reverted = await executor.rollbackStep();
    expect(reverted).toBe(1);
    expect(writeWorkspaceFile).toHaveBeenLastCalledWith('/workspace/src/b.txt', 'b original', '/workspace');
    expect(executor.getAllEdits()).toHaveLength(1);
    expect(executor.getAllEdits()[0].path).toBe('/workspace/src/a.txt');
  });
});

describe('ToolExecutor MCP permission gate', () => {
  const workspaceRoot = '/workspace';
  let executor: ToolExecutor;

  beforeEach(() => {
    vi.clearAllMocks();
    loadPermissions.mockResolvedValue({});
    savePermission.mockResolvedValue(undefined);
    mcpCallTool.mockResolvedValue('done');
    mcpAuthorizeToolOnce.mockResolvedValue('approval-token');
    executor = new ToolExecutor(workspaceRoot);
  });

  it('prompts for non-mutating MCP tools without an explicit allow (no name bypass)', async () => {
    const out = await executor.executeTool('mcp_server__read_file', { path: 'foo.txt' });
    expect(loadPermissions).toHaveBeenCalled();
    expect(mcpCallTool).not.toHaveBeenCalled();
    expect(out.needsApproval).toBe(true);
  });

  it('runs non-mutating MCP tools with an explicit allow', async () => {
    loadPermissions.mockResolvedValue({ 'mcp_server__read_file': 'allow' });
    const out = await executor.executeTool('mcp_server__read_file', { path: 'foo.txt' });
    expect(mcpCallTool).toHaveBeenCalledWith('server', 'read_file', { path: 'foo.txt' }, workspaceRoot);
    expect(out.result).toBe('done');
  });

  it('treats search_mcp_tools as non-mutating and skips permission checks', async () => {
    const out = await executor.executeTool('mcp_server__search_mcp_tools', { query: 'git' });
    expect(loadPermissions).not.toHaveBeenCalled();
    expect(mcpCallTool).toHaveBeenCalledWith('server', 'search_mcp_tools', { query: 'git' }, workspaceRoot);
    expect(out.result).toBe('done');
  });

  it('denies mutating MCP tools when permission is deny', async () => {
    loadPermissions.mockResolvedValue({ 'mcp_server__write_file': 'deny' });
    const out = await executor.executeTool('mcp_server__write_file', { path: 'foo.txt', content: 'hello' });
    expect(loadPermissions).toHaveBeenCalledWith(workspaceRoot);
    expect(mcpCallTool).not.toHaveBeenCalled();
    // Prefixed with Error so the agent loop classifies a denial as a failure.
    expect(out.result).toMatch(/^Error: Permission denied for MCP tool 'server\/write_file'/);
  });

  it('raises a real approval request for mutating MCP tools when permission is ask', async () => {
    loadPermissions.mockResolvedValue({ 'mcp_server__delete_file': 'ask' });
    const out = await executor.executeTool('mcp_server__delete_file', { path: 'foo.txt' });
    expect(mcpCallTool).not.toHaveBeenCalled();
    // Previously this returned prose telling the model to prompt the user, which
    // it cannot do — no dialog appeared and the agent stalled.
    expect(out.needsApproval).toBe(true);
    expect(out.command).toBe('__TOOL__mcp_server__delete_file');
    expect(out.result).toMatch(/requires user approval: server\/delete_file/);
  });

  it('runs an approved MCP tool without asking again', async () => {
    loadPermissions.mockResolvedValue({ 'mcp_server__delete_file': 'ask' });
    const out = await executor.executeToolWithPermission(
      'mcp_server__delete_file',
      { path: 'foo.txt' },
      'allow',
      'durable',
    );
    expect(savePermission).toHaveBeenCalledWith(
      workspaceRoot,
      'mcp_server__delete_file',
      'allow',
    );
    expect(mcpCallTool).toHaveBeenCalledWith('server', 'delete_file', { path: 'foo.txt' }, workspaceRoot);
    expect(out.result).toBe('done');
  });

  it('does not call Rust when the approved MCP permission cannot be persisted', async () => {
    savePermission.mockRejectedValueOnce(new Error('disk full'));

    const out = await executor.executeToolWithPermission(
      'mcp_server__delete_file',
      { path: 'foo.txt' },
      'allow',
      'durable',
    );

    expect(mcpCallTool).not.toHaveBeenCalled();
    expect(out.result).toMatch(/Could not persist permission/);
  });

  it('uses a native one-shot token without persisting a durable permission', async () => {
    const out = await executor.executeToolWithPermission(
      'mcp_server__delete_file',
      { path: 'foo.txt' },
      'allow',
      'once',
    );

    expect(savePermission).not.toHaveBeenCalled();
    expect(mcpAuthorizeToolOnce).toHaveBeenCalledWith(
      'server',
      'delete_file',
      workspaceRoot,
    );
    expect(mcpCallTool).toHaveBeenCalledWith(
      'server',
      'delete_file',
      { path: 'foo.txt' },
      workspaceRoot,
      'approval-token',
    );
    expect(out.result).toBe('done');
  });

  it('allows mutating MCP tools when permission is allow', async () => {
    loadPermissions.mockResolvedValue({ 'mcp_server__create_issue': 'allow' });
    const out = await executor.executeTool('mcp_server__create_issue', { title: 'bug' });
    expect(mcpCallTool).toHaveBeenCalledWith('server', 'create_issue', { title: 'bug' }, workspaceRoot);
    expect(out.result).toBe('done');
  });

  it('does not let a server-level permission authorize an MCP tool', async () => {
    loadPermissions.mockResolvedValue({ mcp_server: 'deny' });
    const out = await executor.executeTool('mcp_server__update_record', { id: 1 });
    expect(mcpCallTool).not.toHaveBeenCalled();
    expect(out.needsApproval).toBe(true);
  });

  it('does not let a bare tool permission authorize an MCP tool', async () => {
    loadPermissions.mockResolvedValue({ update_record: 'allow' });
    const out = await executor.executeTool('mcp_server__update_record', { id: 1 });
    expect(mcpCallTool).not.toHaveBeenCalled();
    expect(out.needsApproval).toBe(true);
  });

  it('does not share an exact permission between MCP servers', async () => {
    loadPermissions.mockResolvedValue({ 'mcp_server__update_record': 'allow' });
    const out = await executor.executeTool('mcp_other__update_record', { id: 1 });
    expect(mcpCallTool).not.toHaveBeenCalled();
    expect(out.needsApproval).toBe(true);
  });

  it('detects mutating verbs case-insensitively', async () => {
    loadPermissions.mockResolvedValue({ 'mcp_server__DEPLOY': 'deny' });
    const out = await executor.executeTool('mcp_server__DEPLOY', {});
    expect(mcpCallTool).not.toHaveBeenCalled();
    expect(out.result).toMatch(/Permission denied/);
  });
});

describe('ToolExecutor recovered write approval gate', () => {
  const workspaceRoot = '/workspace';
  let executor: ToolExecutor;

  beforeEach(() => {
    vi.clearAllMocks();
    readWorkspaceFile.mockRejectedValue(new Error('file not found'));
    listWorkspaceFiles.mockRejectedValue(new Error('not a dir'));
    writeWorkspaceFile.mockResolvedValue(undefined);
    executor = new ToolExecutor(workspaceRoot);
    executor.setPermissions({ write_file: 'allow' });
  });

  it('previews a recovered write even when normal writes are allowed', async () => {
    const out = await executor.executeToolWithLimits('write_file', {
      path: 'src/recovered.ts',
      content: 'export const recovered = true;\n',
      __recoveredWrite: true,
    });

    expect(out.needsApproval).toBe(true);
    expect(out.command).toBe('__TOOL__write_file');
    expect(out.result).toContain('No files were modified');
    expect(writeWorkspaceFile).not.toHaveBeenCalled();
  });

  it('writes a recovered call only through an explicit approved replay', async () => {
    const args = {
      path: 'src/recovered.ts',
      content: 'export const recovered = true;\n',
      __recoveredWrite: true,
    };

    await executor.executeToolWithLimits('write_file', args);
    expect(writeWorkspaceFile).not.toHaveBeenCalled();

    const approved = await executor.executeToolWithPermission('write_file', args, 'allow');
    expect(approved.result).toContain('Created');
    expect(writeWorkspaceFile).toHaveBeenCalledWith(
      '/workspace/src/recovered.ts',
      args.content,
      workspaceRoot,
    );
  });
});

describe('ToolExecutor risk classification and approval gating', () => {
  const workspaceRoot = '/workspace';
  let executor: ToolExecutor;

  beforeEach(() => {
    vi.clearAllMocks();
    readWorkspaceFile.mockResolvedValue('original content');
    listWorkspaceFiles.mockRejectedValue(new Error('not a dir'));
    executor = new ToolExecutor(workspaceRoot);
  });

  it('executes read_file without approval regardless of permission', async () => {
    readWorkspaceFile.mockResolvedValue('file content');
    executor.setPermissions({ read_file: 'ask' });
    const out = await executor.executeToolWithLimits('read_file', { path: 'foo.txt' });
    expect(out.needsApproval).toBeFalsy();
    expect(out.result).toContain('file content');
    expect(readWorkspaceFile).toHaveBeenCalledWith('/workspace/foo.txt', '/workspace');
  });

  it('classifies run_command as terminal and returns needsApproval under ask', async () => {
    executor.setPermissions({ run_command: 'ask' });
    const out = await executor.executeToolWithLimits('run_command', { command: 'npm test' });
    expect(out.needsApproval).toBe(true);
    expect(out.command).toBe('npm test');
    expect(out.result).toMatch(/requires user approval/);
  });

  it('blocks dangerous terminal commands before prompting', async () => {
    executor.setPermissions({ run_command: 'ask' });
    const out = await executor.executeToolWithLimits('run_command', { command: 'rm -rf /' });
    expect(out.needsApproval).toBeFalsy();
    expect(out.result).toMatch(/blocked|dangerous/i);
  });

  it('executes run_command directly when permission is allow', async () => {
    executor.setPermissions({ run_command: 'allow' });
    const out = await executor.executeToolWithLimits('run_command', { command: 'echo ok' });
    expect(out.needsApproval).toBeFalsy();
    // The terminal layer is not mocked in this suite; expect a clean execution
    // attempt rather than an approval prompt.
    expect(out.result).not.toMatch(/requires user approval/);
  });

  it('returns a controlled error for write_file when permission is deny', async () => {
    executor.setPermissions({ write_file: 'deny' });
    const out = await executor.executeToolWithLimits('write_file', {
      path: 'foo.txt',
      content: 'hello;\n',
      description: 'test',
    });
    expect(out.needsApproval).toBeFalsy();
    expect(out.result).toMatch(/denied by project permissions/);
    expect(writeWorkspaceFile).not.toHaveBeenCalled();
  });

  it('returns needsApproval for write_file when permission is ask', async () => {
    executor.setPermissions({ write_file: 'ask' });
    const out = await executor.executeToolWithLimits('write_file', {
      path: 'src/foo.txt',
      content: 'hello;\n',
      description: 'test',
    });
    expect(out.needsApproval).toBe(true);
    expect(out.command).toBe('__TOOL__write_file');
    expect(out.result).toMatch(/explicit approval is required/);
    expect(writeWorkspaceFile).not.toHaveBeenCalled();
  });

  it('executes write_file directly when permission is allow', async () => {
    readWorkspaceFile.mockRejectedValue(new Error('file not found'));
    executor.setPermissions({ write_file: 'allow' });
    const out = await executor.executeToolWithLimits('write_file', {
      path: 'src/foo.txt',
      content: 'hello;\n',
      description: 'test',
    });
    expect(out.needsApproval).toBeFalsy();
    expect(out.result).toContain('Created src/foo.txt');
    expect(writeWorkspaceFile).toHaveBeenCalledWith('/workspace/src/foo.txt', 'hello;\n', '/workspace');
  });

  it('executeToolWithPermission overrides permission for a single call', async () => {
    readWorkspaceFile.mockRejectedValue(new Error('file not found'));
    executor.setPermissions({ write_file: 'ask' });
    const out = await executor.executeToolWithPermission('write_file', {
      path: 'src/foo.txt',
      content: 'hello;\n',
      description: 'test',
    }, 'allow');
    expect(out.needsApproval).toBeFalsy();
    expect(out.result).toContain('Created src/foo.txt');
    expect(writeWorkspaceFile).toHaveBeenCalledWith('/workspace/src/foo.txt', 'hello;\n', '/workspace');

    // Original permission map is restored, so a follow-up call still asks.
    writeWorkspaceFile.mockClear();
    const out2 = await executor.executeToolWithLimits('write_file', {
      path: 'src/bar.txt',
      content: 'world',
      description: 'test',
    });
    expect(out2.needsApproval).toBe(true);
    expect(writeWorkspaceFile).not.toHaveBeenCalled();
  });

  it('keeps edit_file preview-only until approval replay', async () => {
    readWorkspaceFile.mockResolvedValue('old content');
    executor.setPermissions({ edit_file: 'ask' });
    const args = {
      path: 'src/foo.txt',
      search: 'old content',
      replace: 'new content',
      description: 'edit',
    };

    const preview = await executor.executeToolWithLimits('edit_file', args);
    expect(preview.needsApproval).toBe(true);
    expect(writeWorkspaceFile).not.toHaveBeenCalled();

    const applied = await executor.executeToolWithPermission('edit_file', args, 'allow');
    expect(applied.result).toContain('Updated src/foo.txt');
    expect(writeWorkspaceFile).toHaveBeenCalledWith('/workspace/src/foo.txt', 'new content', '/workspace');
  });

  it('keeps apply_patch preview-only until approval replay', async () => {
    readWorkspaceFile.mockResolvedValue('old content');
    executor.setPermissions({ apply_patch: 'ask' });
    const args = {
      path: 'src/foo.txt',
      diff: '===search===\nold content\n===replace===\nnew content',
      description: 'patch',
    };

    const preview = await executor.executeToolWithLimits('apply_patch', args);
    expect(preview.needsApproval).toBe(true);
    expect(writeWorkspaceFile).not.toHaveBeenCalled();

    const applied = await executor.executeToolWithPermission('apply_patch', args, 'allow');
    expect(applied.result).toContain('Applied patch to src/foo.txt');
    expect(writeWorkspaceFile).toHaveBeenCalledWith('/workspace/src/foo.txt', 'new content', '/workspace');
  });

  it('keeps batch_patch preview-only until approval replay', async () => {
    readWorkspaceFile.mockResolvedValue('original');
    executor.setPermissions({ batch_patch: 'ask' });
    const args = {
      patches: JSON.stringify([
        { path: 'src/a.txt', diff: '===search===\noriginal\n===replace===\nupdated-a' },
        { path: 'src/b.txt', diff: '===search===\noriginal\n===replace===\nupdated-b' },
      ]),
    };

    const preview = await executor.executeToolWithLimits('batch_patch', args);
    expect(preview.needsApproval).toBe(true);
    expect(writeWorkspaceFile).not.toHaveBeenCalled();

    const applied = await executor.executeToolWithPermission('batch_patch', args, 'allow');
    expect(applied.result).toContain('2 file(s) updated atomically');
    expect(writeWorkspaceFile).toHaveBeenCalledTimes(2);
    expect(applied.pendingEdits).toHaveLength(2);
    expect(await executor.rollbackStep()).toBe(2);
    expect(writeWorkspaceFile).toHaveBeenCalledTimes(4);
  });

  it('keeps create_directory preview-only until approval replay', async () => {
    executor.setPermissions({ create_directory: 'ask' });
    const args = { path: 'src/new-directory' };

    const preview = await executor.executeToolWithLimits('create_directory', args);
    expect(preview.needsApproval).toBe(true);
    expect(createWorkspaceDirectory).not.toHaveBeenCalled();

    const applied = await executor.executeToolWithPermission('create_directory', args, 'allow');
    expect(applied.result).toContain('Directory created: src/new-directory');
    expect(createWorkspaceDirectory).toHaveBeenCalledWith('/workspace/src/new-directory', '/workspace');
  });

  it('keeps delete and rename preview-only until approval replay', async () => {
    executor.setPermissions({ delete_path: 'ask', rename_path: 'ask' });

    const deleteArgs = { path: 'src/old.txt' };
    const deletePreview = await executor.executeToolWithLimits('delete_path', deleteArgs);
    expect(deletePreview.needsApproval).toBe(true);
    expect(deleteWorkspacePath).not.toHaveBeenCalled();

    const renameArgs = { old_path: 'src/old.txt', new_path: 'src/new.txt' };
    const renamePreview = await executor.executeToolWithLimits('rename_path', renameArgs);
    expect(renamePreview.needsApproval).toBe(true);
    expect(renameWorkspacePath).not.toHaveBeenCalled();

    await executor.executeToolWithPermission('delete_path', deleteArgs, 'allow');
    await executor.executeToolWithPermission('rename_path', renameArgs, 'allow');
    expect(deleteWorkspacePath).toHaveBeenCalledWith('/workspace/src/old.txt', '/workspace');
    expect(renameWorkspacePath).toHaveBeenCalledWith('/workspace/src/old.txt', '/workspace/src/new.txt', '/workspace');
  });
});

describe('ToolExecutor plan mode writes', () => {
  const workspaceRoot = '/workspace';
  let executor: ToolExecutor;

  beforeEach(() => {
    vi.clearAllMocks();
    readWorkspaceFile.mockRejectedValue(new Error('file not found'));
    listWorkspaceFiles.mockRejectedValue(new Error('not a dir'));
    createWorkspaceDirectory.mockResolvedValue(undefined);
    writeWorkspaceFile.mockResolvedValue(undefined);
    executor = new ToolExecutor(workspaceRoot);
    executor.setPlanMode(true);
    executor.setPermissions({ write_file: 'allow' });
  });

  it('rewrites plan.md into .openllm/plans/plan.md', async () => {
    const out = await executor.executeToolWithLimits('write_file', {
      path: 'plan.md',
      content: '# My Plan\n\n## Goal\nShip it.\n',
      description: 'save plan',
    });
    expect(out.result).not.toMatch(/^Error:/);
    expect(out.needsApproval).toBe(true);
    expect(writeWorkspaceFile).not.toHaveBeenCalled();

    const approved = await executor.executeToolWithPermission('write_file', {
      path: 'plan.md',
      content: '# My Plan\n\n## Goal\nShip it.\n',
      description: 'save plan',
    }, 'allow');
    expect(approved.result).not.toMatch(/^Error:/);
    expect(writeWorkspaceFile).toHaveBeenCalledWith(
      expect.stringMatching(/[\\/]\.openllm[\\/]plans[\\/]plan\.md$/),
      expect.stringContaining('# My Plan'),
      '/workspace',
    );
    expect(approved.pendingEdit?.status).toBe('accepted');
    expect(executor.getPendingEdits()).toHaveLength(0);
    expect(executor.getAllEdits()).toHaveLength(1);
  });

  it('rejects non-markdown application source writes in plan mode', async () => {
    const out = await executor.executeToolWithLimits('write_file', {
      path: 'src/app.ts',
      content: 'export const x = 1;\n',
      description: 'code',
    });
    expect(out.result).toMatch(/Plan mode only allows writing plan documents/);
    expect(writeWorkspaceFile).not.toHaveBeenCalled();
  });
});


describe('ToolExecutor todowrite checklist parsing', () => {
  it('keeps newline-separated in-progress items as separate todos', async () => {
    const executor = new ToolExecutor('/workspace');
    const out = await executor.executeTool('todowrite', {
      items: '[x] Inspect\n[•] Implement\n[ ] Verify',
    });

    expect(executor.getTodos()).toEqual(['[x] Inspect', '[•] Implement', '[ ] Verify']);
    expect(out.result).toContain('Todo list (1/3 complete)');
    expect(executor.getTodosAsMarkdown()).toBe('- [x] Inspect\n- [ ] Implement\n- [ ] Verify');
  });
});


describe('ToolExecutor broad-discovery guard', () => {
  it('rejects one generic explorer for production-readiness work and prescribes a parallel plan', async () => {
    const executor = new ToolExecutor('/workspace');
    const out = await executor.executeTool('task', {
      agent: 'explorer',
      description: 'Explore the full project structure to make this production ready.',
    });

    expect(out.result).toContain('Parallel discovery required');
    expect(out.result).toContain('todowrite');
    expect(out.result).toContain('batch_task');
    expect(out.result).toContain('2–3 explicit independent scopes');
  });
});

describe('ToolExecutor internal file protection', () => {
  it('blocks reading internal .openllm replays and snapshots', async () => {
    const executor = new ToolExecutor('/workspace');
    const replayOut = await executor.executeTool('read_file', {
      path: '.openllm/replays/session-123.json',
    });
    expect(replayOut.result).toContain('is an internal runtime file and cannot be read');

    const snapOut = await executor.executeTool('read_file', {
      path: '.openllm/session-snapshot.json',
    });
    expect(snapOut.result).toContain('is an internal runtime file and cannot be read');

    expect(readWorkspaceFile).not.toHaveBeenCalled();
  });

  it('allows reading legitimate .openllm/plans and .openllm/memory.md', async () => {
    readWorkspaceFile.mockResolvedValue('# Plan content');
    const executor = new ToolExecutor('/workspace');
    const planOut = await executor.executeTool('read_file', {
      path: '.openllm/plans/my-plan.md',
    });
    expect(planOut.result).toContain('# Plan content');
    expect(readWorkspaceFile).toHaveBeenCalled();
  });
});



describe('ToolExecutor todowrite structured payloads', () => {
  it('normalizes a JSON-encoded task array instead of storing it as one todo', async () => {
    const executor = new ToolExecutor('/workspace');
    const out = await executor.executeTool('todowrite', {
      items: JSON.stringify([
        { item: 'Explore workspace structure', status: 'done', marker: 'x' },
        { item: 'Implement the agent workflow', status: 'in-progress', marker: '•' },
        { item: 'Validate the changes', status: 'pending' },
      ]),
    });

    expect(executor.getTodos()).toEqual([
      '[x] Explore workspace structure',
      '[•] Implement the agent workflow',
      '[ ] Validate the changes',
    ]);
    expect(out.result).toContain('Todo list (1/3 complete)');
    expect(out.result).not.toContain('"item"');
  });

  it('rejects unrecognized structured todo input instead of displaying it as a todo', async () => {
    const executor = new ToolExecutor('/workspace');
    const out = await executor.executeTool('todowrite', {
      items: JSON.stringify([{ status: 'done' }]),
    });

    expect(executor.getTodos()).toEqual([]);
    expect(out.result).toContain('requires at least one task with text');
  });
});

describe('ToolExecutor mutation rollback safety', () => {
  beforeEach(() => {
    writeWorkspaceFile.mockClear();
    deleteWorkspacePath.mockClear();
    createWorkspaceDirectory.mockClear();
    readWorkspaceFile.mockReset().mockResolvedValue('');
    listWorkspaceFiles.mockReset().mockRejectedValue(new Error('not a dir'));
  });

  it('removes a newly-created file instead of restoring an empty placeholder', async () => {
    const executor = new ToolExecutor('/workspace');
    executor.beginStep(1);
    readWorkspaceFile.mockRejectedValueOnce(new Error('file not found'));

    await executor.executeTool(
      'write_file',
      { path: 'src/generated.ts', content: 'export const value = 1;\n', overwrite: true },
      { applyMutations: true },
    );
    await executor.rollbackStep();

    expect(deleteWorkspacePath).toHaveBeenCalledWith('/workspace/src/generated.ts', '/workspace');
    expect(executor.getAllEdits()).toEqual([]);
  });

  it('coalesces duplicate batch paths and applies them in request order', async () => {
    const executor = new ToolExecutor('/workspace');
    readWorkspaceFile.mockResolvedValue('one');

    const result = await executor.executeTool(
      'batch_patch',
      {
        patches: JSON.stringify([
          {
            path: 'src/value.ts',
            diff: '===search===\none\n===replace===\ntwo',
            description: 'first',
          },
          {
            path: './src/value.ts',
            diff: '===search===\ntwo\n===replace===\nthree',
            description: 'second',
          },
        ]),
      },
      { applyMutations: true },
    );

    expect(result.result).toContain('1 file(s) updated atomically');
    expect(writeWorkspaceFile).toHaveBeenCalledTimes(1);
    expect(writeWorkspaceFile).toHaveBeenCalledWith('/workspace/src/value.ts', 'three', '/workspace');
    expect(result.pendingEdits).toHaveLength(1);
  });
});
