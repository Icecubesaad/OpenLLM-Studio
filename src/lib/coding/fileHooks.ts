/**
 * Hooks Upgrade — file-based discovery, command hooks, HTTP hooks.
 *
 * Extends the existing hooks.ts (in-process TS function hooks) with:
 *   - File-based discovery from .openllm/hooks/ and ~/.openllm/hooks/
 *   - Command-backed hooks (run external scripts as child processes)
 *   - HTTP hooks (POST to a URL)
 *   - Trust management for project hooks
 *   - Environment variable expansion in hook configs
 *   - Tool name pattern matching (matcher)
 */

import { readWorkspaceFile, globSearch } from './tauri';
import { isNode } from './path';
import {
  onPreToolUse,
  onPostToolUse,
  onPostToolBatch,
  onStop,
  type PreToolUseInput,
  type PreToolUseDecision,
  type PostToolUseInput,
  type PostToolUseDecision,
  type PostToolBatchInput,
  type PostToolBatchDecision,
  type StopInput,
  type HookEvent,
} from './hooks';

// ── Types ──

export interface FileHookConfig {
  event: HookEvent;
  matcher?: string;
  command?: string;
  url?: string;
  timeout_ms?: number;
  blocking?: boolean;
  env?: Record<string, string>;
}

export interface DiscoveredHook {
  config: FileHookConfig;
  sourcePath: string;
  isProject: boolean;
  trusted: boolean;
}

// ── Environment expansion ──

export function expandEnv(template: string, env: Record<string, string> = {}): string {
  return template.replace(/\$\{(\w+)\}|\$(\w+)/g, (_match, braced, plain) => {
    const key = braced || plain;
    if (env[key] !== undefined) return env[key];
    if (typeof process !== 'undefined' && process.env?.[key]) return process.env[key]!;
    return '';
  });
}

// ── Matcher ──

export function matchesTool(pattern: string | undefined, toolName: string): boolean {
  if (!pattern) return true;
  if (pattern === '*') return true;
  const regexStr = pattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*')
    .replace(/\?/g, '.');
  return new RegExp(`^${regexStr}$`).test(toolName);
}

// ── Discovery ──

const HOOKS_DIR = '.openllm/hooks';

export async function discoverFileHooks(
  workspaceRoot: string,
): Promise<DiscoveredHook[]> {
  const hooks: DiscoveredHook[] = [];

  // Project hooks
  const projectHooks = await scanHooksDir(workspaceRoot, HOOKS_DIR, true);
  hooks.push(...projectHooks);

  // Global hooks
  if (isNode()) {
    try {
      const os = await import('node:os');
      const globalRoot = os.homedir();
      const globalHooks = await scanHooksDir(globalRoot, HOOKS_DIR, false);
      hooks.push(...globalHooks);
    } catch {
      // Ignore
    }
  }

  return hooks;
}

async function scanHooksDir(
  root: string,
  hooksDir: string,
  isProject: boolean,
): Promise<DiscoveredHook[]> {
  const hooks: DiscoveredHook[] = [];
  const fullDir = `${root}/${hooksDir}`;

  try {
    const files = await globSearch(fullDir, '*.json');
    for (const file of files || []) {
      try {
        const filePath = typeof file === 'string' ? file : file.path;
        const relativePath = filePath.replace(`${root}/`, '');
        const content = await readWorkspaceFile(relativePath, root);
        const config = JSON.parse(content) as FileHookConfig;
        if (config.event) {
          hooks.push({
            config,
            sourcePath: filePath,
            isProject,
            trusted: !isProject,
          });
        }
      } catch {
        // Skip invalid hook files
      }
    }
  } catch {
    // Directory doesn't exist
  }

  return hooks;
}

// ── Command hook execution ──

