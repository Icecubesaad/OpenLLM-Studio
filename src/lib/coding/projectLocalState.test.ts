import { describe, it, expect, beforeEach } from 'vitest';
import { addRecentProject, getRecentProjects } from './workspace';
import {
  LAST_WORKSPACE_KEY,
  PROJECT_CONTEXT_KEY,
  clearPinnedContextForProject,
  forgetProjectLocally,
  loadProjectContextMap,
  saveProjectContextMap,
} from './projectLocalState';

describe('projectLocalState', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('clears pinned context for a project regardless of casing', () => {
    saveProjectContextMap({
      'c:/users/saadq/proj': ['plan.md'],
      'c:/users/saadq/other': ['a.ts'],
    });
    clearPinnedContextForProject('C:\\Users\\saadq\\Proj');
    expect(loadProjectContextMap()).toEqual({
      'c:/users/saadq/other': ['a.ts'],
    });
  });

  it('forgetProjectLocally drops recent entry, pins, and last workspace', () => {
    addRecentProject('C:\\Users\\saadq\\Proj');
    addRecentProject('C:\\Users\\saadq\\Other');
    saveProjectContextMap({
      'c:/users/saadq/proj': ['plan.md', 'src/app.ts'],
    });
    localStorage.setItem(LAST_WORKSPACE_KEY, 'c:/users/saadq/proj');

    forgetProjectLocally('c:/users/saadq/proj');

    expect(getRecentProjects()).toEqual(['C:\\Users\\saadq\\Other']);
    expect(loadProjectContextMap()).toEqual({});
    expect(localStorage.getItem(LAST_WORKSPACE_KEY)).toBeNull();
    expect(localStorage.getItem(PROJECT_CONTEXT_KEY)).toBe('{}');
  });
});
