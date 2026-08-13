import { describe, expect, it, vi, beforeEach } from 'vitest';
import {
  CircuitBreaker,
  CircuitBreakerOpenError,
  CircuitBreakerRegistry,
  CrashHandler,
  executeWithFallback,
  getCircuitBreakerRegistry,
  getCrashHandler,
  retryWithBackoff,
  SessionRecorder,
  type CircuitBreakerObserver,
} from './resilience';

const writeWorkspaceFile = vi.hoisted(() => vi.fn(async () => {}));
const globSearch = vi.hoisted(() => vi.fn(async () => []));
const readWorkspaceFile = vi.hoisted(() => vi.fn(async () => ''));
vi.mock('./tauri', () => ({ writeWorkspaceFile, globSearch, readWorkspaceFile }));

const failN = (n: number, error = new Error('boom')) => {
  // Throws on the first n calls of this closure; n=1 = always fail once.
  let calls = 0;
  return async () => {
    calls++;
    if (calls <= n) throw error;
    return `ok-${calls}`;
  };
};

describe('CircuitBreaker', () => {
  it('passes calls through while closed', async () => {
    const breaker = new CircuitBreaker('test');
    await expect(breaker.execute(async () => 'value')).resolves.toBe('value');
    expect(breaker.getState()).toBe('closed');
  });

  it('trips open after the failure threshold', async () => {
    const breaker = new CircuitBreaker('trip', { failureThreshold: 3, windowMs: 60_000, openDurationMs: 30_000 });
    for (let i = 0; i < 3; i++) {
      await expect(breaker.execute(failN(1))).rejects.toThrow('boom');
    }
    expect(breaker.getState()).toBe('open');
    await expect(breaker.execute(async () => 'x')).rejects.toBeInstanceOf(CircuitBreakerOpenError);
  });

  it('recovers through half-open after the open duration', async () => {
    const breaker = new CircuitBreaker('recover', {
      failureThreshold: 1,
      windowMs: 60_000,
      openDurationMs: 0, // immediately allow half-open probes
      halfOpenSuccesses: 2,
    });
    await expect(breaker.execute(failN(1))).rejects.toThrow();
    expect(breaker.getState()).toBe('open');

    const observer: CircuitBreakerObserver = {
      onStateChange: vi.fn(),
      onFailure: vi.fn(),
      onSuccess: vi.fn(),
      onRejected: vi.fn(),
    };
    const recovering = new CircuitBreaker('recover2', {
      failureThreshold: 1,
      windowMs: 60_000,
      openDurationMs: 0,
      halfOpenSuccesses: 2,
    }, observer);
    await expect(recovering.execute(failN(1))).rejects.toThrow();
    expect(recovering.getState()).toBe('open');
    await expect(recovering.execute(async () => 1)).resolves.toBe(1);
    await expect(recovering.execute(async () => 2)).resolves.toBe(2);
    expect(recovering.getState()).toBe('closed');
    expect(observer.onStateChange).toHaveBeenCalledWith('recover2', 'half-open', 'closed');
  });

  it('any half-open failure re-opens the breaker', async () => {
    const breaker = new CircuitBreaker('halffail', { failureThreshold: 1, openDurationMs: 0, halfOpenSuccesses: 2 });
    await expect(breaker.execute(failN(1))).rejects.toThrow();
    expect(breaker.getState()).toBe('open');
    // Probe succeeds once, then fails — must go back to open.
    await breaker.execute(async () => 1);
    await expect(breaker.execute(failN(1))).rejects.toThrow();
    expect(breaker.getState()).toBe('open');
  });

  it('tracks metrics', async () => {
    const breaker = new CircuitBreaker('metrics', { failureThreshold: 2 });
    await breaker.execute(async () => 'a');
    await expect(breaker.execute(failN(1))).rejects.toThrow();
    const m = breaker.getMetrics();
    expect(m.totalCalls).toBe(2);
    expect(m.totalSuccesses).toBe(1);
    expect(m.totalFailures).toBe(1);
    expect(m.consecutiveFailures).toBe(1);
    expect(m.lastFailureAt).toBeTruthy();
  });

  it('reset returns to closed and clears history', async () => {
    const breaker = new CircuitBreaker('reset', { failureThreshold: 1 });
    await expect(breaker.execute(failN(1))).rejects.toThrow();
    expect(breaker.getState()).toBe('open');
    breaker.reset();
    expect(breaker.getState()).toBe('closed');
    await expect(breaker.execute(async () => 'ok')).resolves.toBe('ok');
  });
});

