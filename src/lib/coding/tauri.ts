import { invoke, isTauri } from '../tauriInvoke';
import { openUrl } from '@tauri-apps/plugin-opener';
import type { FileNode, SearchResult, ToolCallResult } from './types';
import type { SavedAgentSession } from '../types';

async function invalidateHybridIndexAfterMutation(workspaceRoot: string): Promise<void> {
  try {
    const { invalidateHybridIndex } = await import('./hybridIndex');
    invalidateHybridIndex(workspaceRoot);
  } catch {
    // Retrieval cache invalidation must not turn a successful write into a failed operation.
  }
}

export async function openFolderDialog(): Promise<string | null> {
  const selected = await invoke<string | null>('open_folder_dialog');
  if (!selected) {
    return null;
  }

  return normalizeNativePath(selected);
}

export async function openFileDialog(): Promise<string | null> {
  const selected = await invoke<string | null>('open_file_dialog');
  if (!selected) {
    return null;
  }
  return normalizeNativePath(selected);
}

function normalizeNativePath(path: string): string {
  // Preserve UNC semantics when removing the Windows extended-length prefix:
  // `\\?\UNC\server\share` maps to `\\server\share`, not `UNC\server\share`.
  if (/^\\\\\?\\UNC\\/i.test(path)) {
    return `\\\\${path.slice('\\\\?\\UNC\\'.length)}`;
  }
  return path.startsWith('\\\\?\\') ? path.slice(4) : path;
}

export interface SandboxStatus {
  active: boolean;
  policy_active: boolean;
  degraded: boolean;
  profile: string;
  child_enforcement: {
    available: boolean;
    backend: string;
    reason: string | null;
  };
}

export interface SandboxApplyResult extends SandboxStatus {
  applied: boolean;
  already_active?: boolean;
}

export async function applySandbox(
  workspaceRoot: string,
  networkEnabled = false,
): Promise<SandboxApplyResult> {
  return invoke<SandboxApplyResult>('sandbox_apply', {
    workspaceRoot,
    profile: 'workspace',
    allowedRead: [],
    allowedWrite: [],
    networkEnabled,
  });
}

export async function getSandboxStatus(): Promise<SandboxStatus> {
  return invoke<SandboxStatus>('sandbox_status');
}

export interface DatabaseBackupInfo {
  name: string;
  path: string;
  sizeBytes: number;
  createdAt: string;
}

/** Create a consistent snapshot of the app database (Settings → Backup). */
export async function backupDatabase(): Promise<DatabaseBackupInfo> {
  return invoke<DatabaseBackupInfo>('backup_database');
}

/** List database backups, newest first. */
export async function listDatabaseBackups(): Promise<DatabaseBackupInfo[]> {
  return invoke<DatabaseBackupInfo[]>('list_database_backups');
}

/** Restore the database from a backup file (takes effect after restart). */
export async function restoreDatabase(backupPath: string): Promise<string> {
  return invoke<string>('restore_database', { backupPath });
}

/** Delete a backup file (backend refuses paths outside the backups dir). */
export async function deleteDatabaseBackup(backupPath: string): Promise<void> {
  return invoke<void>('delete_database_backup', { backupPath });
}

export async function readWorkspaceFile(
  path: string,
  workspaceRoot: string
): Promise<string> {
  return await invoke<string>('read_workspace_file', { path, workspaceRoot });
}

export async function writeWorkspaceFile(
  path: string,
  content: string,
  workspaceRoot: string
): Promise<void> {
  await invoke<void>('write_workspace_file', { path, content, workspaceRoot });
  await invalidateHybridIndexAfterMutation(workspaceRoot);
}

export async function listWorkspaceFiles(
  dir: string,
  workspaceRoot: string,
  includeHidden = false,
): Promise<FileNode[]> {
  return await invoke<FileNode[]>('list_workspace_files', { dir, workspaceRoot, includeHidden });
}

export interface GlobalSkill {
  id: string;
  name: string;
  description: string;
  category: string;
}

