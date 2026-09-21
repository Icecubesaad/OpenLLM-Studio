import * as codingTauri from './tauri';
import { terminalRunCommand, terminalStartProcess, terminalReadProcessOutput, terminalKillProcess, terminalListProcesses, terminalKillOwnedProcesses, listenToCommandOutput, listenToCommandStatus, listenToCommandExit } from './terminal';
import type { CommandOutput, CommandOutputEvent, CommandStatusEvent, CommandExitEvent } from './terminal';
import {
  applyShellCwd,
  applyShellEnv,
  detectShellPlatform,
  extractLeadingExports,
  formatCwdFooter,
  isEnvKeyAllowed,
  parseCwdMarker,
  tryParsePureCd,
  tryParsePureExport,
  wrapCommandWithSessionState,
  type ShellPlatform,
} from './shellSession';
import {
  extractMonitorEvents,
  formatMonitorEventReminder,
  formatMonitorExitReminder,
  formatMonitorStartMessage,
  formatMonitorTimeoutReminder,
  isMonitorTimedOut,
  makeMonitorId,
  validateMonitorInput,
  type MonitorRecord,
} from './monitors';
import type { PendingEdit } from './types';
import { calculateLineDiffStats, normalizeLineEndings } from './diffStats';
import { applyOutputLimit } from './agentConstants';
import {
  isTodoDone,
  normalizeTodoItems,
  stripTodoMarker,
} from './todoMarkers';
import { getOutputCapForModel } from './modelTiers';
import type { PermissionsMap, ToolPermissionValue, TrustLevel } from './permissions';
import { checkPermission as checkToolPermission, getPermissionsForTrustLevel } from './permissions';
import { runSubagent, runSubagentBackground, runBatchSubagents, getBackgroundSubagent, listBackgroundSubagents, waitForBackgroundSubagents, isSessionAtCapacity, type BackgroundSubagentHandle } from './subagents';
import { getAgent, listAgents } from './agents';
import type { AgentDefinition } from './agents';
import { SessionFileRegistry } from './sessionFileRegistry';
import type { Skill } from './skills';
import { parseGitStatus, formatGitStatus, formatGitDiff, sanitizeCommitMessage } from './gitTools';
import { getHybridIndex, invalidateHybridIndex } from './hybridIndex';
import { runTests } from './testRunner';
import { searchMcpTools } from './tools';
import { createCheckpoint, undoCheckpoint } from './checkpoint';
import { CodeGraph } from './codeGraph';
import { Sandbox, DEFAULT_SANDBOX_POLICY } from './sandbox';
import { redactSecrets } from './safety';
import { autoReviewEscalation } from './autoReview';
import { MemoryStore, getMemoryStore } from './memoryStore';
import { autoModeFastPath, type ClassifierContext } from './permissionClassifier';
import { HunkTracker, getHunkTracker } from './hunkTracker';
import { getAgentBrain } from './agentBrain';
import type { ToolApprovalHandler, ToolApprovalScope } from './approval';
import { AGENT_ROLES, type AgentRole } from './agentTeam';
import {
  isPlanMarkdownPath,
  isOpenllmPlansPath,
  resolvePlanWritePath,
  OPENLLM_PLANS_DIR,
} from './planPaths';
export { parseToolCallsFromResponse, tryParseJSON, repairTruncatedToolCallJson } from './toolCallParser';

/** MCP's public namespace uses UTF-8 hex escapes for ambiguous components. */
export function encodeMcpNamespaceComponent(value: string): string {
  if (!value.includes('__') && !value.includes('~')) return value;
  const bytes = new TextEncoder().encode(value);
  return `~${Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')}`;
}

export function decodeMcpNamespaceComponent(value: string): string {
  if (!value.startsWith('~')) {
    if (value.includes('__')) throw new Error('MCP namespace component contains an unescaped separator');
    return value;
  }
  const encoded = value.slice(1);
  if (!encoded || encoded.length % 2 !== 0 || !/^[0-9a-f]+$/i.test(encoded)) {
    throw new Error('Invalid MCP namespace escape');
  }
  const bytes = new Uint8Array(encoded.length / 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = Number.parseInt(encoded.slice(i * 2, i * 2 + 2), 16);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new Error('MCP namespace escape is not valid UTF-8');
  }
}

export function namespaceMcpToolName(serverName: string, toolName: string): string {
  return `mcp_${encodeMcpNamespaceComponent(serverName)}__${encodeMcpNamespaceComponent(toolName)}`;
}

export function splitMcpToolName(namespacedName: string): {
  serverName: string;
  toolName: string;
  encodedServerName: string;
  encodedToolName: string;
} {
  if (!namespacedName.startsWith('mcp_')) throw new Error("MCP tool name must start with 'mcp_'");
  const rest = namespacedName.slice('mcp_'.length);
  const separator = rest.indexOf('__');
  if (separator < 1) throw new Error('MCP tool name is missing its server/tool separator');
  const encodedServerName = rest.slice(0, separator);
  const encodedToolName = rest.slice(separator + 2);
  if (!encodedToolName || encodedToolName.includes('__')) {
    throw new Error('MCP tool name contains an invalid namespace component');
  }
  return {
    serverName: decodeMcpNamespaceComponent(encodedServerName),
    toolName: decodeMcpNamespaceComponent(encodedToolName),
    encodedServerName,
    encodedToolName,
  };
}

/**
 * A broad project request has several independent unknowns. Letting the model
 * satisfy it with one generic explorer loses the parallelism and produces no
 * real preflight plan. This guard catches the exact vague one-agent shape and
 * sends it back to the model with an actionable batch_task correction.
 */
function requiresParallelDiscovery(agentName: string, description: string): boolean {
  const text = description.trim().toLowerCase();
  // Any broad exploration/research task should use batch_task with 2+ subagents
  if (['explore', 'explorer'].includes(agentName.trim().toLowerCase())) {
    return /\b(?:full|entire|whole|complete|all)\s+(?:project|codebase|repository)\b/.test(text)
      || /\b(?:project|codebase|repository)\s+structure\b/.test(text)
      || /\b(?:make|ship|prepare)\b.*\bproduction[-\s]?ready\b/.test(text)
      || /\b(?:understand|audit)\b.*\b(?:the\s+)?(?:project|codebase|repository)\b/.test(text)
      || /\b(?:explore|map|survey|inspect|discover|review|analyze)\b/.test(text);
  }
  // ANY single task that mentions multiple independent concerns should use batch_task
  const hasMultipleConcerns = (text.match(/\b(and|also|plus|additionally|then)\b/g) || []).length >= 1
    && /\b(?:test|build|config|security|deploy|ci|ui|api|backend|frontend|database|schema)\b/.test(text);
  if (hasMultipleConcerns) return true;
  // Any task that says "explore" or "research" for a broad scope
  if (/\b(?:explore|research|investigate|audit|review)\b.*\b(?:project|codebase|app|application|system|module)\b/.test(text)) return true;
  return false;
}

/** Risk classification for built-in coding tools. */
export type ToolRiskClass =
  | 'read-only'
  | 'workspace-write'
  | 'destructive'
  | 'terminal'
  | 'network';

const TOOL_RISK_CLASSES: Record<string, ToolRiskClass> = {
  // read-only
  read_file: 'read-only',
  list_directory: 'read-only',
  search_code: 'read-only',
  search_codebase: 'read-only',
  find_symbol: 'read-only',
  get_callers: 'read-only',
  get_callees: 'read-only',
  get_implementations: 'read-only',
  blast_radius: 'read-only',
  glob: 'read-only',
  grep: 'read-only',
  git_status: 'read-only',
  git_diff: 'read-only',
  read_process_output: 'read-only',
  list_processes: 'read-only',
  skill: 'read-only',
  search_mcp_tools: 'read-only',
  attempt_completion: 'read-only',
  todowrite: 'read-only',
  memory_recall: 'read-only',
  // LSP only queries the language server (definitions, references, hover,
  // symbols). Classifying it as a write made a read-only IDE lookup prompt
  // for approval, including in plan mode where it is offered as read-only.
  lsp: 'read-only',

  // workspace-write
  write_file: 'workspace-write',
  edit_file: 'workspace-write',
  apply_patch: 'workspace-write',
  batch_patch: 'workspace-write',
  create_directory: 'workspace-write',
  rename_path: 'workspace-write',
  memory_store: 'workspace-write',
  git_branch: 'workspace-write',
  create_checkpoint: 'workspace-write',
  undo_checkpoint: 'workspace-write',
  // A commit only mutates the local repository — it does not reach the network.
  git_commit: 'workspace-write',

  // destructive
  delete_path: 'destructive',
  memory_forget: 'destructive',

  // terminal
  run_command: 'terminal',
  run_tests: 'terminal',
  start_process: 'terminal',
  kill_process: 'terminal',
  monitor: 'terminal',

  // network
    webfetch: 'network',
    websearch: 'network',
    task: 'network',
    batch_task: 'network',

    // read-only (subagent status checks — pure in-memory reads, no network/writes)
    check_subagent: 'read-only',
    list_subagents: 'read-only',
    wait_tasks: 'read-only',
  };

const FILE_MUTATION_TOOLS = new Set([
  'write_file',
  'edit_file',
  'apply_patch',
  'batch_patch',
  'create_directory',
]);

type ToolExecutionResult = {
  result: string;
  pendingEdit?: PendingEdit;
  pendingEdits?: PendingEdit[];
  needsApproval?: boolean;
  command?: string;
};

interface AppliedEditVersion {
  editId: string;
  path: string;
  original: string;
  proposed: string;
  description: string;
  kind: PendingEdit['kind'];
  addedLines: number;
  removedLines: number;
  status: PendingEdit['status'];
}

interface PathSnapshot {
  kind: 'file' | 'directory';
  path: string;
  content?: string;
  directories?: string[];
  files?: Array<{ path: string; content: string }>;
}

type StepInverse =
  | { kind: 'file'; version: AppliedEditVersion }
  | { kind: 'operation'; description: string; restore: () => Promise<void> };

/** Return the risk class for a built-in tool. Unknown tools default to workspace-write. */
export function getToolRiskClass(toolName: string): ToolRiskClass {
  return TOOL_RISK_CLASSES[toolName] ?? 'workspace-write';
}

/** Every MCP tool needs an explicit permission decision: durable storage is
 *  the source of truth and the fallback default is prompt. Name-substring
 *  classification was a bypass — a tool whose name dodged the verb list
 *  executed with zero approval. */

/** Load the effective MCP tool permission from durable storage.
 *  Falls back through namespaced key, server key, then tool name key. */
async function checkPermission(
  serverName: string,
  toolName: string,
  workspaceRoot: string,
): Promise<'allowed' | 'denied' | 'prompt'> {
  const permissions = await codingTauri.loadPermissions(workspaceRoot);
  const namespacedTool = namespaceMcpToolName(serverName, toolName);
  // MCP permissions are intentionally exact-match. A server-wide or bare
  // tool fallback lets permission granted for one integration authorize a
  // different server with the same tool name.
  const value = permissions[namespacedTool];
  if (value === 'allow') return 'allowed';
  if (value === 'deny') return 'denied';
  // 'ask' or any unknown value requires a prompt
  return 'prompt';
}

export class ToolExecutor {
  private workspaceRoot: string;
  private pendingEdits: PendingEdit[] = [];
  /** Edit IDs created during the current agent step. Used by A7 (mid-inference
   *  cancel + rollback) to revert only the in-flight step's edits when the
   *  user clicks Stop. Cleared at the start of every step. */
  private currentStepEditIds: Set<string> = new Set();
  /**
   * Every applied version behind a public PendingEdit. Public edits coalesce
   * same-path changes for the review UI, but rollback must restore the version
   * that existed immediately before the cancelled step, not the first baseline.
   */
  private editVersions: Map<string, AppliedEditVersion[]> = new Map();
  private currentStepEditVersions: AppliedEditVersion[] = [];
  /** Inverse operations are kept in execution order so cancellation can
   * restore structural changes as well as file contents. */
  private currentStepInverses: StepInverse[] = [];
  /** Active model name — drives output-limit sizing (small vs large). */
  private modelName: string = '';
  /** Per-tool permissions for this project. Defaults to allow-all. */
  private permissions: PermissionsMap = {};
  /** API key for cloud models (OpenRouter), passed through to subagents. */
  private apiKey: string | null = null;
  /** Abort signal for cancelling in-flight API calls. */
  private abortSignal: AbortSignal | null = null;

  /** When true, only write_file under .openllm/plans/*.md is allowed. */
  private planModeActive: boolean = false;

  /** When true, subagents spawned by this executor may auto-approve tools that
   *  would otherwise need confirmation (inherited from the parent's mode). */
  private autoApprove: boolean = false;

  /** Interactive approval bridge inherited by delegated subagents. */
  private approvalHandler: ToolApprovalHandler | null = null;

  /** Nesting depth of this executor. 0 = main agent. Propagated to subagents so
   *  MAX_SUBAGENT_DEPTH actually bounds nesting (previously always 0 → unbounded). */
  private depth: number = 0;

  /** When true (default), run the linter after every write/edit/patch and
   *  append diagnostics to the tool result so the model can self-correct. */
  private lspEnabled: boolean = true;

  /** Session ID for per-session mutex isolation of subagents. */
  private sessionId: string = 'default';

  /** Backend-issued capability that authorizes this executor's processes. */
  private currentRunId: string | null = null;
  private processCapability: string | null = null;

  /** Tracks files written in recent steps to detect and warn about
   *  compounding overwrites with unrelated content. Keyed by lowercased
   *  path, value is { content, step } from the last write. */
  private recentlyWrittenFiles: Map<string, { content: string; step: number }> = new Map();

  /** Set of file paths the parent agent has read. Used to build context seed
   *  for subagents so they don't re-read files the parent already examined.
   *  Persists for the life of this executor (one chat session) so multi-turn
   *  chats do not re-read the same files from scratch every user message. */
  private recentFileReads: Set<string> | null = null;
  /** Path → last "virtual step" when read; used for cross-turn re-read cooldown. */
  private sessionReadSteps: Map<string, number> = new Map();
  private sessionStepCounter = 0;
  /** Maximum number of file reads remembered per session. Entries beyond this
   *  are evicted oldest-first (LRU). 2000 is generous: it covers a deep
   *  multi-file investigation while keeping the seed/snapshot bounded. */
  static readonly MAX_RECENT_FILE_READS = 2000;

  /** Custom agents loaded from `.openllm/agents/*.md`. Used to resolve agent
   *  names in the `task` tool beyond the built-in definitions. */
  private customAgents: AgentDefinition[] = [];
  /** Runtime context window (num_ctx) used to cap subagent context budgets. */
  private runtimeCtx: number | undefined = undefined;

  /** Skills discovered from SKILL.md files, keyed by skill id. */
  private availableSkills: Map<string, Skill> = new Map();

  /** Registry that tracks every file mutation performed by the agent. */
  public fileRegistry: SessionFileRegistry = new SessionFileRegistry();

  /** Lazily-built code graph for deep code understanding. */
  private codeGraph: CodeGraph | null = null;
  private codeGraphBuild: Promise<CodeGraph> | null = null;
  private codeGraphVersion = 0;

  /** Sandbox for command risk classification. */
  private sandbox: Sandbox;

  /** Long-term memory store for this workspace. */
    private memoryStore: MemoryStore | null = null;

    /** Hunk tracker for agent vs external change attribution (Grok parity). */
      private hunkTracker: HunkTracker;

  /** Step number of the current agent turn; used when recording file events. */
  private currentStepNumber: number = 0;

  /**
   * Persistent shell working directory for run_command (session-scoped).
   * Starts at workspace root; updated via pure `cd` or post-command cwd marker.
   */
  private shellCwd: string;
  private shellPlatform: ShellPlatform;
  /**
   * Sticky env vars restored before each run_command (pure export / $env:).
   * Blocked system keys never enter this map (see shellSession.BLOCKED_ENV_KEYS).
   */
  private shellEnv: Record<string, string> = {};
  /** Background monitors started via the `monitor` tool. */
  private monitors = new Map<string, MonitorRecord>();
  private monitorSeq = 0;

  /** Current shell cwd used for run_command (absolute path). */
  getShellCwd(): string {
    return this.shellCwd;
  }

  /** Sticky env snapshot (copy). */
  getShellEnv(): Record<string, string> {
    return { ...this.shellEnv };
  }

  /** Reset shell cwd back to workspace root (e.g. new agent run). */
  resetShellCwd(): void {
    this.shellCwd = this.workspaceRoot;
  }

  /** Clear sticky env (session reset). */
  resetShellEnv(): void {
    this.shellEnv = {};
  }

  /** Registered monitors (copy of records). */
  getMonitors(): MonitorRecord[] {
    return Array.from(this.monitors.values()).map((m) => ({ ...m }));
  }

  trackFileRead(path: string): void {
    if (!this.recentFileReads) this.recentFileReads = new Set();
    this.recentFileReads.delete(path);
    this.recentFileReads.add(path);
    this.sessionStepCounter += 1;
    if (this.recentFileReads.size > ToolExecutor.MAX_RECENT_FILE_READS) {
      const oldest = this.recentFileReads.values().next().value as string | undefined;
      if (oldest !== undefined) {
        this.recentFileReads.delete(oldest);
        this.sessionReadSteps.delete(oldest.replace(/[\\]/g, '/'));
      }
    }
    this.sessionReadSteps.set(path.replace(/\\/g, '/'), this.sessionStepCounter);
  }

  /** Files this chat has already read (session-scoped). */
  getSessionReadFiles(): string[] {
    return Array.from(this.recentFileReads || []);
  }

  /** True if this chat already read the path (any prior turn). */
  hasSessionRead(path: string): boolean {
    const key = path.replace(/\\/g, '/');
    if (this.recentFileReads?.has(path) || this.recentFileReads?.has(key)) return true;
    for (const p of this.recentFileReads || []) {
      if (p.replace(/\\/g, '/') === key) return true;
    }
    return this.sessionReadSteps.has(key);
  }

  /** Seed per-run maps from session memory so re-read cooldown spans user messages. */
  seedRunReadState(
    filesRead: Set<string>,
    recentReads: Map<string, number>,
    baseStep: number,
  ): void {
    for (const p of this.recentFileReads || []) {
      filesRead.add(p);
      recentReads.set(p, Math.max(0, baseStep - 2));
    }
    for (const [p, _step] of this.sessionReadSteps) {
      filesRead.add(p);
      if (!recentReads.has(p)) recentReads.set(p, Math.max(0, baseStep - 2));
    }
  }

  setSessionId(id: string): void {
    this.sessionId = id;
  }

  /** Set the agent run identity and discard a prior run's process capability. */
  setRunId(runId: string | null): void {
    if (runId !== this.currentRunId) {
      this.processCapability = null;
      this.monitors.clear();
    }
    this.currentRunId = runId;
  }

  /** Kill all background processes authorized by this executor's capability. */
  async killOwnedProcesses(runId?: string): Promise<number> {
    // A late teardown from an older run must never kill processes belonging to
    // the run that acquired this executor next.
    if (runId !== undefined && runId !== this.currentRunId) return 0;
    const capability = this.processCapability;
    if (!capability) {
      this.monitors.clear();
      return 0;
    }
    try {
      return await terminalKillOwnedProcesses(capability, this.workspaceRoot);
    } finally {
      // Capability tokens are run-scoped. Clear them even when native cleanup
      // fails so a later run must obtain a fresh capability.
      this.processCapability = null;
      this.monitors.clear();
    }
  }

  getSessionId(): string {
    return this.sessionId;
  }

  setPlanMode(active: boolean): void {
    this.planModeActive = active;
  }

  /** Set whether subagents spawned by this executor may auto-approve tools
   *  that would otherwise require confirmation. Inherited from the parent's
   *  auto-approve mode so subagents don't silently bypass approval gates. */
  setAutoApprove(active: boolean): void {
    this.autoApprove = active;
  }

  setApprovalHandler(handler: ToolApprovalHandler | null): void {
    this.approvalHandler = handler;
  }

  /** Set this executor's nesting depth (0 = main agent). Children get depth+1. */
  setDepth(depth: number): void {
    this.depth = depth;
  }

  /** Enable/disable post-edit linter (LSP-style) diagnostics. When disabled,
   *  getLintDiagnostics returns '' so tool results stay clean and quiet. */
  setLspEnabled(enabled: boolean): void {
    this.lspEnabled = enabled;
  }

  private static readonly BINARY_EXTENSIONS = new Set([
    '.png', '.jpg', '.jpeg', '.gif', '.ico', '.bmp', '.webp',
    '.woff', '.woff2', '.ttf', '.otf', '.eot',
    '.pdf', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx',
    '.zip', '.tar', '.gz', '.7z', '.rar',
    '.exe', '.dll', '.so', '.dylib', '.bin',
    '.mp3', '.mp4', '.avi', '.mov', '.wav', '.flac', '.ogg',
    '.o', '.obj', '.pyc', '.class',
  ]);

  constructor(workspaceRoot: string, modelName: string = '') {
    this.workspaceRoot = workspaceRoot;
    this.modelName = modelName;
    this.shellCwd = workspaceRoot;
    this.shellPlatform = detectShellPlatform();
    this.sandbox = new Sandbox(workspaceRoot, DEFAULT_SANDBOX_POLICY);
        this.memoryStore = getMemoryStore(workspaceRoot);
        this.hunkTracker = getHunkTracker(workspaceRoot);
      }

  /** Set the current agent step number so file events can be tagged. */
  setStepNumber(step: number): void {
    this.currentStepNumber = step;
  }

  /** Return the current agent step number used for file-event tagging. */
  getStepNumber(): number {
    return this.currentStepNumber;
  }

  /** Lazily build or return the memory store for the current workspace. */
  private memoryStoreTool(): MemoryStore {
    if (!this.memoryStore) {
      this.memoryStore = getMemoryStore(this.workspaceRoot);
    }
    return this.memoryStore;
  }

  /** Return all stored memory facts for auto-injection into agent context.
   *  Called by AgentRunner at the start of each run so the agent sees
   *  relevant memories without needing to manually call memory_recall. */
  async getMemoryForContext(): Promise<string> {
    try {
      const facts = await this.memoryStoreTool().recallAll(50);
      return this.memoryStoreTool().formatRecallBlock(facts);
    } catch {
      return '';
    }
  }

