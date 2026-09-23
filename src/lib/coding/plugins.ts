/**
 * Plugin System — discover, load, and manage plugins.
 *
 * Modeled on Grok Build's xai-grok-agent/plugins. A plugin is a self-contained
 * directory that bundles skills, agents, MCP server configs, and hooks into a
 * namespaced unit.
 *
 * Plugin locations:
 *   ~/.openllm/plugins/          (global)
 *   <workspace>/.openllm/plugins/ (project-level)
 *   --plugin-dir CLI arg          (ad-hoc)
 *
 * Plugin manifest (plugin.json):
 *   { "name": "...", "version": "...", "skills": [...], "agents": [...],
 *     "mcpServers": [...], "hooks": [...] }
 */

import { readWorkspaceFile, globSearch } from './tauri';
import { isNode, join as pathJoin } from './path';

// ── Types ──

export interface PluginManifest {
  name: string;
  version: string;
  description?: string;
  author?: string;
  /** Skill file paths relative to plugin dir. */
  skills?: string[];
  /** Agent definition file paths relative to plugin dir. */
  agents?: string[];
  /** MCP server configs. */
  mcpServers?: PluginMcpServer[];
  /** Hook definitions. */
  hooks?: PluginHook[];
  /** Trust level required to use this plugin. */
  trust?: 'trusted' | 'untrusted';
}

export interface PluginMcpServer {
  name: string;
  command: string;
  args?: string[];
  env?: Record<string, string>;
}

export interface PluginHook {
  event: 'PreToolUse' | 'PostToolUse' | 'PostToolBatch' | 'Stop';
  /** Command to run (for command hooks). */
  command?: string;
  /** URL to POST to (for HTTP hooks). */
  url?: string;
  /** Tool name pattern to match. */
  matcher?: string;
}

export interface PluginRecord {
  manifest: PluginManifest;
  /** Absolute path to the plugin directory. */
  dir: string;
  /** Whether this plugin is from the project (vs global). */
  isProject: boolean;
  /** Whether the user has trusted this plugin. */
  trusted: boolean;
  /** Load errors, if any. */
  errors: string[];
}

// ── Discovery ──

const MANIFEST_NAME = 'plugin.json';

/**
 * Discover plugins from all standard locations.
 */
export async function discoverPlugins(
  workspaceRoot: string,
  extraDirs: string[] = [],
): Promise<PluginRecord[]> {
  const records: PluginRecord[] = [];

  // Persisted user decisions are the source of truth for trust: a manifest
  // claiming 'trusted' must not by itself activate project-local code.
  let persisted: string[] = [];
  try {
    persisted = (await loadPluginTrust(workspaceRoot)).trustedPlugins;
  } catch {
    // Trust store unavailable — manifests-only, fail closed for project plugins.
  }

  // 1. Global plugins (~/.openllm/plugins/)
  const globalDir = await getGlobalPluginsDir();
  if (globalDir) {
    const globalPlugins = await scanPluginDir(globalDir, false);
    records.push(...globalPlugins.map((p) => ({
      ...p,
      trusted: p.trusted || persisted.includes(p.manifest.name),
    })));
  }

  // 2. Project plugins (<workspace>/.openllm/plugins/)
  const projectDir = `${workspaceRoot}/.openllm/plugins`;
  const projectPlugins = await scanPluginDir(projectDir, true);
  records.push(...projectPlugins.map((p) => ({
    ...p,
    // Fail closed: a project plugin activates only through an explicit user
    // trust decision (trustPlugin), never through its own manifest.
    trusted: persisted.includes(p.manifest.name),
  })));

  // 3. Extra dirs (CLI --plugin-dir)
  for (const dir of extraDirs) {
    const extra = await scanPluginDir(dir, false);
    records.push(...extra.map((p) => ({
      ...p,
      trusted: p.trusted || persisted.includes(p.manifest.name),
    })));
  }

  return records;
}

async function scanPluginDir(dir: string, isProject: boolean): Promise<PluginRecord[]> {
  const records: PluginRecord[] = [];

  try {
    // Look for plugin.json in immediate subdirectories
    const manifests = await globSearch(dir, `*/${MANIFEST_NAME}`);
    for (const manifestPath of manifests || []) {
      const pluginDir = (typeof manifestPath === 'string' ? manifestPath : manifestPath.path).replace(/[/\\]plugin\.json$/, '');
      const record = await loadPlugin(pluginDir, isProject);
      if (record) records.push(record);
    }

    // Also check if the dir itself is a plugin
    const rootManifest = await tryReadManifest(dir);
    if (rootManifest) {
      const record = await loadPlugin(dir, isProject);
      if (record) records.push(record);
    }
  } catch {
    // Directory doesn't exist or isn't readable
  }

  return records;
}

async function loadPlugin(dir: string, isProject: boolean): Promise<PluginRecord | null> {
  const manifest = await tryReadManifest(dir);
  if (!manifest) return null;

  const errors: string[] = [];

  // Validate manifest
  if (!manifest.name || manifest.name.trim().length === 0) {
    errors.push('Plugin manifest missing "name" field');
  }
  if (!manifest.version) {
    errors.push('Plugin manifest missing "version" field');
  }

  return {
    manifest,
    dir,
    isProject,
    trusted: !isProject || manifest.trust === 'trusted',
    errors,
  };
}