/** List the user's globally-installed OpenLLM skills (outside the workspace). */
export async function listGlobalSkills(): Promise<GlobalSkill[]> {
  return await invoke<GlobalSkill[]>('list_global_skills');
}

/** Create a skill under the global OpenLLM skills directory. Returns skill id. */
export async function createGlobalSkill(
  skillId: string,
  name: string,
  description: string,
  content?: string,
): Promise<string> {
  return await invoke<string>('create_global_skill', {
    skillId,
    name,
    description,
    content: content ?? null,
  });
}

/** Read SKILL.md for a global skill id. */
export async function readGlobalSkill(skillId: string): Promise<string> {
  return await invoke<string>('read_global_skill', { skillId });
}

/** Absolute path of the global skills root (for UI hints). */
export async function globalSkillsDir(): Promise<string> {
  return await invoke<string>('global_skills_dir');
}

/** Copy a global skill into the current project's .openllm/skills/<name>. */
export async function addGlobalSkillToProject(
  skillId: string,
  workspaceRoot: string
): Promise<string> {
  return await invoke<string>('add_global_skill_to_project', {
    skillId,
    workspaceRoot,
  });
}

/** S1 #12: one-shot non-destructive migration of legacy ~/.kimchi/skills. */
export async function migrateLegacySkills(): Promise<number> {
  return await invoke<number>('migrate_legacy_skills');
}

/** S1 #11: import a skill folder (Claude/Hermes/generic) into global skills. */
export async function importSkillFromPath(sourcePath: string): Promise<string> {
  return await invoke<string>('import_skill_from_path', { sourcePath });
}

/** Result of a `llama-bench` run (plan §9). */
export interface BenchResult {
  model: string;
  pp: number;
  tg: number;
  prompt_tok_s: number | null;
  model_tok_s: number | null;
  raw: string;
}

/** Built-in inference bench: run llama-bench for the given model. */
export async function runtimeBench(
  model: string,
  pp: number,
  tg: number
): Promise<BenchResult> {
  return await invoke<BenchResult>('runtime_bench', { model, pp, tg });
}

export async function runtimeVersion(): Promise<string> {
  return await invoke<string>('runtime_version');
}

export async function applyDiff(
  search: string,
  replace: string,
  path: string,
  workspaceRoot: string
): Promise<string> {
  const result = await invoke<string>('apply_diff', { search, replace, path, workspaceRoot });
  await invalidateHybridIndexAfterMutation(workspaceRoot);
  return result;
}

/** Metrics from llama-server / cloud providers (optional — not all paths fill this). */
export interface InferenceMetrics {
  prompt_tokens?: number;
  eval_tokens?: number;
  total_duration_ms?: number;
  tokens_per_second?: number;
  prompt_tokens_per_second?: number;
  eval_duration_ms?: number;
}

export interface ChatCompletionResult {
  content: string;
  tool_calls: ToolCallResult[];
  finish_reason?: string;
  /** Present when the backend reports real usage (local metrics / cloud usage). */
  metrics?: InferenceMetrics | null;
}

function createGenerationRequestId(): string {
  const random = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  return `coding-${random}`;
}

