/**
 * Resilience — Circuit Breaker + Crash Handler.
 *
 * Modeled on Grok Build's xai-circuit-breaker and xai-crash-handler crates.
 * Provides:
 *   - Circuit breaker pattern for external calls (LLM API, MCP, web)
 *   - Configurable states: Closed → Open → HalfOpen → Closed
 *   - Sliding window failure tracking
 *   - Retry policy with exponential backoff
 *   - Crash handler (structured error capture + reporting)
 *   - Observer pattern for metrics
 */

// ── Circuit Breaker ──

export type CircuitState = 'closed' | 'open' | 'half-open';

export interface CircuitBreakerConfig {
  /** Number of failures in the window to trip the breaker. */
  failureThreshold: number;
  /** Sliding window size in milliseconds. */
  windowMs: number;
  /** How long to stay open before trying half-open. */
  openDurationMs: number;
  /** Number of successes in half-open to close the breaker. */
  halfOpenSuccesses: number;
  /** Maximum concurrent calls when half-open. */
  halfOpenMaxCalls: number;
  /**
   * Optional classifier: return false to record a failure but NOT count it
   * toward tripping the breaker. Transient errors (429 / 5xx / timeout) are
   * handled by the caller's own backoff and mean "slow down and retry", not
   * "the endpoint is down" — counting them trips the breaker and fights the
   * backoff, hard-failing runs the backoff would have saved.
   */
  shouldCountFailure?: (error: Error) => boolean;
}

export const DEFAULT_CIRCUIT_CONFIG: CircuitBreakerConfig = {
  failureThreshold: 5,
  windowMs: 60_000,
  openDurationMs: 30_000,
  halfOpenSuccesses: 2,
  halfOpenMaxCalls: 3,
};

export interface CircuitBreakerMetrics {
  state: CircuitState;
  totalCalls: number;
  totalFailures: number;
  totalSuccesses: number;
  lastFailureAt?: string;
  lastStateChangeAt: string;
  consecutiveFailures: number;
}

export interface CircuitBreakerObserver {
  onStateChange(name: string, from: CircuitState, to: CircuitState): void;
  onFailure(name: string, error: Error): void;
  onSuccess(name: string): void;
  onRejected(name: string): void;
}

interface FailureRecord {
  timestamp: number;
  error: string;
}

export class CircuitBreaker {
  private name: string;
  private config: CircuitBreakerConfig;
  private state: CircuitState = 'closed';
  private failures: FailureRecord[] = [];
  private halfOpenSuccesses = 0;
  private halfOpenCalls = 0;
  private openedAt = 0;
  private lastStateChange = Date.now();
  private metrics: CircuitBreakerMetrics;
  private observer?: CircuitBreakerObserver;

  constructor(name: string, config: Partial<CircuitBreakerConfig> = {}, observer?: CircuitBreakerObserver) {
    this.name = name;
    this.config = { ...DEFAULT_CIRCUIT_CONFIG, ...config };
    this.observer = observer;
    this.metrics = {
      state: 'closed',
      totalCalls: 0,
      totalFailures: 0,
      totalSuccesses: 0,
      lastStateChangeAt: new Date().toISOString(),
      consecutiveFailures: 0,
    };
    void this.lastStateChange; // used in transition()
  }

  /** Execute a function through the circuit breaker. */
  async execute<T>(fn: () => Promise<T>): Promise<T> {
    this.metrics.totalCalls++;

    // Check if we should transition from open → half-open
    if (this.state === 'open') {
      const elapsed = Date.now() - this.openedAt;
      if (elapsed >= this.config.openDurationMs) {
        this.transition('half-open');
        this.halfOpenSuccesses = 0;
        this.halfOpenCalls = 0;
      }
    }

    // Reject if open
    if (this.state === 'open') {
      this.observer?.onRejected(this.name);
      throw new CircuitBreakerOpenError(
        `Circuit breaker "${this.name}" is open. Retry after ${this.config.openDurationMs}ms.`,
      );
    }

    // Limit concurrent calls in half-open
    if (this.state === 'half-open' && this.halfOpenCalls >= this.config.halfOpenMaxCalls) {
      this.observer?.onRejected(this.name);
      throw new CircuitBreakerOpenError(
        `Circuit breaker "${this.name}" is half-open and at max concurrent calls.`,
      );
    }

    if (this.state === 'half-open') {
      this.halfOpenCalls++;
    }

    try {
      const result = await fn();
      this.onSuccess();
      return result;
    } catch (err) {
      this.onFailure(err instanceof Error ? err : new Error(String(err)));
      throw err;
    }
  }