async function tryReadManifest(dir: string): Promise<PluginManifest | null> {
  try {
    const content = await readWorkspaceFile(MANIFEST_NAME, dir);
    return JSON.parse(content) as PluginManifest;
  } catch {
    return null;
  }
}

async function getGlobalPluginsDir(): Promise<string | null> {
  if (!isNode()) return null;
  try {
    const os = await import('node:os');
    return pathJoin(os.homedir(), '.openllm', 'plugins');
  } catch {
    return null;
  }
}

// ── Trust management ──

export interface PluginTrustStore {
  trustedPlugins: string[];
}

const TRUST_PATH = '.openllm/plugin-trust.json';

export async function loadPluginTrust(workspaceRoot: string): Promise<PluginTrustStore> {
  try {
    const content = await readWorkspaceFile(TRUST_PATH, workspaceRoot);
    return JSON.parse(content) as PluginTrustStore;
  } catch {
    return { trustedPlugins: [] };
  }
}

export async function trustPlugin(workspaceRoot: string, pluginName: string): Promise<void> {
  const trust = await loadPluginTrust(workspaceRoot);
  if (!trust.trustedPlugins.includes(pluginName)) {
    trust.trustedPlugins.push(pluginName);
  }
  try {
    const { writeWorkspaceFile } = await import('./tauri');
    await writeWorkspaceFile(TRUST_PATH, JSON.stringify(trust, null, 2), workspaceRoot);
  } catch {
    // Best effort
  }
}

export async function untrustPlugin(workspaceRoot: string, pluginName: string): Promise<void> {
  const trust = await loadPluginTrust(workspaceRoot);
  trust.trustedPlugins = trust.trustedPlugins.filter((n) => n !== pluginName);
  try {
    const { writeWorkspaceFile } = await import('./tauri');
    await writeWorkspaceFile(TRUST_PATH, JSON.stringify(trust, null, 2), workspaceRoot);
  } catch {
    // Best effort
  }
}

// ── Registry ──

export class PluginRegistry {
  private plugins: Map<string, PluginRecord> = new Map();

  register(record: PluginRecord): void {
    this.plugins.set(record.manifest.name, record);
  }

  unregister(name: string): void {
    this.plugins.delete(name);
  }

  get(name: string): PluginRecord | undefined {
    return this.plugins.get(name);
  }

  list(): PluginRecord[] {
    return [...this.plugins.values()];
  }

  /** Get all skills from all trusted plugins. */
  getSkills(): Array<{ plugin: string; path: string }> {
    const skills: Array<{ plugin: string; path: string }> = [];
    for (const record of this.plugins.values()) {
      if (!record.trusted) continue;
      for (const skill of record.manifest.skills ?? []) {
        skills.push({ plugin: record.manifest.name, path: `${record.dir}/${skill}` });
      }
    }
    return skills;
  }

  /** Get all MCP servers from all trusted plugins. */
  getMcpServers(): Array<{ plugin: string; server: PluginMcpServer }> {
    const servers: Array<{ plugin: string; server: PluginMcpServer }> = [];
    for (const record of this.plugins.values()) {
      if (!record.trusted) continue;
      for (const server of record.manifest.mcpServers ?? []) {
        servers.push({ plugin: record.manifest.name, server });
      }
    }
    return servers;
  }

  /** Get all hooks from all trusted plugins. */
  getHooks(): Array<{ plugin: string; hook: PluginHook }> {
    const hooks: Array<{ plugin: string; hook: PluginHook }> = [];
    for (const record of this.plugins.values()) {
      if (!record.trusted) continue;
      for (const hook of record.manifest.hooks ?? []) {
        hooks.push({ plugin: record.manifest.name, hook });
      }
    }
    return hooks;
  }

  /** Get all agent definitions from all trusted plugins. */
  getAgents(): Array<{ plugin: string; path: string }> {
    const agents: Array<{ plugin: string; path: string }> = [];
    for (const record of this.plugins.values()) {
      if (!record.trusted) continue;
      for (const agent of record.manifest.agents ?? []) {
        agents.push({ plugin: record.manifest.name, path: `${record.dir}/${agent}` });
      }
    }
    return agents;
  }
}

// ── Git install ──

/**
 * Install a plugin from a git repository.
 */
export async function installPluginFromGit(
  url: string,
  workspaceRoot: string,
): Promise<PluginRecord | null> {
  const { terminalRunCommand } = await import('./terminal');

  const pluginsDir = `${workspaceRoot}/.openllm/plugins`;
  const repoName = url.split('/').pop()?.replace(/\.git$/, '') ?? 'plugin';
  const targetDir = `${pluginsDir}/${repoName}`;

  const result = await terminalRunCommand(
    `git clone --depth 1 "${url}" "${targetDir}" 2>&1`,
    workspaceRoot,
  );

  if (result.exit_code !== 0) {
    return null;
  }

  return loadPlugin(targetDir, true);
}