export async function codingAgentChat(
  modelName: string,
  messages: { role: string; content: string; tool_call_id?: string; tool_calls?: ToolCallResult[] }[],
  tools?: unknown[],
  apiKey?: string | null,
  provider?: string | null,
  forceGrammar?: boolean,
  signal?: AbortSignal,
  streamId?: string,
  /** Wall-clock cap for this model turn. 0 / omitted = no extra timeout. */
  timeoutMs?: number,
  /** Exact native cancellation key for this model turn. */
  requestId?: string,
): Promise<ChatCompletionResult> {
  const effectiveRequestId = requestId ?? createGenerationRequestId();

  // An already-aborted call must never reach IPC. Previously the invoke was
  // started before the abort check, leaving a live generation behind when Stop
  // was pressed just before the request was sent.
  if (signal?.aborted) {
    void stopAgentGeneration(effectiveRequestId);
    throw new DOMException('Aborted', 'AbortError');
  }

  const invokePromise = invoke<ChatCompletionResult>('coding_agent_chat', {
    modelName,
    messages,
    tools: tools ?? null,
    apiKey: apiKey ?? null,
    provider: provider ?? null,
    forceGrammar: forceGrammar ?? false,
    streamId: streamId ?? null,
    requestId: effectiveRequestId,
  });

  // Race abort + optional timeout. Once settled, ignore late invoke results so
  // Stop never leaves a "zombie" promise that re-enters the agent loop.
  return new Promise<ChatCompletionResult>((resolve, reject) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const settle = (fn: () => void) => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      fn();
    };

    const onAbort = () => {
      void stopAgentGeneration(effectiveRequestId);
      settle(() => reject(new DOMException('Aborted', 'AbortError')));
    };

    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener('abort', onAbort, { once: true });

    if (timeoutMs && timeoutMs > 0) {
      timer = setTimeout(() => {
        void stopAgentGeneration(effectiveRequestId);
        settle(() =>
          reject(
            new Error(
              `Model turn timed out after ${Math.round(timeoutMs / 1000)}s with no response. ` +
                `The provider may be overloaded or stuck — try again, switch models, or press Stop.`,
            ),
          ),
        );
      }, timeoutMs);
    }

    invokePromise.then(
      (value) => settle(() => resolve(value)),
      (err) => settle(() => reject(err)),
    );
  });
}

/**
 * P4: cancel the in-flight model generation server-side (llama-server /
 * cloud stream). The JS abort only stops the frontend promise; without this
 * the Rust invoke keeps generating and burns tokens. Best-effort — no-op in
 * non-Tauri (test/Node) contexts.
 */
export async function stopAgentGeneration(requestId?: string): Promise<void> {
  if (!isTauri()) return;
  try {
    await invoke('stop_chat_generation', { requestId: requestId ?? null });
  } catch {
    // Best-effort — the stream may already have finished.
  }
}

export async function searchCode(
  query: string,
  workspaceRoot: string,
  filePattern?: string
): Promise<SearchResult[]> {
  return await invoke<SearchResult[]>('search_code', {
    query,
    workspaceRoot,
    filePattern: filePattern || null,
  });
}

export interface LintIssue {
  path: string;
  line: number | null;
  message: string;
  severity: string;
}

export async function runLinter(path: string, workspaceRoot: string): Promise<LintIssue[]> {
  return await invoke<LintIssue[]>('run_linter', { path, workspaceRoot });
}

export interface AgentSession {
  id: string;
  title: string;
  model_name: string;
  workspace_root: string;
  created_at: string;
  updated_at: string;
}

export interface Project {
  workspace_root: string;
  name: string;
  last_opened_at: string;
}

export interface AgentMessageRow {
  id: string;
  session_id: string;
  role: string;
  content: string;
  tool_calls_json: string | null;
  created_at: string;
  attachment_name: string | null;
}

export async function createAgentSession(title: string, modelName: string, workspaceRoot: string): Promise<AgentSession> {
  return await invoke<AgentSession>('create_agent_session', { title, modelName, workspaceRoot });
}

export async function upsertProject(workspaceRoot: string, name: string): Promise<Project> {
  return await invoke<Project>('upsert_project', { workspaceRoot, name });
}

export async function listProjects(): Promise<Project[]> {
  return await invoke<Project[]>('list_projects');
}

export async function deleteProject(workspaceRoot: string): Promise<void> {
  return await invoke<void>('delete_project', { workspaceRoot });
}

export async function listAgentSessions(workspaceRoot: string): Promise<AgentSession[]> {
  return await invoke<AgentSession[]>('list_agent_sessions', { workspaceRoot });
}

export async function getAgentMessages(
  sessionId: string,
  opts?: { limit?: number; beforeId?: string },
): Promise<AgentMessageRow[]> {
  return await invoke<AgentMessageRow[]>('get_agent_messages', {
    sessionId,
    limit: opts?.limit ?? null,
    beforeId: opts?.beforeId ?? null,
  });
}

