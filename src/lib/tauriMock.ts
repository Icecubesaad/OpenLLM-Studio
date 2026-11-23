/**
 * Browser-only mocks for Tauri commands so the UI can be developed with
 * `npm run dev` without the Rust backend running. These are intentionally
 * lightweight: they keep projects/sessions/messages/files in localStorage and
 * return plausible git output. Real model inference still requires the Tauri
 * backend (or a real API call made elsewhere).
 */

import type {
  AgentSession,
  AgentMessageRow,
  Project,
} from './coding/tauri';

// Local type shapes matching the command wrappers.
interface FileNode {
  name: string;
  path: string;
  type: 'file' | 'directory';
  children: FileNode[];
}

interface GlobMatch {
  path: string;
  size: number;
  is_dir: boolean;
}

interface LintIssue {
  path: string;
  line: number | null;
  message: string;
  severity: string;
}

interface SearchResult {
  path: string;
  line: number;
  content: string;
}

interface TestRunResult {
  command: string;
  exit_code: number;
  stdout: string;
  stderr: string;
  timed_out: boolean;
  detected_framework: string;
}

interface MockConversation {
  id: string;
  model_name: string;
  title: string;
  created_at: string;
  updated_at: string;
}

interface MockConversationMessage {
  id: string;
  conversation_id: string;
  role: string;
  content: string;
  created_at: string;
}

interface MockStore {
  projects: Project[];
  sessions: Record<string, AgentSession[]>;
  messages: Record<string, AgentMessageRow[]>;
  conversations: MockConversation[];
  conversationMessages: Record<string, MockConversationMessage[]>;
  files: Record<string, Record<string, string>>;
  permissions: Record<string, Record<string, string>>;
}

const STORAGE_KEY = 'openllm-studio-mock';
const MOCK_SECRET_STORAGE_KEY = 'openllm-studio-mock-vault-v1';
export const MOCK_ENCRYPTED_PREFIX = '__OPENLLM_MOCK_ENC__:';
const MOCK_SECRET_NAMES = new Set([
  'openrouter',
  'claude',
  'openai',
  'huggingface',
  'brave',
  'tavily',
  'tinyfish',
  'firecrawl',
]);

function isBrowser(): boolean {
  return typeof window !== 'undefined' && typeof window.localStorage !== 'undefined';
}

function loadStore(): MockStore {
  if (!isBrowser()) {
    return { projects: [], sessions: {}, messages: {}, conversations: [], conversationMessages: {}, files: {}, permissions: {} };
  }
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw) {
      return JSON.parse(raw) as MockStore;
    }
  } catch {
    // ignore
  }
  return { projects: [], sessions: {}, messages: {}, conversations: [], conversationMessages: {}, files: {}, permissions: {} };
}

function saveStore(store: MockStore): void {
  if (!isBrowser()) return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
  } catch {
    // ignore
  }
}

/**
 * The browser implementation is an isolated mock vault, not a security
 * boundary. It still stores tagged tokens and rejects arbitrary plaintext so
 * browser tests do not accidentally model native vault behavior incorrectly.
 */
function encodeMockSecret(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return `${MOCK_ENCRYPTED_PREFIX}${window.btoa(binary)}`;
}

function decodeMockSecret(token: string): string {
  if (!token.startsWith(MOCK_ENCRYPTED_PREFIX)) {
    throw new Error('Mock vault value is not an encrypted token');
  }
  const encoded = token.slice(MOCK_ENCRYPTED_PREFIX.length);
  if (!encoded || !/^[A-Za-z0-9+/]*={0,2}$/.test(encoded) || encoded.length % 4 !== 0) {
    throw new Error('Mock vault value is malformed');
  }
  try {
    const binary = window.atob(encoded);
    const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new Error('Mock vault value is not valid UTF-8');
  }
}

function validateMockSecretName(name: string): void {
  if (!MOCK_SECRET_NAMES.has(name)) {
    throw new Error(`Unsupported mock application secret: ${name}`);
  }
}

function loadMockSecretVault(): Record<string, string> {
  if (!isBrowser()) return {};
  const raw = window.localStorage.getItem(MOCK_SECRET_STORAGE_KEY);
  if (!raw) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('Mock vault is not valid JSON');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Mock vault must be an object');
  }
  const vault: Record<string, string> = {};
  for (const [name, token] of Object.entries(parsed)) {
    validateMockSecretName(name);
    if (typeof token !== 'string') throw new Error(`Mock vault value for ${name} is invalid`);
    decodeMockSecret(token);
    vault[name] = token;
  }
  return vault;
}

function saveMockSecretVault(vault: Record<string, string>): void {
  if (!isBrowser()) return;
  if (Object.keys(vault).length === 0) {
    window.localStorage.removeItem(MOCK_SECRET_STORAGE_KEY);
    return;
  }
  window.localStorage.setItem(MOCK_SECRET_STORAGE_KEY, JSON.stringify(vault));
}

