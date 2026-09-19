import type { ProjectContext } from './projectDetector';
import { terminalRunCommand } from './terminal';
import { isTauri } from '../tauriInvoke';

export interface VerificationCommand {
  command: string;
  description?: string;
}

export interface VerificationResult {
  passed: boolean;
  command: string;
  stdout: string;
  stderr: string;
  exitCode: number;
}

export interface VerificationGateResult {
  passed: boolean;
  results: VerificationResult[];
  summary: string;
}

export interface VerificationOptions {
  workspaceRoot: string;
  paths?: string[];
  commands?: string[];
  /** Per-command timeout in seconds. Defaults to 120 (generous for the
   *  attempt_completion hard gate). The async post-edit gate passes a shorter
   *  bound so a slow typecheck degrades gracefully instead of blocking the loop. */
  timeoutSecs?: number;
}

export type CommandResolver = (ctx?: ProjectContext) => string | null;

// Extension-to-command mapping ordered from cheapest (type check) to more
// expensive (test run). Each resolver receives the detected project context
// so it can prefer project-specific commands (e.g. `npm test`) when available.
export const VERIFICATION_COMMANDS: Record<string, CommandResolver> = {
  '.ts': () => 'tsc --noEmit',
  '.tsx': () => 'tsc --noEmit',
  '.js': (ctx) => {
    if (ctx?.testCommand) return ctx.testCommand;
    if (ctx?.language === 'JavaScript') return 'node --check';
    return null;
  },
  '.jsx': (ctx) => {
    if (ctx?.testCommand) return ctx.testCommand;
    return null;
  },
  '.mjs': (ctx) => ctx?.testCommand ?? 'node --check',
  '.cjs': (ctx) => ctx?.testCommand ?? 'node --check',
  '.rs': () => 'cargo check',
  '.py': (ctx) => ctx?.testCommand ?? 'pytest',
  '.go': () => 'go build',
  '.mod': () => 'go build',
  // Web frontend assets
  '.vue': (ctx) => ctx?.buildCommand ?? null,
  '.svelte': (ctx) => ctx?.buildCommand ?? null,
};

/**
 * Return the cheapest verification command for a set of edited file paths.
 * Deduplicates by command and preserves a stable order matching the first
 * occurrence of each file extension.
 */
export function inferVerificationCommands(
  editedFiles: string[],
  projectContext?: ProjectContext,
): VerificationCommand[] {
  const seen = new Set<string>();
  const commands: VerificationCommand[] = [];

  for (const file of editedFiles) {
    const ext = file.slice(file.lastIndexOf('.')).toLowerCase();
    if (!ext || ext === file) continue;

    const resolver = VERIFICATION_COMMANDS[ext];
    if (!resolver) continue;

    const command = resolver(projectContext);
    if (!command || seen.has(command)) continue;

    seen.add(command);
    commands.push({ command, description: `verify ${ext} changes` });
  }

  return commands;
}

/** Run a single shell command in the workspace and capture structured output.
 *  Uses the existing Tauri terminal_run_command channel when available,
 *  otherwise falls back to a Node child_process exec (useful in tests or
 *  non-Tauri environments). */
async function runWorkspaceCommand(
  command: string,
  workspaceRoot: string,
  timeoutSecs: number,
): Promise<Omit<VerificationResult, 'command' | 'passed'>> {
  try {
    const output = await terminalRunCommand(command, workspaceRoot, timeoutSecs);
    return {
      stdout: output.stdout ?? '',
      stderr: output.stderr ?? '',
      // A timed-out command did not finish — report it as a failure rather
      // than letting `exit_code ?? 0` mask an unfinished typecheck as a pass.
      exitCode: output.timed_out ? 124 : (output.exit_code ?? 0),
    };
  } catch {
    // A failed native command must remain a verification failure. Falling back
    // to an unrestricted Node child in the desktop runtime would bypass the
    // workspace sandbox and could turn an unavailable check into a false pass.
    if (isTauri()) {
      return {
        stdout: '',
        stderr: 'Native workspace verification could not be started.',
        exitCode: 1,
      };
    }
    // Non-Tauri / test environment fallback.
    const { exec } = await import('child_process');
    return await new Promise<{ stdout: string; stderr: string; exitCode: number }>(
      (resolve) => {
        exec(
          command,
          { cwd: workspaceRoot, maxBuffer: 10 * 1024 * 1024 },
          (error, stdout, stderr) => {
            resolve({
              stdout: stdout.toString(),
              stderr: stderr.toString(),
              exitCode: error?.code ?? 0,
            });
          },
        );
      },
    );
  }
}

/**
 * Run a structured verification gate against the workspace.
 *
 * Command selection (in order):
 * 1. Explicit `commands` when provided
 * 2. Otherwise language-inferred commands from `paths` (via `inferVerificationCommands`)
 * 3. If neither yields anything — pass with empty results (do NOT always run tsc)
 *
 * The gate passes only when every selected command exits cleanly.
 */
export async function runVerificationGate(
  options: VerificationOptions,
): Promise<VerificationGateResult> {
  const workspaceRoot = options.workspaceRoot;
  const requestedCommands = options.commands?.length ? options.commands : [];
  const inferredCommands =
    requestedCommands.length === 0 && options.paths?.length
      ? inferVerificationCommands(options.paths).map((c) => c.command)
      : [];
  const commands =
    requestedCommands.length > 0 ? requestedCommands : inferredCommands;

  // Deduplicate while preserving order.
  const seen = new Set<string>();
  const uniqueCommands: string[] = [];
  for (const command of commands) {
    if (seen.has(command)) continue;
    seen.add(command);
    uniqueCommands.push(command);
  }

  if (uniqueCommands.length === 0) {
    return {
      passed: true,
      results: [],
      summary: 'No verification commands applicable for edited files.',
    };
  }

  const timeoutSecs = options.timeoutSecs ?? 120;
  const results: VerificationResult[] = [];
  for (const command of uniqueCommands) {
    const { stdout, stderr, exitCode } = await runWorkspaceCommand(
      command,
      workspaceRoot,
      timeoutSecs,
    );
    results.push({
      command,
      passed: exitCode === 0,
      stdout,
      stderr,
      exitCode,
    });
  }

  const passed = results.every((r) => r.passed);
  const summary = passed
    ? `All ${results.length} verification command(s) passed.`
    : `${results.filter((r) => !r.passed).length} of ${results.length} verification command(s) failed.`;

  return { passed, results, summary };
}

/** Format a verification gate result as a tagged block for agent consumption. */
export function formatVerificationResults(
  result: VerificationGateResult,
): string {
  const lines = [
    '<verification_results>',
    `passed: ${result.passed}`,
    `summary: ${result.summary}`,
  ];
  for (const r of result.results) {
    lines.push(`- ${r.command}`);
    lines.push(`  passed: ${r.passed}`);
    lines.push(`  exitCode: ${r.exitCode}`);
    if (r.stdout) lines.push(`  stdout: ${r.stdout.trim()}`);
    if (r.stderr) lines.push(`  stderr: ${r.stderr.trim()}`);
  }
  lines.push('</verification_results>');
  return lines.join('\n');
}
