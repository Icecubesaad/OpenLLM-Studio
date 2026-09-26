/**
 * Focused tests for the Agent Personas feature:
 * - withPersonaExtra (system-prompt injection helper)
 * - resolvePersonaModel (preferredModel switching)
 * - listPersonas / savePersonas store round-trip via get_personas / save_personas
 * - AgentRunner injects systemPromptExtra into the system message
 */
import { describe, expect, it, vi, beforeEach } from 'vitest';

import {
  withPersonaExtra,
  resolvePersonaModel,
  listPersonas,
  savePersonas,
  newPersonaId,
  type AgentPersona,
} from './personas';

// ── Mock the tauri invoke bridge ──
const invokeMock = vi.hoisted(() => vi.fn(async () => null));
vi.mock('../tauriInvoke', () => ({
  invoke: invokeMock,
}));

const makePersona = (overrides: Partial<AgentPersona> = {}): AgentPersona => ({
  id: 'p1',
  name: 'Reviewer',
  emoji: '🔍',
  description: 'Code review mode',
  systemPromptExtra: 'You are a meticulous code reviewer.',
  createdAt: Date.now(),
  ...overrides,
});

describe('withPersonaExtra', () => {
  it('appends the persona extra to the base prompt', () => {
    const out = withPersonaExtra('Base prompt.', 'Be terse.');
    expect(out).toBe('Base prompt.\n\nBe terse.');
  });

  it('trims trailing whitespace on the base prompt', () => {
    expect(withPersonaExtra('Base\n\n', 'Extra')).toBe('Base\n\nExtra');
  });

  it('is a no-op for empty/whitespace/null extras', () => {
    const base = 'Keep me intact';
    expect(withPersonaExtra(base, '')).toBe(base);
    expect(withPersonaExtra(base, '   \n  ')).toBe(base);
    expect(withPersonaExtra(base, null)).toBe(base);
    expect(withPersonaExtra(base, undefined)).toBe(base);
  });
});

describe('resolvePersonaModel', () => {
  it('switches to the persona preferred model when not overridden', () => {
    const persona = makePersona({ preferredModel: 'gpt-4o' });
    expect(resolvePersonaModel('local-model', persona, false)).toBe('gpt-4o');
  });

  it('respects a manual user override', () => {
    const persona = makePersona({ preferredModel: 'gpt-4o' });
    expect(resolvePersonaModel('user-picked', persona, true)).toBe('user-picked');
  });

  it('keeps current model when persona has no preference or is null', () => {
    expect(resolvePersonaModel('m', makePersona(), false)).toBe('m');
    expect(resolvePersonaModel('m', null, false)).toBe('m');
  });
});

describe('persona store (get_personas / save_personas)', () => {
  beforeEach(() => {
    invokeMock.mockReset();
    invokeMock.mockResolvedValue(null);
  });

  it('listPersonas returns [] when nothing is saved', async () => {
    await expect(listPersonas()).resolves.toEqual([]);
    expect(invokeMock).toHaveBeenCalledWith('get_personas');
  });

  it('listPersonas parses stored JSON and survives bad payloads', async () => {
    invokeMock.mockResolvedValueOnce(JSON.stringify([makePersona()]));
    await expect(listPersonas()).resolves.toHaveLength(1);

    invokeMock.mockResolvedValueOnce('{not json');
    await expect(listPersonas()).resolves.toEqual([]);

    invokeMock.mockResolvedValueOnce(JSON.stringify({ oops: true }));
    await expect(listPersonas()).resolves.toEqual([]);
  });

  it('savePersonas serializes the array through save_personas', async () => {
    const list = [makePersona()];
    await savePersonas(list);
    expect(invokeMock).toHaveBeenCalledWith('save_personas', {
      personas: JSON.stringify(list),
    });
  });

  it('round-trips through save + load', async () => {
    const list = [makePersona({ id: newPersonaId(), disabledSkillIds: ['a'] })];
    invokeMock.mockImplementation(async (cmd: string) =>
      cmd === 'get_personas' ? JSON.stringify(list) : null,
    );
    await expect(listPersonas()).resolves.toEqual(list);
  });
});

