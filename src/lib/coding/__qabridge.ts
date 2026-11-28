/**
 * QA bridge — Node-side replacement for the Tauri backend, used only by
 * evals/qa-9router.test.ts. Bridges file/git commands to the real local
 * filesystem and routes the model call to a real OpenAI-compatible endpoint.
 * This is test infrastructure, NOT part of the app bundle.
 */
import { vi } from 'vitest';
import type { ChatCompletionResult } from './tauri';

interface FileNode {
  name: string;
  path: string;
  type: 'file' | 'directory';
  children?: FileNode[];
}
interface ToolCallResult {
  id: string;
  type: string;
  function: { name: string; arguments: string };
}

vi.mock('@tauri-apps/api/core', () => {
  const fsSync2 = (globalThis as Record<string, unknown>).__qaFsSync as typeof import('node:fs') | undefined;
  const path2 = (globalThis as Record<string, unknown>).__qaPath as typeof import('node:path') | undefined;
  const cp2 = (globalThis as Record<string, unknown>).__qaCp as typeof import('node:child_process') | undefined;
  const wsRoot = () => String((globalThis as Record<string, unknown>).__qaWsRoot ?? process.cwd());
  interface QaProcess {
    child: import('node:child_process').ChildProcess;
    pending: { out: string; err: string };
    status: 'running' | 'done';
    exitCode: number | null;
  }
  const qaProcesses = new Map<string, QaProcess>();
  return {
    // Must report true: tauriInvoke routes to the real @tauri-apps/core
    // invoke only when isTauri() — with false, terminal_run_command never
    // reached this bridge and every run_command failed inside the harness.
    isTauri: () => true,
    invoke: async (cmd: string, args?: Record<string, unknown>) => {
      // Terminal commands run for real via child_process — this is how the
      // executor's run_command tool executes in the QA harness.
      if (cmd === 'terminal_run_command' && fsSync2 && path2 && cp2) {
        const command = String(args?.command ?? '');
        const cwd = String(args?.cwd ?? wsRoot());
        const maxMs = Number(args?.maxTimeSecs ?? 60) * 1000;
        try {
          const stdout = cp2.execSync(command, {
            cwd,
            encoding: 'utf-8',
            timeout: Math.min(maxMs, 120_000),
            stdio: ['ignore', 'pipe', 'pipe'],
          });
          return { run_id: `qa-${Date.now()}`, stdout: String(stdout), stderr: '', exit_code: 0, timed_out: false, elapsed_secs: 0, truncated: false };
        } catch (err) {
          const e = err as { stdout?: string; stderr?: string; status?: number; message?: string };
          return {
            run_id: `qa-${Date.now()}`,
            stdout: String(e.stdout ?? ''),
            stderr: String(e.stderr ?? e.message ?? ''),
            exit_code: e.status ?? 1,
            timed_out: false,
            elapsed_secs: 0,
            truncated: false,
          };
        }
      }
      // Owned-process API: the executor runs every approved command through
      // start → poll read → kill. Without this, every run_command "failed
      // with a bridge error" and terminal gauntlets graded nothing.
      if (cmd === 'terminal_start_process' && fsSync2 && path2 && cp2) {
        const procId = String(args?.id ?? `qa-proc-${Date.now()}`);
        const command = String(args?.command ?? '');
        const cwd = String(args?.cwd ?? wsRoot());
        const shell = process.platform === 'win32' ? 'cmd' : '/bin/sh';
        const shellArgs = process.platform === 'win32' ? ['/c', command] : ['-c', command];
        const child = cp2.spawn(shell, shellArgs, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
        qaProcesses.set(procId, {
          child,
          pending: { out: '', err: '' },
          status: 'running' as 'running' | 'done',
          exitCode: null as number | null,
        });
        child.stdout?.on('data', (d: Buffer) => {
          const p = qaProcesses.get(procId);
          if (p) p.pending.out += String(d);
        });
        child.stderr?.on('data', (d: Buffer) => {
          const p = qaProcesses.get(procId);
          if (p) p.pending.err += String(d);
        });
        child.on('close', (code: number | null) => {
          const p = qaProcesses.get(procId);
          if (p) {
            p.status = 'done';
            p.exitCode = code ?? 0;
          }
        });
        child.on('error', () => {
          const p = qaProcesses.get(procId);
          if (p) {
            p.status = 'done';
            p.exitCode = -1;
          }
        });
        return `qa-cap-${Date.now()}`;
      }
      if (cmd === 'terminal_read_process_output' && qaProcesses.size >= 0) {
        const procId = String(args?.id ?? '');
        const p = qaProcesses.get(procId);
        if (!p) return '[error: unknown process]';
        let out = '';
        if (p.pending.out) out += p.pending.out;
        if (p.pending.err) {
          if (out) out += '\n';
          out += `[stderr] ${p.pending.err}`;
        }
        p.pending.out = '';
        p.pending.err = '';
        if (p.status === 'done') {
          if (out) out += '\n';
          out += `[exit_code: ${p.exitCode ?? 0}]`;
        } else {
          if (out) out += '\n';
          out += '[running]';
        }
        return out;
      }
      if (cmd === 'terminal_kill_process') {
        const procId = String(args?.id ?? '');
        const p = qaProcesses.get(procId);
        if (p && p.status === 'running') {
          try { p.child.kill('SIGTERM'); } catch { /* already dead */ }
          p.status = 'done';
          p.exitCode = -1;
        }
        return null;
      }
      if (cmd === 'terminal_kill_owned_processes') {
        let killed = 0;
        for (const p of qaProcesses.values()) {
          if (p.status === 'running') {
            try { p.child.kill('SIGTERM'); } catch { /* already dead */ }
            p.status = 'done';
            p.exitCode = -1;
            killed++;
          }
        }
        return killed;
      }
      if (cmd === 'terminal_list_processes') {
        const ids: string[] = [];
        for (const [id, p] of qaProcesses) {
          if (p.status === 'running') ids.push(id);
        }
        return ids;
      }
      // Session/DB commands — real persistence is not needed for widget QA;
      // serve minimal in-memory shapes so the tab's session layer works.
      if (cmd === 'list_projects') return [];
      if (cmd === 'upsert_project') {
        return {
          workspace_root: String(args?.workspaceRoot ?? ''),
          name: String(args?.name ?? 'project'),
          created_at: new Date().toISOString(),
          last_opened_at: new Date().toISOString(),
        };
      }
      if (cmd === 'load_permissions') return {};
      if (cmd === 'save_permission') return null;
      if (cmd === 'mcp_get_config') return { servers: [] };
      if (cmd === 'mcp_list_servers') return [];
      if (cmd === 'sandbox_status') {
        return {
          active: false,
          policy_active: false,
          degraded: false,
          profile: 'none',
          child_enforcement: { available: false, backend: 'qa-bridge', reason: null },
        };
      }
      if (cmd === 'get_telemetry_opt_in') return false;
      if (cmd === 'runtime_version') return 'qa-bridge';
      // Session persistence — in-memory so the tab's session layer works.
      if (cmd === 'create_agent_session') {
        return {
          id: String(args?.sessionId ?? `qa-sess-${Date.now()}`),
          title: String(args?.title ?? 'New Chat'),
          model_name: String(args?.modelName ?? ''),
          workspace_root: String(args?.workspaceRoot ?? wsRoot()),
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        };
      }
      if (cmd === 'list_agent_sessions') return [];
      if (cmd === 'get_agent_messages') return [];
      if (cmd === 'save_agent_message') {
        try {
          const role = String(args?.role ?? '?');
          const content = String(args?.content ?? '');
          process.stderr.write(`[QA-SAVE] role=${role} len=${content.length} head=${content.slice(0, 90).replace(/\n/g, ' ')}`);
        } catch { /* logging only */ }
        return null;
      }
      if (cmd === 'rename_agent_session' || cmd === 'delete_agent_session' || cmd === 'truncate_agent_messages') return null;
      throw new Error(`QA bridge: invoke not available (${cmd})`);
    },
  };
});
vi.mock('@tauri-apps/api/event', () => ({
  listen: async () => async () => {},
}));

const fsSync = await import('node:fs');
const fsp = await import('node:fs/promises');
const path = await import('node:path');
const cp = await import('node:child_process');
(globalThis as Record<string, unknown>).__qaFsSync = fsSync;
(globalThis as Record<string, unknown>).__qaPath = path;
(globalThis as Record<string, unknown>).__qaCp = cp;

function resolveInWorkspace(target: string, workspaceRoot: string): string {
  if (/^[a-zA-Z]:[\\/]/.test(target) || target.startsWith('/') || target.startsWith('\\')) return target;
  return path.resolve(workspaceRoot, target);
}

vi.mock('./tauri', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./tauri')>();

  const readWorkspaceFile = (filePath: string, workspaceRoot: string): Promise<string> =>
    fsp.readFile(resolveInWorkspace(filePath, workspaceRoot), 'utf-8');

  const writeWorkspaceFile = async (filePath: string, content: string, workspaceRoot: string): Promise<void> => {
    const p = resolveInWorkspace(filePath, workspaceRoot);
    await fsp.mkdir(path.dirname(p), { recursive: true });
    await fsp.writeFile(p, content, 'utf-8');
  };

  const listWorkspaceFiles = async (dir: string, workspaceRoot: string): Promise<FileNode[]> => {
    const base = resolveInWorkspace(dir || '.', workspaceRoot);
    // Match real backend semantics: a missing path REJECTS (the executor relies
    // on rejection to distinguish "not a directory" from "is a directory").
    // Must be async — a synchronous throw would bypass callers' .catch().
    const st = await fsp.stat(base);
    if (!st.isDirectory()) return [];
    const entries = await fsp.readdir(base, { withFileTypes: true });
    return entries.map((e) => ({
      name: e.name,
      path: e.name,
      type: e.isDirectory() ? ('directory' as const) : ('file' as const),
      children: e.isDirectory() ? [] : undefined,
    })) as unknown as FileNode[];
  };

  const runGitCommand = (workspaceRoot: string, args: string[]): Promise<string> => {
    try {
      const out = cp.execSync(`git ${args.join(' ')}`, {
        cwd: workspaceRoot,
        encoding: 'utf-8',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      return Promise.resolve(String(out));
    } catch (err) {
      const e = err as { stdout?: string; stderr?: string };
      if (e.stdout) return Promise.resolve(String(e.stdout));
      return Promise.reject(new Error(e.stderr || `git failed: ${args.join(' ')}`));
    }
  };

  const globSearch = (
    workspaceRoot: string,
    pattern: string,
    limit?: number,
  ): { path: string; size: number; is_dir: boolean }[] => {
    const out: { path: string; size: number; is_dir: boolean }[] = [];
    const cap = limit ?? 200;
    const walk = (dir: string, depth: number): void => {
      if (depth > 6 || out.length >= cap) return;
      let names: string[] = [];
      try {
        names = fsSync.readdirSync(dir);
      } catch {
        return;
      }
      for (const n of names) {
        if (out.length >= cap) return;
        const full = path.join(dir, n);
        let st: import('node:fs').Stats;
        try {
          st = fsSync.statSync(full);
        } catch {
          continue;
        }
        if (st.isDirectory()) {
          walk(full, depth + 1);
        } else {
          const rel = path.relative(workspaceRoot, full).replace(/\\/g, '/');
          out.push({ path: rel, size: st.size, is_dir: false });
        }
      }
    };
    void pattern;
    walk(workspaceRoot, 0);
    return out.slice(0, cap);
  };

  const searchCode = (
    query: string,
    workspaceRoot: string,
    filePattern?: string,
  ): { path: string; line_number: number; line_content: string; match_start: number; match_end: number }[] => {
    const results: { path: string; line_number: number; line_content: string; match_start: number; match_end: number }[] = [];
    const q = query.toLowerCase();
    for (const f of globSearch(workspaceRoot, filePattern ?? '', 200)) {
      let content: string;
      try {
        content = fsSync.readFileSync(resolveInWorkspace(f.path, workspaceRoot), 'utf-8');
      } catch {
        continue;
      }
      const lines = content.split('\n');
      lines.forEach((line, i) => {
        const idx = line.toLowerCase().indexOf(q);
        if (idx >= 0 && results.length < 50) {
          results.push({
            path: f.path,
            line_number: i + 1,
            line_content: line,
            match_start: idx,
            match_end: idx + q.length,
          });
        }
      });
    }
    return results;
  };

  /** The ONLY network call in the QA harness — a real model completion. */
  const codingAgentChat = async (
    modelName: string,
    messages: { role: string; content: string; tool_call_id?: string; tool_calls?: ToolCallResult[] }[],
    tools?: unknown[],
    apiKey?: string | null,
    provider?: string | null,
    signal?: AbortSignal,
    timeoutMs?: number,
  ): Promise<ChatCompletionResult> => {
    void provider;
    void timeoutMs;
    const key = apiKey ?? process.env.QA_API_KEY;
    const baseUrl = process.env.QA_BASE_URL ?? '';
    if (!baseUrl) throw new Error('QA_BASE_URL is not set');

    const t0 = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 120_000);
    if (signal) signal.addEventListener('abort', () => controller.abort(), { once: true });

    // Some strict OpenAI-compatible servers reject empty tools arrays.
    const body: Record<string, unknown> = { model: modelName, messages, temperature: 0.4 };
    if (tools && tools.length > 0) body.tools = tools;

    try {
      const response = await fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${key}`,
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      if (!response.ok) {
        const text = await response.text();
        throw new Error(`Model request failed (${response.status}): ${text.slice(0, 400)}`);
      }
      // The proxy streams SSE (content-type: text/event-stream) even for
      // non-streaming requests. Accumulate delta.content / delta.tool_calls
      // across chunks instead of JSON-parsing the raw SSE envelope.
      const text = await response.text();
      const contentType = response.headers.get('content-type') ?? '';
      if (contentType.includes('text/event-stream') || text.trimStart().startsWith('data:')) {
        let content = '';
        const toolCalls: ToolCallResult[] = [];
        let finish = 'stop';
        for (const line of text.split('\n')) {
          const trimmed = line.trim();
          if (!trimmed.startsWith('data:')) continue;
          const payload = trimmed.slice(5).trim();
          if (!payload || payload === '[DONE]') continue;
          try {
            const chunk = JSON.parse(payload) as {
              choices?: Array<{
                delta?: {
                  content?: string | null;
                  reasoning_content?: string | null;
                  reasoning?: string | null;
                  tool_calls?: ToolCallResult[];
                };
                message?: { content?: string | null; tool_calls?: ToolCallResult[] };
                finish_reason?: string | null;
              }>;
            };
            for (const choice of chunk.choices ?? []) {
              if (choice.finish_reason) finish = choice.finish_reason;
              const d = choice.delta;
              if (typeof d?.content === 'string') content += d.content;
              if (typeof d?.reasoning_content === 'string') content += d.reasoning_content;
              if (typeof d?.reasoning === 'string') content += d.reasoning;
              // SSE tool_calls arrive as deltas: {index, id?, function?:
              // {name?, arguments?}} with arguments split across chunks. Push
              // raw — the normalizer below reassembles by index.
              if (Array.isArray(d?.tool_calls)) {
                for (const tc of d.tool_calls) toolCalls.push(tc as unknown as ToolCallResult);
              }
              const m = choice.message;
              if (typeof m?.content === 'string') content += m.content;
              if (Array.isArray(m?.tool_calls)) {
                for (const tc of m.tool_calls) toolCalls.push(tc as unknown as ToolCallResult);
              }
            }
          } catch {
            // Skip malformed SSE lines — remaining chunks still count.
          }
        }
        // Reassemble split tool-call deltas by index (mirrors the Rust
        // stream_openai_compatible accumulator). Without this, N partial
        // fragments surface as N broken calls with undefined names.
        const byIndex = new Map<number, { id: string; name: string; args: string }>();
        const complete: ToolCallResult[] = [];
        for (const raw of toolCalls) {
          const r = raw as unknown as {
            index?: number; id?: string;
            function?: { name?: string; arguments?: string };
          };
          if (typeof r?.function?.name === 'string' && typeof r?.function?.arguments === 'string') {
            complete.push(raw);
            continue;
          }
          const idx = typeof r?.index === 'number' ? r.index : -1;
          if (idx < 0) continue;
          const entry = byIndex.get(idx) ?? { id: '', name: '', args: '' };
          if (typeof r?.id === 'string' && r.id) entry.id = r.id;
          if (typeof r?.function?.name === 'string' && r.function.name) entry.name = r.function.name;
          if (typeof r?.function?.arguments === 'string') entry.args += r.function.arguments;
          byIndex.set(idx, entry);
        }
        for (const entry of byIndex.values()) {
          if (!entry.name) continue;
          complete.push({
            id: entry.id || `qa-tool-${Date.now()}-${complete.length}`,
            type: 'function',
            function: { name: entry.name, arguments: entry.args },
          });
        }
        process.stderr.write(`[QA-MODEL] finish=${finish} tools=${complete.map((t) => t.function?.name).join('|')} contentLen=${content.length} elapsedMs=${Date.now() - t0}\n`);
        return { content, tool_calls: complete, finish_reason: finish };
      }
      // Plain JSON body (some models / gateways return non-SSE).
      let jsonText = text;
      try {
        JSON.parse(jsonText);
      } catch {
        let depth = 0;
        let inStr = false;
        let esc = false;
        let end = -1;
        for (let i = 0; i < jsonText.length; i++) {
          const c = jsonText[i];
          if (esc) { esc = false; continue; }
          if (c === '\\') { if (inStr) esc = true; continue; }
          if (c === '"') inStr = !inStr;
          if (!inStr) {
            if (c === '{') depth++;
            if (c === '}') { depth--; if (depth === 0) { end = i + 1; break; } }
          }
        }
        if (end > 0) jsonText = jsonText.slice(0, end);
      }
      const data = JSON.parse(jsonText) as {
        choices?: Array<{
          message?: { content?: string | null; tool_calls?: ToolCallResult[] };
          finish_reason?: string;
        }>;
      };
      const message = data.choices?.[0]?.message;
      process.stderr.write(`[QA-MODEL] finish=${data.choices?.[0]?.finish_reason} tools=${(message?.tool_calls ?? []).map((t) => (t as { function?: { name?: string } }).function?.name).join('|')} contentLen=${(message?.content ?? '').length} elapsedMs=${Date.now() - t0}\n`);
      return {
        content: message?.content ?? '',
        tool_calls: message?.tool_calls ?? [],
        finish_reason: data.choices?.[0]?.finish_reason ?? 'stop',
      };
    } finally {
      clearTimeout(timer);
    }
  };

  return {
    ...actual,
    readWorkspaceFile,
    writeWorkspaceFile,
    createWorkspaceDirectory: async (d: string, w: string) => {
      await fsp.mkdir(resolveInWorkspace(d, w), { recursive: true });
    },
    deleteWorkspacePath: async (p: string, w: string) => {
      await fsp.rm(resolveInWorkspace(p, w), { recursive: true, force: true });
    },
    renameWorkspacePath: async (o: string, n: string, w: string) => {
      await fsp.rename(resolveInWorkspace(o, w), resolveInWorkspace(n, w));
    },
    listWorkspaceFiles: async (dir: string, workspaceRoot: string) => {
      // ToolExecutor calls listWorkspaceFiles(path, workspaceRoot) — bridge
      // order is (dir, workspaceRoot). Detect swapped calls defensively.
      const looksSwapped =
        typeof dir === 'string' && typeof workspaceRoot === 'string' &&
        (dir.includes('/') || dir.includes('\\') || dir.includes(':')) &&
        workspaceRoot !== '' && !workspaceRoot.includes('/') && !workspaceRoot.includes('\\') && !workspaceRoot.includes(':') &&
        workspaceRoot.length < 60;
      const d = looksSwapped ? workspaceRoot : dir;
      const w = looksSwapped ? dir : workspaceRoot;
      return listWorkspaceFiles(d, w);
    },
    runGitCommand,
    agentLog: async () => {},
    logFlow: (() => {}) as unknown as typeof actual.logFlow,
    searchCode,
    searchCodebase: async (q: string, w: string, l?: number) =>
      searchCode(q, w).slice(0, l),
    globSearch: async (w: string, p: string, l?: number) => globSearch(w, p, l),
    grepSearch: async (w: string, p: string, _fp?: string, _ci?: boolean, l?: number) =>
      searchCode(p, w).slice(0, l),
    codingAgentChat,
    runLinter: async () => [],
    runTests: async (): Promise<{
      command: string;
      exit_code: number;
      stdout: string;
      stderr: string;
      timed_out: boolean;
      detected_framework: string;
    }> => {
      throw new Error('run_tests not available in QA harness');
    },
  };
});