  private onSuccess(): void {
    this.metrics.totalSuccesses++;
    this.metrics.consecutiveFailures = 0;
    this.observer?.onSuccess(this.name);

    if (this.state === 'half-open') {
      this.halfOpenSuccesses++;
      if (this.halfOpenSuccesses >= this.config.halfOpenSuccesses) {
        this.transition('closed');
        this.failures = [];
      }
    }
  }

  private onFailure(error: Error): void {
    this.metrics.totalFailures++;
    this.metrics.consecutiveFailures++;
    this.metrics.lastFailureAt = new Date().toISOString();
    this.observer?.onFailure(this.name, error);

    // Transient errors (429/5xx/timeout) are retried by the caller's backoff;
    // don't let them trip the breaker, which would reject calls the backoff
    // could have saved.
    const countable = this.config.shouldCountFailure?.(error) ?? true;
    if (!countable) return;

    const now = Date.now();
    this.failures.push({ timestamp: now, error: error.message });

    // Prune old failures outside the window
    this.failures = this.failures.filter((f) => now - f.timestamp < this.config.windowMs);

    if (this.state === 'half-open') {
      // Any failure in half-open → back to open
      this.transition('open');
      this.openedAt = now;
    } else if (this.state === 'closed') {
      // Check if we've hit the threshold
      if (this.failures.length >= this.config.failureThreshold) {
        this.transition('open');
        this.openedAt = now;
      }
    }
  }

  private transition(to: CircuitState): void {
    const from = this.state;
    this.state = to;
    this.metrics.state = to;
    this.lastStateChange = Date.now();
    this.metrics.lastStateChangeAt = new Date().toISOString();
    this.observer?.onStateChange(this.name, from, to);
  }

  /** Get current state. */
  getState(): CircuitState {
    return this.state;
  }

  /** Get metrics. */
  getMetrics(): CircuitBreakerMetrics {
    return { ...this.metrics };
  }

  /** Manually reset the breaker to closed. */
  reset(): void {
    this.transition('closed');
    this.failures = [];
    this.halfOpenSuccesses = 0;
    this.halfOpenCalls = 0;
  }

  /** Check if the breaker would allow a call right now. */
  isCallPermitted(): boolean {
    if (this.state === 'closed') return true;
    if (this.state === 'open') {
      return Date.now() - this.openedAt >= this.config.openDurationMs;
    }
    return this.halfOpenCalls < this.config.halfOpenMaxCalls;
  }
}

export class CircuitBreakerOpenError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CircuitBreakerOpenError';
  }
}

/**
 * True when an error is a transient model-endpoint condition that should be
 * retried with backoff rather than treated as a hard failure: rate limits
 * (429), server errors (5xx), and network timeouts/resets.
 */
export function isTransientModelError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return (
    /rate.?limit|429|too many requests|quota/i.test(msg) ||
    /\b(?:500|502|503|504|505)\b|internal server error|bad gateway|service unavailable|gateway timeout/i.test(msg) ||
    /timed?\s*out|timeout|socket hang up|ECONNRESET|fetch failed|network/i.test(msg)
  );
}

// ── Circuit Breaker Registry ──

export class CircuitBreakerRegistry {
  private breakers: Map<string, CircuitBreaker> = new Map();
  private observer?: CircuitBreakerObserver;

  constructor(observer?: CircuitBreakerObserver) {
    this.observer = observer;
  }

  /** Get or create a circuit breaker. */
  get(name: string, config?: Partial<CircuitBreakerConfig>): CircuitBreaker {
    let breaker = this.breakers.get(name);
    if (!breaker) {
      breaker = new CircuitBreaker(name, config, this.observer);
      this.breakers.set(name, breaker);
    }
    return breaker;
  }

  /** Execute through a named breaker. */
  async execute<T>(name: string, fn: () => Promise<T>, config?: Partial<CircuitBreakerConfig>): Promise<T> {
    return this.get(name, config).execute(fn);
  }

  /** Get all metrics. */
  getAllMetrics(): Record<string, CircuitBreakerMetrics> {
    const result: Record<string, CircuitBreakerMetrics> = {};
    for (const [name, breaker] of this.breakers) {
      result[name] = breaker.getMetrics();
    }
    return result;
  }

  /** Reset all breakers. */
  resetAll(): void {
    for (const breaker of this.breakers.values()) {
      breaker.reset();
    }
  }
}

// ── Retry Policy ──

export interface RetryConfig {
  maxAttempts: number;
  baseDelayMs: number;
  maxDelayMs: number;
  /** Multiplier for exponential backoff. */
  backoffMultiplier: number;
  /** Whether to add jitter. */
  jitter: boolean;
}

