/**
 * P2-1 load gate — "500 concurrent runs complete with no silent failure;
 * 429s show a retry state."
 *
 * Exercises the same execution primitives the agent uses on its hot path
 * (ModelRouter provider execution + resilience CircuitBreaker/retry) under
 * concurrency, without needing a live LLM or Tauri backend.
 */
import { describe, it, expect } from 'vitest';
import {
  CircuitBreakerOpenError,
  DEFAULT_CIRCUIT_CONFIG,
  retryWithBackoff,
  CircuitBreakerRegistry,
} from './resilience';
import { ModelRouter } from './modelRouter';

const MODEL = {
  id: 'load-model',
  name: 'load-model',
  capabilities: [] as string[],
  costPer1kInput: 1,
  costPer1kOutput: 1,
  contextWindow: 4096,
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('P2-1 load gate', () => {
  it('500 concurrent runs all complete with no silent failures', async () => {
    const router = new ModelRouter();
    let calls = 0;
    router.registerProvider({
      name: 'load-provider',
      models: [MODEL],
      execute: async () => {
        calls++;
        await sleep(1 + Math.random() * 5);
        return {
          content: 'ok',
          inputTokens: 10,
          outputTokens: 10,
          model: MODEL.id,
          provider: 'load-provider',
        };
      },
    });

    const results = await Promise.allSettled(
      Array.from({ length: 500 }, (_, i) =>
        router.complete({ messages: [{ role: 'user', content: `task ${i}` }] }),
      ),
    );
    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');

    // No silent failure: every run either fulfilled or rejected loudly.
    expect(fulfilled.length).toBe(500);
    expect(rejected.length).toBe(0);
    expect(calls).toBe(500); // nothing dropped or duplicated
    for (const result of fulfilled) {
      if (result.status === 'fulfilled') {
        expect(result.value.content).toBe('ok');
      }
    }
  });

  it('mixed load: 20% transient 429s are absorbed by provider fallback, all 500 recover', async () => {
    const router = new ModelRouter();
    let primaryCalls = 0;
    let backupCalls = 0;

    router.registerProvider({
      name: 'primary',
      models: [MODEL],
      execute: async () => {
        primaryCalls++;
        if (Math.random() < 0.2) throw new Error('429 Too Many Requests');
        return {
          content: 'ok',
          inputTokens: 10,
          outputTokens: 10,
          model: MODEL.id,
          provider: 'primary',
        };
      },
    });
    router.registerProvider({
      name: 'backup',
      models: [MODEL],
      execute: async () => {
        backupCalls++;
        return {
          content: 'ok',
          inputTokens: 10,
          outputTokens: 10,
          model: MODEL.id,
          provider: 'backup',
        };
      },
    });

    const results = await Promise.allSettled(
      Array.from({ length: 500 }, () =>
        router.complete({ messages: [{ role: 'user', content: 'task' }] }),
      ),
    );
    const fulfilled = results.filter((r) => r.status === 'fulfilled');

    // Every run must produce an answer — transient 429s show up as a retry /
    // fallback path, never as a silent drop or hang.
    expect(fulfilled.length).toBe(500);
    expect(backupCalls).toBeGreaterThan(0); // fallback actually engaged
  });

  it('429 errors are retried with backoff and surface a visible retry state', async () => {
    let attempts = 0;
    const result = await retryWithBackoff(
      async () => {
        attempts++;
        if (attempts < 3) throw new Error('429 Too Many Requests');
        return 'recovered';
      },
      { baseDelayMs: 1, maxDelayMs: 5, backoffMultiplier: 2, jitter: false, maxAttempts: 3 },
    );

    expect(result).toBe('recovered');
    expect(attempts).toBe(3); // exactly two retries, no silent skip
  });

  it('circuit breaker trips under sustained 429s and rejects loudly (no silent failure)', async () => {
    const registry = new CircuitBreakerRegistry();
    const breaker = registry.get('provider-a', {
      ...DEFAULT_CIRCUIT_CONFIG,
      failureThreshold: 3,
      windowMs: 60_000,
      openDurationMs: 60_000,
      halfOpenMaxCalls: 1,
    });

    for (let i = 0; i < 3; i++) {
      await expect(
        breaker.execute(async () => {
          throw new Error('429 Too Many Requests');
        }),
      ).rejects.toThrow('429 Too Many Requests');
    }

    expect(breaker.getState()).toBe('open');

    // Once open, calls fail fast with a clearly visible retry-state error —
    // never a hang, never a silent pass.
    await expect(
      breaker.execute(async () => 'should not run'),
    ).rejects.toBeInstanceOf(CircuitBreakerOpenError);
    expect(breaker.isCallPermitted()).toBe(false);
    expect(breaker.getMetrics().totalFailures).toBe(3);
  });

  it('500 concurrent circuit-breakered calls settle with a correct pass/fail split', async () => {
    const registry = new CircuitBreakerRegistry();
    const breaker = registry.get('provider-b', {
      ...DEFAULT_CIRCUIT_CONFIG,
      failureThreshold: 50,
      windowMs: 60_000,
      openDurationMs: 60_000,
    });

    let succeeded = 0;
    let failed = 0;
    const results = await Promise.allSettled(
      Array.from({ length: 500 }, (_, i) =>
        breaker.execute(async () => {
          if (i % 4 === 0) throw new Error('429 Too Many Requests');
          return 'ok';
        }),
      ),
    );

    for (const r of results) {
      if (r.status === 'fulfilled') succeeded++;
      else failed++;
    }

    // Every call settled; the observed split matches the injected 25% failure
    // rate exactly — nothing was dropped, duplicated, or silently swallowed.
    expect(succeeded + failed).toBe(500);
    expect(failed).toBe(125);
    expect(succeeded).toBe(375);
    expect(breaker.getMetrics().totalCalls).toBe(500);
  });
});
