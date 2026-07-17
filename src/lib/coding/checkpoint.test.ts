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

      const undoResult = await undoCheckpoint(dir, ref);
      expect(undoResult.success).toBe(true);

      const restored = await fs.readFile(path.join(dir, 'tracked.txt'), 'utf8');
      expect(restored).toBe('original');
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