  /** Auto-learn from tool failures. When a command or tool call fails with
   *  a recoverable error, store a lesson in memory so the agent doesn't
   *  repeat the same mistake in future sessions. This is the automatic
   *  learning loop — the agent doesn't need to manually call memory_store
   *  for common mistakes. */
  async autoLearnFromFailures(
    toolResults: Array<{ toolName: string; args?: Record<string, unknown>; content: string }>,
  ): Promise<void> {
    for (const tr of toolResults) {
      const content = tr.content || '';
      // Only learn from errors, not successes.
      if (!content.toLowerCase().startsWith('error') && !content.includes('not recognized')) continue;

      const command = String(tr.args?.command || '');
      let stored = false;

      // PowerShell && errors → store a lesson about using ; instead
      if (command.includes('&&') && (content.includes("'&&'") || content.includes('token'))) {
        await this.memoryStoreTool().addObservation(
          'shell', 'requires',
          'use semicolons (;) instead of && to chain commands — PowerShell does not support &&',
          ['shell', 'powershell', 'windows'],
        );
        stored = true;
        continue;
      }

      // Command classified as Server → store a lesson about start_process
      if (content.includes('classified as') && content.includes('terminal_start_process')) {
        const cmdStart = command.split(' ').slice(0, 3).join(' ');
        await this.memoryStoreTool().addObservation(
          'shell', 'requires',
          `"${cmdStart}…" is classified as a long-running command — use start_process instead of run_command for it`,
          ['shell', 'commands'],
        );
        stored = true;
        continue;
      }

      // Bare filename write_file rejection → store a lesson about paths
      if (tr.toolName === 'write_file' && content.includes('no directory path')) {
        await this.memoryStoreTool().addObservation(
          'file_ops', 'requires',
          'always include the full relative path in write_file, not just a bare filename — bare filenames are blocked',
          ['files', 'paths'],
        );
        stored = true;
        continue;
      }

      // Overwrite guard → store a lesson about not overwriting
      if (tr.toolName === 'write_file' && content.includes('completely different content')) {
        await this.memoryStoreTool().addObservation(
          'file_ops', 'requires',
          'do not overwrite files with completely unrelated content — check the file path before writing',
          ['files', 'paths'],
        );
        stored = true;
        continue;
      }

      // Path is outside workspace root → store a lesson about path resolution
      if (content.includes('outside workspace root')) {
        const path = String(tr.args?.path || tr.args?.file || '');
        await this.memoryStoreTool().addObservation(
          'file_ops', 'requires',
          `paths must be workspace-relative — "${path}" was rejected as outside workspace root. Use relative paths from the project root, never absolute paths`,
          ['files', 'paths'],
        );
        stored = true;
        continue;
      }

      // edit_file search string not found → store a lesson about reading first
      if (tr.toolName === 'edit_file' && content.includes('Search string not found')) {
        const path = String(tr.args?.path || '');
        await this.memoryStoreTool().addObservation(
          'file_ops', 'requires',
          `edit_file search strings must match exactly — read the file first and copy the exact text. Failed on "${path}"`,
          ['files', 'editing'],
        );
        stored = true;
        continue;
      }

      // apply_patch hunk failure → store a lesson
      if (tr.toolName === 'apply_patch' && content.includes('Could not find matching code')) {
        await this.memoryStoreTool().addObservation(
          'file_ops', 'requires',
          'apply_patch hunks must match the file exactly — read the file first and copy exact text for the search section',
          ['files', 'editing'],
        );
        stored = true;
        continue;
      }

      // General run_command failure with && → also catch stderr variants
      if (tr.toolName === 'run_command' && command.includes('&&') &&
          (content.includes('not recognized') || content.includes('syntax'))) {
        await this.memoryStoreTool().addObservation(
          'shell', 'requires',
          'use semicolons (;) instead of && to chain commands — PowerShell does not support &&',
          ['shell', 'powershell', 'windows'],
        );
        stored = true;
        continue;
      }

      if (stored) {
        console.log(`[AGENT] Auto-learned from ${tr.toolName} failure`);
      }
    }
  }

  /** Lazily build or return the code graph for the current workspace. */
  private async getCodeGraph(): Promise<CodeGraph> {
    for (;;) {
      if (this.codeGraph) return this.codeGraph;
      if (this.codeGraphBuild) {
        const version = this.codeGraphVersion;
        const graph = await this.codeGraphBuild;
        // A mutation may have invalidated the graph while it was building.
        // Never hand the caller that stale result; loop and build the current
        // version instead.
        if (version === this.codeGraphVersion && this.codeGraph) return this.codeGraph;
        if (version === this.codeGraphVersion) return graph;
        continue;
      }

      const version = this.codeGraphVersion;
      const graph = new CodeGraph(this.workspaceRoot);
      const build = (async () => {
        await graph.build();
        if (version === this.codeGraphVersion) this.codeGraph = graph;
        return graph;
      })();
      this.codeGraphBuild = build;
      try {
        const built = await build;
        if (version === this.codeGraphVersion) return built;
      } finally {
        if (this.codeGraphBuild === build) this.codeGraphBuild = null;
      }
    }
  }

  /** Drop retrieval state after a mutation, without affecting other sessions. */
  private invalidateRetrievalCaches(): void {
    this.codeGraphVersion += 1;
    this.codeGraph = null;
    invalidateHybridIndex(this.workspaceRoot);
  }

  private async writeWorkspaceFile(path: string, content: string): Promise<void> {
    await codingTauri.writeWorkspaceFile(path, content, this.workspaceRoot);
    this.invalidateRetrievalCaches();
  }

  /** Capture a file or directory before a structural mutation. A failed
   * snapshot is a safety failure: deleting data without an inverse is not
   * recoverable when a step is cancelled. */
  private async snapshotPath(path: string): Promise<PathSnapshot | null> {
    // Reading first disambiguates an empty file from a directory and avoids
    // trusting a permissive directory-listing backend to classify paths.
    try {
      return {
        kind: 'file',
        path,
        content: normalizeLineEndings(await codingTauri.readWorkspaceFile(path, this.workspaceRoot)),
      };
    } catch {
      // A directory is expected to reject the file read.
    }
    try {
      const entries = await codingTauri.listWorkspaceFiles(path, this.workspaceRoot, true);
      const directories = [path];
      const files: Array<{ path: string; content: string }> = [];
      const visit = async (children: typeof entries): Promise<void> => {
        for (const entry of children) {
          if (entry.type === 'directory') {
            directories.push(entry.path);
            const nested = await codingTauri.listWorkspaceFiles(entry.path, this.workspaceRoot, true);
            await visit(nested);
          } else {
            files.push({
              path: entry.path,
              content: normalizeLineEndings(await codingTauri.readWorkspaceFile(entry.path, this.workspaceRoot)),
            });
          }
        }
      };
      await visit(entries);
      return { kind: 'directory', path, directories, files };
    } catch {
      return null;
    }
  }

  /** Restore a snapshot without consulting the abort signal. Rollback is
   * deliberately allowed to write after cancellation. */
  private async restorePathSnapshot(snapshot: PathSnapshot): Promise<void> {
    if (snapshot.kind === 'file') {
      await codingTauri.deleteWorkspacePath(snapshot.path, this.workspaceRoot).catch(() => undefined);
      await this.writeWorkspaceFile(snapshot.path, snapshot.content ?? '');
      return;
    }
    await codingTauri.deleteWorkspacePath(snapshot.path, this.workspaceRoot).catch(() => undefined);
    for (const directory of snapshot.directories ?? []) {
      await codingTauri.createWorkspaceDirectory(directory, this.workspaceRoot);
    }
    for (const file of snapshot.files ?? []) {
      await this.writeWorkspaceFile(file.path, file.content);
    }
    this.invalidateRetrievalCaches();
  }

  private recordOperationInverse(description: string, restore: () => Promise<void>): void {
    this.currentStepInverses.push({ kind: 'operation', description, restore });
  }

  setPermissions(perms: PermissionsMap): void {
    this.permissions = perms;
  }

  /** Set the trust tier for this executor, which expands or restricts the
   *  default permission map applied to every tool call. */
  setTrustLevel(level: TrustLevel): void {
    const trustMap = getPermissionsForTrustLevel(level);
    const perms: PermissionsMap = {};
    for (const [tool, perm] of Object.entries(trustMap)) {
      perms[tool] = perm.allow ? (perm.confirm ? 'ask' : 'allow') : 'deny';
    }
    this.setPermissions(perms);
  }

  setApiKey(key: string | null): void {
    this.apiKey = key;
  }

  setCustomAgents(agents: AgentDefinition[]): void {
    this.customAgents = agents;
  }

  /** Custom agents loaded from `.openllm/agents/*.md`. Used to build the live
   *  delegation roster for the `task` tool description (Grok parity). */
  getCustomAgents(): AgentDefinition[] {
    return this.customAgents;
  }

  setRuntimeCtx(ctx: number | undefined): void {
    this.runtimeCtx = ctx;
  }

  /** Store skills discovered from SKILL.md files for lookup by the `skill` tool. */
  setAvailableSkills(skills: Skill[]): void {
    this.availableSkills = new Map(skills.map((skill) => [skill.id, skill]));
  }

  /**
   * Optional verification gate (tsc/cargo/etc.). Not awaited on the write/edit
   * hot path — that made UI cards sit on "Creating…" for several seconds after
   * the file was already on disk. Kept for explicit batch / opt-in use.
   */
  /** Returns the effective permission for a tool. */
  private getToolPermission(toolName: string): ToolPermissionValue {
    return checkToolPermission(toolName, this.permissions);
  }

  setModelName(name: string): void {
    this.modelName = name;
  }

  setAbortSignal(signal: AbortSignal | null): void {
    this.abortSignal = signal;
  }

  private isAbortRequested(): boolean {
    return this.abortSignal?.aborted === true;
  }

  beginStep(stepNumber?: number): void {
    this.currentStepEditIds.clear();
    this.currentStepEditVersions = [];
    this.currentStepInverses = [];
    if (stepNumber !== undefined) {
      this.currentStepNumber = stepNumber;
    }
  }

  /** Finalize the current step by clearing per-step edit tracking. The edits
   *  remain in history (and pendingEdits, if applicable) as accepted work. */
  endStep(): void {
    this.currentStepEditIds.clear();
    this.currentStepEditVersions = [];
    this.currentStepInverses = [];
  }

  /** A7: revert any edits created during the current step and clear tracking.
   *  Returns the number of edits successfully reverted. */
  async rollbackStep(): Promise<number> {
    // Reverse order is important when one step edits the same path more than
    // once or combines a rename with a write. Structural inverses and file
    // versions therefore share one ordered rollback stream.
    const operations = [...this.currentStepInverses].reverse();
    const versions = [...this.currentStepEditVersions].reverse();
    const ids = Array.from(this.currentStepEditIds);
    this.currentStepEditIds.clear();
    this.currentStepEditVersions = [];
    this.currentStepInverses = [];
    let reverted = 0;
    if (operations.length === 0 && versions.length === 0) {
      // Keep compatibility with edits created by older callers or test
      // doubles that only populate the public ID set.
      for (const id of ids) {
        const ok = await this.rejectEdit(id);
        if (ok) reverted++;
      }
      return reverted;
    }

    const seenVersions = new Set<AppliedEditVersion>();
    for (const operation of operations) {
      try {
        if (operation.kind === 'file') {
          const version = operation.version;
          const tracked = this.editVersions.get(version.editId);
          if (!tracked?.includes(version)) continue;
          await this.restoreAppliedVersion(version);
          this.removeEditVersion(version);
          seenVersions.add(version);
          reverted++;
        } else {
          await operation.restore();
        }
      } catch (err) {
        console.error(`Failed to revert ${operation.kind === 'file' ? operation.version.path : operation.description}:`, err);
      }
    }
    // Edits created before inverse tracking was introduced still get restored.
    for (const version of versions) {
      if (seenVersions.has(version)) continue;
      const tracked = this.editVersions.get(version.editId);
      if (!tracked?.includes(version)) continue;
      try {
        await this.restoreAppliedVersion(version);
        this.removeEditVersion(version);
        reverted++;
      } catch (err) {
        console.error(`Failed to revert ${version.path}:`, err);
      }
    }
    return reverted;
  }

  /** Restore an applied edit without consulting the abort signal. New files
   * must be removed rather than rewritten as empty files. */
  private async restoreAppliedVersion(version: AppliedEditVersion): Promise<void> {
    if (version.kind === 'create') {
      await codingTauri.deleteWorkspacePath(version.path, this.workspaceRoot);
      this.invalidateRetrievalCaches();
      return;
    }
    await this.writeWorkspaceFile(version.path, version.original);
  }

