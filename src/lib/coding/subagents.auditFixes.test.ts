/**
 * Regression tests for the fixes in
 * docs/SUBAGENT_SYSTEM_WORKTREE_AND_EFFICIENCY_AUDIT.md.
 *
 * Each test targets a specific audited bug and would have FAILED before the
 * fix. They lock in the corrected behavior so regressions are caught.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  subagentDedupCheck,
  recordSubagentToolForDedup,
  newSubagentDedupState,
  getSessionSubagentCount,
  runSubagent,
  type SubagentParams,
} from './subagents';
import { FastWorktreeManager } from './fastWorktree';
import {
  CircuitBreaker,
  CircuitBreakerOpenError,
  executeWithFallback,
  getCircuitBreakerRegistry,
} from './resilience';

const codingAgentChat = vi.fn();
const executeToolWithLimits = vi.fn();
const rollbackStep = vi.fn().mockResolvedValue(0);
const terminalRunCommand = vi.fn().mockResolvedValue({ exit_code: 0, stdout: '' });

vi.mock('./tauri', () => ({
  codingAgentChat: (...args: unknown[]) => codingAgentChat(...args),
}));

vi.mock('./terminal', () => ({
  // The worktree root-must-match guard probes 'git rev-parse --show-toplevel'
  // with the manager's repoRoot as cwd — answer with that cwd.
  terminalRunCommand: (command: string, cwd?: string, ...rest: unknown[]) =>
    /rev-parse --show-toplevel/.test(String(command))
      ? Promise.resolve({
          run_id: 'toplevel',
          stdout: (cwd ?? '/repo-root-fake') + String.fromCharCode(10),
          stderr: '',
          exit_code: 0,
          timed_out: false,
          elapsed_secs: 0,
          truncated: false,
        })
      : terminalRunCommand(command, cwd, ...rest),
}));

vi.mock('./toolExecutor', () => ({
  ToolExecutor: vi.fn(function () {
    return {
      setModelName: vi.fn(),
      setSessionId: vi.fn(),
      setAbortSignal: vi.fn(),
      setApiKey: vi.fn(),
      setPermissions: vi.fn(),
      setPlanMode: vi.fn(),
      setAutoApprove: vi.fn(),
      setApprovalHandler: vi.fn(),
      setDepth: vi.fn(),
      executeToolWithLimits: (...args: unknown[]) => executeToolWithLimits(...args),
      runApprovedCommand: vi.fn().mockResolvedValue('approved'),
      trackFileRead: vi.fn(),
      hasSessionRead: vi.fn().mockReturnValue(false),
      beginStep: vi.fn(),
      endStep: vi.fn(),
      rollbackStep,
    };
  }),
}));

function attemptCompletionCall(summary: string) {
  return {
    content: '',
    tool_calls: [
      {
        id: 'call_1',
        type: 'function',
        function: {
          name: 'attempt_completion',
          arguments: JSON.stringify({ summary }),
        },
      },
    ],
  };
}

// ── F1 / NEW-4 / NEW-6: dedup must cover symbol/LSP/process/list_directory reads ──

describe('F1/NEW-4/NEW-6: subagent dedup covers symbol/LSP/process reads', () => {
  const ws = '/workspace';

  it('short-circuits an identical repeated find_symbol', () => {
    const state = newSubagentDedupState();
    recordSubagentToolForDedup('find_symbol', { query: 'useAuth' }, state, ws);
    const msg = subagentDedupCheck('find_symbol', { query: 'useAuth' }, state, ws, new Set());
    expect(msg).not.toBeNull();
    expect(msg).toContain('SKIPPED');
  });

  it('allows find_symbol with a different query', () => {
    const state = newSubagentDedupState();
    recordSubagentToolForDedup('find_symbol', { query: 'useAuth' }, state, ws);
    const msg = subagentDedupCheck('find_symbol', { query: 'useConfig' }, state, ws, new Set());
    expect(msg).toBeNull();
  });

  it('short-circuits an identical repeated get_callers', () => {
    const state = newSubagentDedupState();
    recordSubagentToolForDedup('get_callers', { name: 'add' }, state, ws);
    const msg = subagentDedupCheck('get_callers', { name: 'add' }, state, ws, new Set());
    expect(msg).not.toBeNull();
    expect(msg).toContain('SKIPPED');
  });

  it('short-circuits an identical repeated lsp (same operation+file+position)', () => {
    const state = newSubagentDedupState();
    recordSubagentToolForDedup(
      'lsp',
      { operation: 'hover', file_path: 'src/index.ts', line: 10, character: 5 },
      state,
      ws,
    );
    const msg = subagentDedupCheck(
      'lsp',
      { operation: 'hover', file_path: 'src/index.ts', line: 10, character: 5 },
      state,
      ws,
      new Set(),
    );
    expect(msg).not.toBeNull();
    expect(msg).toContain('SKIPPED');
  });

  it('does NOT dedup lsp with a different operation/file', () => {
    const state = newSubagentDedupState();
    recordSubagentToolForDedup(
      'lsp',
      { operation: 'hover', file_path: 'src/index.ts', line: 10, character: 5 },
      state,
      ws,
    );
    const msg = subagentDedupCheck(
      'lsp',
      { operation: 'findReferences', file_path: 'src/index.ts', line: 10, character: 5 },
      state,
      ws,
      new Set(),
    );
    expect(msg).toBeNull();
  });

  it('short-circuits a repeated read_process_output', () => {
    const state = newSubagentDedupState();
    recordSubagentToolForDedup('read_process_output', { id: 'dev-server' }, state, ws);
    const msg = subagentDedupCheck('read_process_output', { id: 'dev-server' }, state, ws, new Set());
    expect(msg).not.toBeNull();
    expect(msg).toContain('SKIPPED');
  });

  it('short-circuits a repeated list_processes', () => {
    const state = newSubagentDedupState();
    recordSubagentToolForDedup('list_processes', {}, state, ws);
    const msg = subagentDedupCheck('list_processes', {}, state, ws, new Set());
    expect(msg).not.toBeNull();
    expect(msg).toContain('SKIPPED');
  });

  it('re-allows symbol search after an edit (respects edits)', () => {
    const state = newSubagentDedupState();
    recordSubagentToolForDedup('find_symbol', { query: 'useAuth' }, state, ws);
    const edited = new Set(['src/auth.ts']);
    const msg = subagentDedupCheck('find_symbol', { query: 'useAuth' }, state, ws, edited);
    expect(msg).toBeNull();
  });
});

// ── F2 / NEW-2: circuit-breaker-open error class fidelity ──

describe('F2/NEW-2: breaker-open preserves CircuitBreakerOpenError class', () => {
  beforeEach(() => {
    getCircuitBreakerRegistry().resetAll();
  });

  it('re-throws CircuitBreakerOpenError so the runner instanceof branch fires', async () => {
    // Trip the breaker (failureThreshold: 1) so the next call is rejected.
    const breaker = getCircuitBreakerRegistry().get('f2-test', {
      failureThreshold: 1,
      openDurationMs: 60_000,
    });
    await expect(breaker.execute(async () => { throw new Error('hard down'); })).rejects.toThrow();
    expect(breaker.getState()).toBe('open');

    // executeWithFallback with a fallback that re-throws the original error
    // (mirrors the fixed wrapLlmCall closure) must preserve the class.
    await expect(
      executeWithFallback(
        'f2-test',
        async () => 'nope',
        (error) => {
          if (error instanceof CircuitBreakerOpenError) throw error;
          throw new Error(`[CIRCUIT BREAKER] ${error.message}`);
        },
      ),
    ).rejects.toBeInstanceOf(CircuitBreakerOpenError);
  });

  it('wraps non-breaker errors in a plain Error (does not misclassify)', async () => {
    await expect(
      executeWithFallback(
        'f2-plain',
        async () => { throw new Error('some 500'); },
        (error) => {
          if (error instanceof CircuitBreakerOpenError) throw error;
          throw new Error(`[CIRCUIT BREAKER] ${error.message}`);
        },
      ),
    ).rejects.not.toBeInstanceOf(CircuitBreakerOpenError);
  });
});

// ── NEW-7: removeWorktree pool filter keys on resolved id, not raw arg ──

describe('NEW-7: removeWorktree removes the record when called by path', () => {
  it('drops the pool record when given a path (not just an id)', async () => {
    // terminalRunCommand is mocked at the top of this file (hoisted), so
    // createWorktree's git/mkdir/cp calls all no-op and just push a record
    // into the pool. This lets us exercise the public removeWorktree(path)
    // path without a real git repo.
    const mgr = new FastWorktreeManager('/repo-root-fake');
    const report = await mgr.createWorktree('sess-1', 'agent');
    expect(mgr.listWorktrees().length).toBe(1);

    // The bug: removeWorktree resolved by path but filtered the pool by the
    // raw `worktreeId` arg (a path), so w.id !== worktreeId left the record.
    const removed = await mgr.removeWorktree(report.worktreePath);
    expect(removed).toBe(true);
    expect(mgr.listWorktrees().length).toBe(0);
  });

  it('also removes cleanly when given the id', async () => {
    const mgr = new FastWorktreeManager('/repo-root-fake');
    const report = await mgr.createWorktree('sess-2', 'agent');
    const id = mgr.listWorktrees()[0].id;
    const removed = await mgr.removeWorktree(id);
    expect(removed).toBe(true);
    expect(mgr.listWorktrees().length).toBe(0);
    void report;
  });
});

// ── M2: session count decrements even when the subagent throws ──

describe('M2: session subagent count decrements on throw', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    executeToolWithLimits.mockResolvedValue({ result: 'ok', needsApproval: false });
  });

  it('does not permanently burn a cap slot when the model call throws', async () => {
    const sessionId = `m2-throw-${Date.now()}`;
    const params: SubagentParams = {
      agentName: 'explore',
      description: 'research',
      workspaceRoot: '/workspace',
      modelName: 'parent-model',
      sessionId,
    };
    // First call: the model throws (simulates a non-transient crash inside the loop).
    codingAgentChat.mockRejectedValueOnce(new Error('catastrophic model failure'));
    const before = getSessionSubagentCount(sessionId);
    await runSubagent(params);
    const after = getSessionSubagentCount(sessionId);
    // The count must return to its starting value (decrement ran in finally),
    // NOT stay incremented — that is the M2 regression.
    expect(after).toBe(before);
  });
});

// ── M4: global concurrency actually gates (awaited) ──
//
// The previous bug: acquireGlobalConcurrency returned void and cast a discarded
// Promise to void, so at-cap callers never waited. Observable proof that the
// fix works: when more subagents than MAX_GLOBAL_SUBAGENT_CONCURRENCY (6) run
// concurrently, the 7th does not start its model call until one of the first
// 6 completes — i.e. the gate is awaited.

describe('M4: global concurrency throttle gates (awaited, not discarded)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    executeToolWithLimits.mockResolvedValue({ result: 'ok', needsApproval: false });
  });

  it('does not let more than 6 subagents run model calls concurrently', async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    // Each model call blocks until we resolve it, so we can observe concurrency.
    const releaseCalls: Array<() => void> = [];
    codingAgentChat.mockImplementation(() => {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      return new Promise((resolve) => {
        releaseCalls.push(() => { inFlight--; resolve(attemptCompletionCall('done')); });
      });
    });

    const sessionId = `m4-gate-${Date.now()}`;
    const tasks: SubagentParams[] = Array.from({ length: 8 }, (_, i) => ({
      agentName: 'explore',
      description: `task ${i}`,
      workspaceRoot: '/workspace',
      modelName: 'parent-model',
      sessionId: `${sessionId}-${i}`,
    }));

    const promises = tasks.map((p) => runSubagent(p));
    // Let the event loop settle so all 8 have entered acquireGlobalConcurrency.
    await new Promise((r) => setTimeout(r, 50));

    // Only 6 should be in flight (the cap). Release them one by one.
    while (releaseCalls.length > 0) {
      const batch = releaseCalls.splice(0);
      for (const release of batch) release();
      await new Promise((r) => setTimeout(r, 20));
    }
    await Promise.all(promises);

    // The cap is 6; the old bug let all 8 run at once (maxInFlight would be 8).
    expect(maxInFlight).toBeLessThanOrEqual(6);
  });
});
