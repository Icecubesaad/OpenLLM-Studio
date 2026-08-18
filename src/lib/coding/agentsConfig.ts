/**
 * Custom agent configuration loader.
 *
 * Users can drop `.openllm/agents/*.md` files in their workspace. Each file
 * contains YAML frontmatter with agent metadata/permissions and a markdown
 * body that becomes the agent's system prompt.
 *
 * Custom agents are merged with the built-in agents (build/plan/general/explore)
 * so the `task` tool can route subtasks to them. They also support a per-agent
 * `model` override, enabling cheaper/stronger subagent routing.
 */

import type { AgentDefinition } from './agents';
import type { FileNode } from './types';

export type AgentPermission = 'allow' | 'ask' | 'deny';

export interface AgentConfig {
  /** Unique agent id (file basename by default). */
  name: string;
  /** One-line description shown in agent listings. */
  description: string;
  /** Optional model override for subagent calls. */
  model?: string;
  /** Markdown body becomes the system prompt when present. */
  prompt?: string;
  /** Permission levels for broad tool categories. */
  permissions: {
    edit: AgentPermission;
    bash: AgentPermission;
    web: AgentPermission;
  };
  /** Tools to deny, removed from the inherited/specified set. */
  disallowedTools?: string[];
  /** Always run as a background subagent when true. */
  background?: boolean;
  /** Reasoning effort level (passed to model if supported). */
  effort?: string;
  /** Display color for the subagent in the UI. */
  color?: string;
  /** Maximum agentic turns (Claude Code convention). */
  maxTurns?: number;
}

/** Tools every agent gets for exploration. */
const READ_TOOLS = [
  'read_file',
  'list_directory',
  'glob',
  'grep',
  'search_code',
];

/** Tools gated by the `edit` permission. */
const EDIT_TOOLS = [
  'write_file',
  'edit_file',
  'apply_patch',
  'batch_patch',
  'create_directory',
  'delete_path',
  'rename_path',
];

/** Tools gated by the `bash` permission. */
const BASH_TOOLS = [
  'run_command',
  'run_tests',
  'start_process',
  'kill_process',
  'list_processes',
  'read_process_output',
  'monitor',
];

/** Tools gated by the `web` permission. */
const WEB_TOOLS = ['webfetch', 'websearch'];

/**
 * Convert permission levels into an explicit allowed-tool list.
 * 'ask' and 'deny' both exclude the category from subagents (subagents cannot
 * pause for user approval), while 'allow' includes it.
 */
export function permissionsToAllowedTools(
  permissions: AgentConfig['permissions'],
): string[] {
  const allowed = new Set<string>(READ_TOOLS);
  if (permissions.edit === 'allow') {
    EDIT_TOOLS.forEach((t) => allowed.add(t));
  }
  if (permissions.bash === 'allow') {
    BASH_TOOLS.forEach((t) => allowed.add(t));
  }
  if (permissions.web === 'allow') {
    WEB_TOOLS.forEach((t) => allowed.add(t));
  }
  return Array.from(allowed);
}

/** Convert a user-supplied AgentConfig into the runtime AgentDefinition shape. */
export function toAgentDefinition(config: AgentConfig): AgentDefinition {
  return {
    name: config.name,
    mode: 'sub',
    displayName: config.name,
    description: config.description,
    allowedTools: permissionsToAllowedTools(config.permissions),
    disallowedTools: config.disallowedTools,
    systemPrompt: config.prompt,
    model: config.model,
    background: config.background,
    effort: config.effort,
    color: config.color,
    maxTurns: config.maxTurns ?? 25,
  };
}

export interface AgentLoaderDeps {
  listFiles: (dir: string, workspaceRoot: string) => Promise<FileNode[]>;
  readFile: (path: string, workspaceRoot: string) => Promise<string>;
}

/**
 * Load custom agent definitions from `.openllm/agents/*.md`.
 *
 * The `deps` argument makes the filesystem side injectable for unit tests.
 */
export async function loadCustomAgents(
  workspaceRoot: string,
  deps: AgentLoaderDeps,
): Promise<AgentConfig[]> {
  const agentsDir = '.openllm/agents';
  let nodes: FileNode[];
  try {
    nodes = await deps.listFiles(agentsDir, workspaceRoot);
  } catch {
    return [];
  }

  const mdFiles = nodes.filter(
    (n) => n.type === 'file' && n.name.endsWith('.md'),
  );

  const configs: AgentConfig[] = [];
  for (const file of mdFiles) {
    try {
      const content = await deps.readFile(file.path, workspaceRoot);
      const baseName = file.name.replace(/\.md$/, '');
      configs.push(parseAgentMarkdown(baseName, content));
    } catch {
      // Skip unreadable or malformed files quietly.
    }
  }
  return configs;
}

