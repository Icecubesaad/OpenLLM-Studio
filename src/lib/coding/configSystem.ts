/**
 * Config System — precedence, validation, atomic writes.
 *
 * Modeled on Grok Build's xai-grok-config crate. Provides:
 *   - Layered config with precedence (CLI > project > global > defaults)
 *   - Config validation framework
 *   - Atomic file writes (write to temp, rename)
 *   - Version overrides
 *   - Config change notifications
 */

import { readWorkspaceFile, writeWorkspaceFile } from './tauri';
import { isNode, join as pathJoin } from './path';

// ── Types ──

export type ConfigSource = 'default' | 'global' | 'project' | 'cli' | 'env';

export interface ConfigLayer {
  source: ConfigSource;
  values: Record<string, unknown>;
  /** Path to the config file (if file-based). */
  path?: string;
}

export interface ConfigValidationError {
  key: string;
  message: string;
  value?: unknown;
}

export interface ConfigValidationResult {
  valid: boolean;
  errors: ConfigValidationError[];
}

type ConfigValidator = (key: string, value: unknown) => ConfigValidationError | null;

// ── Config schema / validators ──

const VALIDATORS: Record<string, ConfigValidator> = {
  'agent.model': (_key, value) => {
    if (typeof value !== 'string') return { key: _key, message: 'Must be a string', value };
    return null;
  },
  'agent.maxSteps': (_key, value) => {
    if (typeof value !== 'number' || value < 1 || value > 1000) {
      return { key: _key, message: 'Must be a number between 1 and 1000', value };
    }
    return null;
  },
  'agent.temperature': (_key, value) => {
    if (typeof value !== 'number' || value < 0 || value > 2) {
      return { key: _key, message: 'Must be a number between 0 and 2', value };
    }
    return null;
  },
  'sandbox.mode': (_key, value) => {
    const valid = ['read-only', 'workspace-write', 'danger-full', 'untrusted'];
    if (!valid.includes(value as string)) {
      return { key: _key, message: `Must be one of: ${valid.join(', ')}`, value };
    }
    return null;
  },
  'sandbox.network': (_key, value) => {
    if (typeof value !== 'boolean') return { key: _key, message: 'Must be a boolean', value };
    return null;
  },
  'compaction.strategy': (_key, value) => {
    const valid = ['full-replace', 'intra', 'inter', 'auto'];
    if (!valid.includes(value as string)) {
      return { key: _key, message: `Must be one of: ${valid.join(', ')}`, value };
    }
    return null;
  },
  'memory.enabled': (_key, value) => {
    if (typeof value !== 'boolean') return { key: _key, message: 'Must be a boolean', value };
    return null;
  },
  'permissions.mode': (_key, value) => {
    const valid = ['plan', 'workspace-write', 'untrusted', 'never-ask'];
    if (!valid.includes(value as string)) {
      return { key: _key, message: `Must be one of: ${valid.join(', ')}`, value };
    }
    return null;
  },
};

// ── Default config ──

const DEFAULT_CONFIG: Record<string, unknown> = {
  'agent.model': 'local',
  'agent.maxSteps': 50,
  'agent.temperature': 0.7,
  'sandbox.mode': 'workspace-write',
  'sandbox.network': false,
  'compaction.strategy': 'auto',
  'memory.enabled': true,
  'permissions.mode': 'workspace-write',
  'hooks.enabled': true,
  'plugins.enabled': true,
  'worktree.poolSize': 3,
  'worktree.autoGc': true,
};

// ── Config Manager ──

export class ConfigManager {
  private layers: ConfigLayer[] = [];
  private resolved: Record<string, unknown> = {};
  private listeners: Array<(key: string, value: unknown) => void> = [];
  private workspaceRoot: string;

  constructor(workspaceRoot: string) {
    this.workspaceRoot = workspaceRoot;
    // Initialize with defaults
    this.layers.push({ source: 'default', values: { ...DEFAULT_CONFIG } });
    this.resolve();
  }

  /** Load all config layers from disk. */
  async load(): Promise<void> {
    // Global config (~/.openllm/config.json)
    if (isNode()) {
      try {
        const os = await import('node:os');
        const globalPath = pathJoin(os.homedir(), '.openllm', 'config.json');
        const fs = await import('node:fs/promises');
        const raw = await fs.readFile(globalPath, 'utf-8');
        const values = JSON.parse(raw) as Record<string, unknown>;
        this.layers.push({ source: 'global', values, path: globalPath });
      } catch {
        // No global config
      }
    }

    // Project config (.openllm/config.json)
    try {
      const raw = await readWorkspaceFile('.openllm/config.json', this.workspaceRoot);
      const values = JSON.parse(raw) as Record<string, unknown>;
      this.layers.push({
        source: 'project',
        values,
        path: `${this.workspaceRoot}/.openllm/config.json`,
      });
    } catch {
      // No project config
    }

    // Environment variables (OPENLLM_*)
    if (typeof process !== 'undefined' && process.env) {
      const envValues: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(process.env)) {
        if (key.startsWith('OPENLLM_')) {
          const configKey = key
            .slice(8)
            .toLowerCase()
            .replace(/__/g, '.')
            .replace(/_/g, '-');
          envValues[configKey] = value;
        }
      }
      if (Object.keys(envValues).length > 0) {
        this.layers.push({ source: 'env', values: envValues });
      }
    }

