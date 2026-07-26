/**
 * P-4: Headless CLI — non-interactive agent execution with JSONL output.
 *
 * Usage (from Tauri backend or Node):
 *   const cli = new AgentCli({ workspaceRoot, modelName });
 *   const result = await cli.run("Fix the type error in src/app.ts", {
 *     json: true,        // emit JSONL events to onEvent callback
 *     maxSteps: 30,
 *     outputSchema: { type: 'object', properties: { summary: { type: 'string' } } },
 *   });
 *
 * JSONL event format (one JSON object per line):
 *   {"type":"step","step":1,"phase":"explore"}
 *   {"type":"tool","name":"read_file","args":{"path":"src/app.ts"},"status":"completed"}
 *   {"type":"usage","promptTokens":4200,"completionTokens":180}
 *   {"type":"context","usedTokens":8500,"budgetTokens":32000}
 *   {"type":"result","completed":true,"summary":"Fixed TS2345 in src/app.ts","steps":7}
 *
 * This is how agents get adopted inside companies:
 *   - GitHub Action: @openllm review on PRs (runs on company GPU pool)
 *   - CI pipeline: openllm agent -p "run tests and fix failures" --json
 *   - SDK: import { AgentCli } from './agentCli'; const r = await cli.run(task);
 */

import { AgentRunner, type AgentRunnerCallbacks, type AgentRunResult } from './agentRunner';
import type { AgentMode } from './tools';
import type { AgentToolEvent } from './agentRunner';

// ── JSONL event types ──

export type CliEvent =
  | { type: 'step'; step: number; phase: string }
  | { type: 'tool'; name: string; args: Record<string, unknown>; status: string; result?: string }
  | { type: 'usage'; promptTokens: number; completionTokens: number }
  | { type: 'context'; usedTokens: number; budgetTokens: number; step: number }
  | { type: 'edit'; path: string; added: number; removed: number }
  | { type: 'error'; message: string }
  | { type: 'result'; completed: boolean; summary?: string; steps: number };

export interface AgentCliOptions {
  workspaceRoot: string;
  modelName: string;
  agentMode?: AgentMode;
  apiKeys?: {
    openai?: string;
    claude?: string;
    openrouter?: string;
  };
  /** Auto-approve all commands (for CI/sandbox environments). */
  autoApprove?: boolean;
  /** Session ID for resume support. */
  sessionId?: string;
}

export interface RunOptions {
  /** Emit JSONL events via onEvent callback. */
  json?: boolean;
  /** Maximum agent steps. */
  maxSteps?: number;
  /** JSON Schema for structured output (future: constrains final answer). */
  outputSchema?: Record<string, unknown>;
  /** Callback for JSONL events. */
  onEvent?: (event: CliEvent) => void;
  /** Callback for streamed text tokens. */
  onToken?: (token: string) => void;
  /** Abort signal for cancellation. */
  signal?: AbortSignal;
}

export interface CliResult {
  completed: boolean;
  summary?: string;
  steps: number;
  /** Total prompt tokens used across all steps. */
  totalPromptTokens: number;
  /** Total completion tokens used across all steps. */
  totalCompletionTokens: number;
  /** Files edited during the run. */
  editedFiles: string[];
}

export class AgentCli {
  private options: AgentCliOptions;

  constructor(options: AgentCliOptions) {
    this.options = options;
  }

  /**
   * Run the agent headlessly on a task prompt.
   * Returns a structured result with token usage and edited files.
   */
  async run(task: string, runOptions: RunOptions = {}): Promise<CliResult> {
    const { json, maxSteps, onEvent, onToken, signal } = runOptions;

    let totalPromptTokens = 0;
    let totalCompletionTokens = 0;
    const editedFiles = new Set<string>();

    const emit = (event: CliEvent) => {
      if (json && onEvent) {
        onEvent(event);
      }
    };

    const callbacks: AgentRunnerCallbacks = {
      onStep: (_step) => {
        // Step events are emitted via onPhase for richer context.
      },
      onPhase: (phase) => {
        emit({ type: 'step', step: 0, phase });
      },
      onUsage: (usage) => {
        totalPromptTokens += usage.promptTokens;
        totalCompletionTokens += usage.completionTokens;
        emit({ type: 'usage', promptTokens: usage.promptTokens, completionTokens: usage.completionTokens });
      },
      onContextMeter: (meter) => {
        emit({ type: 'context', usedTokens: meter.usedTokens, budgetTokens: meter.budgetTokens, step: meter.step });
      },
      onToolEvent: (event: AgentToolEvent) => {
        if (event.type === 'edit') {
          editedFiles.add(event.path);
          emit({ type: 'edit', path: event.path, added: 0, removed: 0 });
        }
      },
      onStreaming: (_streaming, content) => {
        if (onToken && content) {
          onToken(content);
        }
      },
      onFileModified: (path) => {
        editedFiles.add(path);
      },
    };

    const runner = new AgentRunner({
      modelName: this.options.modelName,
      workspaceRoot: this.options.workspaceRoot,
      agentMode: this.options.agentMode || 'build',
      apiKeys: this.options.apiKeys,
      autoApproveCommands: this.options.autoApprove ?? false,
      maxStepsOverride: maxSteps,
      callbacks,
      sessionId: this.options.sessionId,
      abortSignal: signal,
    });

    let result: AgentRunResult;
    try {
      result = await runner.run([
        { role: 'user', content: task },
      ]);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      emit({ type: 'error', message });
      return {
        completed: false,
        summary: `Error: ${message}`,
        steps: 0,
        totalPromptTokens,
        totalCompletionTokens,
        editedFiles: Array.from(editedFiles),
      };
    }

    const cliResult: CliResult = {
      completed: result.completed,
      summary: result.summary,
      steps: result.steps,
      totalPromptTokens,
      totalCompletionTokens,
      editedFiles: Array.from(editedFiles),
    };

    emit({
      type: 'result',
      completed: cliResult.completed,
      summary: cliResult.summary,
      steps: cliResult.steps,
    });

    return cliResult;
  }

  /**
   * Format a CliResult as a JSONL string (for piping to stdout in CI).
   */
  static formatJsonl(events: CliEvent[]): string {
    return events.map((e) => JSON.stringify(e)).join('\n');
  }
}