describe('CircuitBreakerRegistry', () => {
  it('shares breakers by name', async () => {
    const registry = new CircuitBreakerRegistry();
    const breaker = registry.get('shared');
    await expect(registry.execute('shared', async () => 'v')).resolves.toBe('v');
    expect(registry.get('shared')).toBe(breaker);
  });

  it('reports metrics for all breakers and resets them', async () => {
    const registry = new CircuitBreakerRegistry();
    await registry.execute('one', async () => 1);
    await registry.execute('two', async () => 2);
    expect(Object.keys(registry.getAllMetrics()).sort()).toEqual(['one', 'two']);
    registry.resetAll();
    for (const m of Object.values(registry.getAllMetrics())) {
      expect(m.state).toBe('closed');
    }
  });
});

describe('retryWithBackoff', () => {
  it('succeeds on a later attempt', async () => {
    await expect(retryWithBackoff(failN(2), { maxAttempts: 3, baseDelayMs: 1, jitter: false })).resolves.toBe('ok-3');
  });

  it('throws after exhausting attempts', async () => {
    await expect(retryWithBackoff(failN(99), { maxAttempts: 2, baseDelayMs: 1, jitter: false })).rejects.toThrow('boom');
  });

  it('stops early when shouldRetry says no', async () => {
    const fn = vi.fn(failN(99));
    await expect(
      retryWithBackoff(fn, { maxAttempts: 5, jitter: false }, () => false),
    ).rejects.toThrow('boom');
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('does not retry circuit breaker rejections', async () => {
    const fn = vi.fn(async () => {
      throw new CircuitBreakerOpenError('open');
    });
    await expect(retryWithBackoff(fn, { maxAttempts: 3, jitter: false })).rejects.toBeInstanceOf(CircuitBreakerOpenError);
    expect(fn).toHaveBeenCalledTimes(1);
  });
});

describe('CrashHandler', () => {
  it('captures reports with context and invokes handlers', () => {
    const handler = new CrashHandler();
    const spy = vi.fn();
    const unregister = handler.onCrash(spy);
    const report = handler.capture(new Error('kaboom'), { step: 3 });
    expect(report.error).toBe('kaboom');
    expect(report.context.step).toBe(3);
    expect(spy).toHaveBeenCalledWith(report);

    unregister();
    handler.capture(new Error('again'));
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('caps stored reports and supports retrieval/clear', () => {
    const handler = new CrashHandler();
    for (let i = 0; i < 120; i++) {
      handler.capture(new Error(`e${i}`));
    }
    expect(handler.getReports(200)).toHaveLength(100);
    expect(handler.getReports(3)).toHaveLength(3);
    handler.clear();
    expect(handler.getReports()).toHaveLength(0);
  });
});

describe('executeWithFallback', () => {
  beforeEach(() => {
    getCircuitBreakerRegistry().resetAll();
  });

  it('returns the primary result on success', async () => {
    await expect(executeWithFallback('fb', async () => 'primary')).resolves.toBe('primary');
  });

  it('uses the fallback when the breaker opens', async () => {
    const breaker = getCircuitBreakerRegistry().get('fb-open', { failureThreshold: 1, openDurationMs: 60_000 });
    await expect(breaker.execute(failN(1))).rejects.toThrow();
    const result = await executeWithFallback('fb-open', async () => 'nope', async () => 'fallback');
    expect(result).toBe('fallback');
  });
});

describe('SessionRecorder', () => {
  it('records entries and counts steps/errors', () => {
    const recorder = new SessionRecorder('s1', '/ws', 'local');
    recorder.record({ type: 'user_message', content: 'hi' });
    recorder.record({ type: 'tool_call', content: '', toolName: 'read_file' });
    recorder.record({ type: 'error', content: 'failed' });
    const recording = recorder.getRecording();
    expect(recording.totalSteps).toBe(2);
    expect(recording.totalErrors).toBe(1);
    expect(recording.entries).toHaveLength(3);
  });

  it('persists on end via writeWorkspaceFile', async () => {
    const recorder = new SessionRecorder('s2', '/ws', 'local');
    recorder.record({ type: 'user_message', content: 'do work' });
    await recorder.end('completed');
    expect(writeWorkspaceFile).toHaveBeenCalledWith(
      expect.stringContaining('.openllm/replays/s2-'),
      expect.stringContaining('"outcome": "completed"'),
      '/ws',
    );
  });
});

describe('singletons', () => {
  it('are stable across calls', () => {
    expect(getCircuitBreakerRegistry()).toBe(getCircuitBreakerRegistry());
    expect(getCrashHandler()).toBe(getCrashHandler());
  });
});
