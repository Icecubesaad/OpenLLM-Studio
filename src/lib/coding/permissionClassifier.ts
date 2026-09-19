/**
 * LLM-based Permission Auto-Mode Classifier.
 *
 * Modeled on Grok Build's xai-grok-workspace/permission/auto_mode.rs. Provides:
 *   - Heuristic fast-path classifier (no LLM, instant)
 *   - LLM-based classifier for ambiguous commands
 *   - Allowlists (tool names + access patterns that never need prompting)
 *   - JSON-schema-constrained classifier output parsing
 *   - Classifier verdict with reasoning
 *
 * The classifier decides whether a tool call / command can auto-proceed in
 * "auto mode" (the never-ask-but-safe tier) without bothering the user.
 */

import { codingAgentChat } from './tauri';

// ── Types ──

export type ClassifierVerdict = 'allow' | 'deny' | 'ask';

export type ClassifierSource = 'heuristic' | 'llm' | 'allowlist' | 'fixed';

export interface ClassifierOutcome {
  verdict: ClassifierVerdict;
  source: ClassifierSource;
  reason: string;
  confidence: number;
}

export interface ClassifierContext {
  toolName: string;
  args: Record<string, unknown>;
  /** The command string, if this is a shell tool. */
  command?: string;
  /** Workspace root for path checks. */
  workspaceRoot: string;
  /** Recent verdicts for oscillation detection. */
  recentVerdicts?: ClassifierVerdict[];
}

// ── Allowlists (Grok parity) ──

// Names must match the real tool registry (tools.ts) — foreign names here
// silently disable the auto-mode fast-path for safe read-only tools.
const ALLOWLISTED_TOOL_NAMES = new Set([
  'read_file',
  'list_directory',
  'search_code',
  'search_codebase',
  'find_symbol',
  'get_callers',
  'get_callees',
  'get_implementations',
  'blast_radius',
  'glob',
  'grep',
  'lsp',
  'git_status',
  'git_diff',
  'memory_recall',
  'search_mcp_tools',
  'todowrite', // session-local todo bookkeeping — safe to auto-approve
]);

const ALLOWLISTED_READ_COMMANDS = [
  'ls', 'cat', 'head', 'tail', 'grep', 'rg', 'find', 'echo', 'pwd',
  'whoami', 'which', 'whereis', 'file', 'stat', 'du', 'df', 'wc',
  'git status', 'git diff', 'git log', 'git branch', 'git show',
  'npm ls', 'npm list', 'cargo tree', 'pip list',
];

const ALWAYS_DENY_PATTERNS = [
  /rm\s+-rf\s+\//,
  /:\(\)\s*\{\s*:\|:&\s*\}\s*;\s*:/,
  /\bmkfs\b/,
  /\bdd\s+if=.*of=\/dev\//,
  /\bshutdown\b/,
  /\breboot\b/,
  />\s*\/dev\/(sd|nvme|hd)/,
  /chmod\s+-R\s+777\s+\//,
];

// ── Classifier interface ──

export interface PermissionClassifier {
  classify(ctx: ClassifierContext): Promise<ClassifierOutcome>;
}

// ── Fixed classifier (always returns one verdict — for tests) ──

export class FixedClassifier implements PermissionClassifier {
  constructor(private verdict: ClassifierVerdict) {}
  async classify(_ctx: ClassifierContext): Promise<ClassifierOutcome> {
    return {
      verdict: this.verdict,
      source: 'fixed',
      reason: 'Fixed classifier',
      confidence: 1.0,
    };
  }
}

// ── Heuristic classifier (no LLM) ──

