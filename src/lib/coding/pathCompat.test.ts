import { describe, expect, it } from 'vitest';
import { normalizeWorkspacePath, workspacePathKey } from './pathCompat';

describe('normalizeWorkspacePath (canonical workspace roots)', () => {
  it('folds Windows drive paths to one case so one folder is one key', () => {
    expect(normalizeWorkspacePath('C:\\Users\\Saad\\Proj')).toBe('c:/users/saad/proj');
    expect(normalizeWorkspacePath('c:/Users/Saad/Proj/')).toBe('c:/users/saad/proj');
    // Both spellings must produce the SAME key or the project renders twice.
    expect(workspacePathKey('C:\\Users\\Saad\\Proj')).toBe(workspacePathKey('c:/users/saad/proj'));
  });

  it('strips extended-length prefixes in both separator forms (OneDrive long paths)', () => {
    expect(normalizeWorkspacePath('\\\\?\\C:\\Users\\saadq\\OneDrive\\OPENLLM')).toBe('c:/users/saadq/onedrive/openllm');
    // Slash-converted form (what the store historically persisted).
    expect(normalizeWorkspacePath('//?/C:/Users/saadq/OneDrive/OPENLLM')).toBe('c:/users/saadq/onedrive/openllm');
    expect(workspacePathKey('\\\\?\\C:\\Users\\saadq\\OneDrive\\OPENLLM'))
      .toBe(workspacePathKey('C:\\Users\\saadq\\OneDrive\\OPENLLM'));
  });

  it('preserves POSIX case (Linux folders differ by case) and strips trailing slashes', () => {
    expect(normalizeWorkspacePath('/home/saad/ZCode')).toBe('/home/saad/ZCode');
    expect(normalizeWorkspacePath('/home/saad/ZCode/')).toBe('/home/saad/ZCode');
    expect(workspacePathKey('/home/saad/zcode')).not.toBe(workspacePathKey('/home/saad/ZCode'));
  });

  it('keeps bare drive and POSIX roots', () => {
    expect(normalizeWorkspacePath('C:\\')).toBe('c:/');
    expect(normalizeWorkspacePath('/')).toBe('/');
  });

  it('returns null for empty input', () => {
    expect(normalizeWorkspacePath(null)).toBeNull();
    expect(normalizeWorkspacePath('')).toBeNull();
    expect(normalizeWorkspacePath('   ')).toBeNull();
  });
});