export interface SaveAgentMessageOptions {
  /** Client-supplied message id — enables idempotent upserts (no hydrate duplicates). */
  id?: string;
  /** Client-supplied created_at (RFC3339) to preserve ordering. */
  createdAt?: string;
}

export async function saveAgentMessage(
  sessionId: string,
  role: string,
  content: string,
  toolCallsJson?: string,
  options?: SaveAgentMessageOptions & { attachmentName?: string | null },
): Promise<AgentMessageRow> {
  return await invoke<AgentMessageRow>('save_agent_message', {
    sessionId,
    role,
    content,
    toolCallsJson: toolCallsJson ?? null,
    attachmentName: options?.attachmentName ?? null,
    id: options?.id ?? null,
    createdAt: options?.createdAt ?? null,
  });
}

export async function clearAgentMessages(sessionId: string): Promise<void> {
  return await invoke<void>('clear_agent_messages', { sessionId });
}

export async function renameAgentSession(sessionId: string, title: string): Promise<void> {
  return await invoke<void>('rename_agent_session', { sessionId, title });
}

export async function deleteAgentSession(sessionId: string): Promise<void> {
  return await invoke<void>('delete_agent_session', { sessionId });
}

export async function createWorkspaceDirectory(path: string, workspaceRoot: string): Promise<void> {
  await invoke<void>('create_workspace_directory', { path, workspaceRoot });
  await invalidateHybridIndexAfterMutation(workspaceRoot);
}

export async function ensureWorkspaceDir(path: string, workspaceRoot: string): Promise<void> {
  try {
    await createWorkspaceDirectory(path, workspaceRoot);
  } catch (e) {
    // Ignore error if directory already exists
  }
}

export async function deleteWorkspacePath(path: string, workspaceRoot: string): Promise<void> {
  await invoke<void>('delete_workspace_path', { path, workspaceRoot });
  await invalidateHybridIndexAfterMutation(workspaceRoot);
}

export async function renameWorkspacePath(oldPath: string, newPath: string, workspaceRoot: string): Promise<void> {
  await invoke<void>('rename_workspace_path', { oldPath, newPath, workspaceRoot });
  await invalidateHybridIndexAfterMutation(workspaceRoot);
}

export async function duplicateWorkspacePath(path: string, workspaceRoot: string): Promise<string> {
  const result = await invoke<string>('duplicate_workspace_path', { path, workspaceRoot });
  await invalidateHybridIndexAfterMutation(workspaceRoot);
  return result;
}

export async function gitCheckpoint(workspaceRoot: string, message: string): Promise<void> {
  return await invoke<void>('git_checkpoint', { workspaceRoot, message });
}

export async function gitCommitWorkspace(workspaceRoot: string, message: string): Promise<string> {
  return await invoke<string>('git_commit_workspace', { workspaceRoot, message });
}

/** Keep the oldest `keepCount` messages of an agent session and delete the rest. */
export async function truncateAgentSessionMessages(sessionId: string, keepCount: number): Promise<void> {
  return await invoke<void>('truncate_agent_messages', { sessionId, keepCount });
}

export async function runGitCommand(workspaceRoot: string, args: string[]): Promise<string> {
  return invoke<string>('run_git_command', { workspaceRoot, args });
}

/**
 * Open an external http(s) URL in the system browser.
 *
 * In the Tauri WebView, `window.open(url, '_blank')` is NOT reliably routed to
 * the OS browser (WebView2 blocks / silently no-ops it). Use the opener plugin
 * explicitly; fall back to `window.open` in browser dev mode.
 */
export function openExternalUrl(url: string): void {
  if (isTauri()) {
    void openUrl(url).catch(() => {
      window.open(url, '_blank', 'noopener,noreferrer');
    });
  } else {
    window.open(url, '_blank', 'noopener,noreferrer');
  }
}

export async function createBranch(workspaceRoot: string, branchName: string): Promise<void> {
  await runGitCommand(workspaceRoot, ['checkout', '-b', branchName]);
}