export const DEFAULT_RETRY_CONFIG: RetryConfig = {
  maxAttempts: 3,
  baseDelayMs: 1000,
  maxDelayMs: 30_000,
  backoffMultiplier: 2,
  jitter: true,
};

export async function retryWithBackoff<T>(
  fn: () => Promise<T>,
  config: Partial<RetryConfig> = {},
  shouldRetry?: (error: Error) => boolean,
): Promise<T> {
  const cfg = { ...DEFAULT_RETRY_CONFIG, ...config };
  let lastError: Error | null = null;

  for (let attempt = 1; attempt <= cfg.maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));

      if (attempt >= cfg.maxAttempts) break;
      if (shouldRetry && !shouldRetry(lastError)) break;

      // Don't retry circuit breaker rejections
      if (lastError instanceof CircuitBreakerOpenError) break;

      const delay = Math.min(
        cfg.baseDelayMs * Math.pow(cfg.backoffMultiplier, attempt - 1),
        cfg.maxDelayMs,
      );
      const jitteredDelay = cfg.jitter ? delay * (0.5 + Math.random() * 0.5) : delay;
      await new Promise((resolve) => setTimeout(resolve, jitteredDelay));
    }
  }

  throw lastError ?? new Error('Retry failed');
}

// ── Crash Handler ──

export interface CrashReport {
  timestamp: string;
  error: string;
  stack?: string;
  context: Record<string, unknown>;
  sessionId?: string;
  agentStep?: number;
}

export type CrashHandlerFn = (report: CrashReport) => void;

export class CrashHandler {
  private handlers: CrashHandlerFn[] = [];
  private reports: CrashReport[] = [];
  private maxReports = 100;

  /** Register a crash handler. */
  onCrash(handler: CrashHandlerFn): () => void {
    this.handlers.push(handler);
    return () => {
      this.handlers = this.handlers.filter((h) => h !== handler);
    };
  }

  /** Capture an error as a crash report. */
  capture(
    error: Error,
    context: Record<string, unknown> = {},
  ): CrashReport {
    const report: CrashReport = {
      timestamp: new Date().toISOString(),
      error: error.message,
      stack: error.stack,
      context,
    };

    this.reports.push(report);
    if (this.reports.length > this.maxReports) {
      this.reports = this.reports.slice(-this.maxReports);
    }

    for (const handler of this.handlers) {
      try {
        handler(report);
      } catch {
        // Handler error — ignore
      }
    }

    return report;
  }

  /** Get recent crash reports. */
  getReports(limit: number = 10): CrashReport[] {
    return this.reports.slice(-limit);
  }

  /** Clear reports. */
  clear(): void {
    this.reports = [];
  }

  /** Install global error handlers (uncaught exceptions, unhandled rejections). */
  installGlobal(): void {
    if (typeof window !== 'undefined') {
      window.addEventListener('error', (event) => {
        this.capture(event.error ?? new Error(event.message), {
          type: 'window.error',
          filename: event.filename,
          lineno: event.lineno,
        });
      });

      window.addEventListener('unhandledrejection', (event) => {
        this.capture(
          event.reason instanceof Error ? event.reason : new Error(String(event.reason)),
          { type: 'unhandledrejection' },
        );
      });
    }
  }
}

// ── Singletons ──

let globalRegistry: CircuitBreakerRegistry | null = null;
let globalCrashHandler: CrashHandler | null = null;

export function getCircuitBreakerRegistry(): CircuitBreakerRegistry {
  if (!globalRegistry) {
    globalRegistry = new CircuitBreakerRegistry();
  }
  return globalRegistry;
}

export function getCrashHandler(): CrashHandler {
  if (!globalCrashHandler) {
    globalCrashHandler = new CrashHandler();
  }
  return globalCrashHandler;
}

// ── GAP #10: Circuit Breaker with Fallback ──

/**
 * Execute a function through a circuit breaker with a fallback.
 * When the breaker is open (too many failures), the fallback is called
 * instead of throwing. This enables graceful degradation:
 * - LLM call fails → fall back to a smaller/cheaper model
 * - MCP server down → fall back to cached results
 * - Embedding server down → fall back to TF-IDF
 */
