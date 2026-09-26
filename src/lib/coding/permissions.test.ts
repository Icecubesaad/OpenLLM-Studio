import { describe, it, expect, vi } from 'vitest';
import { invoke } from '../tauriInvoke';
import {
  getPermissionsForTrustLevel,
  loadPermissions,
  TRUST_LEVELS,
} from './permissions';
import type { TrustLevel, ToolPermission } from './permissions';

vi.mock('../tauriInvoke', () => ({
  invoke: vi.fn(),
}));

describe('permissions', () => {
  describe('TRUST_LEVELS', () => {
    it('contains the three ordered tiers', () => {
      expect(TRUST_LEVELS).toEqual(['low', 'medium', 'high']);
    });
  });

  describe('getPermissionsForTrustLevel', () => {
    it('includes all known tools in the returned map', () => {
      const perms = getPermissionsForTrustLevel('low');
      expect(Object.keys(perms).length).toBeGreaterThan(0);
      expect(perms).toHaveProperty('read_file');
      expect(perms).toHaveProperty('write_file');
      expect(perms).toHaveProperty('edit_file');
      expect(perms).toHaveProperty('run_command');
      expect(perms).toHaveProperty('git_commit');
      expect(perms).toHaveProperty('git_branch');
    });

    it('populates the tool name in each permission entry', () => {
      const perms = getPermissionsForTrustLevel('medium');
      for (const [tool, perm] of Object.entries(perms)) {
        expect(perm.tool).toBe(tool);
      }
    });

    it('low tier allows reads without confirmation and asks for writes', () => {
      const perms = getPermissionsForTrustLevel('low');
      expect(perms.read_file).toEqual<ToolPermission>({
        tool: 'read_file',
        allow: true,
        confirm: false,
      });
      expect(perms.list_directory).toEqual<ToolPermission>({
        tool: 'list_directory',
        allow: true,
        confirm: false,
      });
      expect(perms.write_file).toEqual<ToolPermission>({
        tool: 'write_file',
        allow: true,
        confirm: true,
      });
      expect(perms.edit_file).toEqual<ToolPermission>({
        tool: 'edit_file',
        allow: true,
        confirm: true,
      });
    });

    it('low tier denies run_command and git_commit', () => {
      const perms = getPermissionsForTrustLevel('low');
      expect(perms.run_command).toEqual<ToolPermission>({
        tool: 'run_command',
        allow: false,
        confirm: false,
      });
      expect(perms.git_commit).toEqual<ToolPermission>({
        tool: 'git_commit',
        allow: false,
        confirm: false,
      });
    });

    it('medium tier requires confirmation for workspace mutations and risky tools', () => {
      const perms = getPermissionsForTrustLevel('medium');
      expect(perms.write_file).toEqual<ToolPermission>({
        tool: 'write_file',
        allow: true,
        confirm: true,
      });
      expect(perms.edit_file).toEqual<ToolPermission>({
        tool: 'edit_file',
        allow: true,
        confirm: true,
      });
      expect(perms.run_command).toEqual<ToolPermission>({
        tool: 'run_command',
        allow: true,
        confirm: true,
      });
      expect(perms.git_commit).toEqual<ToolPermission>({
        tool: 'git_commit',
        allow: true,
        confirm: true,
      });
      expect(perms.delete_path).toEqual<ToolPermission>({
        tool: 'delete_path',
        allow: true,
        confirm: true,
      });
    });

    it('high tier allows all tools without confirmation', () => {
      const perms = getPermissionsForTrustLevel('high');
      for (const perm of Object.values(perms)) {
        expect(perm.allow).toBe(true);
        expect(perm.confirm).toBe(false);
      }
    });

    it.each<TrustLevel>(['low', 'medium', 'high'])(
      'returns a stable map for %s',
      (level) => {
        const a = getPermissionsForTrustLevel(level);
        const b = getPermissionsForTrustLevel(level);
        expect(Object.keys(a)).toEqual(Object.keys(b));
        for (const tool of Object.keys(a)) {
          expect(a[tool]).toEqual(b[tool]);
        }
      },
    );
  });

  describe('loadPermissions', () => {
    it('falls back to the low trust tier when no permissions are saved', async () => {
      vi.mocked(invoke).mockResolvedValue({});
      const perms = await loadPermissions('/tmp/fake-workspace');
      expect(perms.read_file).toBe('allow');
      expect(perms.write_file).toBe('ask');
      expect(perms.run_command).toBe('deny');
      expect(perms.git_commit).toBe('deny');
    });

    it('falls back to the requested trust tier when no permissions are saved', async () => {
      vi.mocked(invoke).mockResolvedValue({});
      const perms = await loadPermissions('/tmp/fake-workspace', 'medium');
      expect(perms.read_file).toBe('allow');
      expect(perms.write_file).toBe('ask');
      expect(perms.edit_file).toBe('ask');
      expect(perms.run_command).toBe('ask');
      expect(perms.git_commit).toBe('ask');
    });

    it('merges saved permissions over the trust tier defaults', async () => {
      vi.mocked(invoke).mockResolvedValue({
        run_command: 'allow',
      });
      const perms = await loadPermissions('/tmp/fake-workspace', 'low');
      expect(perms.run_command).toBe('allow');
      expect(perms.write_file).toBe('ask');
      expect(perms.git_commit).toBe('deny');
    });

    it('ignores invalid saved permission values', async () => {
      vi.mocked(invoke).mockResolvedValue({
        write_file: 'maybe',
        run_command: 'allow',
      });
      const perms = await loadPermissions('/tmp/fake-workspace', 'low');
      expect(perms.write_file).toBe('ask');
      expect(perms.run_command).toBe('allow');
    });
  });
});