/** Areas of the agent pipeline that get tagged flow logging. */
export type FlowArea =
  | 'send'      // composer → panel send path
  | 'composer'  // composer-side send/mention handling
  | 'prep'      // context assembly before the model loop
  | 'run'       // AgentRunner lifecycle
  | 'model'     // model call / response
  | 'tool'      // tool execution
  | 'rewind'    // checkpoint / rewind
  | 'git'       // branch / remote ops
  | 'session'   // session lifecycle
  | 'skill';    // skill discovery / invocation / marketplace

function safeStringify(value: unknown): string {
  try {
    const s = JSON.stringify(value);
    return s === undefined ? String(value) : s;
  } catch {
    return String(value);
  }
}

/**
 * Tagged, always-on flow log for debugging the agent pipeline. Every step of
 * the send → prep → model → tool → response chain logs here so a failing run
 * can be traced from a single grep of `[flow:`. Writes to the console AND the
 * agent-log ring (exportable from Settings → About).
 */
export function logFlow(area: FlowArea, message: string, data?: unknown): void {
  const suffix = data === undefined ? '' : ` ${safeStringify(data)}`;
  const line = `[flow:${area}] ${message}${suffix}`;
  // eslint-disable-next-line no-console
  console.log(line);
  void agentLog(line).catch(() => {});
}

export async function agentLog(message: string): Promise<void> {
  // Capture the last 500 agent log lines in localStorage so the diagnostic
  // report export in Settings → About can include recent agent activity.
  // 500 lines ≈ one full stuck-Thinking investigation without rotation loss.
  try {
    if (typeof localStorage !== 'undefined') {
      const existing = localStorage.getItem('openllm:agentLogs');
      const logs: string[] = existing ? JSON.parse(existing) : [];
      logs.push(`${new Date().toISOString()} ${message}`);
      while (logs.length > 500) logs.shift();
      localStorage.setItem('openllm:agentLogs', JSON.stringify(logs));
    }
  } catch { /* localStorage may be unavailable */ }
  return await invoke<void>('agent_log', { message });
}

export async function startWorkspaceWatch(workspaceRoot: string): Promise<void> {
  return await invoke<void>('start_workspace_watch', { workspaceRoot });
}

export async function stopWorkspaceWatch(workspaceRoot: string): Promise<void> {
  return await invoke<void>('stop_workspace_watch', { workspaceRoot });
}

export interface GlobMatch {
  path: string;
  size: number;
  is_dir: boolean;
}

export async function globSearch(
  workspaceRoot: string,
  pattern: string,
  limit?: number,
): Promise<GlobMatch[]> {
  return await invoke<GlobMatch[]>('glob_search', { workspaceRoot, pattern, limit: limit ?? null });
}

export interface GrepMatch {
  path: string;
  line_number: number;
  line_content: string;
}

export async function grepSearch(
  workspaceRoot: string,
  pattern: string,
  filePattern?: string,
  caseInsensitive?: boolean,
  limit?: number,
): Promise<GrepMatch[]> {
  return await invoke<GrepMatch[]>('grep_search', {
    workspaceRoot,
    pattern,
    filePattern: filePattern ?? null,
    caseInsensitive: caseInsensitive ?? null,
    limit: limit ?? null,
  });
}

export interface TestRunResult {
  command: string;
  exit_code: number;
  stdout: string;
  stderr: string;
  timed_out: boolean;
  detected_framework: string;
}

export async function runTests(workspaceRoot: string, timeoutSecs?: number): Promise<TestRunResult> {
  return await invoke<TestRunResult>('run_tests', { workspaceRoot, timeoutSecs: timeoutSecs ?? null });
}

export interface WebSearchResult {
  title: string;
  url: string;
  snippet: string;
}

export async function webFetch(url: string, maxChars?: number): Promise<string> {
  return await invoke<string>('web_fetch', { url, maxChars: maxChars ?? null });
}

export async function webSearch(query: string, count?: number, provider?: string): Promise<WebSearchResult[]> {
  return await invoke<WebSearchResult[]>('web_search', { query, count: count ?? null, provider: provider ?? null });
}

// ─── LSP Commands ───

