export interface FileNode {
  name: string;
  path: string;
  type: 'file' | 'directory';
  children?: FileNode[];
}

export interface WorkspaceState {
  rootPath: string | null;
  openFiles: string[];
  activeFile: string | null;
  expandedDirs: Set<string>;
  fileContents: Record<string, string>;
  unsavedChanges: Record<string, string>;
}

export interface PendingEdit {
  id: string;
  path: string;
  original: string;
  proposed: string;
  description: string;
  kind: 'edit' | 'create';
  addedLines: number;
  removedLines: number;
  editCount: number;
  status: 'pending' | 'accepted' | 'rejected';
}

export interface SearchResult {
  path: string;
  line_number: number;
  line_content: string;
  match_start: number;
  match_end: number;
}

export interface ToolCallResult {
  id: string;
  type: string;
  function: {
    name: string;
    arguments: string;
  };
}

export interface ToolCall {
  id: string;
  tool: string;
  args: Record<string, unknown>;
  /** Final tool result text (set when status is completed/failed). */
  result?: string;
  status: 'pending' | 'executing' | 'completed' | 'failed';
}

export interface ToolResultItem {
  toolName: string;
  content: string;
  toolCallId: string;
  /** Args the tool was called with — used to show file name / command / query in the result card. */
  args?: Record<string, unknown>;
}

/** Snapshot of a file before an agent edit — enables per-message revert. */
export interface FileChangeSnapshot {
  path: string;
  /** Content before the agent's change (empty string for new files). */
  original: string;
  /** Content after the change (optional; used for diffs). */
  proposed?: string;
  added?: number;
  removed?: number;
  kind?: 'create' | 'edit';
}

import { extractImageAttachment } from '../attachments';

export interface AgentMessage {
  id: string;
  role: 'user' | 'assistant' | 'tool';
  content: string;
  toolCalls?: ToolCall[];
  toolResults?: ToolResultItem[];
  pendingEdits?: PendingEdit[];
  editSummary?: Array<{ path: string; added: number; removed: number; kind?: 'create' | 'edit' }>;
  /**
   * Files this assistant turn modified, with pre-edit content so the user can
   * "Revert to here" and restore disk state.
   */
  fileSnapshots?: FileChangeSnapshot[];
  /** Name of a user-attached file (PDF, txt, …) for this message, if any. */
  attachmentName?: string;
  createdAt: string;
}

/** Leading marker written into user message content when a file is attached. */
export const ATTACHED_FILE_MARKER = /^\[Attached:\s*([^\]]+)\]\s*\n*/;

/** Resolve which file was attached to a message (DB column or content marker). */
export function resolveAttachmentName(msg: {
  attachmentName?: string | null;
  content?: string;
}): string | undefined {
  const fromField = msg.attachmentName?.trim();
  if (fromField) return fromField;
  const m = msg.content?.match(ATTACHED_FILE_MARKER);
  if (m?.[1]?.trim()) return m[1].trim();
  // Image attachments use their own marker (`[Attached image: NAME]`).
  return extractImageAttachment(msg.content ?? '').name;
}

/** Body text without the `[Attached: name]` prefix. */
export function stripAttachmentMarker(content: string): string {
  return content.replace(ATTACHED_FILE_MARKER, '').trim();
}

export interface ChatSession {
  id: string;
  title: string;
  messages: AgentMessage[];
  modelName: string;
  createdAt: string;
  updatedAt?: string;
  lastActiveAt: string;
  /** Pinned sessions are kept open and shown first in the tab strip. */
  pinned?: boolean;
  /** Cumulative input + output tokens used by this session. */
  cumulativeTokens?: number;
}

export interface CommandHistoryItem {
  id: string;
  command: string;
  output: string;
  timestamp: number;
  /** Session that produced the command; enables per-chat sidebar filtering. */
  sessionId?: string;
  /** Present when a delegated subagent ran the command. */
  agentName?: string;
}

export type InspectorView =
  | { type: 'git' }
  | { type: 'environment' }
  | { type: 'review' }
  | { type: 'plan' }
  | { type: 'sources' }
  | { type: 'skills' }
  | { type: 'rules' }
  | { type: 'memory' }
  | { type: 'file'; path: string; content?: string }
  | { type: 'diff'; editId: string; path: string }
  | { type: 'diff'; path: string; oldText: string; newText: string }
  | { type: 'diff'; path: string; oldPath?: string }
  | { type: 'command'; selectedCommandId?: string }
  | { type: 'database' }
  | { type: 'metrics' }
  | { type: 'tasks' }
  | { type: 'subagents' }
  | { type: 'mcp' };