interface ParsedFrontmatter {
  frontmatter: string;
  body: string;
}

/** Extract `---\n...\n---` frontmatter from markdown content. */
export function extractFrontmatter(content: string): ParsedFrontmatter {
  const trimmed = content.trim();
  if (!trimmed.startsWith('---')) {
    return { frontmatter: '', body: content };
  }
  const end = trimmed.indexOf('\n---', 3);
  if (end === -1) {
    return { frontmatter: '', body: content };
  }
  return {
    frontmatter: trimmed.slice(3, end).trim(),
    body: trimmed.slice(end + 4).trimStart(),
  };
}

/** Parse a simple, flat-ish YAML object supporting one level of nesting. */
export function parseSimpleYaml(yaml: string): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  const lines = yaml.split('\n');
  let currentKey: string | null = null;
  let currentObj: Record<string, string> | null = null;

  for (const rawLine of lines) {
    const line = rawLine.replace(/\r$/, '');
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    // Top-level key: value or key: (start of nested object)
    const topMatch = line.match(/^([a-zA-Z0-9_]+):\s*(.*)$/);
    if (topMatch) {
      if (currentObj && currentKey) {
        result[currentKey] = currentObj;
        currentObj = null;
      }
      const key = topMatch[1];
      const value = topMatch[2].trim();
      if (value === '') {
        currentKey = key;
        currentObj = {};
      } else {
        result[key] = value;
        currentKey = null;
      }
      continue;
    }

    // Nested key under the current object
    if (currentObj && currentKey && line.startsWith('  ')) {
      const nestedMatch = line.match(/^  ([a-zA-Z0-9_]+):\s*(.*)$/);
      if (nestedMatch) {
        currentObj[nestedMatch[1]] = nestedMatch[2].trim();
      }
    }
  }

  if (currentObj && currentKey) {
    result[currentKey] = currentObj;
  }

  return result;
}

function coercePermission(value: unknown, defaultValue: AgentPermission): AgentPermission {
  if (value === 'allow' || value === 'ask' || value === 'deny') {
    return value;
  }
  return defaultValue;
}

/** Parse a single `.openllm/agents/<name>.md` file into an AgentConfig. */
export function parseAgentMarkdown(name: string, content: string): AgentConfig {
  const { frontmatter, body } = extractFrontmatter(content);
  const raw = parseSimpleYaml(frontmatter);

  const rawPermissions =
    typeof raw.permissions === 'object' && raw.permissions !== null
      ? (raw.permissions as Record<string, string>)
      : {};

  const permissions: AgentConfig['permissions'] = {
    edit: coercePermission(rawPermissions.edit, 'deny'),
    bash: coercePermission(rawPermissions.bash, 'deny'),
    web: coercePermission(rawPermissions.web, 'deny'),
  };

  // Parse disallowedTools: comma-separated string or array
  let disallowedTools: string[] | undefined;
  if (typeof raw.disallowedTools === 'string' && raw.disallowedTools.trim()) {
    disallowedTools = String(raw.disallowedTools).split(',').map((s: string) => s.trim()).filter(Boolean);
  } else if (Array.isArray(raw.disallowedTools)) {
    disallowedTools = raw.disallowedTools.map((s: unknown) => String(s).trim()).filter(Boolean);
  }

  // Parse background: boolean
  const background = raw.background === 'true' || raw.background === true;

  // Parse maxTurns: number
  const maxTurns = raw.maxTurns ? parseInt(String(raw.maxTurns), 10) : undefined;
  const validMaxTurns = maxTurns && !isNaN(maxTurns) && maxTurns > 0 ? maxTurns : undefined;

  return {
    name: String(raw.name || name),
    description: String(
      raw.description || body.slice(0, 200).trim() || 'Custom agent',
    ),
    model: raw.model ? String(raw.model) : undefined,
    prompt: body.trim() || undefined,
    permissions,
    disallowedTools: disallowedTools?.length ? disallowedTools : undefined,
    background: background || undefined,
    effort: raw.effort ? String(raw.effort) : undefined,
    color: raw.color ? String(raw.color) : undefined,
    maxTurns: validMaxTurns,
  };
}