export interface LspDefinitionResult {
  uri: string;
  range: { start_line: number; start_char: number; end_line: number; end_char: number };
}

export interface LspReferenceItem {
  uri: string;
  range: { start_line: number; start_char: number; end_line: number; end_char: number };
}

export interface LspHoverResult {
  contents: string;
}

export interface LspSymbolItem {
  name: string;
  kind: number;
  detail: string | null;
  container_name: string | null;
  uri: string;
  range: { start_line: number; start_char: number; end_line: number; end_char: number };
}

export interface LspLanguageInfo {
  language: string;
  server_command: string;
  server_args: string[];
}

export async function lspStartServer(workspaceRoot: string, filePath: string): Promise<string> {
  return await invoke<string>('lsp_start_server', { workspaceRoot, filePath });
}

export async function lspStopServer(workspaceRoot: string, language: string): Promise<void> {
  return await invoke<void>('lsp_stop_server', { workspaceRoot, language });
}

export async function lspGoToDefinition(workspaceRoot: string, filePath: string, line: number, character: number): Promise<LspDefinitionResult[]> {
  return await invoke<LspDefinitionResult[]>('lsp_go_to_definition', { workspaceRoot, filePath, line, character });
}

export async function lspFindReferences(workspaceRoot: string, filePath: string, line: number, character: number): Promise<LspReferenceItem[]> {
  return await invoke<LspReferenceItem[]>('lsp_find_references', { workspaceRoot, filePath, line, character });
}

export async function lspHover(workspaceRoot: string, filePath: string, line: number, character: number): Promise<LspHoverResult> {
  return await invoke<LspHoverResult>('lsp_hover', { workspaceRoot, filePath, line, character });
}

export async function lspDocumentSymbols(workspaceRoot: string, filePath: string): Promise<LspSymbolItem[]> {
  return await invoke<LspSymbolItem[]>('lsp_document_symbols', { workspaceRoot, filePath });
}

export async function lspWorkspaceSymbols(workspaceRoot: string, query: string, filePath: string): Promise<LspSymbolItem[]> {
  return await invoke<LspSymbolItem[]>('lsp_workspace_symbols', { workspaceRoot, query, filePath });
}

export async function lspDetectLanguage(filePath: string): Promise<LspLanguageInfo> {
  return await invoke<LspLanguageInfo>('lsp_detect_language', { filePath });
}

// ─── MCP Commands ───

export interface McpServerStatus {
  name: string;
  transport: string;
  running: boolean;
  tool_count: number;
  error: string | null;
  last_log: string | null;
}

export interface McpDiscoveredTool {
  server_name: string;
  tool_name: string;
  namespaced_name: string;
  description: string;
  input_schema: Record<string, unknown>;
}

export interface McpConfigServer {
  name: string;
  transport: string;
  command: string;
  args: string[];
  url: string;
  env: Record<string, string>;
  marketplace_id?: string | null;
}

export interface McpStartFailure {
  name: string;
  error: string;
}

export interface McpStartResult {
  started: string[];
  failed: McpStartFailure[];
}

export interface McpRegistryEntry {
  id: string;
  name: string;
  description: string;
  transport: string;
  command?: string;
  args?: string[];
  url?: string;
  env_schema?: { key: string; label: string; required: boolean; secret: boolean; placeholder?: string; help_url?: string }[];
}

export async function mcpListServers(workspaceRoot: string): Promise<McpServerStatus[]> {
  return await invoke<McpServerStatus[]>('mcp_list_servers', { workspaceRoot });
}

export async function mcpStartAll(workspaceRoot: string): Promise<McpStartResult> {
  return await invoke<McpStartResult>('mcp_start_all', { workspaceRoot });
}

export async function mcpStartServer(name: string, workspaceRoot: string): Promise<void> {
  return await invoke<void>('mcp_start_server', { name, workspaceRoot });
}

export async function mcpStopServer(name: string, workspaceRoot: string): Promise<void> {
  return await invoke<void>('mcp_stop_server', { name, workspaceRoot });
}