export async function executeWithFallback<T>(
  breakerName: string,
  fn: () => Promise<T>,
  fallback: (error: CircuitBreakerOpenError | Error) => Promise<T> | T,
  config?: Partial<CircuitBreakerConfig>,
): Promise<T> {
  const registry = getCircuitBreakerRegistry();
  const breaker = registry.get(breakerName, config);

  try {
    return await breaker.execute(fn);
  } catch (err) {
    if (err instanceof CircuitBreakerOpenError) {
      // Breaker is open — use fallback
      return fallback(err);
    }
    // Other errors — also try fallback (the breaker already recorded the failure)
    return fallback(err instanceof Error ? err : new Error(String(err)));
  }
}

// ── GAP #11: Session Replay ──

export interface SessionReplayEntry {
  step: number;
  timestamp: string;
  type: 'user_message' | 'assistant_message' | 'tool_call' | 'tool_result' | 'system' | 'error' | 'completion';
  content: string;
  toolName?: string;
  toolArgs?: Record<string, unknown>;
  durationMs?: number;
}

export interface SessionRecording {
  sessionId: string;
  workspaceRoot: string;
  modelName: string;
  startedAt: string;
  endedAt?: string;
  entries: SessionReplayEntry[];
  outcome: 'completed' | 'failed' | 'interrupted' | 'running';
  totalSteps: number;
  totalErrors: number;
}

/**
 * Records a session for replay and learning. Stored in .openllm/replays/
 * so past sessions can be analyzed for patterns (what worked, what didn't).
 */
export class SessionRecorder {
  private recording: SessionRecording;
  private workspaceRoot: string;

  constructor(sessionId: string, workspaceRoot: string, modelName: string) {
    this.workspaceRoot = workspaceRoot;
    this.recording = {
      sessionId,
      workspaceRoot,
      modelName,
      startedAt: new Date().toISOString(),
      entries: [],
      outcome: 'running',
      totalSteps: 0,
      totalErrors: 0,
    };
  }

  /** Record an entry in the session replay log. */
  record(entry: Omit<SessionReplayEntry, 'timestamp'>): void {
    this.recording.entries.push({
      ...entry,
      timestamp: new Date().toISOString(),
    });
    if (entry.type === 'tool_call' || entry.type === 'user_message') {
      this.recording.totalSteps++;
    }
    if (entry.type === 'error') {
      this.recording.totalErrors++;
    }
  }

  /** End the recording and persist it. */
  async end(outcome: 'completed' | 'failed' | 'interrupted'): Promise<void> {
    this.recording.endedAt = new Date().toISOString();
    this.recording.outcome = outcome;

    // Persist to .openllm/replays/
    try {
      const { writeWorkspaceFile } = await import('./tauri');
      const filename = `.openllm/replays/${this.recording.sessionId}-${Date.now().toString(36)}.json`;
      await writeWorkspaceFile(filename, JSON.stringify(this.recording, null, 2), this.workspaceRoot);
    } catch {
      // Replay persistence is best-effort
    }
  }

  /** Get the current recording (for diagnostics). */
  getRecording(): SessionRecording {
    return this.recording;
  }

  /**
   * Analyze past replays to find patterns.
   * Returns insights like "edit_file fails 40% of the time on .tsx files".
   */
  static async analyzeReplays(workspaceRoot: string): Promise<string[]> {
    try {
      const { globSearch, readWorkspaceFile } = await import('./tauri');
      const replays = await globSearch(workspaceRoot, '.openllm/replays/*.json');
      if (replays.length === 0) return [];

      const insights: string[] = [];
      let totalSessions = 0;
      let completedSessions = 0;
      const toolFailures = new Map<string, { total: number; failed: number }>();

      for (const replay of replays.slice(-10)) {
        try {
          const content = await readWorkspaceFile(replay.path, workspaceRoot);
          const recording = JSON.parse(content) as SessionRecording;
          totalSessions++;
          if (recording.outcome === 'completed') completedSessions++;

          for (const entry of recording.entries) {
            if (entry.type === 'tool_result' && entry.toolName) {
              const stats = toolFailures.get(entry.toolName) || { total: 0, failed: 0 };
              stats.total++;
              if (entry.content.toLowerCase().startsWith('error')) stats.failed++;
              toolFailures.set(entry.toolName, stats);
            }
          }
        } catch {
          // Skip unreadable replays
        }
      }

      if (totalSessions > 0) {
        insights.push(`Completion rate: ${Math.round((completedSessions / totalSessions) * 100)}% across ${totalSessions} sessions`);
      }

      for (const [tool, stats] of toolFailures) {
        if (stats.total >= 5 && stats.failed / stats.total > 0.3) {
          insights.push(`Tool "${tool}" fails ${Math.round((stats.failed / stats.total) * 100)}% of the time — verify inputs before calling`);
        }
      }

      return insights;
    } catch {
      return [];
    }
  }
}