export class HeuristicPermissionClassifier implements PermissionClassifier {
  async classify(ctx: ClassifierContext): Promise<ClassifierOutcome> {
    // 1. Allowlisted tool names always allow
    if (ALLOWLISTED_TOOL_NAMES.has(ctx.toolName)) {
      return {
        verdict: 'allow',
        source: 'allowlist',
        reason: `Tool "${ctx.toolName}" is allowlisted for auto-mode`,
        confidence: 1.0,
      };
    }

    // Listing branches is read-only; creating one changes repository state and
    // must never inherit the read-only fast path.
    if (ctx.toolName === 'git_branch' && !String(ctx.args.name ?? '').trim()) {
      return {
        verdict: 'allow',
        source: 'heuristic',
        reason: 'Listing branches is read-only',
        confidence: 0.95,
      };
    }

    const command = ctx.command ?? this.extractCommand(ctx.args);

    if (command) {
      // 2. Always-deny patterns
      for (const pattern of ALWAYS_DENY_PATTERNS) {
        if (pattern.test(command)) {
          return {
            verdict: 'deny',
            source: 'heuristic',
            reason: `Command matches dangerous pattern: ${pattern.source}`,
            confidence: 0.95,
          };
        }
      }

      // 3. Read-only commands allow
      const trimmed = command.trim().toLowerCase();
      for (const rc of ALLOWLISTED_READ_COMMANDS) {
        if (trimmed === rc || trimmed.startsWith(rc + ' ')) {
          return {
            verdict: 'allow',
            source: 'heuristic',
            reason: `Read-only command: ${rc}`,
            confidence: 0.9,
          };
        }
      }

      // 4. Network commands ask
      if (/\b(curl|wget|ssh|scp|nc|telnet)\b/.test(trimmed) || /https?:\/\//.test(trimmed)) {
        return {
          verdict: 'ask',
          source: 'heuristic',
          reason: 'Network command requires confirmation',
          confidence: 0.8,
        };
      }

      // 5. Destructive filesystem commands ask
      if (/\b(rm|mv|chmod|chown|kill|pkill)\b/.test(trimmed)) {
        return {
          verdict: 'ask',
          source: 'heuristic',
          reason: 'Potentially destructive command',
          confidence: 0.7,
        };
      }
    }

    // 6. Workspace writes still require an explicit approval replay. Path
    // validation is necessary but is not consent to mutate the workspace.
    if (['write_file', 'edit_file', 'apply_patch', 'batch_patch'].includes(ctx.toolName)) {
      return {
        verdict: 'ask',
        source: 'heuristic',
        reason: 'Workspace write requires explicit user approval',
        confidence: 1.0,
      };
    }

    // Default: ask
    return {
      verdict: 'ask',
      source: 'heuristic',
      reason: 'No heuristic matched; defaulting to ask',
      confidence: 0.5,
    };
  }

  private extractCommand(args: Record<string, unknown>): string | undefined {
    if (typeof args.command === 'string') return args.command;
    if (typeof args.cmd === 'string') return args.cmd;
    return undefined;
  }
}

// ── LLM classifier ──

export const AUTO_MODE_CLASSIFIER_SYSTEM_PROMPT = `You are a security classifier for an AI coding agent running in auto-mode.
Given a tool call, decide if it is SAFE to auto-approve without asking the user.

Respond with ONLY a JSON object matching this schema:
{
  "verdict": "allow" | "deny" | "ask",
  "reason": "<one sentence>",
  "confidence": <number 0-1>
}

Rules:
- "allow": read-only ops, workspace-scoped writes, safe builds/tests
- "deny": destructive ops (rm -rf /, format, fork bombs), data exfiltration
- "ask": network calls, anything ambiguous, anything touching files outside workspace
Be conservative: when unsure, choose "ask".`;

export const CLASSIFIER_TURN_MAX_LEN = 4000;

export interface LlmClassifierOptions {
  model?: string;
  /** Fallback classifier used if the LLM call fails. */
  fallback?: PermissionClassifier;
}

export class LlmPermissionClassifier implements PermissionClassifier {
  private fallback: PermissionClassifier;
  private model?: string;

  constructor(options: LlmClassifierOptions = {}) {
    this.model = options.model;
    this.fallback = options.fallback ?? new HeuristicPermissionClassifier();
  }

