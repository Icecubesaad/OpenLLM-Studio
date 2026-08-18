// §1.7 Environment Injection.
// Builds an <env> block injected into the agent system prompt every turn so
// the model always knows the workspace root, OS, current date, and (when in a
// git repo) the branch + dirty-file count. Cheap — runs once per user message.

import { invoke } from '@tauri-apps/api/core';

export interface EnvSnapshot {
  cwd: string;
  os: string;
  date: string;
  gitBranch?: string;
  gitDirtyCount?: number;
}

function detectOs(): string {
  if (typeof navigator === 'undefined') return 'unknown';
  const ua = navigator.userAgent || '';
  if (/Windows/i.test(ua)) return 'Windows';
  if (/Mac OS X/i.test(ua)) return 'macOS';
  if (/Linux/i.test(ua)) return 'Linux';
  return 'unknown';
}

/** Read git branch + dirty-file count via the Rust `run_git_command` invoke.
 *  Best-effort — never throws; returns undefined on failure. Uses the same
 *  channel as the branch dropdown (works in sandboxed Windows / OneDrive
 *  workspaces where the interactive terminal channel can hang). */
async function readGitStatus(workspaceRoot: string): Promise<{ branch: string; dirty: number } | undefined> {
  try {
    const branch = await invoke<string>('run_git_command', {
      workspaceRoot,
      args: ['rev-parse', '--abbrev-ref', 'HEAD'],
    });
    const status = await invoke<string>('run_git_command', {
      workspaceRoot,
      args: ['status', '--porcelain'],
    });
    const dirty = (status ?? '').split('\n').filter((l) => l.trim().length > 0).length;
    return { branch: (branch ?? '').trim(), dirty };
  } catch {
    return undefined;
  }
}

export async function captureEnvironment(workspaceRoot: string): Promise<EnvSnapshot> {
  const git = await readGitStatus(workspaceRoot);
  return {
    cwd: workspaceRoot,
    os: detectOs(),
    date: new Date().toISOString().slice(0, 10),
    gitBranch: git?.branch,
    gitDirtyCount: git?.dirty,
  };
}

export function buildEnvBlock(env: EnvSnapshot): string {
  const lines = [
    '<env>',
    `cwd: ${env.cwd}`,
    `os: ${env.os}`,
    `date: ${env.date}`,
  ];
  if (env.gitBranch) {
    lines.push(`git_branch: ${env.gitBranch}`);
    if (typeof env.gitDirtyCount === 'number') {
      lines.push(`git_dirty: ${env.gitDirtyCount} file(s)`);
    }
  }
  lines.push('</env>');
  return lines.join('\n');
}

/** ─── N6 Live token counter ─────────────────────────────────────────────── */

/** Rough token estimate: ~4 chars/token for English+code. Good enough for
 *  the status-bar badge. Don't use for billing decisions. */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  return Math.ceil(text.length / 4);
}

export function estimateMessagesTokens(
  messages: { role: string; content: string }[],
): number {
  let total = 0;
  for (const m of messages) {
    total += estimateTokens(m.content || '') + 4; // role overhead
  }
  return total;
}
