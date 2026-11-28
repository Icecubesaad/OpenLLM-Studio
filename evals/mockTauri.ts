/**
 * Test-time mock of the Tauri backend for `src/lib/coding/tauri`.
 *
 * Import this at the top of a test file before importing any module that uses
 * the coding Tauri layer. It replaces file-system, search, git, and chat
 * invocations with Node.js equivalents so real-LLM evals can run outside the
 * Tauri runtime.
 */

import { vi } from 'vitest';
import type { ChatCompletionResult, FileNode } from '../src/lib/coding/tauri';
import type { ToolCallResult } from '../src/lib/coding/types';

// QA_BASE_URL lets the real-model QA suites (and a local llama-server
// endpoint) redirect the fetch target without going through OpenRouter.
const OPENROUTER_BASE_URL = process.env.QA_BASE_URL || 'https://openrouter.ai/api/v1';

function resolveInWorkspace(target: string, workspaceRoot: string): string {
  const { resolve } = require('node:path') as typeof import('node:path');
  if (target.startsWith('/') || target.startsWith('\\')) {
    return target;
  }
  return resolve(workspaceRoot, target);
}

vi.mock('../src/lib/coding/tauri', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/lib/coding/tauri')>();
  const fs = await import('node:fs/promises');
  const path = await import('node:path');

  async function readWorkspaceFile(filePath: string, workspaceRoot: string): Promise<string> {
    const resolved = resolveInWorkspace(filePath, workspaceRoot);
    return await fs.readFile(resolved, 'utf-8');
  }

  async function writeWorkspaceFile(
    filePath: string,
    content: string,
    workspaceRoot: string,
  ): Promise<void> {
    const resolved = resolveInWorkspace(filePath, workspaceRoot);
    await fs.mkdir(path.dirname(resolved), { recursive: true });
    await fs.writeFile(resolved, content, 'utf-8');
  }

  async function createWorkspaceDirectory(dir: string, workspaceRoot: string): Promise<void> {
    await fs.mkdir(resolveInWorkspace(dir, workspaceRoot), { recursive: true });
  }

  async function deleteWorkspacePath(filePath: string, workspaceRoot: string): Promise<void> {
    await fs.rm(resolveInWorkspace(filePath, workspaceRoot), { recursive: true, force: true });
  }

  async function renameWorkspacePath(
    oldPath: string,
    newPath: string,
    workspaceRoot: string,
  ): Promise<void> {
    await fs.rename(resolveInWorkspace(oldPath, workspaceRoot), resolveInWorkspace(newPath, workspaceRoot));
  }

  async function listWorkspaceFiles(dir: string, workspaceRoot: string): Promise<FileNode[]> {
    const resolved = resolveInWorkspace(dir, workspaceRoot);
    const stat = await fs.stat(resolved).catch(() => null);
    if (!stat) {
      throw new Error(`Directory not found: ${dir}`);
    }
    if (!stat.isDirectory()) {
      throw new Error(`Path is not a directory: ${dir}`);
    }
    const entries = await fs.readdir(resolved, { withFileTypes: true });
    return entries.map((e) => ({
      name: e.name,
      path: e.name,
      type: (e.isDirectory() ? 'directory' : 'file') as 'file' | 'directory',
    }));
  }

  async function applyDiff(
    search: string,
    replace: string,
    filePath: string,
    workspaceRoot: string,
  ): Promise<string> {
    const resolved = resolveInWorkspace(filePath, workspaceRoot);
    const original = await fs.readFile(resolved, 'utf-8');
    if (!original.includes(search)) {
      throw new Error('Search text not found');
    }
    const updated = original.replace(search, replace);
    await fs.writeFile(resolved, updated, 'utf-8');
    return updated;
  }

  async function runLinter(filePath: string, workspaceRoot: string): Promise<unknown[]> {
    void filePath;
    void workspaceRoot;
    return [];
  }

  async function runGitCommand(workspaceRoot: string, args: string[]): Promise<string> {
    void workspaceRoot;
    if (args.includes('status')) return '## main\nnothing to commit, working tree clean';
    return '';
  }

  async function gitCheckpoint(workspaceRoot: string, message: string): Promise<void> {
    void workspaceRoot;
    void message;
  }

  async function gitUndoCheckpoint(workspaceRoot: string): Promise<void> {
    void workspaceRoot;
  }

  async function agentLog(message: string): Promise<void> {
    void message;
  }

  async function searchCode(
    query: string,
    workspaceRoot: string,
    filePattern?: string,
  ): Promise<{ path: string; line_number: number; line_content: string; match_start: number; match_end: number }[]> {
    const { globSync } = await import('glob');
    const pattern = filePattern ? `**/${filePattern}` : '**/*';
    const files = globSync(pattern, { cwd: workspaceRoot, nodir: true });
    // Runtime directories must never surface in search: a stale worktree copy
    // inside .openllm/ once shadowed the real source and the agent edited the
    // copy instead of the workspace file.
    const visible = files.filter((f) =>
      !f.startsWith('.openllm/') && !f.includes('/.openllm/') && !f.includes('node_modules/') && f !== '.openllm',
    );
    const results: { path: string; line_number: number; line_content: string; match_start: number; match_end: number }[] = [];
    const q = query.toLowerCase();
    for (const file of visible) {
      const content = await fs.readFile(path.join(workspaceRoot, file), 'utf-8');
      const lines = content.split('\n');
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const idx = line.toLowerCase().indexOf(q);
        if (idx >= 0) {
          results.push({
            path: file,
            line_number: i + 1,
            line_content: line,
            match_start: idx,
            match_end: idx + q.length,
          });
        }
      }
    }
    return results;
  }

  async function searchCodebase(
    query: string,
    workspaceRoot: string,
    limit?: number,
  ): Promise<{ path: string; line_number: number; line_content: string; match_start: number; match_end: number }[]> {
    const all = await searchCode(query, workspaceRoot);
    return limit ? all.slice(0, limit) : all;
  }

  async function codingAgentChat(
    modelName: string,
    messages: { role: string; content: string; tool_call_id?: string; tool_calls?: ToolCallResult[] }[],
    tools?: unknown[],
    apiKey?: string | null,
    _provider?: string | null,
    _forceGrammar?: boolean,
    signal?: AbortSignal,
  ): Promise<ChatCompletionResult> {
    const key = apiKey ?? process.env.OPENROUTER_API_KEY;
    if (!key) {
      throw new Error('OPENROUTER_API_KEY is not set.');
    }

    // Cost routing: community FP8 hosts (baidu/deepinfra/gmicloud) serve
    // deepseek-v4-flash at a fraction of the default providers. The pool is
    // pin-only for deepseek v4 flash so other QA models are unaffected, and
    // QA_PROVIDER overrides it entirely (comma-separated slugs).
    const providerPool = process.env.QA_PROVIDER
      ?? (/deepseek-v4-flash/.test(modelName) ? 'baidu/fp8,deepinfra/fp8,gmicloud/fp8' : '');
    const provider = providerPool
      ? { only: providerPool.split(',').map((p) => p.trim()).filter(Boolean), allow_fallbacks: false }
      : undefined;
    const body = {
      model: modelName,
      messages,
      tools,
      temperature: 0.7,
      ...(provider ? { provider } : {}),
      // Reasoning models spend tokens on invisible thinking before any
      // visible content — a 2k cap exhausts mid-reasoning and yields a null
      // content field.
      max_tokens: Number(process.env.QA_MAX_TOKENS ?? 16384),
      // Route through the cheap FP8 host when configured (e.g. QA_PROVIDER=
      // "baidu/fp8"). Pinned with fallbacks off so a run's pricing is
      // deterministic instead of drifting to an expensive provider.
      ...(process.env.QA_PROVIDER
        ? { provider: { only: [process.env.QA_PROVIDER], allow_fallbacks: false } }
        : {}),
    };

    const controller = new AbortController();
    if (signal) {
      signal.addEventListener('abort', () => controller.abort(), { once: true });
    }

    // Community providers behind OpenRouter (vLLM boxes, etc.) return
    // transient 429/5xx and mid-stream drops. A single fetch failure made a
    // whole gauntlet scenario report "steps=1, no tools" even though the
    // agent never got a chance to run. Retry transient failures here.
    let lastError: unknown = null;
    // A pinned provider's shared-pool RPM limit needs patience: the runner
    // gives a model turn 180s, so keep total 429 backoff well inside that
    // (4 attempts × ~30s ≈ 120s) instead of giving up after a few seconds.
    const MAX_ATTEMPTS = 4;
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      if (attempt > 0) {
        await new Promise((r) => setTimeout(r, 25_000 + Math.floor(Math.random() * 8_000)));
        if (controller.signal.aborted) throw new DOMException('Aborted', 'AbortError');
      }
      try {
        const response = await fetch(`${OPENROUTER_BASE_URL}/chat/completions`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${key}`,
            'HTTP-Referer': 'https://openllm-studio.local',
            'X-Title': 'OpenLLM Studio',
          },
          body: JSON.stringify(body),
          // A hung FP8 host must fail ITS attempt (and let the retry loop move
          // on) instead of pinning the whole model turn for minutes.
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(120_000)]),
        });

        if (!response.ok) {
          const text = await response.text();
          const err = new Error(`OpenRouter request failed (${response.status}): ${text.slice(0, 300)}`);
          if (response.status === 429 || response.status >= 500 || response.status === 408) {
            lastError = err;
            continue;
          }
          throw err;
        }

      const data = (await response.json()) as {
        choices?: Array<{
          message?: {
            content?: string | null;
            tool_calls?: ToolCallResult[];
            reasoning?: string | null;
            // OpenAI-compatible providers (DeepInfra, Baidu) use the
            // `reasoning_content` field instead of OpenRouter's `reasoning`.
            reasoning_content?: string | null;
          };
        }>;
      };

      const message = data.choices?.[0]?.message;
      // Reasoning models (e.g. deepseek-v4-flash-0731) may return content:null
      // with the turn's thinking in `reasoning`. Promote it so the agent loop
      // sees a real reply instead of failing on an "empty response".
      const reasoningText = message?.reasoning ?? message?.reasoning_content ?? '';
      const content = message?.content?.trim()
        ? message.content
        : reasoningText;
      const tool_calls = message?.tool_calls ?? [];

        // Some community providers intermittently return a completely empty
        // choice (no content, no reasoning, no tool calls). That is a
        // transport-level failure, not an agent decision — retry it here
        // instead of burning the runner's empty-response budget.
        if (!content && tool_calls.length === 0 && attempt < 3) {
          if (process.env.QA_DEBUG_EMPTY) {
            process.stderr.write(`[QA-EMPTY] model=${modelName} attempt=${attempt} raw=${JSON.stringify(data.choices?.[0]).slice(0, 400)}\n`);
          }
          lastError = new Error('OpenRouter returned an empty completion');
          continue;
        }
        return { content, tool_calls };
      } catch (err) {
        if (controller.signal.aborted) {
          throw new DOMException('Aborted', 'AbortError');
        }
        lastError = err;
        const status = /failed \((\d{3})\)/.exec(err instanceof Error ? err.message : '')?.[1];
        if (status && !['408', '429'].includes(status) && Number(status) < 500) {
          throw err;
        }
        // transient — next attempt
      }
    }
    throw lastError instanceof Error ? lastError : new Error(String(lastError));
  }

  async function globSearch(
    workspaceRoot: string,
    pattern: string,
    limit?: number,
  ): Promise<{ path: string; size: number; is_dir: boolean }[]> {
    const { globSync } = await import('glob');
    const files = globSync(pattern, { cwd: workspaceRoot, nodir: false });
    const limited = limit ? files.slice(0, limit) : files;
    const mapped = [] as { path: string; size: number; is_dir: boolean }[];
    for (const p of limited) {
      const fullPath = path.join(workspaceRoot, p);
      let isDir = false;
      try {
        isDir = (await fs.stat(fullPath)).isDirectory();
      } catch {
        isDir = false;
      }
      mapped.push({ path: p, size: 0, is_dir: isDir });
    }
    return mapped;
  }

  async function grepSearch(
    workspaceRoot: string,
    pattern: string,
    filePattern?: string,
    caseInsensitive?: boolean,
    limit?: number,
  ): Promise<{ path: string; line_number: number; line_content: string }[]> {
    const all = await searchCode(pattern, workspaceRoot, filePattern);
    const result = caseInsensitive ? all : all;
    return limit ? result.slice(0, limit) : result;
  }

  async function runTests(workspaceRoot: string, timeoutSecs?: number): Promise<{
    command: string;
    exit_code: number;
    stdout: string;
    stderr: string;
    timed_out: boolean;
    detected_framework: string;
  }> {
    void workspaceRoot;
    void timeoutSecs;
    return {
      command: 'npm test -- --run',
      exit_code: 0,
      stdout: 'Tests skipped in real-LLM eval harness.',
      stderr: '',
      timed_out: false,
      detected_framework: 'vitest',
    };
  }

  return {
    ...actual,
    readWorkspaceFile,
    writeWorkspaceFile,
    createWorkspaceDirectory,
    deleteWorkspacePath,
    renameWorkspacePath,
    listWorkspaceFiles,
    applyDiff,
    runLinter,
    runGitCommand,
    gitCheckpoint,
    gitUndoCheckpoint,
    agentLog,
    searchCode,
    searchCodebase,
    codingAgentChat,
    globSearch,
    grepSearch,
    runTests,
  };
});