function uuid(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function now(): string {
  return new Date().toISOString();
}

function normalizePath(p: string): string {
  return p.replace(/\\/g, '/');
}

function baseName(p: string): string {
  const normalized = normalizePath(p).replace(/\/$/, '');
  const idx = normalized.lastIndexOf('/');
  return idx === -1 ? normalized : normalized.slice(idx + 1);
}

const store = loadStore();

function ensureSessions(root: string): AgentSession[] {
  store.sessions[root] = store.sessions[root] ?? [];
  return store.sessions[root];
}

function ensureMessages(sessionId: string): AgentMessageRow[] {
  store.messages[sessionId] = store.messages[sessionId] ?? [];
  return store.messages[sessionId];
}

function ensureFiles(root: string): Record<string, string> {
  store.files[root] = store.files[root] ?? {};
  return store.files[root];
}

/** In-memory CONNECT state for browser dev mode (never persisted). */
const mockProviders: Record<string, unknown>[] = [];
let mockRoutingPolicy = {
  allow_cloud_for_confidential: false,
  allowed_providers: ['local', 'on-prem', 'onprem'],
};

/** In-memory GPU pool state for browser dev mode (never persisted). */
const mockPoolNodes: Record<string, unknown>[] = [];
const mockPoolJobs: Record<string, unknown>[] = [];

/** In-memory SCIM provisioning state for browser dev mode (never persisted). */
let mockScimEnabled = false;

/** In-memory custom evidence templates for browser dev mode (never persisted). */
interface MockEvidenceTemplate {
  id: string;
  name: string;
  sections_json: string;
  created_by: string;
  created_at: string;
}
const mockEvidenceTemplates: MockEvidenceTemplate[] = [];
let mockSelectedEvidenceTemplateId: string | null = null;

const MOCK_EVIDENCE_SOURCES = [
  'access_control',
  'data_residency',
  'governance',
  'policy',
  'model_inventory',
  'audit_log',
];

/** A plausible live snapshot for a section, so the render view shows real data. */
function mockEvidenceSnapshot(source: string): Record<string, unknown> {
  switch (source) {
    case 'access_control':
      return { sso_enforced: false, rbac_owner: 'dev@example.com', local_accounts: 1, mfa_required: false };
    case 'data_residency':
      return { region: 'local', air_gapped: false, external_domains: [], data_classes: ['public', 'internal'] };
    case 'governance':
      return { policy_version: '0.1.7', approvers: ['dev@example.com'], reviews: [] };
    case 'policy':
      return { force_local_only: false, require_signed_receipts: true, allowed_providers: ['local'] };
    case 'model_inventory':
      return { models: [{ name: 'llama3.2:3b', digest: 'mock-digest', approved: true }], total: 1 };
    case 'audit_log':
      return { events: [{ event_type: 'app_start', severity: 'info', chain_index: 1 }], valid: true };
    default:
      return { source };
  }
}

/** Shipped vertical kits, mirroring `starter_kits::list_kits` (snake_case wire). */
const MOCK_STARTER_KITS = [
  {
    id: 'healthcare-clinical-documentation',
    name: 'Clinical documentation',
    vertical: 'Healthcare',
    description: 'Draft and code clinical notes from local transcripts. Keep PHI on the device and evidence every model and tool invocation.',
    models: ['Llama-3.1-8B-Instruct-Q4_K_M.gguf', 'Qwen2.5-7B-Instruct-Q4_K_M.gguf'],
    mcp_servers: ['filesystem-readonly', 'local-transcription'],
    policy: { data_classification: 'phi', force_local_only: true, require_signed_receipts: true },
    compliance_controls: [
      'BAA executed with any provider that touches PHI',
      'HIPAA Security Rule risk analysis documented',
      'Audit logging enabled for every note generation and export',
    ],
  },
  {
    id: 'legal-contract-review',
    name: 'Contract review',
    vertical: 'Legal',
    description: 'First-pass clause extraction and matter summarisation with privileged material kept inside the firm.',
    models: ['Llama-3.1-8B-Instruct-Q4_K_M.gguf', 'Mistral-Nemo-12B-Instruct-Q4_K_M.gguf'],
    mcp_servers: ['filesystem-readonly', 'local-document-parser'],
    policy: { data_classification: 'privileged', force_local_only: true, human_review_required: true },
    compliance_controls: [
      'Attorney-client privilege preservation reviewed by counsel',
      'Client data separation per matter',
      'Human approval recorded before any redline is issued',
    ],
  },
];

/** Full on-disk kit contents mirrored for the "real details" disclosure. */
const MOCK_STARTER_KIT_DETAILS: Record<string, { readme: string; manifest: string; files: string[] }> = {
  'healthcare-clinical-documentation': {
    readme: '# Clinical documentation\n\nCaptures a local transcript, drafts a clinical note and records a signed receipt for every generation. PHI is never sent to a cloud provider.',
    manifest: '{\n  "id": "healthcare-clinical-documentation",\n  "vertical": "Healthcare",\n  "force_local_only": true\n}',
    files: ['README.md', 'manifest.json', 'policy/phi.local.json', 'mcp/transcription.toml'],
  },
  'legal-contract-review': {
    readme: '# Contract review\n\nFirst-pass clause extraction for privileged material. Every redline requires recorded human approval before export.',
    manifest: '{\n  "id": "legal-contract-review",\n  "vertical": "Legal",\n  "force_local_only": true\n}',
    files: ['README.md', 'manifest.json', 'policy/privileged.local.json', 'mcp/document-parser.toml'],
  },
};

/** In-memory Private AI setup state for browser dev / wdio (never persisted). */
interface MockIntake {
  id: string;
  owner: string;
  use_case: string;
  data_class: string;
  traffic: string;
  model_preference: string;
  baseline_json: string;
  tier: string | null;
  status: string;
  decision_reason: string | null;
  review_json: string | null;
  sla_due_at: string | null;
  created_at: string;
  updated_at: string;
}
const mockIntakes: MockIntake[] = [];

export const mockHandlers: Record<
  string,
  (args: Record<string, unknown>) => unknown | Promise<unknown>
> = {
  open_folder_dialog: async () => {
    if (typeof window === 'undefined') return null;
    const path = window.prompt('Browser dev mode: enter a workspace path', '/mock/project');
    return path;
  },

  // Plausible usage telemetry so the engine strip and metrics views render in
  // browser dev mode.
  get_usage_stats: async () => ({
    total_completions: 42,
    total_prompt_tokens: 184_000,
    total_completion_tokens: 61_000,
    total_tokens: 245_000,
    total_duration_ms: 1_420_000,
    total_cost_cents: 0,
  }),
  get_usage_by_model: async () => [
    { model_name: 'qwen2.5-coder:7b-instruct', completions: 42, total_tokens: 245_000, total_cost_cents: 0 },
  ],
  get_usage_recent: async (args) => {
    const limit = Math.min(Number(args.limit ?? 40), 200);
    return Array.from({ length: limit }, (_, i) => ({
      model_name: 'qwen2.5-coder:7b-instruct',
      completion_tokens: 600 + (i % 7) * 40,
      duration_ms: 14_000 + (i % 5) * 700,
      created_at: new Date(Date.now() - i * 3_600_000).toISOString(),
    }));
  },

  check_ollama_health: async () => ({ version: 'dev' }),
  list_models: async () => [],
  get_loaded_model: async () => null,
  // App gates the whole UI behind a database self-check. In browser dev mode
  // there is no real DB; report a healthy in-memory one so the loading screen
  // can pass and the UI stays exercisable (the documented purpose of mocks).
  get_db_path: async () => '/mock/openllm_studio.db',
  db_vitals: async () => ({
    ok: true,
    open_ms: 0,
    schema_ms: 0,
    write_ms: 0,
    total_ms: 0,
    journal_mode: 'memory',
    user_version: 0,
    agent_sessions: 0,
    agent_messages: 0,
    error: null,
  }),
  // Landing flow needs at least one "installed" runtime to skip the
  // hardware-scan gate and reach the ready stage in browser dev mode.
  get_binary_statuses: async () => [
    { variant: 'Cpu', installed: true, version: '0.0.0', path: '/mock/llama-server' },
  ],
  get_recommended_binary: async () => 'Cpu',
  fetch_release_manifest: async () => ({
    version: '0.0.0',
    notes: '',
    pub_date: new Date().toISOString(),
    platforms: {},
  }),

  list_projects: async () => {
    return store.projects.slice().sort(
      (a, b) => new Date(b.last_opened_at).getTime() - new Date(a.last_opened_at).getTime()
    );
  },

  upsert_project: async (args: Record<string, unknown>) => {
    const workspaceRoot = String(args.workspaceRoot ?? '');
    const name = String(args.name ?? baseName(workspaceRoot));
    const existing = store.projects.find((p) => p.workspace_root === workspaceRoot);
    if (existing) {
      existing.name = name;
      existing.last_opened_at = now();
    } else {
      store.projects.push({
        workspace_root: workspaceRoot,
        name,
        last_opened_at: now(),
      });
    }
    saveStore(store);
    return store.projects.find((p) => p.workspace_root === workspaceRoot)!;
  },

  delete_project: async (args: Record<string, unknown>) => {
    const workspaceRoot = String(args.workspaceRoot ?? '');
    store.projects = store.projects.filter((p) => p.workspace_root !== workspaceRoot);
    delete store.sessions[workspaceRoot];
    delete store.files[workspaceRoot];
    delete store.permissions[workspaceRoot];
    saveStore(store);
    return undefined;
  },

  list_agent_sessions: async (args: Record<string, unknown>) => {
    const workspaceRoot = String(args.workspaceRoot ?? '');
    return ensureSessions(workspaceRoot);
  },

  get_conversations: async () => store.conversations.slice().sort(
    (a, b) => new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime()
  ),

  create_conversation: async (args: Record<string, unknown>) => {
    const conversation = {
      id: uuid(),
      model_name: String(args.modelName ?? ''),
      title: String(args.title ?? 'New Chat'),
      created_at: now(),
      updated_at: now(),
    };
    store.conversations.push(conversation);
    saveStore(store);
    return conversation;
  },

  update_conversation: async (args: Record<string, unknown>) => {
    const id = String(args.id ?? '');
    const conversation = store.conversations.find((c) => c.id === id);
    if (!conversation) {
      throw new Error(`Conversation ${id} not found`);
    }
    if (args.title != null) conversation.title = String(args.title);
    if (args.modelName != null) conversation.model_name = String(args.modelName);
    conversation.updated_at = now();
    saveStore(store);
    return conversation;
  },

  delete_conversation: async (args: Record<string, unknown>) => {
    const id = String(args.id ?? '');
    store.conversations = store.conversations.filter((c) => c.id !== id);
    delete store.conversationMessages[id];
    saveStore(store);
    return undefined;
  },

  get_messages: async (args: Record<string, unknown>) => {
    const conversationId = String(args.conversationId ?? '');
    return store.conversationMessages[conversationId] ?? [];
  },

  save_message_with_id: async (args: Record<string, unknown>) => {
    const conversationId = String(args.conversationId ?? '');
    const id = String(args.id ?? uuid());
    const role = String(args.role ?? 'user');
    const content = String(args.content ?? '');
    const createdAt = args.createdAt ? String(args.createdAt) : now();
    const list = (store.conversationMessages[conversationId] ??= []);
    const existingIdx = list.findIndex((m) => m.id === id);
    const message = { id, conversation_id: conversationId, role, content, created_at: createdAt };
    if (existingIdx >= 0) list[existingIdx] = message;
    else list.push(message);
    saveStore(store);
    return message;
  },

  save_message: async (args: Record<string, unknown>) => {
    return mockHandlers.save_message_with_id(args);
  },

  update_message: async (args: Record<string, unknown>) => {
    const conversationId = String(args.conversationId ?? '');
    const id = String(args.id ?? '');
    const list = store.conversationMessages[conversationId] ?? [];
    const message = list.find((m) => m.id === id);
    if (!message) throw new Error(`Message ${id} not found`);
    if (args.content != null) message.content = String(args.content);
    if (args.role != null) message.role = String(args.role);
    saveStore(store);
    return message;
  },

  delete_message: async (args: Record<string, unknown>) => {
    const conversationId = String(args.conversationId ?? '');
    const id = String(args.id ?? '');
    store.conversationMessages[conversationId] = (store.conversationMessages[conversationId] ?? []).filter(
      (m) => m.id !== id
    );
    saveStore(store);
    return undefined;
  },

  send_chat_message: async (args: Record<string, unknown>) => {
    // Mirror the backend: persist the outgoing user message so a later
    // get_messages reload shows it (the frontend wipes optimistic rows once
    // the DB is the source of truth).
    const conversationId = String(args.conversationId ?? '');
    const outgoing = (args.messages ?? []) as { role?: string; content?: string }[];
    const userMessage = [...outgoing].reverse().find((m) => m.role === 'user');
    const list = (store.conversationMessages[conversationId] ??= []);
    if (userMessage && userMessage.content) {
      list.push({
        id: uuid(),
        conversation_id: conversationId,
        role: 'user',
        content: userMessage.content,
        created_at: now(),
      });
    }
    saveStore(store);
    return 'Mock assistant reply';
  },

  create_agent_session: async (args: Record<string, unknown>) => {
    const workspaceRoot = String(args.workspaceRoot ?? '');
    const title = String(args.title ?? 'New Chat');
    const modelName = String(args.modelName ?? '');
    const session: AgentSession = {
      id: uuid(),
      title,
      model_name: modelName,
      workspace_root: workspaceRoot,
      created_at: now(),
      updated_at: now(),
    };
    ensureSessions(workspaceRoot).push(session);
    saveStore(store);
    return session;
  },

  get_agent_messages: async (args: Record<string, unknown>) => {
    const sessionId = String(args.sessionId ?? '');
    return ensureMessages(sessionId);
  },

  save_agent_message: async (args: Record<string, unknown>) => {
    const sessionId = String(args.sessionId ?? '');
    const role = String(args.role ?? 'user');
    const content = String(args.content ?? '');
    const toolCallsJson = args.toolCallsJson ? String(args.toolCallsJson) : null;
    const id = args.id ? String(args.id) : uuid();
    const createdAt = args.createdAt ? String(args.createdAt) : now();
    const list = ensureMessages(sessionId);
    const existingIdx = list.findIndex((m) => m.id === id);
    const message: AgentMessageRow = {
      id,
      session_id: sessionId,
      role,
      content,
      tool_calls_json: toolCallsJson,
      created_at: createdAt,
      attachment_name: args.attachmentName != null ? String(args.attachmentName) : null,
    };
    if (existingIdx >= 0) {
      // Upsert: preserve original created_at when re-saving the same id
      message.created_at = list[existingIdx].created_at;
      list[existingIdx] = message;
    } else {
      list.push(message);
    }
    saveStore(store);
    return message;
  },

  rename_agent_session: async (args: Record<string, unknown>) => {
    const sessionId = String(args.sessionId ?? '');
    const title = String(args.title ?? '');
    for (const list of Object.values(store.sessions)) {
      const session = list.find((s) => s.id === sessionId);
      if (session) {
        session.title = title;
        session.updated_at = now();
        break;
      }
    }
    saveStore(store);
    return undefined;
  },

  delete_agent_session: async (args: Record<string, unknown>) => {
    const sessionId = String(args.sessionId ?? '');
    for (const root of Object.keys(store.sessions)) {
      store.sessions[root] = store.sessions[root].filter((s) => s.id !== sessionId);
    }
    delete store.messages[sessionId];
    saveStore(store);
    return undefined;
  },

  detect_hardware: async () => ({
    gpu_name: 'Mock GPU',
    gpu_backend: 'cpu_only',
    vram_gb: 16,
    ram_gb: 32,
    cpu_cores: 8,
    os: 'browser',
    cpu_name: 'Mock CPU',
    is_shared_memory: false,
    selected_gpu_name: 'Mock GPU',
    available_gpus: [
      {
        name: 'Mock GPU',
        backend: 'cpu_only',
        vram_gb: 16,
        is_shared_memory: false,
      },
    ],
  }),

  get_optimization_settings: async () => ({
    quantize_downloads: true,
    prefer_vulkan: true,
  }),
  save_optimization_settings: async () => undefined,
  get_models_root_path: async () => '',
  set_models_root_path: async () => undefined,
  get_external_model_paths: async () => [],
  add_external_model_path: async (args: Record<string, unknown>) => ({
    id: 1,
    path: String(args.path ?? ''),
    label: String(args.label ?? ''),
  }),
  remove_external_model_path: async () => undefined,
  get_model_recommendations: async () => ({
    recommended: [],
    fallback: [],
  }),
  set_clipboard_text: async () => undefined,

  terminal_create: async () => undefined,
  terminal_write: async () => undefined,
  terminal_resize: async () => undefined,
  terminal_kill: async () => undefined,

  run_git_command: async (args: Record<string, unknown>) => {
    const gitArgs = (args.args ?? []) as string[];
    const command = gitArgs.join(' ');

    if (command === 'status --porcelain=v1 -b') {
      return '## main...origin/main\n';
    }
    if (command === 'status --porcelain') {
      return '';
    }
    if (command === 'rev-parse --is-inside-work-tree') {
      return 'true\n';
    }
    if (command === 'rev-parse --abbrev-ref HEAD') {
      return 'main\n';
    }
    if (command.startsWith('branch --format')) {
      return 'main\nfeature-x\nrelease/1.0\n';
    }
    if (command === 'branch -vv') {
      return '* main                abc1234 [origin/main] latest commit\n';
    }
    if (command.startsWith('checkout ')) {
      // Browser dev has no real git worktree to switch — just acknowledge the
      // checkout so the composer pill + git view can update.
      return '';
    }
    if (command === 'remote -v') {
      return 'origin\thttps://github.com/user/repo.git (fetch)\norigin\thttps://github.com/user/repo.git (push)\n';
    }
    if (command === 'init') {
      return 'Initialized empty Git repository\n';
    }
    if (command === 'add -A') {
      return '';
    }
    if (command.startsWith('commit -m ')) {
      const message = gitArgs.slice(2).join(' ').replace(/^["']|["']$/g, '');
      return `[main ${Math.random().toString(36).slice(2, 10)}] ${message}\n`;
    }
    if (command === 'push' || command === 'pull') {
      return '';
    }
    throw new Error(`Mock git command not supported: ${command}`);
  },

  read_workspace_file: async (args: Record<string, unknown>) => {
    const workspaceRoot = String(args.workspaceRoot ?? '');
    const filePath = String(args.path ?? '');
    const files = ensureFiles(workspaceRoot);
    if (filePath in files) {
      return files[filePath];
    }
    throw new Error(`File not found: ${filePath}`);
  },

  write_workspace_file: async (args: Record<string, unknown>) => {
    const workspaceRoot = String(args.workspaceRoot ?? '');
    const filePath = String(args.path ?? '');
    const content = String(args.content ?? '');
    ensureFiles(workspaceRoot)[filePath] = content;
    saveStore(store);
    return undefined;
  },

  list_workspace_files: async (args: Record<string, unknown>) => {
    const workspaceRoot = String(args.workspaceRoot ?? '');
    const dir = normalizePath(String(args.dir ?? ''));
    const files = ensureFiles(workspaceRoot);
    const seen = new Set<string>();
    const nodes: FileNode[] = [];
    for (const relativePath of Object.keys(files)) {
      const normalized = normalizePath(relativePath);
      if (!normalized.startsWith(dir === '' ? '' : dir + '/')) continue;
      const tail = dir === '' ? normalized : normalized.slice(dir.length + 1);
      const name = tail.split('/')[0];
      if (!name || seen.has(name)) continue;
      seen.add(name);
      nodes.push({
        name,
        path: dir === '' ? name : `${dir}/${name}`,
        type: tail.includes('/') ? 'directory' : 'file',
        children: [],
      });
    }
    return nodes;
  },

  start_workspace_watch: async () => undefined,
  stop_workspace_watch: async () => undefined,

  load_permissions: async (args: Record<string, unknown>) => {
    const workspaceRoot = String(args.workspaceRoot ?? '');
    return store.permissions[workspaceRoot] ?? {};
  },

  // No-op in browser dev: the backend scope guard only exists in the Tauri build.
  set_workspace_root: async () => undefined,
  clear_workspace_root: async () => undefined,

  sandbox_status: async () => ({
    active: false,
    policy_active: false,
    degraded: false,
    profile: 'none',
    child_enforcement: { available: false, backend: 'none', reason: null },
  }),
  sandbox_apply: async () => ({
    applied: true,
    active: false,
    policy_active: true,
    degraded: true,
    profile: 'workspace',
    child_enforcement: {
      available: false,
      backend: 'browser-mock',
      reason: 'The browser mock does not provide OS child containment',
    },
  }),
  sandbox_clear: async () => undefined,
  sandbox_validate_path: async () => undefined,

  get_crash_log: async () => 'No crash log available (browser mock).',
  report_crash: async () => ({
    reportId: 'mock-crash',
    written: true,
    path: '(browser mock) crash-reports/crash-mock-crash.json',
    uploaded: false,
    error: null,
  }),
  'plugin:updater|check': async () => null,
  'plugin:updater|install': async () => undefined,

  backup_database: async () => ({
    name: 'openllm-studio-backup-mock.db',
    path: '/mock/backups/openllm-studio-backup-mock.db',
    sizeBytes: 1024,
    createdAt: new Date().toISOString(),
  }),
  list_database_backups: async () => [],
  restore_database: async () => 'Mock: database restored. Restart the app for changes to take effect.',
  delete_database_backup: async () => undefined,

  save_permission: async (args: Record<string, unknown>) => {
    const workspaceRoot = String(args.workspaceRoot ?? '');
    const toolName = String(args.toolName ?? '');
    const permission = String(args.permission ?? '');
    store.permissions[workspaceRoot] = store.permissions[workspaceRoot] ?? {};
    store.permissions[workspaceRoot][toolName] = permission;
    saveStore(store);
    return undefined;
  },

  search_code: async () => [] as SearchResult[],
  glob_search: async () => [] as GlobMatch[],
  run_linter: async () => [] as LintIssue[],
  run_tests: async (): Promise<TestRunResult> => ({
    command: '',
    exit_code: 0,
    stdout: '',
    stderr: '',
    timed_out: false,
    detected_framework: '',
  }),

  apply_diff: async (args: Record<string, unknown>) => {
    const workspaceRoot = String(args.workspaceRoot ?? '');
    const path = String(args.path ?? '');
    const search = String(args.search ?? '');
    const replace = String(args.replace ?? '');
    const files = ensureFiles(workspaceRoot);
    const current = files[path];
    if (typeof current !== 'string') {
      throw new Error(`File not found: ${path}`);
    }
    if (!current.includes(search)) {
      throw new Error(`Search text not found in ${path}`);
    }
    files[path] = current.replace(search, replace);
    saveStore(store);
    return files[path];
  },

  coding_agent_chat: async () => ({
    content:
      'This is a browser-dev mock response. Run `npm run tauri dev` to use the real local runtime.',
    tool_calls: [],
    finish_reason: 'stop',
  }),

  // Global skills catalog (in-memory for browser dev)
  list_global_skills: async () => {
    const storeAny = store as { globalSkills?: Record<string, { id: string; name: string; description: string; content: string }> };
    storeAny.globalSkills = storeAny.globalSkills ?? {};
    return Object.values(storeAny.globalSkills).map((s) => ({
      id: s.id,
      name: s.name,
      description: s.description,
      category: '',
    }));
  },
  create_global_skill: async (args: Record<string, unknown>) => {
    const storeAny = store as { globalSkills?: Record<string, { id: string; name: string; description: string; content: string }> };
    storeAny.globalSkills = storeAny.globalSkills ?? {};
    const id = String(args.skillId || args.skill_id || 'skill')
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, '-')
      .replace(/^-+|-+$/g, '');
    if (!id) throw new Error('Invalid skill id');
    if (storeAny.globalSkills[id]) throw new Error(`Skill '${id}' already exists`);
    const name = String(args.name || id);
    const description = String(args.description || '');
    const content = args.content != null
      ? String(args.content)
      : `---\nname: ${name}\ndescription: ${description}\n---\n\n# ${name}\n\n${description}\n`;
    storeAny.globalSkills[id] = { id, name, description, content };
    saveStore(store);
    return id;
  },
  read_global_skill: async (args: Record<string, unknown>) => {
    const storeAny = store as { globalSkills?: Record<string, { content: string }> };
    const id = String(args.skillId || args.skill_id || '');
    const skill = storeAny.globalSkills?.[id];
    if (!skill) throw new Error(`Skill not found: ${id}`);
    return skill.content;
  },
  global_skills_dir: async () => '(browser mock) global skills',
  add_global_skill_to_project: async (args: Record<string, unknown>) => {
    const skillId = String(args.skillId || args.skill_id || '');
    const workspaceRoot = String(args.workspaceRoot || args.workspace_root || '');
    const storeAny = store as { globalSkills?: Record<string, { content: string }> };
    const skill = storeAny.globalSkills?.[skillId];
    if (!skill) throw new Error(`Skill not found: ${skillId}`);
    const path = `.openllm/skills/${skillId}/SKILL.md`;
    ensureFiles(workspaceRoot)[path] = skill.content;
    saveStore(store);
    return path;
  },
  import_skill_from_path: async () => 'imported-skill',
  migrate_legacy_skills: async () => 0,

  web_fetch: async () => '',
  web_search: async () => [],
  agent_log: async () => undefined,

  mcp_list_servers: async () => [],
  mcp_list_tools: async () => [],
  mcp_get_config: async () => ({ servers: [] }),
  mcp_get_project_overrides: async () => [],
  mcp_import_from_claude_cursor: async () => [],
  mcp_encrypt_secret: async (args: any) => `__OPENLLM_ENC__:mock${args?.plain ?? ''}`,
  mcp_decrypt_secret: async (args: any) => (args?.token ?? '').replace('__OPENLLM_ENC__:mock', ''),
  set_telemetry_opt_in: async () => undefined,
  get_telemetry_opt_in: async () => false,
  get_telemetry_summary: async () => ({ opt_in: false, server_starts: {} }),
  mcp_save_config: async () => undefined,
  mcp_start_all: async () => ({ started: [], failed: [] }),
  mcp_start_server: async () => undefined,
  mcp_stop_server: async () => undefined,
  mcp_test_connection: async () => undefined,
  mcp_call_tool: async () => '',

  get_app_secrets: async () => {
    const vault = loadMockSecretVault();
    const secrets: Record<string, string> = {};
    for (const [name, token] of Object.entries(vault)) {
      secrets[name] = decodeMockSecret(token);
    }
    return secrets;
  },
  set_app_secret: async (args: Record<string, unknown>) => {
    const name = String(args.name ?? '');
    validateMockSecretName(name);
    if (typeof args.value !== 'string') throw new Error('Mock application secret must be a string');
    const value = args.value;
    const vault = loadMockSecretVault();
    if (value) vault[name] = encodeMockSecret(value);
    else delete vault[name];
    saveMockSecretVault(vault);
  },
  delete_app_secret: async (args: Record<string, unknown>) => {
    const name = String(args.name ?? '');
    validateMockSecretName(name);
    const vault = loadMockSecretVault();
    delete vault[name];
    saveMockSecretVault(vault);
  },

  runtime_bench: async () => ({ prompt_tok_s: 0, model_tok_s: 0, raw: '' }),
  runtime_version: async () => 'mock-0.0.0',

  git_checkpoint: async () => undefined,

  create_workspace_directory: async () => undefined,
  delete_workspace_path: async (args: Record<string, unknown>) => {
    const workspaceRoot = String(args.workspaceRoot ?? '');
    const target = normalizePath(String(args.path ?? '')).replace(/^\.\//, '').replace(/\/$/, '');
    const files = ensureFiles(workspaceRoot);
    for (const filePath of Object.keys(files)) {
      if (filePath === target || filePath.startsWith(`${target}/`)) {
        delete files[filePath];
      }
    }
    saveStore(store);
    return undefined;
  },
  rename_workspace_path: async () => undefined,
  duplicate_workspace_path: async (args: Record<string, unknown>) =>
    `${args.path ?? ''}.copy`,

  // -------------------------------------------------------------------------
  // ADOPT pillar: receipts, passport, governance, egress and fleet.
  // These keep the browser-dev panels renderable without the Rust backend.
  // Argument objects use the snake_case names the Rust commands declare.
  // -------------------------------------------------------------------------
  query_audit_events: async () => [],
  verify_audit_chain: async () => ({
    valid: true,
    signature_valid: true,
    chain_valid: true,
    checked: 0,
    failed_indexes: [],
    root_hash: '',
    reasons: [],
  }),
  export_signed_receipts: async (args: Record<string, unknown>) =>
    args?.format === 'csv' ? 'event_type,severity,timestamp\n' : '{"events":[]}',
  generate_compliance_passport: async () => JSON.stringify({
    generated_at: now(),
    product: { name: 'OpenLLM Studio', version: '0.1.7' },
    data_inventory: {},
    posture: {},
    controls: {},
    audit_chain: { valid: true, checked: 0, signature_valid: true },
    approved_models: [],
    classification_policy: {},
    sbom_hash: '',
    signature: 'mock-signature',
    signing_public_key: 'mock-public-key',
  }),
  verify_passport_json: async () => ({ valid: true, signature_valid: true, chain_valid: true, reasons: [] }),

  get_team_host_status: async () => ({ running: false, addr: null, port: 9876 }),
  start_team_host: async () => 'ok',
  get_user_profile: async () => ({ name: 'Dev User', email: 'dev@example.com' }),
  get_enforced_restrictions: async () => ({ disabled_features: [], model_host: null, force_local_only: false }),
  search_hf_models: async () => [],
  get_hf_model_files: async () => [],
  download_hf_model: async () => undefined,

  egress_snapshot: async () => ({ enabled: false, allowlist: [], deny_all: false }),
  get_egress_policy: async () => ({ enabled: false, allowlist: [], deny_all: false }),
  set_egress_policy: async () => undefined,
  set_egress_policy_command: async () => undefined,
  check_egress_allowed: async () => true,

  rbac_my_permissions: async () => ({
    role: 'owner',
    permissions: ['gateway:write', 'gateway:read', 'fleet:write', 'fleet:read'],
    actor: { email: 'dev@example.com', role: 'owner', source: 'browser-mock' },
    enforce_sso: false,
  }),
  rbac_set_owner_email: async () => undefined,
  rbac_enforce_sso: async () => undefined,
  rbac_get_policy: async () => ({
    owner_email: 'dev@example.com',
    enforce_sso: false,
    matrix: [
      { role: 'owner', permissions: ['gateway:write', 'gateway:read', 'fleet:write', 'fleet:read'] },
      { role: 'admin', permissions: ['gateway:write', 'gateway:read'] },
      { role: 'member', permissions: ['gateway:read'] },
      { role: 'viewer', permissions: [] },
    ],
  }),
  check_sso_enforcement: async () => ({ enforced: false, has_valid_session: false, satisfied: true, reason: '' }),

  gateway_create_client_key: async (args: Record<string, unknown>) => ({
    id: `mock-key-${Date.now().toString(36)}`,
    name: String(args?.name ?? 'studio-quickstart'),
    key: `mock-key-${Math.random().toString(36).slice(2, 12)}`,
    scopes: Array.isArray(args?.scopes) ? args.scopes : ['inference:chat', 'models:read'],
    token_budget: null,
    rate_limit_per_min: null,
    created_at: now(),
  }),
  gateway_list_client_keys: async () => [],
  gateway_revoke_client_key: async () => undefined,
  gateway_usage: async () => ({ total_tokens_used: 0, keys: [] }),

  fleet_list_tasks: async () => [],
  fleet_task_stats: async () => ({ queued: 0, running: 0, completed: 0, failed: 0, cancelled: 0, total: 0 }),
  fleet_create_task: async (args: Record<string, unknown>) => {
    const stamp = now();
    return {
      id: `task-${Date.now().toString(36)}`,
      title: String(args?.title ?? 'Mock task'),
      prompt: String(args?.prompt ?? ''),
      status: 'queued',
      assigned_node: null,
      created_by: String(args?.created_by ?? 'dev@example.com'),
      created_at: stamp,
      updated_at: stamp,
      result: null,
      error: null,
      attempts: 0,
      max_attempts: typeof args?.max_attempts === 'number' ? args.max_attempts : 3,
    };
  },
  fleet_claim_task: async () => null,
  fleet_complete_task: async (args: Record<string, unknown>) => ({
    id: String(args?.id ?? ''), status: 'completed', result: String(args?.result ?? 'Done'),
  }),
  fleet_fail_task: async (args: Record<string, unknown>) => ({
    id: String(args?.id ?? ''), status: 'failed', error: String(args?.error ?? 'Failed'),
  }),
  fleet_cancel_task: async (args: Record<string, unknown>) => ({
    id: String(args?.id ?? ''), status: 'cancelled',
  }),

  // --- CONNECT / classification / evidence (browser dev mode) ---
  provider_list: async () => mockProviders.slice(),
  provider_health: async () => true,
  provider_register_openai_compatible: async (args: Record<string, unknown>) => {
    const request = (args.request ?? {}) as Record<string, unknown>;
    const info = {
      id: String(request.id ?? ''),
      kind: 'cloud',
      kind_label: 'Cloud provider',
      data_class: String(request.data_class ?? 'internal'),
      model: String(request.model ?? ''),
    };
    const existing = mockProviders.findIndex((p) => p.id === info.id);
    if (existing >= 0) mockProviders[existing] = info;
    else mockProviders.push(info);
    return info;
  },
  provider_register_aws: async (args: Record<string, unknown>) => {
    const request = (args.request ?? {}) as Record<string, unknown>;
    const info = {
      id: String(request.id ?? ''),
      kind: 'cloud',
      kind_label: 'Cloud provider',
      data_class: 'internal',
      model: String(request.model ?? ''),
    };
    const existing = mockProviders.findIndex((p) => p.id === info.id);
    if (existing >= 0) mockProviders[existing] = info;
    else mockProviders.push(info);
    return info;
  },
  provider_chat: async (args: Record<string, unknown>) => ({
    id: 'chatcmpl-mock',
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model: 'mock-provider',
    choices: [{
      index: 0,
      message: { role: 'assistant', content: `Mock reply from ${String(args.provider_id ?? 'auto')}` },
      finish_reason: 'stop',
    }],
  }),
  // Development-only approximation of the conservative Rust classifier. The
  // real classification and routing enforcement always happen in Rust.
  classify_text: async (args: Record<string, unknown>) => {
    const text = String(args.text ?? '');
    if (!text.trim()) return 'internal';
    if (/@[\w.-]+\.[A-Za-z]{2,}|\d{3}-\d{2}-\d{4}|\bmrn\b|\b(?:phi|hipaa|confidential|diagnos\w*)\b/i.test(text)) {
      return 'confidential';
    }
    if (/^\s*(?:\[|classification\s*[:=]\s*)?public\b/im.test(text)) return 'public';
    return 'internal';
  },
  get_routing_policy: async () => ({ ...mockRoutingPolicy }),
  set_routing_policy: async (args: Record<string, unknown>) => {
    const policy = (args.policy ?? {}) as typeof mockRoutingPolicy;
    mockRoutingPolicy = {
      allow_cloud_for_confidential: Boolean(policy.allow_cloud_for_confidential),
      allowed_providers: Array.isArray(policy.allowed_providers) ? policy.allowed_providers : [],
    };
    return undefined;
  },
  cloud_registry_push: async () => undefined,
  cloud_registry_pull: async () => undefined,
  cloud_registry_list: async () => [],
  cloud_registry_verify: async () => false,
  notary_verify_before_load: async () => ({ decision: 'warn', reason: 'Browser mock: verification skipped' }),
  audit_set_readonly: async () => undefined,
  verify_evidence_package: async () => ({
    valid: true, signature_valid: true, digest_valid: true, trust: 'mock', failed_checks: 0, reasons: [],
  }),
  get_siem_webhook_url_command: async () => null,
  set_siem_webhook_url_command: async () => undefined,
  send_evidence_to_siem: async () => ({ sent: false, status: null, reason: 'Browser mock: no webhook configured' }),

  // --- A5 vertical starter kits (snake_case wire, see enterpriseIpc.ts) ---
  starter_kit_list: async () => MOCK_STARTER_KITS.map((kit) => ({ ...kit })),
  starter_kit_apply: async (args: Record<string, unknown>) => {
    const kitId = String(args.kitId ?? args.kit_id ?? '');
    const kit = MOCK_STARTER_KITS.find((item) => item.id === kitId) ?? MOCK_STARTER_KITS[0];
    const workspace = String(args.workspace ?? '');
    return {
      kit_id: kit.id,
      workspace,
      path: `${workspace.replace(/\\/g, '/').replace(/\/$/, '')}/.openllm/starter-kit.json`,
      applied_by: String(args.createdBy ?? args.created_by ?? 'dev@example.com'),
      applied_at: now(),
      checklist: kit.compliance_controls.map((control) => `Verify: ${control}`),
      created: true,
    };
  },
  starter_kit_details: async (args: Record<string, unknown>) => {
    const kitId = String(args.kit_id ?? args.kitId ?? '');
    const kit = MOCK_STARTER_KITS.find((item) => item.id === kitId) ?? MOCK_STARTER_KITS[0];
    const details = MOCK_STARTER_KIT_DETAILS[kit.id] ?? {
      readme: `# ${kit.name}\n\n${kit.description}`,
      manifest: JSON.stringify(kit, null, 2),
      files: ['README.md', 'manifest.json'],
    };
    return { kit_id: kit.id, ...details };
  },

  // --- Enterprise provisioning + evidence exports (snake_case wire) ---
  scim_status: async () => ({
    enabled: mockScimEnabled,
    endpoint: mockScimEnabled ? 'https://idp.example.com/scim/v2' : null,
    last_sync_at: mockScimEnabled ? now() : null,
    last_error: null,
  }),
  scim_set_enabled: async (args: Record<string, unknown>) => {
    mockScimEnabled = Boolean(args.enabled);
    return {
      enabled: mockScimEnabled,
      endpoint: mockScimEnabled ? 'https://idp.example.com/scim/v2' : null,
      last_sync_at: mockScimEnabled ? now() : null,
      last_error: null,
    };
  },
  generate_sbom: async () => {
    const bomJson = JSON.stringify({
      bomFormat: 'CycloneDX',
      specVersion: '1.5',
      version: 1,
      components: [
        { type: 'application', name: 'openllm-studio', version: '0.1.7' },
        { type: 'library', name: '@tauri-apps/api', version: '2.12.0' },
      ],
      browser_mock: true,
    }, null, 2);
    return {
      path: '/mock/evidence/sbom.json',
      sha256: 'mock-sbom-sha256',
      component_count: 2,
      bom_json: bomJson,
      status: 'generated',
      generated: true,
    };
  },
  generate_compliance_passport_pdf: async (args: Record<string, unknown>) =>
    String(args.out_path ?? args.outPath ?? '/mock/openllm-compliance-passport.pdf'),
  export_trace_evidence: async () => JSON.stringify({
    exported_at: now(),
    mapping: { TRACE: 'mock-mapping' },
    signed_receipts: { events: [], valid: true },
    browser_mock: true,
  }, null, 2),
  usage_attestation: async (args: Record<string, unknown>) => ({
    generated_at: now(),
    period: String(args.period ?? new Date().toISOString().slice(0, 7)),
    billing_stats: { total_sessions: 42, total_messages: 245000 },
    fleet_rollup: { queued: 0, running: 0, completed: 0, failed: 0, cancelled: 0, total: 0 },
    attestation_hash: 'mock-attestation-hash',
    signature: 'mock-signature',
    signing_public_key: 'mock-public-key',
    disclaimer: 'Browser mock attestation — not a real signature.',
  }),

  // --- Custom evidence templates (snake_case wire, see enterpriseIpc.ts) ---
  evidence_template_save: async (args: Record<string, unknown>) => {
    const sectionsJson = String(args.sections_json ?? '');
    let sections: Array<{ key?: unknown; title?: unknown; source?: unknown; control?: unknown }>;
    try {
      sections = JSON.parse(sectionsJson) as typeof sections;
    } catch {
      throw new Error(`Invalid sections_json: ${sectionsJson}`);
    }
    if (!Array.isArray(sections) || sections.length === 0) {
      throw new Error('An evidence template needs at least one section.');
    }
    const keys = new Set<string>();
    for (const section of sections) {
      const key = String(section?.key ?? '').trim();
      const title = String(section?.title ?? '').trim();
      const source = String(section?.source ?? '');
      if (!key || !title) throw new Error('Every template section needs a key and a title.');
      if (!MOCK_EVIDENCE_SOURCES.includes(source)) {
        throw new Error(`Unknown evidence source '${source}'. Expected one of: ${MOCK_EVIDENCE_SOURCES.join(', ')}`);
      }
      if (keys.has(key)) throw new Error(`Duplicate template section key '${key}'.`);
      keys.add(key);
    }
    const name = String(args.name ?? '').trim();
    if (!name) throw new Error('An evidence template needs a name.');
    const id = String(args.id ?? '').trim();
    const stamp = now();
    if (id) {
      const existing = mockEvidenceTemplates.find((t) => t.id === id);
      if (!existing) throw new Error(`Unknown evidence template '${id}'.`);
      existing.name = name;
      existing.sections_json = sectionsJson;
      return existing;
    }
    const template: MockEvidenceTemplate = {
      id: `evt_${uuid().replace(/-/g, '')}`,
      name,
      sections_json: sectionsJson,
      created_by: 'dev@example.com',
      created_at: stamp,
    };
    mockEvidenceTemplates.push(template);
    return template;
  },
  evidence_template_list: async () => mockEvidenceTemplates.map((t) => ({ ...t })),
  evidence_template_render: async (args: Record<string, unknown>) => {
    const id = String(args.id ?? '');
    const template = mockEvidenceTemplates.find((t) => t.id === id);
    if (!template) throw new Error(`Unknown evidence template '${id}'.`);
    let sections: Array<{ key: string; title: string; source: string; control?: string | null }> = [];
    try {
      sections = JSON.parse(template.sections_json) as typeof sections;
    } catch {
      throw new Error(`Invalid sections_json: ${template.sections_json}`);
    }
    return {
      template_id: template.id,
      template_name: template.name,
      generated_at: now(),
      sections: sections.map((section) => ({
        key: section.key,
        title: section.title,
        source: section.source,
        control: section.control ?? null,
        data: mockEvidenceSnapshot(section.source),
      })),
    };
  },
  evidence_template_select: async (args: Record<string, unknown>) => {
    const id = args.id == null ? null : String(args.id);
    if (id && !mockEvidenceTemplates.some((t) => t.id === id)) {
      throw new Error(`Unknown evidence template '${id}'.`);
    }
    mockSelectedEvidenceTemplateId = id;
    return undefined;
  },
  evidence_template_selected: async () =>
    mockEvidenceTemplates.find((t) => t.id === mockSelectedEvidenceTemplateId) ?? null,
  verify_passport_pdf: async () => ({ valid: true, reason: '', trust: 'self-attested' }),

  // --- O3 GPU capacity pool (snake_case wire, see enterpriseIpc.ts) ---
  gpu_pool_list_nodes: async () => mockPoolNodes.slice(),
  gpu_pool_register_node: async (args: Record<string, unknown>) => {
    const node = {
      id: String(args.id ?? `node-${mockPoolNodes.length + 1}`),
      name: String(args.name ?? 'Mock node'),
      vram_gb: Number(args.vramGb ?? args.vram_gb ?? 0),
      model_hashes: Array.isArray(args.modelHashes ?? args.model_hashes)
        ? (args.modelHashes ?? args.model_hashes)
        : [],
      healthy: true,
      last_seen: now(),
    };
    mockPoolNodes.push(node);
    return node;
  },
  gpu_pool_heartbeat: async (args: Record<string, unknown>) => {
    const id = String(args.nodeId ?? args.node_id ?? '');
    let node = mockPoolNodes.find((item) => item.id === id);
    if (!node) {
      node = {
        id,
        name: id || 'Mock node',
        vram_gb: Number(args.vramGb ?? args.vram_gb ?? 0),
        model_hashes: [],
        healthy: true,
        last_seen: now(),
      };
      mockPoolNodes.push(node);
    } else {
      node.last_seen = now();
      node.healthy = true;
    }
    return node;
  },
  gpu_pool_verify_model_sync: async () => [],
  gpu_pool_schedule_job: async (args: Record<string, unknown>) => {
    const job = {
      id: `job-${mockPoolJobs.length + 1}`,
      kind: String(args.kind ?? 'inference'),
      model_hash: String(args.modelHash ?? args.model_hash ?? ''),
      estimated_vram: Number(args.estimatedVram ?? args.estimated_vram ?? 0),
      node_id: String(args.nodeId ?? args.node_id ?? ''),
      status: 'queued',
      tokens: 0,
      seconds: 0,
      department: args.department ?? null,
      created_by: String(args.createdBy ?? args.created_by ?? 'dev@example.com'),
      created_at: now(),
    };
    mockPoolJobs.push(job);
    return job;
  },
  gpu_pool_record_usage: async (args: Record<string, unknown>) => {
    const job = {
      id: `usage-${mockPoolJobs.length + 1}`,
      kind: 'usage',
      model_hash: String(args.modelHash ?? args.model_hash ?? ''),
      estimated_vram: 0,
      node_id: String(args.nodeId ?? args.node_id ?? ''),
      status: 'completed',
      tokens: Number(args.tokens ?? 0),
      seconds: Number(args.seconds ?? 0),
      department: String(args.department ?? ''),
      created_by: String(args.createdBy ?? args.created_by ?? 'dev@example.com'),
      created_at: now(),
    };
    mockPoolJobs.push(job);
    return job;
  },
  gpu_pool_stats: async () => ({
    node_count: mockPoolNodes.length,
    healthy_nodes: mockPoolNodes.length,
    total_vram_gb: mockPoolNodes.reduce((sum, node) => sum + Number(node.vram_gb ?? 0), 0),
    scheduled_jobs: mockPoolJobs.length,
    usage_events: mockPoolJobs.length,
    total_tokens: mockPoolJobs.reduce((sum, job) => sum + Number(job.tokens ?? 0), 0),
    total_seconds: mockPoolJobs.reduce((sum, job) => sum + Number(job.seconds ?? 0), 0),
    chargeback: [],
  }),

  // --- Private AI setup: discovery, intake, triage, decisions, bundles ---
  // Wire shapes mirror the Rust structs in discovery.rs / use_case_intake.rs /
  // deploy_bundle.rs so browser dev exercises the same contract as Tauri.
  discovery_scan: async () => [
    {
      kind: 'ollama',
      name: 'Local Ollama runtime',
      base_url: 'http://127.0.0.1:11434',
      reachable: true,
      auth_hint: 'No credentials present',
    },
    {
      kind: 'cloud_credentials',
      name: 'Cloud credentials',
      base_url: '',
      reachable: true,
      auth_hint: 'Credential variables detected; values are never shown',
    },
  ],
  intake_create: async (args: Record<string, unknown>) => {
    const stamp = now();
    const record: MockIntake = {
      id: `intake-${uuid()}`,
      owner: String(args.owner ?? ''),
      use_case: String(args.use_case ?? ''),
      data_class: String(args.data_class ?? 'internal'),
      traffic: String(args.traffic ?? 'low'),
      model_preference: String(args.model_preference ?? 'local'),
      baseline_json: String(args.baseline_json ?? '{}'),
      tier: null,
      status: 'submitted',
      decision_reason: null,
      review_json: null,
      sla_due_at: null,
      created_at: stamp,
      updated_at: stamp,
    };
    mockIntakes.push(record);
    return { ...record };
  },
  intake_list: async () => mockIntakes.map((item) => ({ ...item })),
  intake_triage: async (args: Record<string, unknown>) => {
    const record = mockIntakes.find((item) => item.id === String(args.id ?? '')) ?? mockIntakes[0];
    if (!record) throw new Error('Use case not found.');
    const rawTier = String(args.tier ?? '1').toLowerCase().replace(/[ _]/g, '-');
    const tier = rawTier.includes('3') ? 'tier3' : rawTier.includes('2') ? 'tier2' : 'tier1';
    const days = tier === 'tier3' ? 30 : tier === 'tier2' ? 15 : 5;
    const autoApprove = tier === 'tier1' && ['public', 'internal', ''].includes(record.data_class);
    record.tier = tier;
    record.status = autoApprove ? 'approved' : 'triaged';
    record.decision_reason = autoApprove
      ? 'Auto-approved by policy: Tier 1 with public/internal data classification'
      : null;
    record.review_json = autoApprove
      ? JSON.stringify({ auto: true, tier, policy: 'tier1_low_data_class' })
      : null;
    record.sla_due_at = new Date(Date.now() + days * 86_400_000).toISOString();
    record.updated_at = now();
    return { ...record };
  },
  intake_decide: async (args: Record<string, unknown>) => {
    const decision = String(args.decision ?? '').toLowerCase();
    if (!['approve', 'approved', 'allow', 'reject', 'rejected', 'deny'].includes(decision)) {
      throw new Error("Decision must be 'approve' or 'reject'.");
    }
    const record = mockIntakes.find((item) => item.id === String(args.id ?? '')) ?? mockIntakes[0];
    if (!record) throw new Error('Use case not found.');
    record.status = ['reject', 'rejected', 'deny'].includes(decision) ? 'rejected' : 'approved';
    record.review_json = String(args.review_json ?? '{}');
    record.decision_reason = record.status === 'approved' ? 'Approved by reviewer' : 'Rejected by reviewer';
    record.updated_at = now();
    return { ...record };
  },
  deploy_bundle_generate: async (args: Record<string, unknown>) => {
    const intakeId = String(args.intake_id ?? '');
    const target = String(args.target ?? 'helm');
    if (!['helm', 'ecs', 'terraform', 'compose'].includes(target)) {
      throw new Error(`Unknown deploy target '${target}'.`);
    }
    const manifestPath = `/mock/bundles/${intakeId}-${target}/manifest.json`;
    return {
      deployment_id: `deploy-${uuid()}`,
      directory: `/mock/bundles/${intakeId}-${target}`,
      target,
      manifest_path: manifestPath,
      files: [
        { path: manifestPath, sha256: `mock-sha256-${intakeId}-${target}`, bytes: 1024 },
        { path: `/mock/bundles/${intakeId}-${target}/values.yaml`, sha256: `mock-sha256-values-${intakeId}`, bytes: 512 },
      ],
    };
  },
};