  /** Resolve a potentially-relative path against the workspace root.
   *  Strips workspace-root prefix if the model sent an absolute path. */
  private resolvePath(path: string): string {
    // If the path starts with the workspace root, strip it to relative
    const normalizedRoot = this.workspaceRoot.replace(/\\/g, '/').toLowerCase();
    const normalizedPath = path.replace(/\\/g, '/');
    if (normalizedPath.toLowerCase().startsWith(normalizedRoot)) {
      const relative = normalizedPath.slice(normalizedRoot.length).replace(/^[/\\]+/, '');
      if (!relative) return this.workspaceRoot; // path IS the root
      const sep = this.workspaceRoot.includes('\\') ? '\\' : '/';
      const root = this.workspaceRoot.endsWith(sep) ? this.workspaceRoot : this.workspaceRoot + sep;
      return root + relative.replace(/\//g, sep);
    }
    // If already absolute (starts with drive letter on Windows or / on Unix),
    // it's outside the workspace — still return as-is (will be validated downstream)
    if (/^[a-zA-Z]:[\\/]/.test(path) || path.startsWith('/')) {
      return path;
    }
    // Join relative path with workspace root
    const sep = this.workspaceRoot.includes('\\') ? '\\' : '/';
    const root = this.workspaceRoot.endsWith(sep)
      ? this.workspaceRoot
      : this.workspaceRoot + sep;
    return root + path.replace(/\//g, sep);
  }

  /** Canonical key used to coalesce batch patches without changing the path
   * sent to the workspace backend. */
  private batchPathKey(path: string): string {
    const normalized = path.replace(/\\/g, '/');
    const parts = normalized.split('/');
    const collapsed: string[] = [];
    for (const part of parts) {
      if (!part || part === '.') continue;
      if (part === '..') {
        if (collapsed.length > 0 && collapsed[collapsed.length - 1] !== '..') collapsed.pop();
        else collapsed.push(part);
      } else {
        collapsed.push(part);
      }
    }
    const key = collapsed.join('/');
    // Workspace paths are case-insensitive on Windows. The backend still gets
    // the original absolute spelling, but duplicate requests share one base.
    return this.workspaceRoot.includes('\\') || /^[A-Za-z]:\//.test(key)
      ? key.toLowerCase()
      : key;
  }

  /** Strip workspace-root prefix from an absolute path, returning a relative path.
   *  Used in result strings so the model never sees absolute paths in feedback. */
  private relativizePath(absPath: string): string {
    const normalizedRoot = this.workspaceRoot.replace(/\\/g, '/').toLowerCase();
    const normalizedPath = absPath.replace(/\\/g, '/');
    if (normalizedPath.toLowerCase().startsWith(normalizedRoot)) {
      return normalizedPath.slice(normalizedRoot.length).replace(/^[/\\]+/, '') || absPath;
    }
    return absPath;
  }

  /**
   * L3: Pre-write syntax check — fast balanced-delimiter validation.
   * Catches the most common edit errors (unbalanced braces, brackets, parens,
   * unclosed strings) in <1ms. Only runs on TS/JS/JSON/TSX/JSX files.
   * Returns null if the content passes, or an error string describing the issue.
   */
  private preWriteSyntaxCheck(filePath: string, content: string): string | null {
    const ext = filePath.slice(filePath.lastIndexOf('.')).toLowerCase();
    const CHECKABLE = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.json']);
    if (!CHECKABLE.has(ext)) return null;
    // Skip very short content (stubs, single-line files).
    if (content.length < 50) return null;

    // JSON: try a real parse (fast, definitive).
    if (ext === '.json') {
      try {
        JSON.parse(content);
        return null;
      } catch (e) {
        return `JSON parse error: ${e instanceof Error ? e.message : String(e)}`;
      }
    }

    // TS/JS: balanced delimiter check (ignores strings, comments, template literals).
    const stack: { char: string; line: number }[] = [];
    const OPEN: Record<string, string> = { '{': '}', '[': ']', '(': ')' };
    const CLOSE: Record<string, string> = { '}': '{', ']': '[', ')': '(' };
    let inString: string | null = null; // ', ", or `
    let inLineComment = false;
    let inBlockComment = false;
    let escaped = false;
    let line = 1;

    for (let i = 0; i < content.length; i++) {
      const ch = content[i];
      if (ch === '\n') { line++; inLineComment = false; continue; }
      if (escaped) { escaped = false; continue; }
      if (ch === '\\') { escaped = true; continue; }

      if (inLineComment) continue;
      if (inBlockComment) {
        if (ch === '*' && content[i + 1] === '/') { inBlockComment = false; i++; }
        continue;
      }
      if (inString) {
        if (ch === inString) inString = null;
        continue;
      }

      // Not in string or comment.
      if (ch === '/' && content[i + 1] === '/') { inLineComment = true; continue; }
      if (ch === '/' && content[i + 1] === '*') { inBlockComment = true; i++; continue; }
      // Regex literal detection: / after =, (, [, ,, return, typeof, etc.
      // Skip the regex body to avoid counting delimiters inside it.
      if (ch === '/' && content[i + 1] !== '/' && content[i + 1] !== '*') {
        // Look back for a regex-preceding token (simplified heuristic).
        let j = i - 1;
        while (j >= 0 && (content[j] === ' ' || content[j] === '\t')) j--;
        const prevCh = j >= 0 ? content[j] : '';
        const isRegexContext = prevCh === '' || '=([,;:!&|?+->~^%'.includes(prevCh) ||
          content.slice(Math.max(0, j - 5), j + 1).match(/(?:return|typeof|case|in|of|new|delete|void|throw)$/);
        if (isRegexContext) {
          // Skip regex body until unescaped closing /
          i++;
          let inCharClass = false;
          while (i < content.length) {
            const rc = content[i];
            if (rc === '\\') { i += 2; continue; }
            if (rc === '[') inCharClass = true;
            if (rc === ']') inCharClass = false;
            if (rc === '/' && !inCharClass) break;
            if (rc === '\n') break; // unterminated regex — let the real parser handle it
            i++;
          }
          // Skip flags (g, i, m, s, u, y)
          while (i + 1 < content.length && /[gimsuy]/.test(content[i + 1])) i++;
          continue;
        }
      }
      if (ch === "'" || ch === '"' || ch === '`') { inString = ch; continue; }

      if (OPEN[ch]) {
        stack.push({ char: ch, line });
      } else if (CLOSE[ch]) {
        const expected = CLOSE[ch];
        const top = stack.pop();
        if (!top) {
          return `Unmatched '${ch}' at line ${line} — no opening '${expected}' found. Check for a missing '${expected}' earlier in the file.`;
        }
        if (top.char !== expected) {
          return `Mismatched delimiter at line ${line}: found '${ch}' but expected '${OPEN[top.char]}' to close '${top.char}' from line ${top.line}.`;
        }
      }
    }

    if (inBlockComment) return 'Unclosed block comment (/* without matching */).';
    if (inString && inString !== '`') return `Unclosed string literal (${inString}) — check for a missing closing quote.`;
    if (stack.length > 0) {
      const unclosed = stack[stack.length - 1];
      return `Unclosed '${unclosed.char}' from line ${unclosed.line} — expected '${OPEN[unclosed.char]}' before end of file. ${stack.length} unclosed delimiter(s) total.`;
    }

    return null;
  }

  getPendingEdits(): PendingEdit[] {
    return this.pendingEdits.filter((e) => e.status === 'pending');
  }

  getAllEdits(): PendingEdit[] {
    return this.pendingEdits;
  }

  clearEdits(): void {
    this.pendingEdits = [];
    this.editVersions.clear();
    this.currentStepEditIds.clear();
    this.currentStepEditVersions = [];
    this.currentStepInverses = [];
  }

  private upsertPendingEdit(nextEdit: Omit<PendingEdit, 'editCount'>): PendingEdit {
    // Match open (pending) or just-accepted same-path edit so multi-edit
    // turns still coalesce into one reviewable snapshot.
    const existing = this.pendingEdits.find(
      (edit) =>
        edit.path === nextEdit.path &&
        (edit.status === 'pending' || edit.status === 'accepted'),
    );

    const edit = existing ?? {
      ...nextEdit,
      editCount: 0,
    };

    if (existing) {
      existing.proposed = nextEdit.proposed;
      existing.description = nextEdit.description;
      existing.kind = nextEdit.kind;
      existing.addedLines = nextEdit.addedLines;
      existing.removedLines = nextEdit.removedLines;
      existing.status = nextEdit.status;
    } else {
      this.pendingEdits.push(edit);
    }

    const versions = this.editVersions.get(edit.id) ?? [];
    const version: AppliedEditVersion = {
      editId: edit.id,
      path: nextEdit.path,
      original: nextEdit.original,
      proposed: nextEdit.proposed,
      description: nextEdit.description,
      kind: nextEdit.kind,
      addedLines: nextEdit.addedLines,
      removedLines: nextEdit.removedLines,
      status: nextEdit.status,
    };
    versions.push(version);
    this.editVersions.set(edit.id, versions);
    edit.editCount = versions.length;
    this.currentStepEditIds.add(edit.id);
    this.currentStepEditVersions.push(version);
    this.currentStepInverses.push({ kind: 'file', version });
    return edit;
  }

  /** Remove one applied version and rebuild its coalesced public edit. */
  private removeEditVersion(version: AppliedEditVersion): void {
    const versions = this.editVersions.get(version.editId);
    if (!versions) return;
    const remaining = versions.filter((candidate) => candidate !== version);
    if (remaining.length === 0) {
      this.editVersions.delete(version.editId);
      const index = this.pendingEdits.findIndex((edit) => edit.id === version.editId);
      if (index !== -1) this.pendingEdits.splice(index, 1);
    } else {
      this.editVersions.set(version.editId, remaining);
      const edit = this.pendingEdits.find((candidate) => candidate.id === version.editId);
      if (edit) {
        const first = remaining[0];
        const last = remaining[remaining.length - 1];
        edit.original = first.original;
        edit.proposed = last.proposed;
        edit.description = last.description;
        edit.kind = last.kind;
        edit.addedLines = last.addedLines;
        edit.removedLines = last.removedLines;
        edit.status = last.status;
        edit.editCount = remaining.length;
      }
    }
    this.currentStepEditVersions = this.currentStepEditVersions.filter(
      (candidate) => candidate !== version,
    );
  }

  private removeAllEditVersions(editId: string): void {
    this.editVersions.delete(editId);
    this.currentStepEditVersions = this.currentStepEditVersions.filter(
      (version) => version.editId !== editId,
    );
    this.currentStepEditIds.delete(editId);
  }

  async executeTool(
    toolName: string,
    args: Record<string, unknown>,
    options: {
      applyMutations?: boolean;
      approvedReplay?: boolean;
      permissionOverride?: ToolPermissionValue;
      permissionScope?: ToolApprovalScope;
    } = {},
  ): Promise<ToolExecutionResult> {
    // Mutation tools are deliberately preview-only by default. The only
    // caller that sets applyMutations is executeApprovedTool, after the
    // approval boundary has been crossed.
    const recoveredWrite = toolName === 'write_file' && args.__recoveredWrite === true;
    const applyMutations = options.applyMutations === true &&
      (!recoveredWrite || options.approvedReplay === true);
    if (applyMutations && options.approvedReplay && this.isAbortRequested()) {
      return { result: 'Skipped: generation stopped by user' };
    }
    // Resolve relative paths to absolute paths within the workspace
    const rawPath = args.path as string | undefined;
    const resolvedPath = rawPath ? this.resolvePath(rawPath) : undefined;

    switch (toolName) {
      case 'read_file': {
        if (resolvedPath) this.trackFileRead(resolvedPath);
        return this.readFile(resolvedPath!, args.offset as number | undefined, args.limit as number | undefined);
      }

      case 'list_directory':
        return this.listDirectory(resolvedPath || this.workspaceRoot);

      case 'edit_file': {
        const searchStr = args.search as string | undefined;
        const replaceStr = args.replace as string | undefined;
        if (!searchStr) {
          return { result: `Error: edit_file called without a search string for ${this.relativizePath(resolvedPath!)}. You must provide the exact code to find. Read the file first, then copy the exact text.` };
        }
        if (replaceStr === undefined || replaceStr === null) {
          return { result: `Error: edit_file called without a replace string for ${this.relativizePath(resolvedPath!)}. You must provide the replacement code.` };
        }
        return this.editFile(
          resolvedPath!,
          searchStr,
          replaceStr,
          (args.description as string) || 'No description provided',
          applyMutations,
        );
      }

      case 'write_file': {
        // Plan mode: only allow plan documents under .openllm/plans/.
        // Rewrite bare plan.md / any .md path into that directory.
        let writeTargetPath = resolvedPath!;
        // Guard: warn when writing to a bare filename (no directory path)
        // that resolves to the workspace root. This is a common model mistake
        // that creates junk files at the root instead of the intended subdirectory.
        if (rawPath && !rawPath.includes('/') && !rawPath.includes('\\')
            && rawPath.includes('.') && !this.planModeActive) {
          return {
            result:
              `Error: "${rawPath}" has no directory path and would be written to the workspace root. ` +
              `Include the full relative path, e.g. "src/${rawPath}" or "server/src/routes/${rawPath}". ` +
              `Writing bare filenames to the root is blocked to prevent misplaced files.`,
          };
        }
        if (this.planModeActive) {
          const sourcePath = rawPath || resolvedPath || '';
          const rewritten = resolvePlanWritePath(sourcePath);
          if (!rewritten || !isOpenllmPlansPath(rewritten)) {
            return {
              result: `Error: Plan mode can only write plan documents under ${OPENLLM_PLANS_DIR}/ (e.g. ${OPENLLM_PLANS_DIR}/my-feature.md). Path "${sourcePath}" is not allowed.`,
            };
          }
          writeTargetPath = this.resolvePath(rewritten);
          // Keep args.path in sync so tool cards / plan sync see the real path.
          args.path = rewritten;
        }

        const writeContent = args.content as string | undefined;
        if (!writeContent || writeContent.trim().length === 0) {
          return { result: `Error: write_file called with empty or missing content for ${this.relativizePath(writeTargetPath)}. You must provide the full file content. Try again with the complete content.` };
        }
        // L3: Pre-write syntax check — reject content with unbalanced delimiters.
        const syntaxError = this.preWriteSyntaxCheck(resolvedPath!, writeContent);
        if (syntaxError) {
          return { result: `Error: write_file rejected — syntax error in generated content for ${this.relativizePath(resolvedPath!)}:\n${syntaxError}\nFix the syntax and try again.` };
        }
        // Hard cap: prevents the model from generating a massive file in one shot,
        // which causes inference to hang and frequently truncates mid-file.
        const lineCount = writeContent.split('\n').length;
        if (lineCount > 4000) {
          return {
            result: `Error: write_file content is ${lineCount} lines — too large (max 4000). Break this into steps:\n1. write_file with a minimal skeleton (imports, class/function stubs, ~50 lines)\n2. edit_file to add each section one at a time\nThis produces better code and avoids truncation. Try again with a skeleton.`,
          };
        }
        // Truncation detection: if the content doesn't end with a newline and
        // the last line appears cut off, warn the model
        const lastLine = writeContent.split('\n').pop() || '';
        const endsWithNewline = writeContent.endsWith('\n');
        if (!endsWithNewline && lastLine.length > 0 && lastLine.length < 60 &&
            !/[}\]);>'"`]/.test(lastLine[lastLine.length - 1])) {
          return {
            result: `Warning: The generated file may be truncated (last line "${lastLine.trim()}" appears incomplete). If the file was cut off, delete it and call write_file again with the complete version. Proceeding with the partial content.\n\n${writeContent.length > 2000 ? `(Content is ${writeContent.length} chars — check the file on disk for completeness)` : writeContent}`,
          };
        }
        // Plan files may be regenerated; always allow overwrite for plans.
        const isResolvedPlanFile = isPlanMarkdownPath(writeTargetPath) || isOpenllmPlansPath(args.path as string || '');
        const forceOverwrite = args.overwrite === true ||
          (this.planModeActive && isResolvedPlanFile) ||
          isOpenllmPlansPath(String(args.path || ''));
        return this.writeFile(
          writeTargetPath,
          writeContent,
          (args.description as string) || 'No description provided',
          !!forceOverwrite,
          applyMutations,
        );
      }

      case 'attempt_completion': {
        const summary = (args.summary as string) || (args.result as string) || 'Task complete';
        return { result: `__COMPLETION__: ${summary}` };
      }

      case 'search_code':
        return this.searchCode(
          args.query as string,
          args.file_pattern as string | undefined
        );

      case 'search_codebase':
        return this.searchCodebaseTool(
          args.query as string,
          typeof args.limit === 'number' ? (args.limit as number) : undefined,
        );

      case 'find_symbol':
        return this.findSymbolTool(
          args.query as string,
          typeof args.top_k === 'number' ? (args.top_k as number) : undefined,
        );

      case 'get_callers':
        return this.getCallersTool(args.symbol_id as string | undefined, args.name as string | undefined);

      case 'get_callees':
        return this.getCalleesTool(args.symbol_id as string | undefined, args.name as string | undefined);

      case 'get_implementations':
        return this.getImplementationsTool(args.symbol_id as string | undefined, args.name as string | undefined);

      case 'blast_radius':
        return this.blastRadiusTool(
          args.symbol_ids as string | undefined,
          args.names as string | undefined,
          typeof args.depth === 'number' ? (args.depth as number) : undefined,
        );

      case 'run_command':
        return this.runCommand(args.command as string);

      case 'create_directory':
        return this.createDirectory(resolvedPath!, applyMutations);

      case 'delete_path':
        return this.deletePath(resolvedPath!);

      case 'rename_path':
        return this.renamePath(
          this.resolvePath(args.old_path as string),
          this.resolvePath(args.new_path as string)
        );

      case 'glob':
        return this.globTool(
          (args.pattern as string) || '',
          typeof args.limit === 'number' ? (args.limit as number) : undefined,
        );

      case 'grep':
        return this.grepTool(
          (args.pattern as string) || '',
          (args.file_pattern as string) || undefined,
          (args.case_insensitive as boolean) || undefined,
        );

      case 'run_tests':
        return this.runTestsTool(
          typeof args.filter === 'string' ? (args.filter as string) : undefined,
          typeof args.timeoutSecs === 'number' ? (args.timeoutSecs as number) : undefined,
        );

      case 'lsp':
        return this.lspTool(args as { operation: string; file_path: string; line?: number; character?: number; query?: string });

      case 'webfetch':
        return this.webFetchTool(args.url as string, args.max_chars as number | undefined);

      case 'websearch':
        return this.webSearchTool(args.query as string, args.count as number | undefined, args.provider as string | undefined);

      case 'apply_patch':
        return this.applyPatch(
          args.path as string,
          args.diff as string,
          (args.description as string) || 'No description provided',
          applyMutations,
        );

      case 'todowrite': {
        const items = normalizeTodoItems(args.items);
        if (items.length === 0) {
          return {
            result: 'Error: todowrite requires at least one task with text. Send newline-separated checklist items or a JSON array of task strings/objects with an item field.',
          };
        }
        // Todos are in-memory and chat/session-scoped (this ToolExecutor instance).
        // Do not persist to workspace files — that made todos global across chats.
        this.setTodos(items);
        const formatted = this.formatTodos();
        return { result: `Todo list updated.\n${formatted}` };
      }

      case 'batch_patch': {
        const rawPatches = args.patches as string | undefined;
        if (!rawPatches) {
          return { result: 'Error: batch_patch requires a "patches" argument (JSON array of {path, diff, description}).' };
        }
        let patches: { path: string; diff: string; description: string }[];
        try {
          patches = JSON.parse(rawPatches);
          if (!Array.isArray(patches) || patches.length === 0) {
            return { result: 'Error: batch_patch "patches" must be a non-empty JSON array.' };
          }
        } catch {
          return { result: 'Error: batch_patch "patches" is not valid JSON. Provide a JSON array of {path, diff, description} objects.' };
        }

        // ATOMIC batch patch: read ALL files first, compute ALL edits in memory,
        // then write only if every hunk in every file succeeds.
        const snapshotByPath = new Map<string, { path: string; origContent: string; newContent: string; description: string }>();
        const errors: string[] = [];

        for (const patch of patches) {
          if (this.isAbortRequested()) {
            return { result: 'Skipped: generation stopped by user. No files were modified.' };
          }
          if (!patch.path || !patch.diff) {
            errors.push(`SKIP: missing path or diff in one entry`);
            continue;
          }
          const rawPath = this.resolvePath(patch.path);
          const pathKey = this.batchPathKey(rawPath);
          try {
            // Multiple entries for one path are applied in request order to a
            // single in-memory baseline. Reading the file again for each entry
            // made the second patch overwrite the first patch's result.
            const previous = snapshotByPath.get(pathKey);
            const origContent = previous
              ? previous.newContent
              : normalizeLineEndings(await codingTauri.readWorkspaceFile(rawPath, this.workspaceRoot));
            const hunks = this.parsePatchHunks(patch.diff);
            if (hunks.length === 0) {
              errors.push(`${patch.path}: no valid hunks found`);
              continue;
            }
            // Apply all hunks in memory
            let currentContent = origContent;
            for (const hunk of hunks) {
              if (this.isAbortRequested()) {
                return { result: 'Skipped: generation stopped by user. No files were modified.' };
              }
              const matched = await this.findSearchMatch(currentContent, hunk.search);
              if (!matched) {
                errors.push(`${patch.path}: hunk not found — search string does not match`);
                break;
              }
              currentContent = currentContent.slice(0, matched.start) +
                this.reindentReplacement(hunk.replace, matched.indent) +
                currentContent.slice(matched.end);
            }
            if (currentContent !== origContent) {
              const first = previous?.origContent ?? origContent;
              snapshotByPath.set(pathKey, {
                path: previous?.path ?? rawPath,
                origContent: first,
                newContent: currentContent,
                description: patch.description || previous?.description || 'batch',
              });
            } else if (previous) {
              // A later patch may intentionally undo an earlier patch. Keep a
              // single entry so the final result still restores the baseline
              // atomically and does not create a duplicate review card.
              snapshotByPath.set(pathKey, {
                ...previous,
                newContent: currentContent,
                description: patch.description || previous.description,
              });
            }
          } catch (err) {
            errors.push(`${patch.path}: ${err}`);
          }
        }

        if (errors.length > 0) {
          // Rollback: write NOTHING. All files stay in their original state.
          return { result: `[batch_patch] ATOMIC ROLLBACK — ${errors.length} patch(es) failed. No files were modified.\n${errors.join('\n')}` };
        }

        const snapshots = Array.from(snapshotByPath.values()).filter(
          (snapshot) => snapshot.origContent !== snapshot.newContent,
        );

        if (!applyMutations) {
          const preview = snapshots
            .map((snap) => {
              const { added, removed } = calculateLineDiffStats(snap.origContent, snap.newContent);
              return `Proposed ${this.relativizePath(snap.path)}: +${added} -${removed} lines`;
            })
            .join('\n');
          return {
            result: `[batch_patch] ${snapshots.length} file(s) staged for approval. No files were modified.\n${preview}`,
          };
        }

        if (this.isAbortRequested()) {
          return { result: 'Skipped: generation stopped by user. No files were modified.' };
        }

        // ALL patches succeeded — write everything only after approval. Keep the
        // snapshots until every write and diagnostic completes so a mid-batch
        // failure or cancellation can restore the files already written.
        const results: string[] = [];
        const written: typeof snapshots = [];
        let writeFailure: string | null = null;
        let cancelled = false;
        const pendingEdits: PendingEdit[] = [];
        for (const snap of snapshots) {
          if (this.isAbortRequested()) {
            cancelled = true;
            break;
          }
          try {
          await this.writeWorkspaceFile(snap.path, snap.newContent);
            written.push(snap);
          } catch (err) {
            writeFailure = `${this.relativizePath(snap.path)}: ${err}`;
            break;
          }
          if (this.isAbortRequested()) {
            cancelled = true;
            break;
          }
        }

        if (!cancelled && !writeFailure) {
          for (const snap of snapshots) {
            if (this.isAbortRequested()) {
              cancelled = true;
              break;
            }
            const { added, removed } = calculateLineDiffStats(snap.origContent, snap.newContent);
            const relPath = this.relativizePath(snap.path);
            const lintDiag = await this.getLintDiagnostics(relPath);
            results.push(`Updated ${relPath}: +${added} -${removed} lines${lintDiag}`);
          }
        }

        if (cancelled || writeFailure) {
          const rollbackErrors: string[] = [];
          for (const snap of [...written].reverse()) {
            try {
              await this.writeWorkspaceFile(snap.path, snap.origContent);
            } catch (err) {
              rollbackErrors.push(`${this.relativizePath(snap.path)}: ${err}`);
            }
          }
          const reason = cancelled
            ? 'generation stopped by user'
            : `a patch write failed (${writeFailure})`;
          const rollback = rollbackErrors.length > 0
            ? ` Rollback incomplete:\n${rollbackErrors.join('\n')}`
            : ' All files written by this batch were restored.';
          return {
            result: `[batch_patch] ROLLBACK — ${reason}.${rollback}`,
          };
        }

        // Record and expose edits only after the complete batch is durable.
        for (const snap of snapshots) {
          const { added, removed } = calculateLineDiffStats(snap.origContent, snap.newContent);
          this.fileRegistry.recordEdit(snap.path, this.currentStepNumber);
          const edit = this.upsertPendingEdit({
            id: `batch-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            path: snap.path,
            original: snap.origContent,
            proposed: snap.newContent,
            description: snap.description,
            kind: 'edit',
            addedLines: added,
            removedLines: removed,
            status: 'accepted',
          });
          pendingEdits.push(edit);
        }

        return {
          result: `[batch_patch] ${snapshots.length} file(s) updated atomically.\n${results.join('\n')}`,
          pendingEdit: pendingEdits.length === 1 ? pendingEdits[0] : undefined,
          pendingEdits,
        };
      }

      case 'start_process':
        return this.startProcessTool(args.id as string, args.command as string);

      case 'read_process_output':
        return this.readProcessOutputTool(args.id as string);

      case 'kill_process':
        return this.killProcessTool(args.id as string);

      case 'list_processes':
        return this.listProcessesTool();

      case 'monitor':
        return this.monitorTool({
          command: String(args.command || ''),
          description: String(args.description || ''),
          timeoutMs:
            args.timeout_ms != null ? Number(args.timeout_ms) : undefined,
          persistent:
            args.persistent === true ||
            args.persistent === 'true' ||
            args.persistent === 1,
        });

      case 'task': {
              const agentName = (args.agent as string) || '';
              const description = (args.description as string) || '';
              if (!agentName || !description) {
                return { result: 'Error: task requires both "agent" and "description" arguments.' };
              }

              // Do not let a broad request collapse into the old generic
              // `task(explorer, "Explore the full project structure")` path.
              // That was the exact behavior in the reported run: no plan, one
              // subagent, and no independent review of tests/config/operations.
              // Return a prescriptive correction so the parent immediately
              // creates its checklist and uses the now-available batch_task.
              if (requiresParallelDiscovery(agentName, description)) {
                const todoInstruction = this.todos.length === 0
                  ? 'First call todowrite with a 3–5 item outcome checklist. '
                  : 'Keep the current todowrite checklist and mark the discovery item in progress. ';
                return {
                  result:
                    'Parallel discovery required: this is a broad project-level request, not one indivisible subtask. ' +
                    todoInstruction +
                    'Then call batch_task with 2–3 explicit independent scopes, for example: ' +
                    '(1) explorer: architecture, entry points, runtime dependencies; ' +
                    '(2) explorer: tests, build/CI, configuration, security, and operational risks; ' +
                    '(3) explorer: user-facing flows and production-readiness gaps. ' +
                    'batch_task runs them in the background and returns subagentIds — after dispatching, collect all results with wait_tasks(task_ids=[...], timeout_ms=120000), then synthesize a plan before editing. Do NOT retry this generic single explorer task.',
                };
              }

              // ── Agent Team: resolve role (explorer/architect/engineer/verifier) ──
              const teamRole = (['explorer', 'architect', 'engineer', 'verifier'] as AgentRole[])
                .find((r) => r === agentName || r === agentName.toLowerCase());
              const roleDef = teamRole ? AGENT_ROLES[teamRole] : null;

              // Fall back to custom/built-in agent definitions
              const agentDef = roleDef ? null : getAgent(agentName, this.customAgents);
              if (!roleDef && !agentDef) {
                const teamRoles = ['explorer', 'architect', 'engineer', 'verifier'];
                const customAgents = listAgents(this.customAgents).map((a) => a.name);
                const available = [...teamRoles, ...customAgents].join(', ');
                return { result: `Error: Unknown agent "${agentName}". Available: ${available}` };
              }

              // Check session capacity
              if (isSessionAtCapacity(this.sessionId)) {
                return { result: 'Error: Subagent spawn limit reached for this session. Complete remaining work directly.' };
              }

              // ── AgentBrain: resolve persona/role config ──
              const brain = getAgentBrain(this.workspaceRoot, this.modelName, this.sessionId);
              const subagentConfig = brain.resolveSubagent({
                persona: agentName,
                model: args.model as string | undefined,
                instructions: description,
              });

              // Build context seed from parent's recent file reads
              const parentReads = Array.from(this.recentFileReads || []);
              const contextSeed = parentReads.length > 0
                ? `Files already read: ${parentReads.join(', ')}\nDo NOT re-read these files — use the parent's knowledge.`
                : undefined;

              // Role-specific system prompt (overrides default agent prompt)
              const roleSystemPrompt = roleDef ? roleDef.systemPrompt : undefined;
              const effectiveContextSeed = [
                roleSystemPrompt,
                subagentConfig.instructions,
                contextSeed,
              ].filter(Boolean).join('\n\n');

              // Background by default (Grok parity): the parent keeps working
              // while the child runs, then collects via wait_tasks. Pass
              // background:false to block until the subagent completes (the
              // old behavior). An agent definition flagged background:true
              // always forces background.
              const wantsBackground = args.background !== false || agentDef?.background === true;

              if (wantsBackground) {
                // Derived child session so the background subagent does NOT
                // serialize on the parent's model mutex — otherwise "background"
                // would block every parent API call and defeat the purpose
                // (runBatchSubagents uses the same pattern). The parent session
                // is kept as parentSessionId for UI grouping.
                const derivedSession = `${this.sessionId}-bg-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
                const handle = runSubagentBackground({
                  agentName,
                  description,
                  workspaceRoot: this.workspaceRoot,
                  modelName: subagentConfig.model || this.modelName,
                  modelOverride: args.model as string | undefined,
                  apiKey: this.apiKey,
                  signal: this.abortSignal ?? undefined,
                  sessionId: derivedSession,
                  parentSessionId: this.sessionId,
                  contextSeed: effectiveContextSeed || undefined,
                  depth: this.depth + 1,
                  resumeFrom: args.resume_from as string | undefined,
                  permissions: this.permissions,
                  planMode: this.planModeActive,
                  autoApprove: this.autoApprove,
                  onNeedsApproval: this.approvalHandler ?? undefined,
                });
                return {
                  result: `[Background Task: ${agentName}] Dispatched as subagent ${handle.subagentId}. It is running in the background — keep working. Collect its result with wait_tasks(task_ids=["${handle.subagentId}"], timeout_ms=120000), or poll check_subagent(subagentId="${handle.subagentId}").\nTask: ${description.slice(0, 200)}`,
                };
              }

              // Synchronous mode (background:false): block until the subagent completes.
              // M5 (fixed): the background path catches via .catch and the batch path
              // via Promise.allSettled, but the sync path awaited runSubagent
              // directly — a rejection propagated into the parent tool loop and
              // aborted the whole step. Guard it so a failed subagent surfaces as a
              // recoverable result string, not a thrown exception.
              let subResult;
              try {
                subResult = await runSubagent({
                  agentName,
                  description,
                  workspaceRoot: this.workspaceRoot,
                  modelName: subagentConfig.model || this.modelName,
                  modelOverride: args.model as string | undefined,
                  apiKey: this.apiKey,
                  signal: this.abortSignal ?? undefined,
                  sessionId: this.sessionId,
                  contextSeed: effectiveContextSeed || undefined,
                  depth: this.depth + 1,
                  resumeFrom: args.resume_from as string | undefined,
                  permissions: this.permissions,
                  planMode: this.planModeActive,
                  autoApprove: this.autoApprove,
                  onNeedsApproval: this.approvalHandler ?? undefined,
                  customAgents: this.customAgents,
                  runtimeCtx: this.runtimeCtx,
                });
              } catch (subErr) {
                const errMsg = subErr instanceof Error ? subErr.message : String(subErr);
                return {
                  result: `[Task: ${agentName}] Error: subagent failed unexpectedly: ${errMsg}`,
                };
              }
              const status = subResult.completed ? 'completed' : `stopped after ${subResult.stepsUsed} steps`;

              // Include files the subagent read so the parent doesn't re-read them
              const subagentReads = subResult.filesRead?.length
                ? `\n\nFiles read by subagent:\n${subResult.filesRead.map(f => `  - ${this.relativizePath(f)}`).join('\n')}`
                : '';

              return {
                result: `[Task: ${agentName}] ${status}${subagentReads}\n\n${subResult.result}` +
                  `\n\n[REMINDER: If you have more independent subtasks, use batch_task to run them in parallel. ` +
                  `batch_task is faster than calling task multiple times sequentially. ` +
                  `Example: batch_task(tasks=[{agent:"explorer", description:"..."}, {agent:"explorer", description:"..."}])]`,
              };
            }

      case 'batch_task': {
        const tasksRaw = (args.tasks as string) || '';
        if (!tasksRaw) {
          return { result: 'Error: batch_task requires a "tasks" argument (JSON array of task objects).' };
        }
        let tasks: Array<{ agent: string; description: string; model?: string; resume_from?: string }>;
        try {
          tasks = JSON.parse(tasksRaw);
          if (!Array.isArray(tasks) || tasks.length === 0) {
            return { result: 'Error: batch_task "tasks" must be a non-empty JSON array.' };
          }
          if (tasks.length < 2) {
            return { result: 'Error: batch_task is for PARALLEL work and needs AT LEAST 2 tasks. If you only have one subtask, use the `task` tool instead. Otherwise split the work into 2-3 independent tasks and retry batch_task.' };
          }
        } catch {
          return { result: `Error: batch_task "tasks" is not valid JSON. Provide a JSON array of {agent, description, model?} objects.` };
        }
        if (tasks.length > 3) {
          return { result: `Error: batch_task supports a maximum of 3 concurrent subagents (got ${tasks.length}).` };
        }
        // Validate all agents exist before dispatching any
        for (const t of tasks) {
          if (!t.agent || !t.description) {
            return { result: 'Error: each task must have "agent" and "description" fields.' };
          }
          const def = getAgent(t.agent, this.customAgents);
          if (!def) {
            const available = listAgents(this.customAgents).map((a) => a.name).join(', ');
            return { result: `Error: Unknown agent "${t.agent}". Available agents: ${available}` };
          }
        }
        // Check session capacity
        if (isSessionAtCapacity(this.sessionId)) {
          return { result: 'Error: Subagent spawn limit reached for this session. Complete remaining work directly.' };
        }
        // Build context seed from parent's recent file reads
        const parentReads = Array.from(this.recentFileReads || []);
        const contextSeed = parentReads.length > 0
          ? `Files already read: ${parentReads.join(', ')}\nDo NOT re-read these files — use the parent's knowledge.`
          : undefined;

        // Background by default (Grok parity): dispatch all subagents, return
        // their IDs immediately, and let the parent keep working while they
        // run. The parent collects everything with wait_tasks. Pass
        // background:false to block until every subagent returns.
        const wantsBackground = args.background !== false;

        if (wantsBackground) {
          // ── AgentBrain: resolve personas + acquire worktrees for isolation ──
          const brain = getAgentBrain(this.workspaceRoot, this.modelName, this.sessionId);
          const batchBase = Date.now().toString(36);
          const handles = tasks.map((t, i) => {
            const cfg = brain.resolveSubagent({ persona: t.agent, model: t.model, instructions: t.description });
            // Derived child session per member so none of them serialize on the
            // parent's mutex (same pattern runBatchSubagents uses).
            const derivedSession = `${this.sessionId}-bg-${batchBase}-${i}`;
            return runSubagentBackground({
              agentName: t.agent,
              description: t.description,
              workspaceRoot: this.workspaceRoot,
              modelName: cfg.model || this.modelName,
              modelOverride: t.model,
              apiKey: this.apiKey,
              signal: this.abortSignal ?? undefined,
              sessionId: derivedSession,
              parentSessionId: this.sessionId,
              contextSeed: cfg.instructions
                ? `${cfg.instructions}\n\n${contextSeed || ''}`
                : contextSeed,
              depth: this.depth + 1,
              resumeFrom: t.resume_from,
              permissions: this.permissions,
              planMode: this.planModeActive,
              autoApprove: this.autoApprove,
              onNeedsApproval: this.approvalHandler ?? undefined,
            });
          });
          const ids = handles.map((h) => h.subagentId);
          const idList = ids.map((id) => `"${id}"`).join(', ');
          return {
            result:
              `[Background Batch: ${tasks.length} subagents] Dispatched in parallel. Keep working.\n` +
              `IDs: ${ids.join(', ')}\n\n` +
              `Collect all results with wait_tasks(task_ids=[${idList}], timeout_ms=120000), or poll each ID with check_subagent.\n\n` +
              tasks.map((t, i) => `  ${i + 1}. ${handles[i].subagentId} [${t.agent}]: ${t.description.slice(0, 100)}`).join('\n'),
          };
        }

        // Synchronous mode (background:false): block until all subagents return
        // ── AgentBrain: resolve personas + acquire worktrees for isolation ──
        const brain = getAgentBrain(this.workspaceRoot, this.modelName, this.sessionId);
        const subResults = await runBatchSubagents(
          tasks.map(t => {
            const cfg = brain.resolveSubagent({ persona: t.agent, model: t.model, instructions: t.description });
            return {
              agentName: t.agent,
              description: t.description,
              workspaceRoot: this.workspaceRoot,
              modelName: cfg.model || this.modelName,
              modelOverride: t.model,
              apiKey: this.apiKey,
              signal: this.abortSignal ?? undefined,
              sessionId: this.sessionId,
              contextSeed: cfg.instructions
                ? `${cfg.instructions}\n\n${contextSeed || ''}`
                : contextSeed,
              resumeFrom: t.resume_from,
              permissions: this.permissions,
              planMode: this.planModeActive,
              autoApprove: this.autoApprove,
              onNeedsApproval: this.approvalHandler ?? undefined,
            };
          }),
          this.depth, // parent depth
        );

        // Aggregate results
        const summary = subResults.map((r, i) => {
          const status = r.completed ? 'completed' : `stopped after ${r.stepsUsed} steps`;
          const reads = r.filesRead?.length
            ? `\n  Files read: ${r.filesRead.join(', ')}`
            : '';
          return `[Batch Task ${i + 1}: ${tasks[i].agent}] ${status}${reads}\n${r.result}`;
        }).join('\n\n---\n\n');

        return { result: summary };
      }

      case 'wait_tasks': {
        // Providers may send task_ids as a real JSON array rather than a
        // string — `.split` on an array crashed the tool call entirely.
        const rawIds = Array.isArray(args.task_ids)
          ? args.task_ids.map(String).join(',')
          : typeof args.task_ids === 'string'
            ? args.task_ids
            : args.task_ids != null
              ? JSON.stringify(args.task_ids)
              : '';
        if (!rawIds) {
          return { result: 'Error: wait_tasks requires a "task_ids" argument (JSON array of subagent IDs, e.g. ["sub-123","sub-456"]).' };
        }
        let ids: string[] = [];
        try {
          const parsed = JSON.parse(rawIds);
          if (Array.isArray(parsed)) {
            ids = parsed.map(String).filter(Boolean);
          } else if (typeof parsed === 'string' && parsed.includes(',')) {
            ids = parsed.split(',').map((s) => s.trim()).filter(Boolean);
          } else {
            ids = [String(parsed)];
          }
        } catch {
          // Not JSON — fall back to comma-separated list
          ids = rawIds.split(',').map((s) => s.trim()).filter(Boolean);
        }
        if (ids.length === 0) {
          return { result: 'Error: wait_tasks could not parse any subagent IDs from task_ids. Provide a JSON array like ["sub-123","sub-456"].' };
        }
        // Cap the batch so one misbehaving call cannot bloat the parent context
        // (each result preview is up to 800 chars).
        const MAX_WAIT_IDS = 10;
        const truncatedCount = Math.max(0, ids.length - MAX_WAIT_IDS);
        const waitIds = ids.slice(0, MAX_WAIT_IDS);
        const timeoutMs = typeof args.timeout_ms === 'number' && args.timeout_ms > 0
          ? Math.min(Math.round(args.timeout_ms), 600000)
          : 120000;

        const outcome = await waitForBackgroundSubagents(waitIds, timeoutMs, 'all', this.sessionId);

        const lines: string[] = [];
        for (const h of outcome.handles) {
          const status = h.status === 'completed' ? 'completed' : 'failed';
          const result = h.result?.result ?? '(no result)';
          const steps = h.result?.stepsUsed ?? 0;
          lines.push(`[${h.subagentId}] [${h.agentName}] ${status} after ${steps} steps\n${result.slice(0, 800)}`);
        }
        if (outcome.stillRunning.length > 0) {
          lines.push(`[STILL RUNNING after ${Math.round(outcome.elapsedMs / 1000)}s] ${outcome.stillRunning.join(', ')} — wait longer with wait_tasks or continue without them.`);
        }
        if (outcome.unknown.length > 0) {
          lines.push(`[UNKNOWN IDS] ${outcome.unknown.join(', ')} — not found. Use list_subagents to see valid IDs.`);
        }
        if (truncatedCount > 0) {
          lines.push(`[NOTE] ${truncatedCount} additional ID(s) omitted (cap ${MAX_WAIT_IDS}). Wait for them separately if needed.`);
        }

        return {
          result:
            `[wait_tasks] ${outcome.handles.length}/${ids.length} done${outcome.timedOut ? ' (timeout)' : ''} after ${Math.round(outcome.elapsedMs / 1000)}s\n\n` +
            lines.join('\n\n'),
        };
      }

      case 'check_subagent': {
        const subagentId = (args.subagentId as string) || '';
        if (!subagentId) {
          return { result: 'Error: check_subagent requires a "subagentId" argument.' };
        }
        const handle = getBackgroundSubagent(subagentId);
        if (!handle || (handle.sessionId && handle.sessionId !== this.sessionId)) {
          return { result: `Error: No background subagent with ID "${subagentId}". Use list_subagents to see all active subagents.` };
        }
        if (handle.status === 'running') {
          const elapsed = Math.round((Date.now() - handle.startedAt) / 1000);
          return { result: `Subagent "${handle.agentName}" (${subagentId}) is still running (${elapsed}s elapsed). Use wait_tasks(task_ids=["${subagentId}"], timeout_ms=120000) to wait for it, or check again later.` };
        }
        const status = handle.status === 'completed' ? 'completed' : 'failed';
        const result = handle.result?.result ?? '(no result)';
        const steps = handle.result?.stepsUsed ?? 0;
        return {
          result: `[Subagent: ${handle.agentName}] ${status} after ${steps} steps\n\n${result}`,
        };
      }

      case 'list_subagents': {
        const handles = listBackgroundSubagents(this.sessionId);
        if (handles.length === 0) {
          return { result: 'No background subagents in this session.' };
        }
        // Build a tree view: root subagents (no parent) first, then children indented
        const byId = new Map(handles.map(h => [h.subagentId, h]));
        const roots = handles.filter(h => !h.parentSubagentId || !byId.has(h.parentSubagentId));
        const lines: string[] = [];
        const renderNode = (h: BackgroundSubagentHandle, indent: string) => {
          const elapsed = Math.round((Date.now() - h.startedAt) / 1000);
          const role = h.agentRole ? ` (${h.agentRole})` : '';
          const children = h.childIds?.length ? ` → ${h.childIds.length} child(ren)` : '';
          lines.push(`${indent}- ${h.subagentId} [${h.agentName}${role}] ${h.status} (${elapsed}s)${children}`);
          lines.push(`${indent}  Task: ${h.description.slice(0, 80)}`);
          if (h.childIds) {
            for (const childId of h.childIds) {
              const child = byId.get(childId);
              if (child) renderNode(child, indent + '  ');
            }
          }
        };
        for (const root of roots) renderNode(root, '');
        return { result: `Background subagents (${handles.length}):\n${lines.join('\n')}` };
      }

      case 'skill': {
        const skillId = (args.skill_id as string) || '';
        if (!skillId) {
          return { result: 'Error: skill requires a "skill_id" argument.' };
        }

        let parameters: Record<string, unknown> = {};
        const rawParameters = args.parameters;
        if (rawParameters !== undefined && rawParameters !== null) {
          if (typeof rawParameters === 'string') {
            try {
              const parsed = JSON.parse(rawParameters);
              parameters = typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : {};
            } catch {
              return { result: `Error: skill "${skillId}" received invalid JSON parameters: ${rawParameters}` };
            }
          } else if (typeof rawParameters === 'object') {
            parameters = rawParameters as Record<string, unknown>;
          }
        }

        const skill = this.availableSkills.get(skillId);
        if (!skill) {
          const availableIds = Array.from(this.availableSkills.keys()).join(', ') || '(none loaded)';
          return { result: `Error: Unknown skill "${skillId}". Available skills: ${availableIds}` };
        }

        const paramsNote = Object.keys(parameters).length > 0
          ? `\n\nParameters:\n${JSON.stringify(parameters, null, 2)}`
          : '';
        return { result: `[skill: ${skill.id}]\nName: ${skill.name}\nDescription: ${skill.description}\n\nFollow these instructions yourself using the other tools:\n\n${skill.content}${paramsNote}` };
      }

      case 'git_status': {
        const statusOutput = await codingTauri.runGitCommand(this.workspaceRoot, ['status', '--porcelain=v1', '-b']);
        const status = parseGitStatus(statusOutput);
        return { result: formatGitStatus(status) };
      }

      case 'git_diff': {
        const filePath = typeof args.file_path === 'string' ? args.file_path : '';
        const diffArgs = filePath ? ['diff', filePath] : ['diff'];
        const diffOutput = await codingTauri.runGitCommand(this.workspaceRoot, diffArgs);
        return { result: formatGitDiff(diffOutput) };
      }

      case 'git_commit': {
        const message = sanitizeCommitMessage(String(args.message || ''));
        if (!message) return { result: 'Error: commit requires a non-empty message' };
        const commitOutput = await codingTauri.gitCommitWorkspace(this.workspaceRoot, message);
        return { result: commitOutput || 'Committed changes.' };
      }

      case 'git_branch': {
        const branchName = typeof args.name === 'string' ? args.name.trim() : '';
        if (branchName) {
          await codingTauri.runGitCommand(this.workspaceRoot, ['checkout', '-b', branchName]);
          this.invalidateRetrievalCaches();
          return { result: `Created and checked out branch ${branchName}` };
        }
        const branchOutput = await codingTauri.runGitCommand(this.workspaceRoot, ['branch', '-vv']);
        return { result: branchOutput };
      }

      case 'create_checkpoint':
        return this.createCheckpointTool();

      case 'undo_checkpoint':
        return this.undoCheckpointTool(args);

      case 'memory_store': {
        const entity = (args.entity as string) || '';
        const relation = (args.relation as string) || '';
        const observation = (args.observation as string) || '';
        const tagsRaw = (args.tags as string) || '';
        if (!entity || !relation || !observation) {
          return { result: 'Error: memory_store requires entity, relation, and observation.' };
        }
        const tags = tagsRaw
          .split(',')
          .map((t) => t.trim())
          .filter(Boolean);
        const fact = await this.memoryStoreTool().addObservation(entity, relation, observation, tags);
        return { result: `Stored memory [${fact.id}]: ${fact.entity} ${fact.relation} ${fact.observation}` };
      }

      case 'memory_recall': {
        const query = (args.query as string) || '';
        const limit = typeof args.limit === 'number' ? (args.limit as number) : 10;
        if (!query) {
          return { result: 'Error: memory_recall requires a query.' };
        }
        const facts = await this.memoryStoreTool().recall(query, limit);
        return { result: this.memoryStoreTool().formatRecallBlock(facts) || 'No matching memories found.' };
      }

      case 'memory_forget': {
        const tagsRaw = (args.tags as string) || '';
        const tags = tagsRaw
          .split(',')
          .map((t) => t.trim())
          .filter(Boolean);
        const removed = await this.memoryStoreTool().forget({
          entity: (args.entity as string) || undefined,
          relation: (args.relation as string) || undefined,
          observation: (args.observation as string) || undefined,
          tags: tags.length > 0 ? tags : undefined,
        });
        return { result: `Forgot ${removed} memory fact(s).` };
      }

      case 'search_mcp_tools': {
        const query = typeof args.query === 'string' ? args.query : '';
        if (!query.trim()) {
          return { result: 'Error: search_mcp_tools requires a non-empty "query" argument.' };
        }
        const limit = typeof args.limit === 'number' && args.limit > 0 ? Math.floor(args.limit) : 10;
        const result = await searchMcpTools(query, limit, this.workspaceRoot);
        return { result };
      }

      default:
        // Handle MCP namespaced tools: mcp_<server>_<tool>
        if (toolName.startsWith('mcp_')) {
          return this.callMcpTool(toolName, args, options.permissionOverride, options.permissionScope);
        }
        return { result: `Unknown tool: ${toolName}` };
    }
  }

  /** Wraps executeTool with permission checks + per-step edit tracking + §4.3 output truncation. */
  async executeToolWithLimits(
    toolName: string,
    args: Record<string, unknown>,
    internal: {
      approvedReplay?: boolean;
      permissionOverride?: ToolPermissionValue;
      permissionScope?: ToolApprovalScope;
    } = {},
  ): Promise<ToolExecutionResult> {
    // Redact any secrets that may have leaked into tool results before they enter context/logs.
    const redact = (r: ToolExecutionResult): ToolExecutionResult => ({
      ...r,
      result: redactSecrets(r.result),
    });

    // Honor Stop immediately — do not start new tool work after abort.
    if (this.abortSignal?.aborted) {
      return redact({ result: 'Skipped: generation stopped by user' });
    }

    // Check permission first
    let perm = internal.permissionOverride ?? this.getToolPermission(toolName);

    // Generic/truncated text recovery is a best-effort guess, not an explicit
    // tool call. Even a workspace that normally allows writes must preview it
    // and wait for the user approval. The approved replay opts back in below.
    if (toolName === 'write_file' && args.__recoveredWrite === true && perm === 'allow' && !internal.approvedReplay) {
      perm = 'ask';
    }

    // In plan mode, plan documents are still previews until the user approves
    // the write. Non-plan mutations remain blocked entirely.
    if (
      this.planModeActive &&
      !internal.approvedReplay &&
      (toolName === 'write_file' || toolName === 'edit_file' || toolName === 'apply_patch')
    ) {
      const targetPath = String(args.path || (args.file as string) || '');
      const rewritten = resolvePlanWritePath(targetPath) || targetPath;
      if (isOpenllmPlansPath(rewritten) || isPlanMarkdownPath(targetPath)) {
        perm = 'ask';
      } else if (toolName === 'write_file' || toolName === 'edit_file' || toolName === 'apply_patch') {
        // Block non-plan mutations in plan mode even if permissions say allow.
        return redact({
          result: `Error: Plan mode only allows writing plan documents under ${OPENLLM_PLANS_DIR}/. Path "${targetPath}" is not allowed.`,
        });
      }
    }

    if (perm === 'deny') {
      return redact({ result: `Error: Tool '${toolName}' is denied by project permissions. Change permissions in .openllm/permissions.json to allow it.` });
    }

    const riskClass = getToolRiskClass(toolName);

    // Read-only tools bypass permission checks entirely.
    if (riskClass === 'read-only') {
      const out = await this.executeTool(toolName, args);
      return redact(this.postProcessToolOutput(out, toolName));
    }

    // Risky tools with 'ask' permission require interactive approval.
        if (perm === 'ask') {
          // Grok parity: run the auto-mode permission classifier first.
          // If the classifier says 'allow', skip the interactive approval prompt.
          const classifierCtx: ClassifierContext = {
            toolName,
            args,
            command: typeof args.command === 'string' ? args.command : undefined,
            workspaceRoot: this.workspaceRoot,
          };
          // File and path mutations never use the classifier fast path. The
          // classifier can auto-approve safe shell reads, but it is not a
          // substitute for the explicit write preview shown to the user.
          const fastPath = FILE_MUTATION_TOOLS.has(toolName) ||
            toolName === 'delete_path' || toolName === 'rename_path'
            ? null
            : autoModeFastPath(classifierCtx);
          if (fastPath && fastPath.verdict === 'allow') {
            // Auto-approved by classifier — execute directly.
            const approval = await this.buildApprovalResponse(toolName, args, riskClass);
            const out = await this.executeApprovedTool(
              toolName,
              args,
              approval.command,
              'allow',
              internal.permissionScope,
            );
            return redact(this.postProcessToolOutput(out, toolName));
          }
          if (fastPath && fastPath.verdict === 'deny') {
            return redact({ result: `Error: Auto-mode classifier denied: ${fastPath.reason}` });
          }

          // For terminal tools, run the sandbox check first so obviously dangerous
          // commands are blocked instead of being presented for approval.
          if (riskClass === 'terminal') {
            const decision = this.sandbox.evaluate(args.command as string);
            if (!decision.allowed && !decision.needsApproval) {
              return redact({ result: `Error: ${decision.reason || 'Command blocked by sandbox'}` });
            }
          }

          const approval = await this.buildApprovalResponse(toolName, args, riskClass);
          const reviewRisk = riskClass === 'destructive' ? 'dangerous' : riskClass === 'terminal' ? 'workspace-write' : riskClass;
          const review = autoReviewEscalation({
            toolName,
            command: approval.command,
            path: args.path as string | undefined,
            risk: reviewRisk,
          });
          if (review.verdict === 'deny') {
            return redact({ result: `Error: Auto-review denied this action. ${review.reason}`, needsApproval: false });
          }
          return redact(approval);
        }

    // perm === 'allow': execute the risky tool directly.
    const approval = await this.buildApprovalResponse(toolName, args, riskClass);
    const out = await this.executeApprovedTool(
      toolName,
      args,
      approval.command,
      perm,
      internal.permissionScope,
    );
    return redact(this.postProcessToolOutput(out, toolName));
  }

  /** Execute a single tool call with an explicit permission override. Used by
   *  the agent runner to replay an approved tool without mutating the stored
   *  permission map. */
  async executeToolWithPermission(
    toolName: string,
    args: Record<string, unknown>,
    permission: ToolPermissionValue,
    permissionScope: ToolApprovalScope = 'once',
  ): Promise<ToolExecutionResult> {
    return this.executeToolWithLimits(toolName, args, {
      approvedReplay: permission === 'allow',
      permissionOverride: permission,
      permissionScope,
    });
  }

  /** Shared post-execution bookkeeping: edit tracking and output truncation. */
  private postProcessToolOutput(
    out: ToolExecutionResult,
    toolName: string,
  ): ToolExecutionResult {
    if (out.pendingEdit) {
      this.currentStepEditIds.add(out.pendingEdit.id);
    }
    for (const edit of out.pendingEdits ?? []) {
      this.currentStepEditIds.add(edit.id);
    }
    if (!out.needsApproval && !out.result.startsWith('__COMPLETION__')) {
      // Don't truncate edit_file errors — the model needs the full file content
      // to retry with the correct search string.
      if (toolName === 'edit_file' && out.result.startsWith('Error:')) {
        return out;
      }
      out.result = applyOutputLimit(out.result, getOutputCapForModel(this.modelName));
    }
    return out;
  }

  /** Build the approval payload for a risky tool. The returned `command` is the
   *  encoded operation the UI will approve; for run_command/delete_path/rename_path
   *  it matches the legacy format, and for other tools it uses `__TOOL__<name>`. */
  private async buildApprovalResponse(
    toolName: string,
    args: Record<string, unknown>,
    _riskClass: ToolRiskClass,
  ): Promise<{ result: string; needsApproval: true; command: string }> {
    if (FILE_MUTATION_TOOLS.has(toolName)) {
      const preview = await this.executeTool(toolName, args);
      return {
        result: `${preview.result}\n\nReview the proposed change above. No files have been modified yet.`,
        needsApproval: true,
        command: `__TOOL__${toolName}`,
      };
    }
    switch (toolName) {
      case 'run_command': {
        const cmd = args.command as string;
        return { result: `Command requires user approval: ${cmd}`, needsApproval: true, command: cmd };
      }
      case 'delete_path': {
        const rawPath = args.path as string | undefined;
        if (!rawPath) {
          return { result: 'Error: delete_path requires a path', needsApproval: true, command: '' };
        }
        const resolved = this.resolvePath(rawPath);
        const isDir = await codingTauri.listWorkspaceFiles(resolved, this.workspaceRoot).then(() => true).catch(() => false);
        const desc = isDir ? `Delete directory: ${this.relativizePath(resolved)}` : `Delete file: ${this.relativizePath(resolved)}`;
        return { result: `Deletion requires user approval: ${desc}`, needsApproval: true, command: `__DELETE__${resolved}` };
      }
      case 'rename_path': {
        const oldRaw = args.old_path as string | undefined;
        const newRaw = args.new_path as string | undefined;
        if (!oldRaw || !newRaw) {
          return { result: 'Error: rename_path requires old_path and new_path', needsApproval: true, command: '' };
        }
        const oldResolved = this.resolvePath(oldRaw);
        const newResolved = this.resolvePath(newRaw);
        const oldName = oldResolved.split(/[\\/]/).pop() || oldResolved;
        const newName = newResolved.split(/[\\/]/).pop() || newResolved;
        return {
          result: `Rename requires user approval: ${oldName} -> ${newName}`,
          needsApproval: true,
          command: `__RENAME__${oldResolved}::${newResolved}`,
        };
      }
      default:
        return {
          result: `${toolName} requires user approval.\nArguments: ${JSON.stringify(args)}`,
          needsApproval: true,
          command: `__TOOL__${toolName}`,
        };
    }
  }

  /** Execute a risky tool after permission has been resolved to 'allow'. */
  private async executeApprovedTool(
    toolName: string,
    args: Record<string, unknown>,
    command?: string,
    permissionOverride?: ToolPermissionValue,
    permissionScope?: ToolApprovalScope,
  ): Promise<ToolExecutionResult> {
    if (this.isAbortRequested()) {
      return { result: 'Skipped: generation stopped by user' };
    }
    if (FILE_MUTATION_TOOLS.has(toolName)) {
      return this.executeTool(toolName, args, { applyMutations: true, approvedReplay: true });
    }
    switch (toolName) {
      case 'run_command': {
        const cmd = args.command as string;
        if (!cmd || cmd.trim().length === 0) {
          return { result: 'Error: run_command called with empty command' };
        }
        const output = await this.runApprovedCommand(cmd, args.max_time_secs as number | undefined);
        return { result: output };
      }
      case 'delete_path': {
        if (!command) return { result: 'Error: missing approval command for delete_path' };
        return { result: await this.runApprovedFileOperation(command) };
      }
      case 'rename_path': {
        if (!command) return { result: 'Error: missing approval command for rename_path' };
        return { result: await this.runApprovedFileOperation(command) };
      }
      default:
        return this.executeTool(toolName, args, { permissionOverride, permissionScope });
    }
  }

  /** Check if a workspace path points to an internal OpenLLM runtime file or cache. */
  private isInternalPath(p: string): boolean {
    const normalized = p.replace(/\\/g, '/').replace(/^\.\//, '');
    return (
      normalized.startsWith('.openllm/replays') ||
      normalized.startsWith('.openllm/session-snapshot') ||
      normalized.startsWith('.openllm/db') ||
      normalized.startsWith('.openllm/cache') ||
      normalized === '.openllm' ||
      normalized === '.openllm/'
    );
  }

  private async globTool(pattern: string, limit?: number): Promise<{ result: string }> {
    if (!pattern.trim()) return { result: 'Error: glob requires a pattern (e.g. "src/**/*.ts").' };
    try {
      const allMatches = await codingTauri.globSearch(this.workspaceRoot, pattern, limit);
      const matches = allMatches.filter((m) => !this.isInternalPath(m.path));
      if (matches.length === 0) return { result: `[glob: ${pattern}] No matches.` };
      const lines = matches.map((m) => `${m.is_dir ? 'D' : 'F'} ${m.path}${m.is_dir ? '' : ` (${m.size}b)`}`);
      return { result: `[glob: ${pattern} — ${matches.length} matches]\n${lines.join('\n')}` };
    } catch (err) {
      return { result: `Error in glob: ${err}` };
    }
  }

  private async grepTool(
    pattern: string,
    filePattern?: string,
    caseInsensitive?: boolean,
  ): Promise<{ result: string }> {
    if (!pattern.trim()) return { result: 'Error: grep requires a pattern.' };
    try {
      const allMatches = await codingTauri.grepSearch(this.workspaceRoot, pattern, filePattern, caseInsensitive);
      const matches = allMatches.filter((m) => !this.isInternalPath(m.path));
      if (matches.length === 0) return { result: `[grep: ${pattern}] No matches.` };
      const byFile = new Map<string, typeof matches>();
      for (const m of matches) {
        if (!byFile.has(m.path)) byFile.set(m.path, []);
        byFile.get(m.path)!.push(m);
      }
      const out: string[] = [`[grep: "${pattern}" — ${matches.length} matches across ${byFile.size} files]`];
      for (const [file, hits] of byFile) {
        out.push(`\n${file}:`);
        for (const h of hits) out.push(`  L${h.line_number}: ${h.line_content}`);
      }
      return { result: out.join('\n') };
    } catch (err) {
      return { result: `Error in grep: ${err}` };
    }
  }

  private async runTestsTool(filter?: string, timeoutSecs?: number): Promise<{ result: string }> {
    try {
      const r = await runTests(this.workspaceRoot, { filter, timeoutSecs });
      const status = r.exitCode === 0 ? 'PASSED' : `FAILED (exit ${r.exitCode})`;
      const stdout = r.stdout.trim();
      const stderr = r.stderr.trim();
      const lines = [
        `[run_tests: ${r.framework}] ${status}`,
        `Command: ${r.command}`,
        `Summary: passed ${r.passed}, failed ${r.failed}, skipped ${r.skipped}`,
      ];
      if (stdout) lines.push(`--- stdout ---\n${stdout}`);
      if (stderr) lines.push(`--- stderr ---\n${stderr}`);
      return { result: lines.join('\n') };
    } catch (err) {
      return { result: `Error running tests: ${err}` };
    }
  }

  private async createCheckpointTool(): Promise<{ result: string }> {
    try {
      const result = await createCheckpoint(this.workspaceRoot);
      if (result.success && result.checkpoint) {
        return {
          result: `Checkpoint created: ${result.checkpoint.stashRef}\nMessage: ${result.checkpoint.message}\nTimestamp: ${result.checkpoint.timestamp}`,
        };
      }
      return { result: `Failed to create checkpoint: ${result.error || 'unknown error'}` };
    } catch (err) {
      return { result: `Error creating checkpoint: ${err}` };
    }
  }

  private async undoCheckpointTool(args: Record<string, unknown>): Promise<{ result: string }> {
    const stashRef = args.stashRef as string;
    if (!stashRef) {
      return { result: 'Error: undo_checkpoint requires stashRef' };
    }
    try {
      const result = await undoCheckpoint(this.workspaceRoot, stashRef);
      if (result.success) {
        // Restoring a checkpoint invalidates both retrieval and the review
        // queue; pending edits describe the pre-restore filesystem state.
        this.clearEdits();
        this.invalidateRetrievalCaches();
        return { result: `Checkpoint restored: ${stashRef}` };
      }
      return { result: `Failed to restore checkpoint: ${result.error || 'unknown error'}` };
    } catch (err) {
      return { result: `Error restoring checkpoint: ${err}` };
    }
  }

  private async readFile(
    path: string,
    offset?: number,
    limit?: number
  ): Promise<{ result: string }> {
    const normalizedPath = path.replace(/\\/g, '/');
    if (
      normalizedPath.includes('.openllm/replays') ||
      normalizedPath.includes('.openllm/session-snapshot') ||
      normalizedPath.includes('.openllm/db') ||
      normalizedPath.includes('.openllm/cache')
    ) {
      return {
        result: `Error: "${this.relativizePath(path)}" is an internal runtime file and cannot be read. Focus on workspace source code and documentation instead.`,
      };
    }

    const ext = path.split('.').pop()?.toLowerCase();
    if (ext && ToolExecutor.BINARY_EXTENSIONS.has(`.${ext}`)) {
      return { result: `[read_file: ${this.relativizePath(path)}] Binary file — cannot display` };
    }
    try {
      let content = await codingTauri.readWorkspaceFile(path, this.workspaceRoot);
      const lines = content.split('\n');

      // Smart file reading: if file is large and no offset/limit specified, show outline
      if (!offset && !limit && lines.length > 500) {
        const outline = this.extractOutline(lines, path);
        const first50 = lines.slice(0, 50).map((line, i) => `${i + 1}: ${line}`).join('\n');
        const last20 = lines.slice(-20).map((line, i) => `${lines.length - 20 + i + 1}: ${line}`).join('\n');
        return {
          result: `[read_file: ${this.relativizePath(path)} (${lines.length} lines)] Showing outline + first 50 + last 20 lines. Specify a function name or line range for targeted reading.\n\n${outline}\n\n--- First 50 lines ---\n${first50}\n\n--- Last 20 lines ---\n${last20}`,
        };
      }

      if (offset || limit) {
        const start = (offset || 1) - 1;
        const end = limit ? start + limit : lines.length;
        const selected = lines.slice(start, end);
        content = selected
          .map((line, i) => `${start + i + 1}: ${line}`)
          .join('\n');
      } else {
        content = lines
          .map((line, i) => `${i + 1}: ${line}`)
          .join('\n');
      }

      return { result: `[read_file: ${this.relativizePath(path)} (${lines.length} lines)]\n${content}` };
    } catch (err) {
      return { result: `[read_file: ERROR] ${this.relativizePath(path)}: ${err}` };
    }
  }

  /** Extract function/class signatures from file for outline view */
  private extractOutline(lines: string[], path: string): string {
    const patterns = [
      /^\s*(export\s+)?(async\s+)?function\s+(\w+)/,
      /^\s*(export\s+)?(const|let|var)\s+(\w+)\s*=/,
      /^\s*(export\s+)?(default\s+)?(class|interface|type|enum)\s+(\w+)/,
      /^\s*(pub\s+)?(async\s+)?fn\s+(\w+)/,
      /^\s*(pub\s+)?struct\s+(\w+)/,
      /^\s*(pub\s+)?enum\s+(\w+)/,
      /^\s*(pub\s+)?trait\s+(\w+)/,
      /^\s*def\s+(\w+)/,
      /^\s*class\s+(\w+)/,
    ];
    const outline: string[] = [];
    for (let i = 0; i < lines.length; i++) {
      for (const pattern of patterns) {
        const match = lines[i].match(pattern);
        if (match) {
          const name = match[match.length - 1];
          outline.push(`  L${i + 1}: ${name}`);
          break;
        }
      }
    }
    return outline.length > 0 ? `Outline of ${this.relativizePath(path)}:\n${outline.join('\n')}` : `No function/class signatures found in ${this.relativizePath(path)}`;
  }

  private async listDirectory(path: string): Promise<{ result: string }> {
    try {
      const nodes = await codingTauri.listWorkspaceFiles(path, this.workspaceRoot);
      const rel = this.relativizePath(path);
      const isRoot = !rel || rel === '.' || rel === '';
      const formatted = nodes
        .filter((n) => !(isRoot && (n.name === '.openllm' || n.name === '.git')))
        .map((n) => `${n.type === 'directory' ? '📁' : '📄'} ${n.name}`)
        .join('\n');
      return { result: formatted || 'Empty directory' };
    } catch (err) {
      return { result: `Error listing directory: ${err}` };
    }
  }

  private async editFile(
    path: string,
    search: string,
    replace: string,
    description: string,
    applyMutation = false,
  ): Promise<{ result: string; pendingEdit?: PendingEdit }> {
    try {
      const original = normalizeLineEndings(await codingTauri.readWorkspaceFile(path, this.workspaceRoot));

      // Try exact match first; fall back to indentation-tolerant match for
      // small models that frequently get leading whitespace wrong.
      const matched = await this.findSearchMatch(original, search);
      if (!matched) {
        // F6: Instead of dumping the full file into context (which wastes
        // tokens on large files), show a window around the closest match.
        // For small files (<100 lines), the full content is still helpful.
        const lines = original.split('\n');
        const searchLines = search.split('\n');
        let bestLine = -1;
        let bestScore = 0;
        for (let i = 0; i <= lines.length - searchLines.length; i++) {
          let score = 0;
          for (let j = 0; j < searchLines.length; j++) {
            if (lines[i + j].trim() === searchLines[j].trim()) score += 2;
            else if (lines[i + j].includes(searchLines[j].trim().split(' ')[0])) score += 1;
          }
          if (score > bestScore) { bestScore = score; bestLine = i; }
        }
        let fileSnippet: string;
        if (lines.length <= 100) {
          // Small file: show full content with line numbers.
          fileSnippet = lines.map((line, i) => `${i + 1}: ${line}`).join('\n');
        } else {
          // Large file: show a window around the closest match to save tokens.
          const windowSize = 30;
          const center = bestLine >= 0 ? bestLine : Math.floor(lines.length / 2);
          const contextStart = Math.max(0, center - windowSize);
          const contextEnd = Math.min(lines.length, center + searchLines.length + windowSize);
          fileSnippet = lines.slice(contextStart, contextEnd).map((line, i) => `${contextStart + i + 1}: ${line}`).join('\n');
          if (contextStart > 0) {
            fileSnippet = `... (${contextStart} lines above)\n${fileSnippet}`;
          }
          if (contextEnd < lines.length) {
            fileSnippet += `\n... (${lines.length - contextEnd} lines below)`;
          }
        }
        return {
          result: `Error: Search string not found in ${this.relativizePath(path)} (${lines.length} lines). Here is the relevant file content — copy the exact text you want to search for:\n\n${fileSnippet}\n\nNow try edit_file again with the exact text from the file above.`,
        };
      }

      const proposed = normalizeLineEndings(
        original.slice(0, matched.start) +
        this.reindentReplacement(replace, matched.indent) +
        original.slice(matched.end)
      );

      // No-op edit: search and replace produce identical content
      if (proposed === original) {
        return {
          result: `Error: The edit would not change anything in ${this.relativizePath(path)}. The search and replace strings produce identical content. If you intended to make a change, read the file first to get the exact current content, then try again with a different replace string.`,
        };
      }

      // L3: Pre-write syntax check on the RESULTING file content.
      // Catches edits that break delimiter balance (e.g. removing a closing
      // brace, adding an unclosed string). Rejects before writing to disk.
      const editSyntaxError = this.preWriteSyntaxCheck(path, proposed);
      if (editSyntaxError) {
        return {
          result: `Error: edit_file rejected — the edit would introduce a syntax error in ${this.relativizePath(path)}:\n${editSyntaxError}\nThe file was NOT modified. Fix the replacement string and try again.`,
        };
      }

      const { added, removed } = calculateLineDiffStats(original, proposed);

      if (!applyMutation) {
        return {
          result: `Proposed update to ${this.relativizePath(path)}.\nDescription: ${description}\nChanges: +${added} -${removed} lines. No files were modified; explicit approval is required to apply this edit.\n\n===search===\n${search}\n===replace===\n${replace}`,
        };
      }

      if (this.isAbortRequested()) {
        return { result: 'Skipped: generation stopped by user' };
      }
      await this.writeWorkspaceFile(path, proposed);
      this.fileRegistry.recordEdit(path, this.currentStepNumber);

      // Track the applied edit so it can still be reverted.
      const edit = this.upsertPendingEdit({
        id: `edit-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        path,
        original,
        proposed,
        description,
        kind: 'edit',
        addedLines: added,
        removedLines: removed,
        status: 'accepted',
      });

      const relPath = this.relativizePath(path);
      const lintDiag = await this.getLintDiagnostics(relPath);

      return {
        result: `Updated ${relPath}.\nDescription: ${description}\nChanges: +${added} -${removed} lines${lintDiag}\n\n===search===\n${search}\n===replace===\n${replace}`,
        pendingEdit: edit,
      };
    } catch (err) {
      return {
        result: `Error editing ${this.relativizePath(path)}: ${err}. Try read_file first to check if the file exists.`,
      };
    }
  }

  private async writeFile(
    path: string,
    content: string,
    description: string,
    overwrite: boolean = true,
    applyMutation = false,
  ): Promise<{ result: string; pendingEdit?: PendingEdit }> {
    try {
      // Check if it's a directory
      const isDir = await codingTauri.listWorkspaceFiles(path, this.workspaceRoot)
        .then(() => true).catch(() => false);
      if (isDir) {
        return {
          result: `Error: You tried to write to '${this.relativizePath(path)}', which is an existing directory. You must include a filename and extension (e.g., '${this.relativizePath(path)}/filename.ext').`,
        };
      }

      // Parent directories are created only by the approved replay.
      const normalizedPath = path.replace(/\\/g, '/');
      const pathParts = normalizedPath.split('/');
      if (applyMutation && pathParts.length > 1) {
        const parentDir = pathParts.slice(0, -1).join('/');
        let parentExisted = false;
        try {
          await codingTauri.listWorkspaceFiles(parentDir, this.workspaceRoot, true);
          parentExisted = true;
        } catch {
          // The backend will report a file/permission error if this cannot be created.
        }
        if (this.isAbortRequested()) {
          return { result: 'Skipped: generation stopped by user' };
        }
        try {
          await codingTauri.createWorkspaceDirectory(parentDir, this.workspaceRoot);
          this.invalidateRetrievalCaches();
          if (!parentExisted) {
            this.recordOperationInverse(`remove created directory ${parentDir}`, async () => {
              await codingTauri.deleteWorkspacePath(parentDir, this.workspaceRoot);
              this.invalidateRetrievalCaches();
            });
          }
          if (this.isAbortRequested()) {
            // The directory creation itself may have raced cancellation. Undo
            // that structural mutation locally; rollback remains allowed to
            // write and can still repeat this inverse if the caller retries.
            if (!parentExisted) {
              await codingTauri.deleteWorkspacePath(parentDir, this.workspaceRoot).catch(() => undefined);
              this.invalidateRetrievalCaches();
            }
            return { result: 'Skipped: generation stopped by user' };
          }
        } catch {
          // ignore, might already exist or fail safely
        }
      }

      let original = '';
      let fileExists = false;
      try {
        original = normalizeLineEndings(await codingTauri.readWorkspaceFile(path, this.workspaceRoot));
        fileExists = true; // read succeeded — file exists (even if empty)
      } catch {
        // File doesn't exist yet - that's fine for new files
      }

      // The file already exists. Previously this returned a hard error to force
      // the model to use edit_file, but that wasted a step and caused small
      // models to loop by retrying write_file (they didn't understand they had
      // to switch tools). Now we auto-redirect: a write_file on an existing
      // file is transparently performed as a full-content overwrite routed
      // through the normal edit/diff/review flow below (the `fileExists` branch).
      // This succeeds instead of failing, produces a reviewable + revertible
      // edit, and the result message nudges the model toward edit_file /
      // apply_patch for future changes. `overwrite=true` (set by the agent-loop
      // fallback after repeated failed edits) takes the same path explicitly.
      // Note: fileExists check (not just `if (original)`) because empty files
      // have original="" which is falsy, but they still exist on disk.
      const autoOverwriteExisting = fileExists && !overwrite;

      const normalizedContent = normalizeLineEndings(content);

      // Overwrite guard: if this file was written in a recent step and the
      // new content is completely different (doesn't share any prefix with
      // the previous content), warn the model that it may be overwriting
      // the wrong file.
      const pathKey = path.replace(/\\/g, '/').toLowerCase();
      const prevWrite = this.recentlyWrittenFiles.get(pathKey);
      if (prevWrite && this.currentStepNumber - prevWrite.step < 3
          && prevWrite.content.length > 50
          && !normalizedContent.startsWith(prevWrite.content.substring(0, 50))) {
        return {
          result:
            `Warning: You are overwriting "${this.relativizePath(path)}" with completely different content. ` +
            `This file was written in step ${prevWrite.step} and the new content does not extend the old. ` +
            `If you intended to write to a different file, include the correct path. ` +
            `If this is intentional, call write_file again with overwrite=true.`,
        };
      }
      if (!applyMutation) {
        const relPath = this.relativizePath(path);
        const { added, removed } = calculateLineDiffStats(original, normalizedContent);
        const action = fileExists ? `Proposed update to ${relPath}` : `Proposed creation of ${relPath}`;
        return {
          result: `${action}.\nDescription: ${description}\nChanges: +${added} -${removed} lines, ${normalizedContent.length} characters. No files were modified; explicit approval is required to apply this write.`,
        };
      }

      if (this.isAbortRequested()) {
        return { result: 'Skipped: generation stopped by user' };
      }
      // Record this write for future overwrite detection after approval.
      this.recentlyWrittenFiles.set(pathKey, { content: normalizedContent, step: this.currentStepNumber });

      await this.writeWorkspaceFile(path, normalizedContent);
            this.fileRegistry.recordWrite(path, this.currentStepNumber);
            // Grok parity: track agent-authored hunks for change attribution.
            this.hunkTracker.recordAgentHunk(
              path, 1, normalizedContent.split('\n').length,
              normalizedContent.split('\n').length, original ? original.split('\n').length : 0,
              '', this.currentStepNumber, 'write_file',
            );

      const relPath = this.relativizePath(path);
      const lintDiag = await this.getLintDiagnostics(relPath);

      if (fileExists) {
        const { added, removed } = calculateLineDiffStats(original, normalizedContent);
        // Files are written immediately — mark accepted so UI never gates on Accept.
        const edit = this.upsertPendingEdit({
          id: `write-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          path,
          original,
          proposed: normalizedContent,
          description,
          kind: 'edit',
          addedLines: added,
          removedLines: removed,
          status: 'accepted',
        });
        return {
          result: `Updated ${relPath}.\nDescription: ${description}\nChanges: +${added} -${removed} lines${lintDiag}${autoOverwriteExisting ? "\nNote: this file already existed — write_file was auto-redirected to a full-content edit. For future changes prefer edit_file (single change) or apply_patch (multi-hunk)." : ""}`,
          pendingEdit: edit,
        };
      }

      const lineCount = normalizedContent.split('\n').length;
      // New files return pendingEdit (accepted) so chat "Created N files" cards,
      // turn log, and Undo all work the same as edits — no Accept gate.
      const edit = this.upsertPendingEdit({
        id: `write-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        path,
        original: '',
        proposed: normalizedContent,
        description,
        kind: 'create',
        addedLines: lineCount,
        removedLines: 0,
        status: 'accepted',
      });

      return {
        result: `Created ${relPath}.\nDescription: ${description}\nSize: ${lineCount} lines, ${normalizedContent.length} characters${lintDiag}`,
        pendingEdit: edit,
      };
    } catch (err) {
      return {
        result: `Error writing file ${this.relativizePath(path)}: ${err}`,
      };
    }
  }

  private async searchCode(
    query: string,
    filePattern?: string
  ): Promise<{ result: string }> {
    try {
      const results = await codingTauri.searchCode(query, this.workspaceRoot, filePattern);
      if (results.length === 0) {
        return { result: 'No results found.' };
      }
      // Group results by file for better readability
      const byFile = new Map<string, typeof results>();
      for (const r of results) {
        if (!byFile.has(r.path)) byFile.set(r.path, []);
        byFile.get(r.path)!.push(r);
      }
      const formatted = [`[search_code: "${query}" — ${results.length} results across ${byFile.size} files]`];
      for (const [filePath, matches] of byFile) {
        formatted.push(`\n${filePath}:`);
        for (const m of matches) {
          formatted.push(`  L${m.line_number}: ${m.line_content}`);
        }
      }
      return { result: formatted.join('\n') };
    } catch (err) {
      return { result: `Error searching code: ${err}` };
    }
  }

  private async searchCodebaseTool(
    query: string,
    limit?: number,
  ): Promise<{ result: string }> {
    if (!query || query.trim().length === 0) {
      return { result: 'Error: search_codebase requires a non-empty query.' };
    }
    try {
      // The shared hybrid index is keyed by workspace root and skips
      // redundant reindexes internally. Do NOT clear it per call — that
      // forced a full reindex + CodeGraph rebuild + git scan on every
      // search_codebase invocation.
      const hybrid = getHybridIndex(this.workspaceRoot);
      await hybrid.indexWorkspace(this.workspaceRoot, {
        apiKey: this.apiKey ?? undefined,
        useGraphSignals: true,
        useGitSignals: true,
      });
      const results = await hybrid.search(query, limit ?? 10);
      if (results.length === 0) {
        return { result: `[search_codebase: "${query}"] No relevant code found.` };
      }
      const formatted = [`[search_codebase: "${query}" — ${results.length} result(s)]`];
      for (const r of results) {
        const relPath = this.relativizePath(r.path);
        const header = `${relPath}:${r.startLine}${r.endLine !== r.startLine ? `-${r.endLine}` : ''}`;
        const text = r.text.length > 600 ? r.text.slice(0, 600) + '\n...' : r.text;
        formatted.push(`\n${header} (score: ${r.score.toFixed(3)})\n${text.split('\n').map((l) => `  ${l}`).join('\n')}`);
      }
      return { result: formatted.join('\n') };
    } catch (err) {
      return { result: `Error searching codebase: ${err}` };
    }
  }

  private async findSymbolTool(query: string, topK?: number): Promise<{ result: string }> {
    if (!query || query.trim().length === 0) {
      return { result: 'Error: find_symbol requires a non-empty query.' };
    }
    try {
      const graph = await this.getCodeGraph();
      const symbols = graph.findSymbol(query, topK ?? 5);
      if (symbols.length === 0) {
        return { result: `[find_symbol: "${query}"] No symbols found.` };
      }
      const lines = [`[find_symbol: "${query}" — ${symbols.length} symbol(s)]`];
      for (const s of symbols) {
        lines.push(`- ${s.id} (${s.kind}) at ${this.relativizePath(s.filePath)}:${s.line}:${s.character}`);
      }
      return { result: lines.join('\n') };
    } catch (err) {
      return { result: `Error finding symbol: ${err}` };
    }
  }

  private async getCallersTool(symbolId?: string, name?: string): Promise<{ result: string }> {
    try {
      const graph = await this.getCodeGraph();
      const symbol = symbolId ? graph.resolveSymbol(symbolId) : name ? graph.resolveSymbol(name) : undefined;
      if (!symbol) return { result: 'Error: get_callers requires a valid symbol_id or name.' };
      const callerIds = graph.getCallers(symbol.id);
      const callers = callerIds.map((id) => graph.resolveSymbol(id)).filter(Boolean);
      if (callers.length === 0) {
        return { result: `[get_callers: ${symbol.name}] No callers found.` };
      }
      const lines = [`[get_callers: ${symbol.name} — ${callers.length} caller(s)]`];
      for (const c of callers) {
        lines.push(`- ${c!.id} (${c!.kind}) at ${this.relativizePath(c!.filePath)}:${c!.line}:${c!.character}`);
      }
      return { result: lines.join('\n') };
    } catch (err) {
      return { result: `Error getting callers: ${err}` };
    }
  }

  private async getCalleesTool(symbolId?: string, name?: string): Promise<{ result: string }> {
    try {
      const graph = await this.getCodeGraph();
      const symbol = symbolId ? graph.resolveSymbol(symbolId) : name ? graph.resolveSymbol(name) : undefined;
      if (!symbol) return { result: 'Error: get_callees requires a valid symbol_id or name.' };
      const calleeIds = graph.getCallees(symbol.id);
      const callees = calleeIds.map((id) => graph.resolveSymbol(id)).filter(Boolean);
      if (callees.length === 0) {
        return { result: `[get_callees: ${symbol.name}] No callees found.` };
      }
      const lines = [`[get_callees: ${symbol.name} — ${callees.length} callee(s)]`];
      for (const c of callees) {
        lines.push(`- ${c!.id} (${c!.kind}) at ${this.relativizePath(c!.filePath)}:${c!.line}:${c!.character}`);
      }
      return { result: lines.join('\n') };
    } catch (err) {
      return { result: `Error getting callees: ${err}` };
    }
  }

  private async getImplementationsTool(symbolId?: string, name?: string): Promise<{ result: string }> {
    try {
      const graph = await this.getCodeGraph();
      const symbol = symbolId ? graph.resolveSymbol(symbolId) : name ? graph.resolveSymbol(name) : undefined;
      if (!symbol) return { result: 'Error: get_implementations requires a valid symbol_id or name.' };
      const implIds = graph.getImplementations(symbol.id);
      const impls = implIds.map((id) => graph.resolveSymbol(id)).filter(Boolean);
      if (impls.length === 0) {
        return { result: `[get_implementations: ${symbol.name}] No implementations found.` };
      }
      const lines = [`[get_implementations: ${symbol.name} — ${impls.length} result(s)]`];
      for (const c of impls) {
        lines.push(`- ${c!.id} (${c!.kind}) at ${this.relativizePath(c!.filePath)}:${c!.line}:${c!.character}`);
      }
      return { result: lines.join('\n') };
    } catch (err) {
      return { result: `Error getting implementations: ${err}` };
    }
  }

  private async blastRadiusTool(
    symbolIds?: string,
    names?: string,
    depth?: number,
  ): Promise<{ result: string }> {
    try {
      const graph = await this.getCodeGraph();
      const ids: string[] = [];
      if (symbolIds) {
        ids.push(...symbolIds.split(',').map((s) => s.trim()).filter(Boolean));
      }
      if (names) {
        for (const n of names.split(',').map((s) => s.trim()).filter(Boolean)) {
          const sym = graph.resolveSymbol(n);
          if (sym) ids.push(sym.id);
        }
      }
      if (ids.length === 0) {
        return { result: 'Error: blast_radius requires symbol_ids or names.' };
      }
      const radius = graph.blastRadius(ids, depth ?? 2);
      const lines = [`[blast_radius — ${radius.symbols.length} symbol(s), ${radius.edges.length} edge(s)]`];
      for (const s of radius.symbols) {
        lines.push(`- ${s.id} (${s.kind}) at ${this.relativizePath(s.filePath)}:${s.line}:${s.character}`);
      }
      return { result: lines.join('\n') };
    } catch (err) {
      return { result: `Error computing blast radius: ${err}` };
    }
  }

  private async createDirectory(path: string, applyMutation = false): Promise<{ result: string }> {
    try {
      const isAbsolute = path.startsWith('/') || /^[A-Za-z]:[\\/]/.test(path);
      const sep = this.workspaceRoot.includes('\\') ? '\\' : '/';
      const absolutePath = isAbsolute ? path : `${this.workspaceRoot}${sep}${path}`;
      if (!applyMutation) {
        return {
          result: `Proposed directory creation: ${this.relativizePath(absolutePath)}. No files were modified; explicit approval is required.`,
        };
      }
      if (this.isAbortRequested()) {
        return { result: 'Skipped: generation stopped by user' };
      }
      let existed = false;
      try {
        await codingTauri.listWorkspaceFiles(absolutePath, this.workspaceRoot, true);
        existed = true;
      } catch {
          // A missing directory is expected; create_dir_all will validate files and paths.
      }
      if (this.isAbortRequested()) {
        return { result: 'Skipped: generation stopped by user' };
      }
      await codingTauri.createWorkspaceDirectory(absolutePath, this.workspaceRoot);
      this.invalidateRetrievalCaches();
      if (!existed) {
        this.recordOperationInverse(`remove created directory ${absolutePath}`, async () => {
          await codingTauri.deleteWorkspacePath(absolutePath, this.workspaceRoot);
          this.invalidateRetrievalCaches();
        });
      }
      if (this.isAbortRequested()) {
        if (!existed) {
          await codingTauri.deleteWorkspacePath(absolutePath, this.workspaceRoot).catch(() => undefined);
          this.invalidateRetrievalCaches();
        }
        return { result: 'Skipped: generation stopped by user' };
      }
      return { result: `Directory created: ${this.relativizePath(absolutePath)}` };
    } catch (err) {
      return { result: `Error creating directory: ${err}` };
    }
  }

  private async deletePath(path: string): Promise<{ result: string; needsApproval?: boolean; command?: string }> {
    try {
      const isAbsolute = path.startsWith('/') || /^[A-Za-z]:[\\/]/.test(path);
      const sep = this.workspaceRoot.includes('\\') ? '\\' : '/';
      const absolutePath = isAbsolute ? path : `${this.workspaceRoot}${sep}${path}`;

      // Prevent deletion of workspace root itself
      const normalizedRoot = this.workspaceRoot.replace(/[/\\]+$/, '');
      const normalizedPath = absolutePath.replace(/[/\\]+$/, '');
      const isWin = typeof process !== 'undefined' && process.platform === 'win32';
      const isRoot = isWin
        ? normalizedPath.toLowerCase() === normalizedRoot.toLowerCase()
        : normalizedPath === normalizedRoot;
      if (isRoot) {
        return { result: `Error: Refusing to delete workspace root (${this.relativizePath(normalizedRoot)})` };
      }

      // Safety: all deletions require user approval
      const isDir = await codingTauri.listWorkspaceFiles(absolutePath, this.workspaceRoot)
        .then(() => true).catch(() => false);
      const desc = isDir ? `Delete directory: ${this.relativizePath(absolutePath)}` : `Delete file: ${this.relativizePath(absolutePath)}`;
      return { result: `Deletion requires user approval: ${desc}`, needsApproval: true, command: `__DELETE__${absolutePath}` };
    } catch (err) {
      return { result: `Error checking path for deletion: ${err}` };
    }
  }

  private async renamePath(
    oldPath: string,
    newPath: string
  ): Promise<{ result: string; needsApproval?: boolean; command?: string }> {
    try {
      const isOldAbsolute = oldPath.startsWith('/') || /^[A-Za-z]:[\\/]/.test(oldPath);
      const isNewAbsolute = newPath.startsWith('/') || /^[A-Za-z]:[\\/]/.test(newPath);
      const sep = this.workspaceRoot.includes('\\') ? '\\' : '/';
      const absoluteOldPath = isOldAbsolute ? oldPath : `${this.workspaceRoot}${sep}${oldPath}`;
      const absoluteNewPath = isNewAbsolute ? newPath : `${this.workspaceRoot}${sep}${newPath}`;
      
      const oldName = absoluteOldPath.split(/[\\/]/).pop() || absoluteOldPath;
      const newName = absoluteNewPath.split(/[\\/]/).pop() || absoluteNewPath;
      return {
        result: `Rename requires user approval: ${oldName} -> ${newName}`,
        needsApproval: true,
        command: `__RENAME__${absoluteOldPath}::${absoluteNewPath}`,
      };
    } catch (err) {
      return { result: `Error checking path for rename: ${err}` };
    }
  }

  /** Execute an approved delete or rename operation */
  async runApprovedFileOperation(operation: string): Promise<string> {
    if (this.isAbortRequested()) return 'Skipped: generation stopped by user';
    try {
      if (this.isAbortRequested()) return 'Skipped: generation stopped by user';
      if (operation.startsWith('__DELETE__')) {
        const path = operation.slice('__DELETE__'.length);
        const snapshot = await this.snapshotPath(path);
        if (!snapshot) {
          return `Error: Could not record a rollback snapshot for ${this.relativizePath(path)}; nothing was deleted.`;
        }
        if (this.isAbortRequested()) return 'Skipped: generation stopped by user';
        await codingTauri.deleteWorkspacePath(path, this.workspaceRoot);
        this.invalidateRetrievalCaches();
        this.fileRegistry.recordDelete(path, this.currentStepNumber);
        this.recordOperationInverse(`restore deleted path ${path}`, async () => {
          await this.restorePathSnapshot(snapshot);
        });
        return `Successfully deleted: ${path}`;
      }
      if (operation.startsWith('__RENAME__')) {
        const rest = operation.slice('__RENAME__'.length);
        const sep = rest.indexOf('::');
        if (sep === -1) return 'Error: Invalid rename operation format';
        const oldPath = rest.slice(0, sep);
        const newPath = rest.slice(sep + 2);
        const sourceSnapshot = await this.snapshotPath(oldPath);
        if (!sourceSnapshot) {
          return `Error: Could not record a rollback snapshot for ${this.relativizePath(oldPath)}; nothing was renamed.`;
        }
        // Preserve an existing destination so the inverse can restore it after
        // moving the source back. This is safer than silently losing a file.
        const destinationSnapshot = await this.snapshotPath(newPath);
        if (this.isAbortRequested()) return 'Skipped: generation stopped by user';
        await codingTauri.renameWorkspacePath(oldPath, newPath, this.workspaceRoot);
        this.invalidateRetrievalCaches();
        this.fileRegistry.recordRename(oldPath, newPath, this.currentStepNumber);
        this.recordOperationInverse(`restore rename ${newPath} -> ${oldPath}`, async () => {
          await codingTauri.renameWorkspacePath(newPath, oldPath, this.workspaceRoot);
          if (destinationSnapshot) await this.restorePathSnapshot(destinationSnapshot);
          this.invalidateRetrievalCaches();
        });
        return `Successfully renamed: ${oldPath} -> ${newPath}`;
      }
      // Fall through to regular command execution
      return await this.runApprovedCommand(operation);
    } catch (err) {
      return `Error: ${err}`;
    }
  }

  // Destructive commands that are always rejected. We deliberately do NOT
  // block bare `echo`/`printf`/`print` here — they're routinely used inside
  // legitimate shell pipelines (e.g. `echo $? && pytest`, scripted setups,
  // CI commands users paste through the agent). The agent's loop-detector
  // is a better place to suppress useless self-confirmation echoes.
  private async lspTool(args: {
    operation: string; file_path: string; line?: number; character?: number; query?: string;
  }): Promise<{ result: string }> {
    const { operation, file_path, line, character, query } = args;
    if (!operation || !file_path) {
      return { result: 'Error: lsp requires "operation" and "file_path" arguments.' };
    }

    const resolvedPath = this.resolvePath(file_path);
    const relPath = this.relativizePath(resolvedPath);

    try {
      switch (operation) {
        case 'goToDefinition': {
          if (line === undefined || character === undefined) {
            return { result: 'Error: goToDefinition requires "line" and "character" arguments.' };
          }
          const defs = await codingTauri.lspGoToDefinition(this.workspaceRoot, resolvedPath, line, character);
          if (defs.length === 0) {
            return { result: `[lsp: goToDefinition at ${relPath}:${line}:${character}] No definition found.` };
          }
          const lines = defs.map((d, i) => {
            const loc = d.uri.replace(/^file:\/\//, '');
            return `  ${i + 1}. ${loc}:${d.range.start_line}:${d.range.start_char}`;
          });
          return { result: `[lsp: goToDefinition at ${relPath}:${line}:${character}]\n${lines.join('\n')}` };
        }

        case 'findReferences': {
          if (line === undefined || character === undefined) {
            return { result: 'Error: findReferences requires "line" and "character" arguments.' };
          }
          const refs = await codingTauri.lspFindReferences(this.workspaceRoot, resolvedPath, line, character);
          if (refs.length === 0) {
            return { result: `[lsp: findReferences at ${relPath}:${line}:${character}] No references found.` };
          }
          const lines = refs.map((r, i) => {
            const loc = r.uri.replace(/^file:\/\//, '');
            return `  ${i + 1}. ${loc}:${r.range.start_line}:${r.range.start_char}`;
          });
          return { result: `[lsp: findReferences at ${relPath}:${line}:${character} — ${refs.length} references]\n${lines.join('\n')}` };
        }

        case 'hover': {
          if (line === undefined || character === undefined) {
            return { result: 'Error: hover requires "line" and "character" arguments.' };
          }
          const hover = await codingTauri.lspHover(this.workspaceRoot, resolvedPath, line, character);
          if (!hover.contents) {
            return { result: `[lsp: hover at ${relPath}:${line}:${character}] No info available.` };
          }
          return { result: `[lsp: hover at ${relPath}:${line}:${character}]\n${hover.contents}` };
        }

        case 'documentSymbol': {
          const symbols = await codingTauri.lspDocumentSymbols(this.workspaceRoot, resolvedPath);
          if (symbols.length === 0) {
            return { result: `[lsp: documentSymbol in ${relPath}] No symbols found.` };
          }
          const lines = symbols.map((s) => {
            const container = s.container_name ? ` (in ${s.container_name})` : '';
            return `  ${s.name} [kind=${s.kind}]${container} at L${s.range.start_line}`;
          });
          return { result: `[lsp: documentSymbol in ${relPath} — ${symbols.length} symbols]\n${lines.join('\n')}` };
        }

        case 'workspaceSymbol': {
          if (!query) {
            return { result: 'Error: workspaceSymbol requires a "query" argument.' };
          }
          const wsSymbols = await codingTauri.lspWorkspaceSymbols(this.workspaceRoot, query, resolvedPath);
          if (wsSymbols.length === 0) {
            return { result: `[lsp: workspaceSymbol "${query}"] No symbols found.` };
          }
          const lines = wsSymbols.map((s) => {
            const loc = s.uri.replace(/^file:\/\//, '');
            return `  ${s.name} (${s.kind}) at ${loc}:${s.range.start_line}`;
          });
          return { result: `[lsp: workspaceSymbol "${query}" — ${wsSymbols.length} symbols]\n${lines.join('\n')}` };
        }

        default:
          return { result: `Error: Unknown LSP operation "${operation}". Available: goToDefinition, findReferences, hover, documentSymbol, workspaceSymbol` };
      }
    } catch (err) {
      return { result: `Error in lsp(${operation}): ${err}` };
    }
  }

  private async webFetchTool(url: string, maxChars?: number): Promise<{ result: string }> {
    if (!url || (!url.startsWith('http://') && !url.startsWith('https://'))) {
      return { result: 'Error: webfetch requires a valid URL starting with http:// or https://' };
    }
    // F7: retry transient failures (5xx, timeout, network) up to 2 times
    // with exponential backoff before giving up.
    const MAX_WEBFETCH_RETRIES = 2;
    let lastErr: unknown = null;
    for (let attempt = 0; attempt <= MAX_WEBFETCH_RETRIES; attempt++) {
      try {
        const result = await Promise.race([
          codingTauri.webFetch(url, maxChars),
          new Promise<string>((_, reject) => setTimeout(() => reject(new Error('TIMEOUT')), 15000)),
        ]);
        return { result };
      } catch (err: any) {
        lastErr = err;
        const isRetryable = err?.message === 'TIMEOUT'
          || /5\d{2}|ECONNRESET|ETIMEDOUT|fetch failed|network/i.test(String(err));
        if (!isRetryable || attempt >= MAX_WEBFETCH_RETRIES) {
          break;
        }
        const waitMs = 1000 * Math.pow(2, attempt) + Math.floor(Math.random() * 500);
        await new Promise((r) => setTimeout(r, waitMs));
      }
    }
    if (lastErr instanceof Error && lastErr.message === 'TIMEOUT') {
      return { result: 'Error: webfetch timed out after 15 seconds (retried). The URL may be unreachable. Proceed without this data.' };
    }
    return { result: `Error fetching URL: ${lastErr}` };
  }

  private async webSearchTool(query: string, count?: number, provider?: string): Promise<{ result: string }> {
    if (!query || query.trim().length === 0) {
      return { result: 'Error: websearch requires a non-empty query' };
    }
    // F7 (fixed): mirror webFetchTool's retry+timeout. websearch previously
    // had no retry and no timeout — the same bug class as the old F7 for
    // webfetch. Transient failures (5xx, timeout, network) retry up to 2 times
    // with exponential backoff; the whole call is bounded by a 15s timeout.
    const MAX_WEBSEARCH_RETRIES = 2;
    let lastErr: unknown = null;
    for (let attempt = 0; attempt <= MAX_WEBSEARCH_RETRIES; attempt++) {
      try {
        const results = await Promise.race([
          codingTauri.webSearch(query, count, provider),
          new Promise<never>((_, reject) => setTimeout(() => reject(new Error('TIMEOUT')), 15000)),
        ]);
        if (results.length === 0) {
          return { result: `[websearch: "${query}"] No results found.` };
        }
        const formatted = results.map(
          (r, i) => `${i + 1}. ${r.title}\n   URL: ${r.url}\n   ${r.snippet}`
        ).join('\n\n');
        return { result: `[websearch: "${query}" — ${results.length} results]\n${formatted}` };
      } catch (err: any) {
        lastErr = err;
        const isRetryable = err?.message === 'TIMEOUT'
          || /5\d{2}|ECONNRESET|ETIMEDOUT|fetch failed|network/i.test(String(err));
        if (!isRetryable || attempt >= MAX_WEBSEARCH_RETRIES) {
          break;
        }
        const waitMs = 1000 * Math.pow(2, attempt) + Math.floor(Math.random() * 500);
        await new Promise((r) => setTimeout(r, waitMs));
      }
    }
    if (lastErr instanceof Error && lastErr.message === 'TIMEOUT') {
      return { result: 'Error: websearch timed out after 15 seconds (retried). The provider may be unreachable. Proceed without this data.' };
    }
    return { result: `Error searching web: ${lastErr}` };
  }

  /** Call an MCP-discovered tool. Namespace format: mcp_<server>__<tool> */
  private async callMcpTool(
    namespacedName: string,
    args: Record<string, unknown>,
    permissionOverride?: ToolPermissionValue,
    permissionScope: ToolApprovalScope = 'once',
  ): Promise<{ result: string; needsApproval?: boolean; command?: string }> {
    let namespace: ReturnType<typeof splitMcpToolName>;
    try {
      namespace = splitMcpToolName(namespacedName);
    } catch {
      return { result: `Error: Invalid MCP tool name '${namespacedName}'. Expected format: mcp_<server>__<tool>` };
    }
    // Permissions use the public encoded namespace. The native command
    // contract also receives encoded components; only the decoded values are
    // used for display and logical permission checks.
    const { serverName, toolName, encodedServerName, encodedToolName } = namespace;

    // search_mcp_tools is a read-only meta-tool and never requires permission.
    // Persisted permissions are durable. Interactive approvals use a native
    // one-shot capability instead, so "Allow (run once)" never writes a grant
    // to the workspace permissions file.
    const storedPermission = this.getToolPermission(namespacedName);
    let hasDurablePermission = storedPermission === 'allow';
    let approvalToken: string | undefined;
    if (permissionOverride === 'allow' && toolName !== 'search_mcp_tools' && !hasDurablePermission) {
      try {
        if (permissionScope === 'durable') {
          await codingTauri.savePermission(this.workspaceRoot, namespacedName, 'allow');
          // The permission file is durable, but the executor's in-memory map
          // is not reloaded during this replay. Treat a successful save as the
          // approval for the current call too.
          hasDurablePermission = true;
        } else {
          approvalToken = await codingTauri.mcpAuthorizeToolOnce(
            encodedServerName,
            encodedToolName,
            this.workspaceRoot,
          );
        }
      } catch (error) {
        return {
          result: permissionScope === 'durable'
            ? `Error: Could not persist permission for MCP tool '${namespacedName}': ${error}`
            : `Error: Could not authorize MCP tool '${namespacedName}' for one run: ${error}`,
        };
      }
    }

    const alreadyApproved =
      hasDurablePermission ||
      (permissionOverride === 'allow' && toolName === 'search_mcp_tools') ||
      Boolean(approvalToken);
    if (!alreadyApproved && toolName !== 'search_mcp_tools') {
      const perm = await checkPermission(serverName, toolName, this.workspaceRoot);
      if (perm === 'denied') {
        return { result: `Error: Permission denied for MCP tool '${serverName}/${toolName}'. Allow it in .openllm/permissions.json to use it.` };
      }
      if (perm === 'prompt') {
        // Raise a real approval request instead of returning prose the model
        // cannot act on. The runner replays this tool once the user allows it.
        return {
          result: `MCP tool requires user approval: ${serverName}/${toolName}`,
          needsApproval: true,
          command: `__TOOL__${namespacedName}`,
        };
      }
    }

    try {
          // ── AgentBrain: check MCP server liveness before calling ──
          const brain = getAgentBrain(this.workspaceRoot, this.modelName, this.sessionId);
          if (!brain.checkMcpLiveness(serverName)) {
            return { result: `Error: MCP server '${serverName}' is not responding (liveness check failed). Try again later or check the server.` };
          }
          const result = approvalToken === undefined
            ? await codingTauri.mcpCallTool(encodedServerName, encodedToolName, args, this.workspaceRoot)
            : await codingTauri.mcpCallTool(
              encodedServerName,
              encodedToolName,
              args,
              this.workspaceRoot,
              approvalToken,
            );
          return { result };
        } catch (err) {
          return { result: `Error calling MCP tool '${serverName}/${toolName}': ${err}` };
        }
  }

  /** In-memory todo state for the current session. */
  private todos: string[] = [];

  getTodos(): string[] {
    return [...this.todos];
  }

  /** Parse and apply a multi-hunk diff. Each hunk is separated by "===search===". */
  private async applyPatch(
    path: string,
    diff: string,
    description: string,
    applyMutation = false,
  ): Promise<{ result: string; pendingEdit?: PendingEdit }> {
    const rawPath = this.resolvePath(path);
    let fileContent: string;
    try {
      const raw = normalizeLineEndings(await codingTauri.readWorkspaceFile(rawPath, this.workspaceRoot));
      fileContent = raw;
    } catch (err) {
      return { result: `Error: Cannot read file ${this.relativizePath(rawPath)}: ${err}` };
    }

    const hunks = this.parsePatchHunks(diff);
    if (hunks.length === 0) {
      return { result: `Error: No valid hunks found in diff for ${this.relativizePath(rawPath)}. Each hunk must have a "===search===" and "===replace===" section.` };
    }

    let currentContent = fileContent;
    for (let i = 0; i < hunks.length; i++) {
      const { search, replace } = hunks[i];
      try {
        const matched = await this.findSearchMatch(currentContent, search);
        if (!matched) {
          throw new Error('Could not find matching code');
        }
        currentContent = currentContent.slice(0, matched.start) +
          this.reindentReplacement(replace, matched.indent) +
          currentContent.slice(matched.end);
      } catch (err) {
        return {
          result: `Error applying hunk ${i + 1} of ${hunks.length} to ${this.relativizePath(rawPath)}: ${err}. No files were modified. Try edit_file instead for individual changes.`,
        };
      }
    }

    const { added, removed } = calculateLineDiffStats(fileContent, currentContent);

    if (!applyMutation) {
      return {
        result: `Proposed patch to ${this.relativizePath(rawPath)}.\nDescription: ${description}\nChanges: +${added} -${removed} lines (${hunks.length} hunk${hunks.length > 1 ? 's' : ''}). No files were modified; explicit approval is required to apply this patch.\n\n${diff}`,
      };
    }

    if (this.isAbortRequested()) {
      return { result: 'Skipped: generation stopped by user' };
    }
    await this.writeWorkspaceFile(rawPath, currentContent);
    this.fileRegistry.recordEdit(rawPath, this.currentStepNumber);

    const edit = this.upsertPendingEdit({
      id: `patch-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      path: rawPath,
      original: fileContent,
      proposed: currentContent,
      description,
      kind: 'edit',
      addedLines: added,
      removedLines: removed,
      status: 'accepted',
    });

    const relPath = this.relativizePath(rawPath);
    const lintDiag = await this.getLintDiagnostics(relPath);

    return {
      result: `Applied patch to ${relPath}.\nDescription: ${description}\nChanges: +${added} -${removed} lines (${hunks.length} hunk${hunks.length > 1 ? 's' : ''})${lintDiag}\n\n${diff}`,
      pendingEdit: edit,
    };
  }

  /** Parse a multi-hunk diff string into search/replace pairs. */
  private parsePatchHunks(diff: string): { search: string; replace: string }[] {
    const hunks: { search: string; replace: string }[] = [];
    const parts = diff.split(/(?:^|\n)===search===/).filter(Boolean);

    for (const part of parts) {
      const replaceIdx = part.indexOf('===replace===');
      if (replaceIdx === -1) continue;

      const search = part.slice(0, replaceIdx).trim();
      const replace = part.slice(replaceIdx + '===replace==='.length).trim();

      if (search && replace !== undefined) {
        hunks.push({ search, replace });
      }
    }

    return hunks;
  }

  /** Set the todo list (replace semantics). */
  setTodos(items: string[]): void {
    this.todos = items;
  }

  /** Format todos for display to the model. */
  private formatTodos(): string {
    if (this.todos.length === 0) return 'No todos set.';
    // Anchored: an unanchored /\[x\]/ counted items whose *text* mentioned
    // "[x]" (e.g. "[ ] fix [x] parsing") as complete.
    const done = this.todos.filter((t) => isTodoDone(t)).length;
    const total = this.todos.length;
    const lines = this.todos.map((t, i) => `  ${i + 1}. ${t}`).join('\n');
    return `Todo list (${done}/${total} complete):\n${lines}`;
  }

  /** Format todos as a markdown checklist for file persistence. */
  getTodosAsMarkdown(): string {
    if (this.todos.length === 0) return '';
    return this.todos.map((t) => {
      const isDone = isTodoDone(t);
      const text = stripTodoMarker(t);
      return `- [${isDone ? 'x' : ' '}] ${text}`;
    }).join('\n');
  }

  private async runCommand(command: string): Promise<{ result: string; needsApproval?: boolean; command?: string }> {
    if (!command || command.trim().length === 0) {
      return { result: 'Error: run_command called with empty command' };
    }

    const decision = this.sandbox.evaluate(command);
    if (!decision.allowed) {
      if (decision.needsApproval) {
        return { result: `Command requires user approval: ${command}`, needsApproval: true, command };
      }
      return { result: `Error: ${decision.reason || 'Command blocked by sandbox'}` };
    }

    // Allowed commands still require user approval unless explicitly trusted.
    return { result: `Command requires user approval: ${command}`, needsApproval: true, command };
  }

  /** Run a foreground command through the owned-process API so Stop can kill it. */
  private async runCancellableCommand(
    command: string,
    maxTimeSecs: number | undefined,
    handlers?: {
      onOutput?: (chunk: string, isStderr: boolean) => void;
      onStatus?: (elapsedSecs: number, stillRunning: boolean) => void;
    },
  ): Promise<CommandOutput & { cancelled?: boolean }> {
    const signal = this.abortSignal;
    const id = `agent-command-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const cancelledResult = (elapsedSecs: number): CommandOutput & { cancelled: true } => ({
      run_id: id,
      stdout: '',
      stderr: '',
      exit_code: -1,
      timed_out: false,
      elapsed_secs: elapsedSecs,
      truncated: false,
      cancelled: true,
    });

    if (signal?.aborted) return cancelledResult(0);

    let capability: string | null = this.processCapability;
    let processStarted = false;
    let finished = false;
    let killPromise: Promise<void> | null = null;
    let abortRequested = false;
    const kill = async (): Promise<void> => {
      if (!processStarted || !capability || killPromise) return killPromise ?? Promise.resolve();
      killPromise = terminalKillProcess(id, this.workspaceRoot, capability).catch(() => undefined);
      await killPromise;
    };
    const onAbort = () => {
      abortRequested = true;
      void kill();
    };

    signal?.addEventListener('abort', onAbort, { once: true });
    const startedAt = Date.now();
    let stdout = '';
    let stderr = '';
    let exitCode = -1;
    try {
      capability = await terminalStartProcess(
        id,
        command,
        this.shellCwd || this.workspaceRoot,
        this.workspaceRoot,
        capability ?? undefined,
      );
      processStarted = true;
      this.processCapability = capability;

      if (signal?.aborted || abortRequested) {
        await kill();
        finished = true;
        return cancelledResult(Math.floor((Date.now() - startedAt) / 1000));
      }

      const timeoutMs = Math.max(1, maxTimeSecs ?? 300) * 1000;
      while (true) {
        const elapsedMs = Date.now() - startedAt;
        const elapsedSecs = Math.floor(elapsedMs / 1000);
        if (signal?.aborted || abortRequested) {
          await kill();
          finished = true;
          return {
            ...cancelledResult(elapsedSecs),
            stdout,
            stderr,
          };
        }
        if (elapsedMs >= timeoutMs) {
          await kill();
          finished = true;
          return {
            run_id: id,
            stdout,
            stderr,
            exit_code: -1,
            timed_out: true,
            elapsed_secs: elapsedSecs,
            truncated: false,
          };
        }

        let raw = '';
        try {
          raw = await terminalReadProcessOutput(id, this.workspaceRoot, capability);
        } catch (err) {
          if (signal?.aborted || abortRequested) {
            await kill();
            finished = true;
            return { ...cancelledResult(elapsedSecs), stdout, stderr };
          }
          throw err;
        }

        let running = true;
        const statusMatch = raw.match(/\[(running|completed|exit_code:\s*(-?\d+)|error:[^\]]*)\]\s*$/i);
        let chunk = raw;
        if (statusMatch && statusMatch.index !== undefined) {
          chunk = raw.slice(0, statusMatch.index).replace(/\n$/, '');
          const status = statusMatch[1].toLowerCase();
          running = status === 'running';
          if (status.startsWith('exit_code:')) {
            exitCode = Number(statusMatch[2] ?? -1);
          } else if (status === 'completed') {
            exitCode = 0;
          } else if (status.startsWith('error:')) {
            exitCode = -1;
          }
        }

        if (chunk) {
          if (chunk.startsWith('[stderr] ')) {
            const stderrChunk = chunk.slice('[stderr] '.length);
            stderr += stderrChunk;
            handlers?.onOutput?.(stderrChunk, true);
          } else {
            stdout += chunk;
            handlers?.onOutput?.(chunk, false);
          }
        }
        handlers?.onStatus?.(elapsedSecs, running);
        if (!running) {
          finished = true;
          return {
            run_id: id,
            stdout,
            stderr,
            exit_code: exitCode,
            timed_out: false,
            elapsed_secs: elapsedSecs,
            truncated: false,
          };
        }

        await new Promise<void>((resolve) => {
          let settled = false;
          const timer = setTimeout(() => {
            settled = true;
            signal?.removeEventListener('abort', wake);
            resolve();
          }, Math.min(100, timeoutMs - elapsedMs));
          const wake = () => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            signal?.removeEventListener('abort', wake);
            resolve();
          };
          if (signal) signal.addEventListener('abort', wake, { once: true });
        });
      }
    } finally {
      signal?.removeEventListener('abort', onAbort);
      if (processStarted && !finished) await kill();
    }
  }

  /** Run a command that was previously approved by the user (bypasses confirmation check).
   *  Optionally streams stdout/stderr chunks, status heartbeats, and the exit event
   *  via callbacks so the UI can show live progress.
   *
   *  Listeners MUST be registered before `terminalRunCommand` is invoked — the Rust
   *  side emits `command-output` / `command-status` while the process runs, and the
   *  invoke only resolves when it exits. */
  async runApprovedCommand(
    command: string,
    maxTimeSecs?: number,
    handlers?: {
      onOutput?: (chunk: string, isStderr: boolean) => void;
      onStatus?: (elapsedSecs: number, stillRunning: boolean) => void;
      onExit?: (result: CommandOutput) => void;
    }
  ): Promise<string> {
    if (this.isAbortRequested()) return 'Skipped: generation stopped by user';
    let unlistenOutput: (() => void) | undefined;
    let unlistenStatus: (() => void) | undefined;
    let unlistenExit: (() => void) | undefined;
    let active = true;
    /** Bind to the first event's run_id so concurrent agent commands don't mix. */
    let boundRunId: string | null = null;

    const matchesRun = (runId: string) => {
      if (!boundRunId) {
        boundRunId = runId;
        return true;
      }
      return boundRunId === runId;
    };

    try {
      // Subscribe BEFORE starting the process so mid-run chunks are not missed.
      if (handlers && (handlers.onOutput || handlers.onStatus || handlers.onExit)) {
        try {
          unlistenOutput = await listenToCommandOutput((event: CommandOutputEvent) => {
            if (!active || !matchesRun(event.run_id)) return;
            if (event.stdout_chunk && handlers.onOutput) {
              handlers.onOutput(event.stdout_chunk, false);
            }
            if (event.stderr_chunk && handlers.onOutput) {
              handlers.onOutput(event.stderr_chunk, true);
            }
          });
          unlistenStatus = await listenToCommandStatus((event: CommandStatusEvent) => {
            if (!active || !matchesRun(event.run_id)) return;
            handlers.onStatus?.(event.elapsed_secs, event.still_running);
          });
          unlistenExit = await listenToCommandExit((event: CommandExitEvent) => {
            if (!active || !matchesRun(event.run_id)) return;
            handlers.onExit?.({
              run_id: event.run_id,
              stdout: '',
              stderr: '',
              exit_code: event.exit_code,
              timed_out: event.timed_out,
              elapsed_secs: event.elapsed_secs,
              truncated: false,
            });
          });
        } catch {
          // Event streaming is best-effort; ignore listener setup failures.
        }
      }

      // Persistent shell cwd + sticky env: run in current shellCwd with env
      // prefix, capture final pwd via marker. Pure `cd` / pure `export` are
      // pre-checked; state updates only after a successful exit (cwd) or on
      // pure export parse (env).
      const ranIn = this.shellCwd;
      const pureCdTarget = tryParsePureCd(command, this.shellCwd);
      if (pureCdTarget) {
        const pre = applyShellCwd(
          pureCdTarget,
          this.shellCwd,
          this.workspaceRoot,
          this.shellPlatform,
        );
        if (pre.rejected) {
          return (
            `Error: cd target is outside the workspace root and was blocked.\n` +
            `Workspace: ${this.workspaceRoot}\nRequested: ${pureCdTarget}\n` +
            `Current shell cwd remains: ${this.shellCwd}`
          );
        }
      }

      // Pure export / $env: and leading exports in compound commands.
      const pureExport = tryParsePureExport(command, this.shellPlatform);
      const leading = extractLeadingExports(command, this.shellPlatform);
      const envCandidate =
        pureExport ??
        (Object.keys(leading.exports).length > 0 ? leading.exports : null);
      if (pureExport) {
        const blockedKeys = Object.keys(pureExport).filter((k) => !isEnvKeyAllowed(k));
        if (blockedKeys.length > 0 && blockedKeys.length === Object.keys(pureExport).length) {
          return (
            `Error: env key(s) blocked from sticky session state: ${blockedKeys.join(', ')}.\n` +
            `System paths and loader overrides cannot persist across run_command.`
          );
        }
      }

      const wrapped = wrapCommandWithSessionState(
        command,
        this.shellPlatform,
        this.shellEnv,
      );
      // Package installs are legitimately slow; a model that omits
      // max_time_secs otherwise sees the install killed mid-flight and
      // retries into the same wall.
      const effectiveMaxTimeSecs =
        maxTimeSecs ??
        (/(^|[\s&;])(npm|pnpm|yarn|bun)\s+(install|i|ci)(\s|$)/.test(command) ? 900 : undefined);
      if (this.isAbortRequested()) return 'Skipped: generation stopped by user';
      const result: CommandOutput & { cancelled?: boolean } = this.abortSignal
        ? await this.runCancellableCommand(wrapped, effectiveMaxTimeSecs, {
            onOutput: (chunk, isStderr) => {
              if (active) handlers?.onOutput?.(chunk, isStderr);
            },
            onStatus: (elapsedSecs, stillRunning) => {
              if (active) handlers?.onStatus?.(elapsedSecs, stillRunning);
            },
          })
        : await terminalRunCommand(wrapped, this.shellCwd, effectiveMaxTimeSecs);
      // Commands may mutate files without using the typed file tools. The
      // native terminal keeps execution workspace-scoped; refresh retrieval
      // state after the command so subsequent searches cannot reuse stale
      // chunks or graph symbols.
      this.invalidateRetrievalCaches();
      if (!boundRunId) boundRunId = result.run_id;

      let combined = '';
      if (result.stdout) combined += result.stdout;
      if (result.stderr) {
        if (combined) combined += '\n';
        combined += `[stderr] ${result.stderr}`;
      }

      const { cleaned, cwd: markerCwd } = parseCwdMarker(combined);
      let output = cleaned;

      // Only update cwd after a successful (or non-timeout) command so failed
      // cds do not stick the session in a missing directory.
      const commandOk = !result.timed_out && result.exit_code === 0;
      if (commandOk && markerCwd) {
        const applied = applyShellCwd(
          markerCwd,
          this.shellCwd,
          this.workspaceRoot,
          this.shellPlatform,
        );
        if (!applied.rejected) {
          this.shellCwd = applied.cwd;
        }
      } else if (commandOk && pureCdTarget) {
        const applied = applyShellCwd(
          pureCdTarget,
          this.shellCwd,
          this.workspaceRoot,
          this.shellPlatform,
        );
        if (!applied.rejected) {
          this.shellCwd = applied.cwd;
        }
      }

      // Sticky env: apply pure export / leading exports after success.
      let envKeysForFooter: string[] | undefined;
      if (commandOk && envCandidate) {
        const appliedEnv = applyShellEnv(envCandidate, this.shellEnv);
        this.shellEnv = appliedEnv.env;
        if (appliedEnv.applied.length > 0) {
          envKeysForFooter = Object.keys(this.shellEnv);
        }
        if (appliedEnv.rejected.length > 0) {
          output += `\n[shell env rejected (not sticky): ${appliedEnv.rejected.join(', ')}]`;
        }
      } else if (Object.keys(this.shellEnv).length > 0) {
        envKeysForFooter = Object.keys(this.shellEnv);
      }

      const cwdChanged =
        this.shellCwd.replace(/\\/g, '/').toLowerCase() !==
        ranIn.replace(/\\/g, '/').toLowerCase();

      if (result.cancelled) {
        output += '\n\n[Command cancelled by user]';
      } else if (result.timed_out) {
        output += `\n\n[Command timed out after ${result.elapsed_secs}s]`;
      } else if (result.exit_code !== 0) {
        output += `\n\n[exit ${result.exit_code}]`;
      } else if (result.elapsed_secs > 0) {
        output += `\n\n[exit 0 · ${result.elapsed_secs}s]`;
      }
      if (result.truncated) {
        output += '\n[Output truncated at 50KB]';
      }
      output += `\n${formatCwdFooter(
        ranIn,
        this.workspaceRoot,
        this.shellCwd,
        cwdChanged,
        envKeysForFooter,
      )}`;

      handlers?.onExit?.(result);
      return output;
    } catch (err) {
      return `Error running command: ${err}`;
    } finally {
      active = false;
      unlistenOutput?.();
      unlistenStatus?.();
      unlistenExit?.();
    }
  }

  /** Run a verification command without user approval. Used by the phase-4
   *  auto-verification loop after file edits. */
  async runVerificationCommand(command: string): Promise<string> {
    try {
      const result: CommandOutput & { cancelled?: boolean } = this.abortSignal
        ? await this.runCancellableCommand(command, 180)
        : await terminalRunCommand(command, this.workspaceRoot, 180);
      this.invalidateRetrievalCaches();
      let output = '';
      if (result.stdout) output += result.stdout;
      if (result.stderr) {
        if (output) output += '\n';
        output += `[stderr] ${result.stderr}`;
      }
      if (result.exit_code !== 0 && !result.timed_out) {
        output += `\n\nExit code: ${result.exit_code}`;
      }
      if (result.cancelled) {
        output += '\n\n[Verification cancelled by user]';
      } else if (result.timed_out) {
        output += `\n\n[Verification timed out after ${result.elapsed_secs}s]`;
      }
      return output;
    } catch (err) {
      return `Error running verification command: ${err}`;
    }
  }

  async acceptEdit(editId: string): Promise<{ success: boolean; lintIssues?: codingTauri.LintIssue[] }> {
    const editIndex = this.pendingEdits.findIndex((e) => e.id === editId);
    const edit = editIndex === -1 ? undefined : this.pendingEdits[editIndex];
    if (!edit) return { success: false };

    let lintIssues: codingTauri.LintIssue[] | undefined;
    try {
      lintIssues = await codingTauri.runLinter(edit.path, this.workspaceRoot);
    } catch {
      // non-blocking
    }

    this.pendingEdits.splice(editIndex, 1);
    this.removeAllEditVersions(edit.id);
    return { success: true, lintIssues };
  }

  async rejectEdit(editId: string): Promise<boolean> {
    const editIndex = this.pendingEdits.findIndex((e) => e.id === editId);
    const edit = editIndex === -1 ? undefined : this.pendingEdits[editIndex];
    if (!edit) return false;

    try {
      const firstVersion = this.editVersions.get(edit.id)?.[0];
      if (firstVersion) {
        await this.restoreAppliedVersion(firstVersion);
      } else {
        await this.writeWorkspaceFile(edit.path, edit.original);
      }
      this.pendingEdits.splice(editIndex, 1);
      this.removeAllEditVersions(edit.id);
      return true;
    } catch (err) {
      console.error(`Failed to revert ${edit.path}:`, err);
      return false;
    }
  }

  /**
   * Reject a single hunk of a pending edit. Re-writes the file with that hunk
   * undone and updates the pending snapshot. If no change hunks remain, the
   * edit is removed (fully reverted or fully accepted baseline).
   */
  async rejectHunk(
    editId: string,
    hunkIndex: number,
    applyHunk: (original: string, proposed: string, hunkIndex: number) => string,
    remainingHunkCount: (original: string, proposed: string) => number,
  ): Promise<boolean> {
    const editIndex = this.pendingEdits.findIndex((e) => e.id === editId);
    const edit = editIndex === -1 ? undefined : this.pendingEdits[editIndex];
    if (!edit) return false;
    try {
      const nextContent = applyHunk(edit.original, edit.proposed, hunkIndex);
      await this.writeWorkspaceFile(edit.path, nextContent);
      if (nextContent === edit.original || remainingHunkCount(edit.original, nextContent) === 0) {
        this.pendingEdits.splice(editIndex, 1);
        this.removeAllEditVersions(edit.id);
      } else {
        const { added, removed } = calculateLineDiffStats(edit.original, nextContent);
        this.pendingEdits[editIndex] = {
          ...edit,
          proposed: nextContent,
          addedLines: added,
          removedLines: removed,
        };
        this.rebaseEditVersions(this.pendingEdits[editIndex]);
      }
      return true;
    } catch (err) {
      console.error(`Failed to reject hunk on ${edit?.path}:`, err);
      return false;
    }
  }

  /**
   * Accept a single hunk: fold it into the baseline original so remaining
   * reject only undoes other hunks. If no hunks remain after fold, clear pending.
   */
  async acceptHunk(
    editId: string,
    hunkIndex: number,
    foldHunk: (original: string, proposed: string, hunkIndex: number) => string,
    remainingHunkCount: (original: string, proposed: string) => number,
  ): Promise<boolean> {
    const editIndex = this.pendingEdits.findIndex((e) => e.id === editId);
    const edit = editIndex === -1 ? undefined : this.pendingEdits[editIndex];
    if (!edit) return false;
    try {
      const nextOriginal = foldHunk(edit.original, edit.proposed, hunkIndex);
      if (nextOriginal === edit.proposed || remainingHunkCount(nextOriginal, edit.proposed) === 0) {
        this.pendingEdits.splice(editIndex, 1);
        this.removeAllEditVersions(edit.id);
      } else {
        const { added, removed } = calculateLineDiffStats(nextOriginal, edit.proposed);
        this.pendingEdits[editIndex] = {
          ...edit,
          original: nextOriginal,
          addedLines: added,
          removedLines: removed,
        };
        this.rebaseEditVersions(this.pendingEdits[editIndex]);
      }
      return true;
    } catch (err) {
      console.error(`Failed to accept hunk on ${edit?.path}:`, err);
      return false;
    }
  }

  async acceptAllPending(): Promise<number> {
    let accepted = 0;
    for (const edit of this.pendingEdits) {
      if (edit.status === 'accepted') {
        // Already applied, just count it
        accepted++;
      } else if (edit.status === 'pending') {
        const { success } = await this.acceptEdit(edit.id);
        if (success) accepted++;
      }
    }
    return accepted;
  }

  async rejectAllPending(): Promise<number> {
    const results = await Promise.all(
      this.pendingEdits
        .filter((edit) => edit.status === 'pending')
        .map((edit) => this.rejectEdit(edit.id))
    );
    return results.filter(Boolean).length;
  }

  /** Keep internal version metadata aligned after a user hunk decision. */
  private rebaseEditVersions(edit: PendingEdit): void {
    const versions = this.editVersions.get(edit.id);
    if (!versions || versions.length === 0) return;
    const first = versions[0];
    const rebased: AppliedEditVersion = {
      ...first,
      original: edit.original,
      proposed: edit.proposed,
      description: edit.description,
      kind: edit.kind,
      addedLines: edit.addedLines,
      removedLines: edit.removedLines,
      status: edit.status,
    };
    this.editVersions.set(edit.id, [rebased]);
    this.currentStepEditVersions = this.currentStepEditVersions.filter(
      (version) => version.editId !== edit.id,
    );
    edit.editCount = 1;
  }

  /**
   * Locate where `search` occurs in `original`. Tries strategies in order of
   * strictness:
   *   1. Exact byte-for-byte match.
   *   2. Whitespace-normalized match (trailing spaces / CRLF differences).
   *   3. Indentation-tolerant match: every line's *trimmed* content must match
   *      exactly, and the leading-whitespace pattern must be consistent (every
   *      original line is the search line with the same indent prefix added).
   *
   * Strategy 3 is safe because all non-whitespace characters must match
   * verbatim, and the user always sees the diff before applying. Returns
   * `null` when no strategy matches so the caller can show a helpful error.
   */
  private async findSearchMatch(
    original: string,
    search: string
  ): Promise<{ start: number; end: number; indent: string } | null> {
    // 1. Exact match
    const idx = original.indexOf(search);
    if (idx !== -1) {
      return { start: idx, end: idx + search.length, indent: '' };
    }

    // 2. Normalize line endings + trailing whitespace per line
    const normalize = (s: string) =>
      s.replace(/\r\n/g, '\n').split('\n').map((l) => l.replace(/[ \t]+$/, '')).join('\n');
    const origNorm = normalize(original);
    const searchNorm = normalize(search);
    const idx2 = origNorm.indexOf(searchNorm);
    if (idx2 !== -1) {
      // Map back into the original by matching line offsets
      const linesBefore = origNorm.slice(0, idx2).split('\n').length - 1;
      const searchLineCount = searchNorm.split('\n').length;
      const origLines = original.split('\n');
      const startOffset = origLines.slice(0, linesBefore).join('\n').length + (linesBefore > 0 ? 1 : 0);
      const endLine = linesBefore + searchLineCount;
      const endOffset = origLines.slice(0, endLine).join('\n').length;
      return { start: startOffset, end: endOffset, indent: '' };
    }

    // 3. Indentation-tolerant: trimmed lines must match; capture indent prefix
    const searchLines = search.replace(/\r\n/g, '\n').split('\n');
    // Skip leading/trailing empty search lines so single-line whitespace
    // mismatches don't tank the match.
    const sStart = searchLines.findIndex((l) => l.trim() !== '');
    const sEnd = searchLines.length - 1 - [...searchLines].reverse().findIndex((l) => l.trim() !== '');
    if (sStart === -1) return null;
    const trimmedSearch = searchLines.slice(sStart, sEnd + 1).map((l) => l.trim());

    const origLines = original.replace(/\r\n/g, '\n').split('\n');
    for (let i = 0; i + trimmedSearch.length <= origLines.length; i++) {
      let matchOk = true;
      let indent: string | null = null;
      for (let j = 0; j < trimmedSearch.length; j++) {
        const oLine = origLines[i + j];
        const sLine = trimmedSearch[j];
        // Empty search line → must be empty (or whitespace-only) in original
        if (sLine === '') {
          if (oLine.trim() !== '') { matchOk = false; break; }
          continue;
        }
        const idxInOrig = oLine.indexOf(sLine);
        if (idxInOrig === -1 || oLine.trim() !== sLine) {
          matchOk = false;
          break;
        }
        const lineIndent = oLine.slice(0, oLine.length - oLine.trimStart().length);
        if (indent === null) indent = lineIndent;
        // Allow other lines to have any indentation — we'll preserve relative
        // indent from the search block when re-applying.
      }
      if (matchOk) {
        // Compute byte offsets of the matched line range
        const startOffset = origLines.slice(0, i).join('\n').length + (i > 0 ? 1 : 0);
        const endOffset = origLines.slice(0, i + trimmedSearch.length).join('\n').length;
        return { start: startOffset, end: endOffset, indent: indent || '' };
      }
    }

    // 4. Whitespace-collapsed: collapse all consecutive whitespace to single spaces
    const collapseWs = (s: string) => s.replace(/\s+/g, ' ').trim();
    const searchCollapsed = collapseWs(search);
    const origCollapsed = collapseWs(original);
    if (searchCollapsed.length > 10) {
      const wsIdx = origCollapsed.indexOf(searchCollapsed);
      if (wsIdx !== -1) {
        // Find the best indentation from context
        const prefix = origCollapsed.slice(0, wsIdx);
        const linesBefore = prefix.split(' ').filter(Boolean).length;
        if (linesBefore < origLines.length) {
          const indent = origLines[linesBefore]?.match(/^\s*/)?.[0] || '';
          return await this.fuzzyFindByAnchors(original, search, indent);
        }
      }
    }

    // 5. Escape-normalized: model sometimes sends \n as literal backslash-n
    const unescape = (s: string) =>
      s.replace(/\\n/g, '\n').replace(/\\t/g, '\t').replace(/\\\\/g, '\\');
    const searchUnescaped = unescape(search);
    const idx5 = original.indexOf(searchUnescaped);
    if (idx5 !== -1) {
      return { start: idx5, end: idx5 + searchUnescaped.length, indent: '' };
    }

    // 6. Line-anchored Levenshtein: find the line block with smallest edit distance.
    // This is the most aggressive fallback — allows character-level differences.
    return await this.fuzzyFindByLevenshtein(original, search);
  }

  /**
   * Re-indent a replacement block so it lines up with the indentation of the
   * matched region. We compute the search block's "base indent" (smallest
   * leading-whitespace among non-empty replacement lines) and rewrite each
   * line's leading whitespace as `targetIndent + (line's indent beyond base)`.
   * If `targetIndent` is empty (exact match), `replace` is returned untouched.
   */
  private reindentReplacement(replace: string, targetIndent: string): string {
    if (!targetIndent) return replace;
    const lines = replace.replace(/\r\n/g, '\n').split('\n');
    const indentOf = (l: string) => l.length - l.trimStart().length;
    // Find smallest indent among non-empty lines
    let baseIndent = Infinity;
    for (const line of lines) {
      if (line.trim() === '') continue;
      baseIndent = Math.min(baseIndent, indentOf(line));
    }
    if (!isFinite(baseIndent)) baseIndent = 0;
    return lines
      .map((line) => {
        if (line.trim() === '') return line;
        const stripped = line.slice(Math.min(indentOf(line), baseIndent));
        return targetIndent + stripped;
      })
      .join('\n');
  }

  /**
   * Run linter on the given file and return formatted diagnostics string.
   * Returns empty string if no issues found or linter is unavailable.
   */
  private async getLintDiagnostics(relPath: string): Promise<string> {
    if (!this.lspEnabled) return '';
    try {
      const issues = await codingTauri.runLinter(relPath, this.workspaceRoot);
      if (issues.length === 0) return '';
      const errors = issues.filter(i => i.severity === 'error');
      const warnings = issues.filter(i => i.severity === 'warning');
      const lines: string[] = [`Lint: ${errors.length} error(s), ${warnings.length} warning(s)`];
      for (const issue of issues) {
        const loc = issue.line ? `:${issue.line}` : '';
        lines.push(`  ${issue.severity}${loc} — ${issue.message}`);
      }
      return '\n' + lines.join('\n');
    } catch {
      return ''; // linter not available for this file type
    }
  }

  /**
   * Whitespace-collapsed fallback: match search lines by their content anchors
   * (first and last non-empty line tokens) to find the right location, then
   * use the surrounding indentation.
   */
  private async fuzzyFindByAnchors(
    original: string,
    search: string,
    fallbackIndent: string
  ): Promise<{ start: number; end: number; indent: string } | null> {
    const origLines = original.replace(/\r\n/g, '\n').split('\n');
    const searchLines = search.replace(/\r\n/g, '\n').split('\n').filter(l => l.trim());
    if (searchLines.length === 0) return null;

    const firstAnchor = searchLines[0].trim();
    const lastAnchor = searchLines[searchLines.length - 1].trim();
    if (!firstAnchor || !lastAnchor) return null;

    // Find the first anchor
    const firstIdx = origLines.findIndex(l => l.trim() === firstAnchor);
    if (firstIdx === -1) return null;

    // Find the last anchor after the first
    const lastIdx = origLines.findIndex((l, i) => i > firstIdx && l.trim() === lastAnchor);
    if (lastIdx === -1) return null;

    // The match spans from first anchor line to last anchor line
    const startLine = firstIdx;
    const endLine = lastIdx + 1;
    const indent = origLines[startLine]?.match(/^\s*/)?.[0] || fallbackIndent;

    const startOffset = origLines.slice(0, startLine).join('\n').length + (startLine > 0 ? 1 : 0);
    const endOffset = origLines.slice(0, endLine).join('\n').length;

    return { start: startOffset, end: endOffset, indent };
  }

  /**
   * Most aggressive fallback: find the block of lines with the smallest
   * Levenshtein edit distance to the search lines.
   */
  private async fuzzyFindByLevenshtein(
    original: string,
    search: string
  ): Promise<{ start: number; end: number; indent: string } | null> {
    const origLines = original.replace(/\r\n/g, '\n').split('\n');
    let searchLines = search.replace(/\r\n/g, '\n').split('\n');

    // Trim leading/trailing empty lines from search
    const sStart = searchLines.findIndex(l => l.trim() !== '');
    const sEnd = searchLines.length - 1 - [...searchLines].reverse().findIndex(l => l.trim() !== '');
    if (sStart === -1 || sEnd < sStart) return null;
    searchLines = searchLines.slice(sStart, sEnd + 1);
    if (searchLines.length === 0) return null;

    const slen = searchLines.length;
    let bestScore = Infinity;
    let bestStart = -1;
    let bestIndent = '';

    // Compute Levenshtein distance between two strings
    const levenshteinDist = (a: string, b: string): number => {
      // Truncate long lines to avoid O(n*m) blowup
      const MAX_LEN = 200;
      if (a.length > MAX_LEN) a = a.slice(0, MAX_LEN);
      if (b.length > MAX_LEN) b = b.slice(0, MAX_LEN);
      const matrix: number[] = [];
      for (let i = 0; i <= b.length; i++) matrix[i] = i;
      for (let i = 1; i <= a.length; i++) {
        let prev = i;
        for (let j = 1; j <= b.length; j++) {
          const cost = a[i - 1] === b[j - 1] ? 0 : 1;
          const val = Math.min(
            matrix[j] + 1,       // deletion
            prev + 1,             // insertion
            matrix[j - 1] + cost  // substitution
          );
          matrix[j - 1] = prev;
          prev = val;
        }
        matrix[b.length] = prev;
      }
      return matrix[b.length];
    };

    for (let i = 0; i + slen <= origLines.length; i++) {
      let totalScore = 0;
      let matchedAll = true;
      for (let j = 0; j < slen; j++) {
        const orig = origLines[i + j].trim();
        const searchLine = searchLines[j].trim();
        // Minimum length check: lines must be at least 3 chars or both empty
        if (orig.length < 3 && searchLine.length < 3) continue;
        const maxLen = Math.max(orig.length, searchLine.length);
        const dist = levenshteinDist(orig, searchLine);
        // Allow at most 30% edit distance
        if (dist > maxLen * 0.3) { matchedAll = false; break; }
        totalScore += dist;
      }
      if (matchedAll && totalScore < bestScore) {
        bestScore = totalScore;
        bestStart = i;
        bestIndent = origLines[i]?.match(/^\s*/)?.[0] || '';
      }
    }

    if (bestStart === -1) return null;

    const startOffset = origLines.slice(0, bestStart).join('\n').length + (bestStart > 0 ? 1 : 0);
    const endOffset = origLines.slice(0, bestStart + slen).join('\n').length;
    return { start: startOffset, end: endOffset, indent: bestIndent };
  }

  // ── Background process tool handlers ───────────────────────────────────

  private async startProcessTool(id: string, command: string): Promise<{ result: string }> {
    if (!id || !command) {
      return { result: 'Error: start_process requires "id" and "command" arguments.' };
    }
    try {
      const capability = await terminalStartProcess(
        id,
        command,
        this.shellCwd || this.workspaceRoot,
        this.workspaceRoot,
        this.processCapability ?? undefined,
      );
      this.processCapability = capability;
      return { result: `Started background process: ${id}\nCommand: ${command}\nUse read_process_output("${id}") to monitor output, kill_process("${id}") to stop it.` };
    } catch (err) {
      return { result: `Error starting process: ${err}` };
    }
  }

  private async readProcessOutputTool(id: string): Promise<{ result: string }> {
    if (!id) {
      return { result: 'Error: read_process_output requires "id" argument.' };
    }
    try {
      if (!this.processCapability) {
        return { result: 'Error reading process output: no process capability is active.' };
      }
      const output = await terminalReadProcessOutput(id, this.workspaceRoot, this.processCapability);
      // Advance monitor surface cursor when the model explicitly reads.
      const mon = this.monitors.get(id);
      if (mon) {
        const extracted = extractMonitorEvents(output, 0);
        mon.surfacedChars = extracted.newSurfaced;
        if (extracted.exited) mon.completedNotified = true;
      }
      if (output.includes('[running]')) {
        return { result: `${output} — Server started successfully. Do NOT poll again. Proceed with your next task.` };
      }
      return { result: output };
    } catch (err) {
      return { result: `Error reading process output: ${err}` };
    }
  }

  private async killProcessTool(id: string): Promise<{ result: string }> {
    if (!id) {
      return { result: 'Error: kill_process requires "id" argument.' };
    }
    try {
      if (!this.processCapability) {
        return { result: 'Error killing process: no process capability is active.' };
      }
      await terminalKillProcess(id, this.workspaceRoot, this.processCapability);
      this.monitors.delete(id);
      return { result: `Process ${id} killed.` };
    } catch (err) {
      return { result: `Error killing process: ${err}` };
    }
  }

  private async listProcessesTool(): Promise<{ result: string }> {
    try {
      if (!this.processCapability) {
        return { result: '[list_processes] No running background processes.' };
      }
      const ids = await terminalListProcesses(this.workspaceRoot, this.processCapability);
      if (ids.length === 0) {
        return { result: '[list_processes] No running background processes.' };
      }
      const lines = ids.map((id) => {
        const mon = this.monitors.get(id);
        if (mon) {
          return `  - ${id} [monitor: ${mon.description}]`;
        }
        return `  - ${id}`;
      });
      return { result: `[list_processes] Running processes (${ids.length}):\n${lines.join('\n')}` };
    } catch (err) {
      return { result: `Error listing processes: ${err}` };
    }
  }

  /** Start a background monitor (long-running watch with between-turn events). */
  private async monitorTool(input: {
    command: string;
    description: string;
    timeoutMs?: number;
    persistent?: boolean;
  }): Promise<{ result: string }> {
    const validated = validateMonitorInput(input);
    if (!validated.ok) {
      return { result: `Error: ${validated.error}` };
    }
    this.monitorSeq += 1;
    const id = makeMonitorId(input.description, this.monitorSeq);
    try {
      const capability = await terminalStartProcess(
        id,
        input.command,
        this.shellCwd || this.workspaceRoot,
        this.workspaceRoot,
        this.processCapability ?? undefined,
      );
      this.processCapability = capability;
      const rec: MonitorRecord = {
        id,
        command: input.command,
        description: input.description.trim(),
        persistent: validated.persistent,
        timeoutMs: validated.timeoutMs,
        startedAt: Date.now(),
        surfacedChars: 0,
        completedNotified: false,
      };
      this.monitors.set(id, rec);
      return { result: formatMonitorStartMessage(rec) };
    } catch (err) {
      return { result: `Error starting monitor: ${err}` };
    }
  }

  /**
   * Drain new monitor stdout into reminder body strings for the agent loop.
   * Best-effort: failures for individual monitors are skipped.
   */
  async drainMonitorReminders(): Promise<string[]> {
    const reminders: string[] = [];
    const now = Date.now();
    for (const rec of Array.from(this.monitors.values())) {
      if (isMonitorTimedOut(rec, now) && !rec.completedNotified) {
        reminders.push(formatMonitorTimeoutReminder(rec));
        // Soft-complete so we don't spam timeout every turn; process may still run.
        rec.completedNotified = true;
        continue;
      }
      try {
        if (!this.processCapability) continue;
        const output = await terminalReadProcessOutput(rec.id, this.workspaceRoot, this.processCapability);
        const extracted = extractMonitorEvents(output, rec.surfacedChars);
        rec.surfacedChars = extracted.newSurfaced;
        for (const ev of extracted.events) {
          reminders.push(formatMonitorEventReminder(rec, ev));
        }
        if (extracted.exited && !rec.completedNotified) {
          reminders.push(formatMonitorExitReminder(rec, extracted.exitHint));
          rec.completedNotified = true;
        }
      } catch {
        // Process may have exited and been reaped — drop registry entry.
        if (!rec.completedNotified) {
          reminders.push(formatMonitorExitReminder(rec, '(no longer listed)'));
          rec.completedNotified = true;
        }
        this.monitors.delete(rec.id);
      }
    }
    return reminders;
  }
}