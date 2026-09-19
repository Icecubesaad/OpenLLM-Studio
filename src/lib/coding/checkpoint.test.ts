import { describe, test, expect } from 'vitest';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFile as execFileCallback } from 'node:child_process';
import { promisify } from 'node:util';
import { createCheckpoint, undoCheckpoint } from './checkpoint';

const execFile = promisify(execFileCallback);

describe('createCheckpoint', () => {
  test('does not create a git commit in a git repository', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'checkpoint-git-'));
    try {
      await execFile('git', ['init'], { cwd: dir });
      await execFile('git', ['config', 'user.email', 'test@example.com'], { cwd: dir });
      await execFile('git', ['config', 'user.name', 'Test'], { cwd: dir });
      await fs.writeFile(path.join(dir, 'file.txt'), 'original');
      await execFile('git', ['add', 'file.txt'], { cwd: dir });
      await execFile('git', ['commit', '-m', 'init'], { cwd: dir });

      const result = await createCheckpoint(dir, 'before-edit');
      expect(result.success).toBe(true);
      expect(result.checkpoint?.type).toBe('git');
      await expect(undoCheckpoint(dir, 'deadbeef')).resolves.toEqual({
        success: false,
        error: 'Checkpoint ref was not issued by create_checkpoint',
      });

      const { stdout } = await execFile('git', ['log', '--oneline'], { cwd: dir });
      const commits = stdout.trim() ? stdout.trim().split('\n') : [];
      expect(commits.length).toBe(1);
      expect(commits[0]).toContain('init');
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  test('creates a git snapshot that can be restored', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'checkpoint-git-undo-'));
    try {
      await execFile('git', ['init'], { cwd: dir });
      await execFile('git', ['config', 'user.email', 'test@example.com'], { cwd: dir });
      await execFile('git', ['config', 'user.name', 'Test'], { cwd: dir });
      await fs.writeFile(path.join(dir, 'tracked.txt'), 'original');
      await execFile('git', ['add', 'tracked.txt'], { cwd: dir });
      await execFile('git', ['commit', '-m', 'init'], { cwd: dir });

      const createResult = await createCheckpoint(dir, 'snapshot');
      expect(createResult.success).toBe(true);
      const ref = createResult.checkpoint!.stashRef;

      await fs.writeFile(path.join(dir, 'tracked.txt'), 'modified');
      await fs.writeFile(path.join(dir, 'created-after.txt'), 'created-after');

      const undoResult = await undoCheckpoint(dir, ref);
      expect(undoResult.success).toBe(true);

      const restored = await fs.readFile(path.join(dir, 'tracked.txt'), 'utf8');
      expect(restored).toBe('original');
      await expect(fs.access(path.join(dir, 'created-after.txt'))).rejects.toThrow();
      await expect(undoCheckpoint(dir, ref)).resolves.toEqual({
        success: false,
        error: 'Checkpoint ref was not issued by create_checkpoint',
      });
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  test('restores a clean checkpoint whose commit is a merge commit', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'checkpoint-git-merge-'));
    try {
      await execFile('git', ['init'], { cwd: dir });
      await execFile('git', ['config', 'user.email', 'test@example.com'], { cwd: dir });
      await execFile('git', ['config', 'user.name', 'Test'], { cwd: dir });
      await fs.writeFile(path.join(dir, 'base.txt'), 'base');
      await execFile('git', ['add', 'base.txt'], { cwd: dir });
      await execFile('git', ['commit', '-m', 'init'], { cwd: dir });

      await execFile('git', ['checkout', '-b', 'side'], { cwd: dir });
      await fs.writeFile(path.join(dir, 'side.txt'), 'side');
      await execFile('git', ['add', 'side.txt'], { cwd: dir });
      await execFile('git', ['commit', '-m', 'side'], { cwd: dir });

      await execFile('git', ['checkout', '-b', 'main'], { cwd: dir });
      await fs.writeFile(path.join(dir, 'main.txt'), 'main');
      await execFile('git', ['add', 'main.txt'], { cwd: dir });
      await execFile('git', ['commit', '-m', 'main'], { cwd: dir });
      await execFile('git', ['merge', '--no-ff', 'side', '-m', 'merge'], { cwd: dir });

      const createResult = await createCheckpoint(dir, 'merge-snapshot');
      expect(createResult.success).toBe(true);

      await fs.writeFile(path.join(dir, 'base.txt'), 'changed');
      await fs.rm(path.join(dir, 'side.txt'));
      await fs.writeFile(path.join(dir, 'created-after.txt'), 'created-after');

      const undoResult = await undoCheckpoint(dir, createResult.checkpoint!.stashRef);
      expect(undoResult.success).toBe(true);
      expect(await fs.readFile(path.join(dir, 'base.txt'), 'utf8')).toBe('base');
      expect(await fs.readFile(path.join(dir, 'side.txt'), 'utf8')).toBe('side');
      expect(await fs.readFile(path.join(dir, 'main.txt'), 'utf8')).toBe('main');
      await expect(fs.access(path.join(dir, 'created-after.txt'))).rejects.toThrow();
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  test('restores untracked files and removes files created after a git checkpoint', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'checkpoint-git-untracked-'));
    try {
      await execFile('git', ['init'], { cwd: dir });
      await execFile('git', ['config', 'user.email', 'test@example.com'], { cwd: dir });
      await execFile('git', ['config', 'user.name', 'Test'], { cwd: dir });
      await fs.writeFile(path.join(dir, 'tracked.txt'), 'tracked-original');
      await execFile('git', ['add', 'tracked.txt'], { cwd: dir });
      await execFile('git', ['commit', '-m', 'init'], { cwd: dir });

      await fs.writeFile(path.join(dir, 'untracked.txt'), 'untracked-original');
      await fs.mkdir(path.join(dir, 'untracked-dir'));
      await fs.writeFile(path.join(dir, 'untracked-dir', 'nested.txt'), 'nested-original');

      const createResult = await createCheckpoint(dir, 'snapshot-untracked');
      expect(createResult.success).toBe(true);
      const ref = createResult.checkpoint!.stashRef;

      await fs.writeFile(path.join(dir, 'tracked.txt'), 'tracked-modified');
      await fs.writeFile(path.join(dir, 'untracked.txt'), 'untracked-modified');
      await fs.writeFile(path.join(dir, 'created-after.txt'), 'created-after');
      await fs.mkdir(path.join(dir, 'created-after-dir'));
      await fs.writeFile(path.join(dir, 'created-after-dir', 'nested.txt'), 'created-after');

      const undoResult = await undoCheckpoint(dir, ref);
      expect(undoResult.success).toBe(true);

      expect(await fs.readFile(path.join(dir, 'tracked.txt'), 'utf8')).toBe('tracked-original');
      expect(await fs.readFile(path.join(dir, 'untracked.txt'), 'utf8')).toBe('untracked-original');
      expect(await fs.readFile(path.join(dir, 'untracked-dir', 'nested.txt'), 'utf8')).toBe('nested-original');
      await expect(fs.access(path.join(dir, 'created-after.txt'))).rejects.toThrow();
      await expect(fs.access(path.join(dir, 'created-after-dir'))).rejects.toThrow();
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  test('preserves the tracked index and worktree state at a git checkpoint', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'checkpoint-git-state-'));
    try {
      await execFile('git', ['init'], { cwd: dir });
      await execFile('git', ['config', 'user.email', 'test@example.com'], { cwd: dir });
      await execFile('git', ['config', 'user.name', 'Test'], { cwd: dir });
      await fs.writeFile(path.join(dir, 'staged.txt'), 'original');
      await fs.writeFile(path.join(dir, 'unstaged.txt'), 'original');
      await execFile('git', ['add', '.'], { cwd: dir });
      await execFile('git', ['commit', '-m', 'init'], { cwd: dir });

      await fs.writeFile(path.join(dir, 'staged.txt'), 'checkpoint-staged');
      await execFile('git', ['add', 'staged.txt'], { cwd: dir });
      await fs.writeFile(path.join(dir, 'unstaged.txt'), 'checkpoint-unstaged');
      await fs.writeFile(path.join(dir, 'checkpoint-untracked.txt'), 'checkpoint-untracked');

      const createResult = await createCheckpoint(dir, 'preserve-state');
      expect(createResult.success).toBe(true);

      await fs.writeFile(path.join(dir, 'staged.txt'), 'changed-after');
      await fs.writeFile(path.join(dir, 'unstaged.txt'), 'changed-after');
      await fs.writeFile(path.join(dir, 'created-after.txt'), 'created-after');
      await execFile('git', ['add', 'created-after.txt'], { cwd: dir });
      await fs.writeFile(path.join(dir, 'checkpoint-untracked.txt'), 'changed-after');

      const undoResult = await undoCheckpoint(dir, createResult.checkpoint!.stashRef);
      expect(undoResult.success).toBe(true);
      expect(await fs.readFile(path.join(dir, 'staged.txt'), 'utf8')).toBe('checkpoint-staged');
      expect(await fs.readFile(path.join(dir, 'unstaged.txt'), 'utf8')).toBe('checkpoint-unstaged');
      expect(await fs.readFile(path.join(dir, 'checkpoint-untracked.txt'), 'utf8')).toBe('checkpoint-untracked');
      await expect(fs.access(path.join(dir, 'created-after.txt'))).rejects.toThrow();

      const status = (await execFile('git', ['status', '--short'], { cwd: dir })).stdout;
      expect(status).toContain('M  staged.txt');
      expect(status).toContain(' M unstaged.txt');
      expect(status).toContain('?? checkpoint-untracked.txt');
      expect(status).not.toContain('created-after.txt');
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  test('does not overwrite excluded tracked files during a git restore', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'checkpoint-git-excluded-'));
    try {
      await execFile('git', ['init'], { cwd: dir });
      await execFile('git', ['config', 'user.email', 'test@example.com'], { cwd: dir });
      await execFile('git', ['config', 'user.name', 'Test'], { cwd: dir });
      await fs.mkdir(path.join(dir, '.openllm'));
      await fs.writeFile(path.join(dir, '.openllm', 'state.txt'), 'original');
      await fs.writeFile(path.join(dir, 'tracked.txt'), 'original');
      await execFile('git', ['add', '.'], { cwd: dir });
      await execFile('git', ['commit', '-m', 'init'], { cwd: dir });

      await fs.writeFile(path.join(dir, '.openllm', 'state.txt'), 'checkpoint-excluded');
      await fs.writeFile(path.join(dir, 'tracked.txt'), 'checkpoint-tracked');
      const createResult = await createCheckpoint(dir, 'excluded-state');
      expect(createResult.success).toBe(true);

      await fs.writeFile(path.join(dir, '.openllm', 'state.txt'), 'keep-current');
      await fs.writeFile(path.join(dir, 'tracked.txt'), 'changed-after');
      const undoResult = await undoCheckpoint(dir, createResult.checkpoint!.stashRef);

      expect(undoResult.success).toBe(true);
      expect(await fs.readFile(path.join(dir, '.openllm', 'state.txt'), 'utf8')).toBe('keep-current');
      expect(await fs.readFile(path.join(dir, 'tracked.txt'), 'utf8')).toBe('checkpoint-tracked');
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  test('creates a filesystem snapshot outside a git repository and restores it', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'checkpoint-fs-'));
    try {
      await fs.writeFile(path.join(dir, 'a.txt'), 'a-original');
      await fs.mkdir(path.join(dir, 'sub'), { recursive: true });
      await fs.writeFile(path.join(dir, 'sub', 'b.txt'), 'b-original');

      const createResult = await createCheckpoint(dir, 'fs-snapshot');
      expect(createResult.success).toBe(true);
      expect(createResult.checkpoint?.type).toBe('filesystem');
      const ref = createResult.checkpoint!.stashRef;

      await fs.writeFile(path.join(dir, 'a.txt'), 'a-modified');
      await fs.writeFile(path.join(dir, 'new.txt'), 'new');
      await fs.mkdir(path.join(dir, 'sub2'), { recursive: true });
      await fs.rm(path.join(dir, 'sub'), { recursive: true, force: true });
      await fs.writeFile(path.join(dir, 'sub'), 'replaced-directory');
      await fs.rm(path.join(dir, 'a.txt'));
      await fs.mkdir(path.join(dir, 'a.txt'));
      await fs.writeFile(path.join(dir, 'a.txt', 'nested'), 'replaced-file');

      const undoResult = await undoCheckpoint(dir, ref);
      expect(undoResult.success).toBe(true);

      expect(await fs.readFile(path.join(dir, 'a.txt'), 'utf8')).toBe('a-original');
      expect(await fs.readFile(path.join(dir, 'sub', 'b.txt'), 'utf8')).toBe('b-original');
      await expect(fs.access(path.join(dir, 'new.txt'))).rejects.toThrow();
      await expect(fs.access(path.join(dir, 'sub2'))).rejects.toThrow();
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});
