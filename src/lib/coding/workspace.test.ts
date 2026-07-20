import { describe, it, expect, beforeEach } from 'vitest';
import {
  addRecentProject,
  clearRecentProjects,
  getRecentProjects,
  normalizeWorkspacePath,
  removeRecentProject,
} from './workspace';

describe('workspace recent projects', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('normalizes paths for comparison', () => {
    expect(normalizeWorkspacePath('C:\\Users\\Saad\\Proj\\')).toBe('c:/users/saad/proj');
    expect(normalizeWorkspacePath('  ')).toBeNull();
  });

  it('adds and lists recent projects newest-first', () => {
    addRecentProject('C:\\Users\\saadq\\a');
    addRecentProject('C:\\Users\\saadq\\b');
    expect(getRecentProjects()).toEqual(['C:\\Users\\saadq\\b', 'C:\\Users\\saadq\\a']);
  });

  it('removes a recent project case-insensitively', () => {
    addRecentProject('C:\\Users\\saadq\\MyProject');
    addRecentProject('C:\\Users\\saadq\\Other');
    removeRecentProject('c:/users/saadq/myproject');
    expect(getRecentProjects()).toEqual(['C:\\Users\\saadq\\Other']);
  });

  it('dedupes when re-adding the same path with different casing', () => {
    addRecentProject('C:\\Users\\saadq\\Proj');
    addRecentProject('c:/users/saadq/proj');
    expect(getRecentProjects()).toEqual(['c:/users/saadq/proj']);
  });

  it('clears all recent projects', () => {
    addRecentProject('C:\\Users\\saadq\\a');
    clearRecentProjects();
    expect(getRecentProjects()).toEqual([]);
  });
});
