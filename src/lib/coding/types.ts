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
  status: 'pending' | 'accepted' | 'rejected';
}

export interface SearchResult {
  path: string;
  line_number: number;
  line_content: string;
  match_start: number;
  match_end: number;
}

export interface ToolCall {
  id: string;
  tool: string;
  args: Record<string, unknown>;
  result?: string;
  status: 'pending' | 'executing' | 'completed' | 'failed';
}

export interface AgentMessage {
  id: string;
  role: 'user' | 'assistant' | 'tool';
  content: string;
  toolCalls?: ToolCall[];
  pendingEdits?: PendingEdit[];
  createdAt: string;
}

export interface ChatSession {
  id: string;
  title: string;
  messages: AgentMessage[];
  modelName: string;
  createdAt: string;
  lastActiveAt: string;
}

export function getLanguageFromPath(path: string): string {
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

export function getFileIcon(name: string): string {
  const ext = name.split('.').pop()?.toLowerCase() || '';
  const iconMap: Record<string, string> = {
    ts: '🔷', tsx: '🔷', js: '🟡', jsx: '🟡',
    rs: '🦀', py: '🐍', rb: '💎', go: '🔵',
    json: '📋', yaml: '📋', yml: '📋', toml: '📋',
    md: '📝', html: '🌐', css: '🎨', sql: '🗃️',
    sh: '⚙️', bash: '⚙️',
  };
  return iconMap[ext] || '📄';
}