describe('AgentRunner persona injection', () => {
  // Mirror the tauri mock shape used by agentRunner.test.ts so the runner's
  // imports resolve; codingAgentChat completes on the first tool call.
  const agentLog = vi.hoisted(() => vi.fn(async () => {}));
  const logFlow = vi.hoisted(() => vi.fn());
  const getAgentBrain = vi.hoisted(() =>
    vi.fn(() => ({
      onSessionStart: vi.fn(async () => {}),
      onSessionEnd: vi.fn(async () => {}),
      beforeModelCall: vi.fn((_s: unknown) => ({})),
      afterToolBatch: vi.fn(async () => {}),
      getStuckRecovery: vi.fn(() => null),
      clearRecoverableSnapshot: vi.fn(),
      crashHandler: { capture: vi.fn() },
      getRecoverableSnapshot: vi.fn(() => null),
      wrapLlmCall: vi.fn((fn: () => unknown) => fn()),
      performance: {
        beginTask: vi.fn(),
        recordStep: vi.fn(),
        recordEdit: vi.fn(),
        recordError: vi.fn(),
        endTask: vi.fn(),
      },
    })),
  );
  vi.mock('./tauri', () => ({
    codingAgentChat,
    agentLog,
    logFlow,
    readWorkspaceFile: vi.fn(),
    listWorkspaceFiles: vi.fn(),
    createAgentSession: vi.fn(),
    listAgentSessions: vi.fn(async () => []),
    getAgentMessages: vi.fn(async () => []),
    saveAgentMessage: vi.fn(async () => ({})),
    globSearch: vi.fn(),
    lspDocumentSymbols: vi.fn(),
    loadPermissions: vi.fn(() => ({
      write_file: 'allow',
      edit_file: 'allow',
      read_file: 'allow',
      run_command: 'allow',
      attempt_completion: 'allow',
      todowrite: 'allow',
    })),
  }));
  vi.mock('./agentBrain', async () => {
    const actual = await vi.importActual<typeof import('./agentBrain')>('./agentBrain');
    return { ...actual, getAgentBrain };
  });

  const codingAgentChat = vi.hoisted(() =>
    vi.fn(async () => ({
      content: 'Completing now',
      tool_calls: [
        {
          id: 'tc-1',
          type: 'function',
          function: {
            name: 'attempt_completion',
            arguments: JSON.stringify({ summary: 'done' }),
          },
        },
      ],
      finish_reason: 'stop',
    })),
  );

  it('prepends persona systemPromptExtra to the cached system prompt', async () => {
    // The vi.mock factories at the top of this describe block already mock
    // ./tauri (codingAgentChat) and ./agentBrain. Mock only prompts here and
    // import the runner — no doMock needed (doMock after import has no effect).
    vi.doMock('./prompts', () => ({
      getSystemPromptForModel: vi.fn(() => 'BASE PROMPT'),
    }));
    const { AgentRunner } = await import('./agentRunner');
    const runner = new AgentRunner({
      modelName: 'qwen2.5-coder',
      workspaceRoot: '/tmp/ws',
      systemPromptExtra: 'PERSONA EXTRA',
    });
    await runner.run([{ role: 'user' as const, content: 'hello' }]);
    // codingAgentChat(modelName, messages, ...) — the messages array is arg 1.
    const messages = (codingAgentChat.mock.calls[0]?.[1] as
      | { role: string; content: string }[]
      | undefined) ?? [];
    const systemMsg = messages.find((m) => m.role === 'system');
    expect(systemMsg?.content).toContain('BASE PROMPT');
    expect(systemMsg?.content).toContain('PERSONA EXTRA');
  });
});
