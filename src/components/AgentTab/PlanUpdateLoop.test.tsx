import { describe, it, expect, vi, beforeAll } from 'vitest';
import { render, act } from '@testing-library/react';
import React from 'react';
import { AgentTab } from './AgentTab';
import type { CategorizedModels } from '../../hooks/useCloudModels';

// Regression test: the agentic tab must not infinite-loop ("Maximum update
// depth exceeded") when a workspace has a plan.md. The original bug was an
// inline `onPlanUpdate` arrow passed to AgentChatPanel whose effect re-ran on
// every render and called `setPlanRefreshKey(k => k + 1)` (always a new value),
// re-rendering the parent forever. See AgentChatPanel effect ~997 / AgentTab.
beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, 'scrollTop', {
    configurable: true,
    get() { return (this as any).__scrollTop ?? 0; },
    set(v: number) { (this as any).__scrollTop = v; },
  });
  globalThis.fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ data: [] }) }) as any;
});

vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn(() => Promise.resolve(() => {})) }));
vi.mock('../../lib/coding/tauri', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/coding/tauri')>();
  return {
    ...actual,
    openFolderDialog: vi.fn().mockResolvedValue('/workspace'),
    openFileDialog: vi.fn().mockResolvedValue(null),
    runGitCommand: vi.fn().mockResolvedValue(''),
    listAgentSessions: vi.fn().mockResolvedValue([]),
    createAgentSession: vi.fn().mockResolvedValue({ id: 's1', title: 'New', model_name: 'qwen2.5-coder', workspace_root: '/workspace', created_at: new Date().toISOString(), updated_at: new Date().toISOString() }),
    listProjects: vi.fn().mockResolvedValue([]),
    upsertProject: vi.fn().mockResolvedValue(undefined),
    renameAgentSession: vi.fn().mockResolvedValue(undefined),
    deleteAgentSession: vi.fn().mockResolvedValue(undefined),
    deleteProject: vi.fn().mockResolvedValue(undefined),
    saveAgentMessage: vi.fn().mockResolvedValue(undefined),
    // plan.md present -> latestPlan becomes non-null, the loop trigger.
    readWorkspaceFile: vi.fn().mockResolvedValue('# My Plan\n- step one\n- step two'),
  };
});

function Parent() {
  const categorizedModels: CategorizedModels = {
    local: ['qwen2.5-coder'],
    openrouter: [],
    openai: [],
    claude: [],
  };
  return <AgentTab workspaceRoot="/workspace" categorizedModels={categorizedModels} />;
}

describe('AgentTab plan-update loop regression', () => {
  it('does not infinite-loop when a plan exists in the workspace', async () => {
    let threw = false;
    await act(async () => {
      try {
        render(<Parent />);
      } catch (e) {
        threw = true;
        throw e;
      }
      // Allow the async plan load to resolve and any synchronous re-render
      // loop to surface. A loop would hang this timer (and the test).
      await new Promise((r) => setTimeout(r, 50));
    });
    expect(threw).toBe(false);
  });
});