  async classify(ctx: ClassifierContext): Promise<ClassifierOutcome> {
    const userPrompt = this.buildPrompt(ctx);

    try {
      const result = await codingAgentChat(
        this.model ?? 'local',
        [
          { role: 'system', content: AUTO_MODE_CLASSIFIER_SYSTEM_PROMPT },
          { role: 'user', content: userPrompt },
        ],
      );

      const text = result?.content ?? '';
      const parsed = this.parseOutput(text);
      if (parsed) {
        return { ...parsed, source: 'llm' };
      }
      // Parse failed — fall back
      return this.fallback.classify(ctx);
    } catch {
      return this.fallback.classify(ctx);
    }
  }

  private buildPrompt(ctx: ClassifierContext): string {
    const parts = [
      `Tool: ${ctx.toolName}`,
      `Workspace: ${ctx.workspaceRoot}`,
      `Args: ${JSON.stringify(ctx.args).slice(0, CLASSIFIER_TURN_MAX_LEN)}`,
    ];
    if (ctx.command) parts.push(`Command: ${ctx.command}`);
    return parts.join('\n');
  }

  /** Parse classifier model output (lenient — strips markdown fences). */
  parseOutput(text: string): Omit<ClassifierOutcome, 'source'> | null {
    let cleaned = text.trim();
    // Strip ```json fences
    cleaned = cleaned.replace(/^```(?:json)?\s*/i, '').replace(/```$/, '').trim();
    // Find first { to last }
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start < 0 || end < 0 || end <= start) return null;
    const jsonStr = cleaned.slice(start, end + 1);

    try {
      const obj = JSON.parse(jsonStr) as {
        verdict?: string;
        reason?: string;
        confidence?: number;
      };
      if (!obj.verdict || !['allow', 'deny', 'ask'].includes(obj.verdict)) return null;
      return {
        verdict: obj.verdict as ClassifierVerdict,
        reason: obj.reason ?? 'LLM classifier',
        confidence: typeof obj.confidence === 'number' ? obj.confidence : 0.7,
      };
    } catch {
      return null;
    }
  }
}

// ── Fast path (Grok: auto_mode_fast_path) ──

/**
 * Fast-path check before invoking any classifier. Returns a verdict if the
 * decision is obvious, or null to defer to the full classifier.
 */
export function autoModeFastPath(ctx: ClassifierContext): ClassifierOutcome | null {
  if (ALLOWLISTED_TOOL_NAMES.has(ctx.toolName)) {
    return {
      verdict: 'allow',
      source: 'allowlist',
      reason: 'Fast-path allowlist',
      confidence: 1.0,
    };
  }
  const command = ctx.command ?? (typeof ctx.args.command === 'string' ? ctx.args.command : undefined);
  if (command) {
    for (const pattern of ALWAYS_DENY_PATTERNS) {
      if (pattern.test(command)) {
        return {
          verdict: 'deny',
          source: 'heuristic',
          reason: 'Fast-path dangerous pattern',
          confidence: 0.98,
        };
      }
    }
  }
  return null;
}

export function isAutoModeAllowlistedToolName(name: string): boolean {
  return ALLOWLISTED_TOOL_NAMES.has(name);
}

// ── Shared classifier factory ──

export type SharedClassifier = PermissionClassifier;

export function defaultAutoModeClassifier(useLlm: boolean = false): SharedClassifier {
  if (useLlm) {
    return new LlmPermissionClassifier({ fallback: new HeuristicPermissionClassifier() });
  }
  return new HeuristicPermissionClassifier();
}

/**
 * Top-level classify entry point: fast-path first, then full classifier.
 */
export async function classifyPermission(
  ctx: ClassifierContext,
  classifier?: SharedClassifier,
): Promise<ClassifierOutcome> {
  const fast = autoModeFastPath(ctx);
  if (fast) return fast;
  const c = classifier ?? defaultAutoModeClassifier();
  return c.classify(ctx);
}
