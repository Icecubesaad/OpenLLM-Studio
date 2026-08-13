/**
 * Tool Protocol — retry, circuit breaker, normalization, taxonomy.
 *
 * Modeled on Grok Build's xai-tool-protocol and xai-tool-runtime crates.
 */

// ── Retry ──

export interface RetryConfig {
  maxAttempts: number;
  baseDelayMs: number;
  maxDelayMs: number;
  backoffMultiplier: number;
}

export const DEFAULT_RETRY_CONFIG: RetryConfig = {
  maxAttempts: 3,
  baseDelayMs: 1000,
  maxDelayMs: 30000,
  backoffMultiplier: 2,
};

export interface RetryResult<T> {
  value: T;
  attempts: number;
}

export async function withRetry<T>(
  fn: () => Promise<T>,
  config: Partial<RetryConfig> = {},
): Promise<RetryResult<T>> {
  const cfg = { ...DEFAULT_RETRY_CONFIG, ...config };
  let lastError: Error | null = null;

  for (let attempt = 1; attempt <= cfg.maxAttempts; attempt++) {
    try {
      const value = await fn();
      return { value, attempts: attempt };
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));
      if (attempt < cfg.maxAttempts) {
        const delay = Math.min(
          cfg.baseDelayMs * Math.pow(cfg.backoffMultiplier, attempt - 1),
          cfg.maxDelayMs,
        );
        await new Promise((r) => setTimeout(r, delay));
      }
    }
  }

  throw lastError ?? new Error('Retry failed');
}

// ── Circuit Breaker ──

export type CircuitBreakerState = 'closed' | 'open' | 'half-open';

export interface CircuitBreakerConfig {
  failureThreshold: number;
  windowMs: number;
  openDurationMs: number;
}

const DEFAULT_CB_CONFIG: CircuitBreakerConfig = {
  failureThreshold: 5,
  windowMs: 60000,
  openDurationMs: 30000,
};

interface CBState {
  state: CircuitBreakerState;
  failures: number[];
  openedAt: number;
}

const breakers = new Map<string, CBState>();

export async function withCircuitBreaker<T>(
  name: string,
  fn: () => Promise<T>,
  config: Partial<CircuitBreakerConfig> = {},
): Promise<T> {
  const cfg = { ...DEFAULT_CB_CONFIG, ...config };
  let cb = breakers.get(name);
  if (!cb) {
    cb = { state: 'closed', failures: [], openedAt: 0 };
    breakers.set(name, cb);
  }

  const now = Date.now();

  if (cb.state === 'open') {
    if (now - cb.openedAt >= cfg.openDurationMs) {
      cb.state = 'half-open';
    } else {
      throw new Error(`Circuit breaker "${name}" is open`);
    }
  }

  try {
    const result = await fn();
    if (cb.state === 'half-open') {
      cb.state = 'closed';
      cb.failures = [];
    }
    return result;
  } catch (err) {
    cb.failures.push(now);
    cb.failures = cb.failures.filter((t) => now - t < cfg.windowMs);

    if (cb.state === 'half-open' || cb.failures.length >= cfg.failureThreshold) {
      cb.state = 'open';
      cb.openedAt = now;
    }
    throw err;
  }
}

// ── Output Normalization ──

export const DEFAULT_TOOL_OUTPUT_BYTES = 40000;

export interface NormalizedOutput {
  content: string;
  truncated: boolean;
  warnings: string[];
}

export function normalizeToolOutput(
  output: string,
  _toolName: string,
  maxBytes: number = DEFAULT_TOOL_OUTPUT_BYTES,
): NormalizedOutput {
  let content = output;
  const warnings: string[] = [];

  const base64Pattern = /data:image\/[a-z]+;base64,[A-Za-z0-9+/=]{100,}/g;
  if (base64Pattern.test(content)) {
    content = content.replace(base64Pattern, '[base64 image removed]');
    warnings.push('Stripped embedded base64 image data');
  }

  const ansiPattern = /\x1b\[[0-9;]*[a-zA-Z]/g;
  if (ansiPattern.test(content)) {
    content = content.replace(ansiPattern, '');
    warnings.push('Stripped ANSI escape codes');
  }

  let truncated = false;
  if (content.length > maxBytes) {
    content = content.slice(0, maxBytes) + '\n... [output truncated]';
    truncated = true;
    warnings.push(`Output truncated to ${maxBytes} bytes`);
  }

  return { content, truncated, warnings };
}

// ── Tool Taxonomy ──

export type ToolCategory =
  | 'filesystem' | 'terminal' | 'search' | 'git'
  | 'web' | 'memory' | 'planning' | 'mcp' | 'meta';

export interface ToolTaxonomyEntry {
  name: string;
  category: ToolCategory;
  primary: boolean;
}

const DEFAULT_TAXONOMY: ToolTaxonomyEntry[] = [
  { name: 'read_file', category: 'filesystem', primary: true },
  { name: 'write_file', category: 'filesystem', primary: true },
  { name: 'search_replace', category: 'filesystem', primary: true },
  { name: 'list_dir', category: 'filesystem', primary: true },
  { name: 'run_command', category: 'terminal', primary: true },
  { name: 'grep_search', category: 'search', primary: true },
  { name: 'glob_search', category: 'search', primary: true },
  { name: 'search_codebase', category: 'search', primary: false },
  { name: 'code_graph', category: 'search', primary: false },
  { name: 'git_status', category: 'git', primary: false },
  { name: 'git_diff', category: 'git', primary: false },
  { name: 'web_search', category: 'web', primary: false },
  { name: 'web_fetch', category: 'web', primary: false },
  { name: 'memory_read', category: 'memory', primary: false },
  { name: 'todo_write', category: 'planning', primary: true },
  { name: 'spawn_subagent', category: 'meta', primary: false },
];

export function getToolTaxonomy(): { primary: string[]; secondary: string[] } {
  return {
    primary: DEFAULT_TAXONOMY.filter((t) => t.primary).map((t) => t.name),
    secondary: DEFAULT_TAXONOMY.filter((t) => !t.primary).map((t) => t.name),
  };
}