export async function mcpTestConnection(name: string, workspaceRoot: string): Promise<void> {
  return await invoke<void>('mcp_test_connection', { name, workspaceRoot });
}

export async function mcpListTools(workspaceRoot: string): Promise<McpDiscoveredTool[]> {
  return await invoke<McpDiscoveredTool[]>('mcp_list_tools', { workspaceRoot });
}

export async function mcpCallTool(
  serverName: string,
  toolName: string,
  arguments_: Record<string, unknown>,
  workspaceRoot: string,
  approvalToken?: string,
): Promise<string> {
  return await invoke<string>('mcp_call_tool', {
    serverName,
    toolName,
    arguments: arguments_,
    workspaceRoot,
    approvalToken,
  });
}

/** Issue a native, single-use MCP capability without changing durable policy. */
export async function mcpAuthorizeToolOnce(
  serverName: string,
  toolName: string,
  workspaceRoot: string,
): Promise<string> {
  return await invoke<string>('mcp_authorize_tool_once', { serverName, toolName, workspaceRoot });
}

export async function mcpGetConfig(workspaceRoot?: string): Promise<{ servers: McpConfigServer[] }> {
  return await invoke('mcp_get_config', { workspaceRoot });
}

export async function mcpGetProjectOverrides(workspaceRoot?: string): Promise<string[]> {
  return await invoke<string[]>('mcp_get_project_overrides', { workspaceRoot });
}

export async function mcpImportFromClaudeCursor(sourcePath: string, workspaceRoot: string): Promise<string[]> {
  return await invoke<string[]>('mcp_import_from_claude_cursor', { sourcePath, workspaceRoot });
}

export async function mcpEncryptSecret(plain: string): Promise<string> {
  return await invoke<string>('mcp_encrypt_secret', { plain });
}

export async function mcpDecryptSecret(token: string): Promise<string> {
  return await invoke<string>('mcp_decrypt_secret', { token });
}

export async function setTelemetryOptIn(optIn: boolean): Promise<void> {
  return await invoke<void>('set_telemetry_opt_in', { optIn });
}

export async function getTelemetryOptIn(): Promise<boolean> {
  return await invoke<boolean>('get_telemetry_opt_in');
}

export interface TelemetrySummary {
  opt_in: boolean;
  server_starts: Record<string, [number, number]>;
}

export async function getTelemetrySummary(): Promise<TelemetrySummary> {
  return await invoke<TelemetrySummary>('get_telemetry_summary');
}

export async function mcpSaveConfig(config: unknown, workspaceRoot?: string): Promise<void> {
  return await invoke<void>('mcp_save_config', { config, workspaceRoot });
}

export async function loadPermissions(workspaceRoot: string): Promise<Record<string, string>> {
  return await invoke<Record<string, string>>('load_permissions', { workspaceRoot });
}

export async function savePermission(workspaceRoot: string, toolName: string, permission: string): Promise<void> {
  return await invoke<void>('save_permission', { workspaceRoot, toolName, permission });
}

export async function saveAgentSession(sessionId: string, title: string, checkpointRef?: string | null): Promise<SavedAgentSession> {
  return await invoke<SavedAgentSession>('save_agent_session', { sessionId, title, checkpointRef: checkpointRef ?? null });
}

export async function listSavedSessions(workspaceRoot: string): Promise<SavedAgentSession[]> {
  return await invoke<SavedAgentSession[]>('list_saved_sessions', { workspaceRoot });
}

export async function deleteSavedSession(id: string): Promise<void> {
  return await invoke<void>('delete_saved_session', { id });
}

export async function restoreAgentSession(savedSessionId: string): Promise<AgentSession> {
  return await invoke<AgentSession>('restore_agent_session', { savedSessionId });
}

export async function toolSemanticSearch(query: string, options?: { limit?: number; workspacePath?: string; modelPath?: string }): Promise<unknown> {
  return await invoke<unknown>('tool_semantic_search', {
    query,
    limit: options?.limit ?? null,
    workspacePath: options?.workspacePath ?? null,
    modelPath: options?.modelPath ?? null,
  });
}