export function getLanguageFromPath(path: string | null | undefined): string {
  if (!path) return 'plaintext';
  const ext = path.split('.').pop()?.toLowerCase() || '';
  const langMap: Record<string, string> = {
    ts: 'typescript',
    tsx: 'typescript',
    js: 'javascript',
    jsx: 'javascript',
    rs: 'rust',
    py: 'python',
    rb: 'ruby',
    go: 'go',
    java: 'java',
    kt: 'kotlin',
    cs: 'csharp',
    cpp: 'cpp',
    c: 'c',
    h: 'c',
    hpp: 'cpp',
    html: 'html',
    htm: 'html',
    css: 'css',
    scss: 'scss',
    less: 'less',
    json: 'json',
    yaml: 'yaml',
    yml: 'yaml',
    toml: 'toml',
    md: 'markdown',
    sql: 'sql',
    sh: 'shell',
    bash: 'shell',
    zsh: 'shell',
    dockerfile: 'dockerfile',
    xml: 'xml',
    svg: 'xml',
    lua: 'lua',
    php: 'php',
    swift: 'swift',
    dart: 'dart',
    vue: 'html',
    svelte: 'html',
  };
  return langMap[ext] || 'plaintext';
}

export function getFileIcon(name: string | null | undefined): string {
  if (!name) return 'FILE';
  const ext = name.split('.').pop()?.toLowerCase() || '';
  const iconMap: Record<string, string> = {
    ts: 'TS', tsx: 'TSX', js: 'JS', jsx: 'JSX',
    rs: 'RS', py: 'PY', rb: 'RB', go: 'GO',
    java: 'JAVA', kt: 'KT', cs: 'CS', cpp: 'CPP', c: 'C',
    json: 'JSON', yaml: 'YAML', yml: 'YML', toml: 'TOML',
    md: 'MD', html: 'HTML', css: 'CSS', scss: 'SCSS', less: 'LESS',
    sql: 'SQL', sh: 'SH', bash: 'BASH',
    vue: 'VUE', svelte: 'SVELTE', dockerfile: 'DOCKER',
  };
  return iconMap[ext] || 'FILE';
}

export function getFileColor(name: string | null | undefined): { bg: string; text: string } {
  if (!name) return { bg: '#8a8a8a', text: '#ffffff' };
  const ext = name.split('.').pop()?.toLowerCase() || '';
  const colorMap: Record<string, { bg: string; text: string }> = {
    ts:   { bg: '#6f6f6f', text: '#ffffff' },
    tsx:  { bg: '#6f6f6f', text: '#ffffff' },
    js:   { bg: '#d5d5d5', text: '#323232' },
    jsx:  { bg: '#d5d5d5', text: '#323232' },
    py:   { bg: '#6c6c6c', text: '#ffffff' },
    pyc:  { bg: '#6c6c6c', text: '#ffffff' },
    pyi:  { bg: '#6c6c6c', text: '#ffffff' },
    rs:   { bg: '#afafaf', text: '#555555' },
    go:   { bg: '#8b8b8b', text: '#ffffff' },
    java: { bg: '#808080', text: '#ffffff' },
    kt:   { bg: '#686868', text: '#ffffff' },
    cpp:  { bg: '#555555', text: '#ffffff' },
    c:    { bg: '#555555', text: '#b7b7b7' },
    h:    { bg: '#555555', text: '#b7b7b7' },
    hpp:  { bg: '#555555', text: '#ffffff' },
    cs:   { bg: '#656565', text: '#ffffff' },
    html: { bg: '#696969', text: '#ffffff' },
    htm:  { bg: '#696969', text: '#ffffff' },
    css:  { bg: '#555555', text: '#ffffff' },
    scss: { bg: '#7f7f7f', text: '#ffffff' },
    less: { bg: '#555555', text: '#ffffff' },
    vue:  { bg: '#9b9b9b', text: '#ffffff' },
    svelte: { bg: '#636363', text: '#ffffff' },
    json: { bg: '#292929', text: '#a2a2a2' },
    yaml: { bg: '#555555', text: '#ffffff' },
    yml:  { bg: '#555555', text: '#ffffff' },
    toml: { bg: '#555555', text: '#ffffff' },
    md:   { bg: '#555555', text: '#ffffff' },
    mdx:  { bg: '#555555', text: '#ffffff' },
    sql:  { bg: '#9c9c9c', text: '#ffffff' },
    sh:   { bg: '#c3c3c3', text: '#191919' },
    bash: { bg: '#c3c3c3', text: '#191919' },
    zsh:  { bg: '#c3c3c3', text: '#191919' },
    dockerfile: { bg: '#848484', text: '#ffffff' },
    prisma: { bg: '#555555', text: '#6c6c6c' },
    svg:  { bg: '#b9b9b9', text: '#323232' },
    xml:  { bg: '#555555', text: '#ffffff' },
    lock: { bg: '#6c6c6c', text: '#ffffff' },
  };
  return colorMap[ext] || { bg: '#555555', text: '#cccccc' };
}