async function executeCommandHook(
  config: FileHookConfig,
  input: Record<string, unknown>,
): Promise<{ output: string; exitCode: number }> {
  if (!config.command) return { output: '', exitCode: 0 };

  const { terminalRunCommand } = await import('./terminal');

  const envPrefix = Object.entries(config.env ?? {})
    .map(([k, v]) => `${k}="${expandEnv(v)}"`)
    .join(' ');

  const inputJson = JSON.stringify(input);
  const command = config.command
    ? `${envPrefix ? envPrefix + ' ' : ''}echo '${inputJson.replace(/'/g, "'\\''")}' | ${expandEnv(config.command)}`
    : '';

  const result = await terminalRunCommand(command, process.cwd());
  return {
    output: result.stdout ?? '',
    exitCode: result.exit_code ?? 0,
  };
}

// ── HTTP hook execution ──

async function executeHttpHook(
  config: FileHookConfig,
  input: Record<string, unknown>,
): Promise<{ output: string; status: number }> {
  if (!config.url) return { output: '', status: 0 };

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), config.timeout_ms ?? 5000);

    const response = await fetch(expandEnv(config.url), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
      signal: controller.signal,
    });

    clearTimeout(timeout);
    const text = await response.text();
    return { output: text, status: response.status };
  } catch (err) {
    // NOTE: the app's CSP `connect-src` is restricted to the first-party model
    // provider hosts (see src-tauri/tauri.conf.json). A user-configured hook
    // URL outside that allowlist is blocked by the webview, not by the network.
    // Report it rather than swallowing it, otherwise the hook looks like it ran.
    const message = err instanceof Error ? err.message : String(err);
    return {
      output: `[file hook] request to ${config.url} failed: ${message}. `
        + 'If this host is not in the app CSP connect-src allowlist, the webview blocks it.',
      status: 0,
    };
  }
}

// ── Registration ──

export async function registerFileHooks(workspaceRoot: string): Promise<() => void> {
  const discovered = await discoverFileHooks(workspaceRoot);
  const unsubscribes: Array<() => void> = [];

  for (const hook of discovered) {
    if (!hook.trusted) continue;

    const { config } = hook;

    switch (config.event) {
      case 'PreToolUse': {
        const unsub = onPreToolUse(async (input: PreToolUseInput): Promise<PreToolUseDecision> => {
          if (!matchesTool(config.matcher, input.toolName)) return { action: 'allow' };

          const hookInput = { ...input, hookSource: hook.sourcePath };
          if (config.command) {
            const result = await executeCommandHook(config, hookInput);
            if (result.exitCode !== 0 && config.blocking) {
              return { action: 'deny', reason: `Hook denied: ${result.output.slice(0, 200)}` };
            }
          } else if (config.url) {
            const result = await executeHttpHook(config, hookInput);
            if (result.status >= 400 && config.blocking) {
              return { action: 'deny', reason: `HTTP hook returned ${result.status}` };
            }
          }
          return { action: 'allow' };
        });
        unsubscribes.push(unsub);
        break;
      }

      case 'PostToolUse': {
        const unsub = onPostToolUse(async (input: PostToolUseInput): Promise<PostToolUseDecision> => {
          if (!matchesTool(config.matcher, input.toolName)) return {};
          const hookInput = { ...input, hookSource: hook.sourcePath };
          if (config.command) {
            const result = await executeCommandHook(config, hookInput);
            if (result.output.trim()) {
              return { injectMessage: result.output.trim() };
            }
          } else if (config.url) {
            await executeHttpHook(config, hookInput);
          }
          return {};
        });
        unsubscribes.push(unsub);
        break;
      }

      case 'PostToolBatch': {
        const unsub = onPostToolBatch(async (input: PostToolBatchInput): Promise<PostToolBatchDecision> => {
          const hookInput = { ...input, hookSource: hook.sourcePath };
          if (config.command) {
            const result = await executeCommandHook(config, hookInput);
            if (result.output.trim()) {
              return { injectMessage: result.output.trim() };
            }
          }
          return {};
        });
        unsubscribes.push(unsub);
        break;
      }

      case 'Stop': {
        const unsub = onStop(async (input: StopInput) => {
          const hookInput = { ...input, hookSource: hook.sourcePath };
          if (config.command) {
            await executeCommandHook(config, hookInput);
          } else if (config.url) {
            await executeHttpHook(config, hookInput);
          }
        });
        unsubscribes.push(unsub);
        break;
      }
    }
  }

  return () => {
    for (const unsub of unsubscribes) unsub();
  };
}