    this.resolve();
  }

  /** Set a CLI-level override. */
  setCliOverride(key: string, value: unknown): void {
    let cliLayer = this.layers.find((l) => l.source === 'cli');
    if (!cliLayer) {
      cliLayer = { source: 'cli', values: {} };
      this.layers.push(cliLayer);
    }
    cliLayer.values[key] = value;
    this.resolve();
    this.notify(key, value);
  }

  /** Get a config value. */
  get<T = unknown>(key: string): T | undefined {
    return this.resolved[key] as T | undefined;
  }

  /** Get a config value with a default. */
  getOrDefault<T = unknown>(key: string, defaultValue: T): T {
    return (this.resolved[key] as T) ?? defaultValue;
  }

  /** Set a project-level config value (persisted to disk). */
  async set(key: string, value: unknown): Promise<void> {
    // Validate
    const validation = this.validateKey(key, value);
    if (!validation.valid) {
      throw new Error(`Invalid config: ${validation.errors[0].message}`);
    }

    let projectLayer = this.layers.find((l) => l.source === 'project');
    if (!projectLayer) {
      projectLayer = {
        source: 'project',
        values: {},
        path: `${this.workspaceRoot}/.openllm/config.json`,
      };
      this.layers.push(projectLayer);
    }
    projectLayer.values[key] = value;
    this.resolve();

    // Persist atomically
    await this.persistProjectConfig();
    this.notify(key, value);
  }

  /** Validate a single key-value pair. */
  validateKey(key: string, value: unknown): ConfigValidationResult {
    const validator = VALIDATORS[key];
    if (!validator) return { valid: true, errors: [] };

    const error = validator(key, value);
    return { valid: !error, errors: error ? [error] : [] };
  }

  /** Validate the entire resolved config. */
  validateAll(): ConfigValidationResult {
    const errors: ConfigValidationError[] = [];
    for (const [key, value] of Object.entries(this.resolved)) {
      const validator = VALIDATORS[key];
      if (validator) {
        const error = validator(key, value);
        if (error) errors.push(error);
      }
    }
    return { valid: errors.length === 0, errors };
  }

  /** Get all resolved config. */
  getAll(): Record<string, unknown> {
    return { ...this.resolved };
  }

  /** Get the source of a config value (for debugging). */
  getSource(key: string): ConfigSource | undefined {
    // Walk layers in reverse precedence order
    const precedence: ConfigSource[] = ['cli', 'env', 'project', 'global', 'default'];
    for (const source of precedence) {
      const layer = this.layers.find((l) => l.source === source);
      if (layer && key in layer.values) return source;
    }
    return undefined;
  }

  /** Subscribe to config changes. */
  onChange(listener: (key: string, value: unknown) => void): () => void {
    this.listeners.push(listener);
    return () => {
      this.listeners = this.listeners.filter((l) => l !== listener);
    };
  }

  /** Resolve all layers into a flat config (highest precedence wins). */
  private resolve(): void {
    const precedence: ConfigSource[] = ['default', 'global', 'project', 'env', 'cli'];
    this.resolved = {};

    for (const source of precedence) {
      const layer = this.layers.find((l) => l.source === source);
      if (layer) {
        Object.assign(this.resolved, layer.values);
      }
    }
  }

  private notify(key: string, value: unknown): void {
    for (const listener of this.listeners) {
      try {
        listener(key, value);
      } catch {
        // Listener error — ignore
      }
    }
  }

  /** Persist project config atomically (write to temp, rename). */
  private async persistProjectConfig(): Promise<void> {
    const projectLayer = this.layers.find((l) => l.source === 'project');
    if (!projectLayer) return;

    const content = JSON.stringify(projectLayer.values, null, 2) + '\n';

    if (isNode()) {
      try {
        const fs = await import('node:fs/promises');
        const path = await import('node:path');
        const configPath = `${this.workspaceRoot}/.openllm/config.json`;
        const tempPath = configPath + '.tmp.' + Date.now();
        const dir = path.dirname(configPath);

        await fs.mkdir(dir, { recursive: true });
        await fs.writeFile(tempPath, content, 'utf-8');
        await fs.rename(tempPath, configPath);
        return;
      } catch {
        // Fall through to Tauri
      }
    }

    try {
      await writeWorkspaceFile('.openllm/config.json', content, this.workspaceRoot);
    } catch {
      // Best effort
    }
  }
}

/** Create a config manager for a workspace. */
export function getConfigManager(workspaceRoot: string): ConfigManager {
  return new ConfigManager(workspaceRoot);
}
