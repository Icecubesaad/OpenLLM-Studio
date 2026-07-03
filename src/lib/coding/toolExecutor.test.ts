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
const applyDiff = vi.fn().mockImplementation((_search: string, replace: string) => Promise.resolve(replace));

vi.mock('./tauri', () => ({
  writeWorkspaceFile: (...args: unknown[]) => writeWorkspaceFile(...args),
  readWorkspaceFile: (...args: unknown[]) => readWorkspaceFile(...args),
  deleteWorkspacePath: (...args: unknown[]) => deleteWorkspacePath(...args),
  renameWorkspacePath: (...args: unknown[]) => renameWorkspacePath(...args),
  createWorkspaceDirectory: (...args: unknown[]) => createWorkspaceDirectory(...args),
  listWorkspaceFiles: (...args: unknown[]) => listWorkspaceFiles(...args),
  runLinter: (...args: unknown[]) => runLinter(...args),
  gitCheckpoint: (...args: unknown[]) => gitCheckpoint(...args),
  applyDiff: (...args: unknown[]) => applyDiff(...args),
}));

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
    await executor.executeTool('write_file', { path: 'foo.txt', content: 'hello' });
    expect(executor.fileRegistry.getFileHistory('/workspace/foo.txt')).toEqual([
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
    });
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
    });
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
    });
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
