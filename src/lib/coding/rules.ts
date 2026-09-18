import { invoke } from '@tauri-apps/api/core';
import { basename, configDir, dirname, join } from '@tauri-apps/api/path';
import { parseAgentsMd, type AgentSafetyPolicy, defaultSafetyPolicy } from './safety';
import { isNode, join as pathJoin } from './path';

const DEFAULT_TOKEN_BUDGET = 4000;

const WORKSPACE_CANDIDATES = [
  '.openllm/AGENTS.md',
  '.openllm/CLAUDE.md',
  'AGENTS.md',
  'CLAUDE.md',
];

export interface ProjectRules {
  workspaceRules: string;
  globalRules: string;
  truncated: boolean;
  tokenBudget: number;
  /** Parsed AGENTS.md safety policy (trust boundaries, untrusted sources, required approvals). */
  safetyPolicy: AgentSafetyPolicy;
}

interface ReadFileOptions {
  workspaceRoot?: string;
}

function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

function truncateToTokens(text: string, maxTokens: number): string {
  if (maxTokens <= 0) {
    return '';
  }
  const maxChars = maxTokens * 4;
  if (text.length <= maxChars) {
    return text;
  }
  return text.slice(0, maxChars);
}

function isTauri(): boolean {
  if (typeof window === 'undefined') {
    return false;
  }
  return typeof (window as Window & { __TAURI__?: unknown }).__TAURI__ !== 'undefined';
}

async function readTextFile(
  filePath: string,
  options?: ReadFileOptions,
): Promise<string | null> {
  if (isTauri()) {
    const dir = options?.workspaceRoot ?? await dirname(filePath);
    const file = options?.workspaceRoot ? filePath : await basename(filePath);
    try {
      return await invoke<string>('read_workspace_file', {
        path: file,
        workspaceRoot: dir,
      });
    } catch {
      return null;
    }
  }

  if (!isNode()) {
    return null;
  }

  const [{ readFile, access }, { homedir }] = await Promise.all([
    import('node:fs/promises'),
    import('node:os'),
  ]);

  const expanded = filePath.startsWith('~')
    ? pathJoin(homedir(), filePath.slice(1))
    : filePath;
  const resolved = options?.workspaceRoot
    ? pathJoin(options.workspaceRoot, expanded)
    : expanded;

  try {
    await access(resolved);
    return await readFile(resolved, 'utf-8');
  } catch {
    return null;
  }
}

async function defaultGlobalRulesPath(): Promise<string> {
  if (isTauri()) {
    return await join(await configDir(), 'openllm', 'global-rules.md');
  }

  if (!isNode()) {
    return '';
  }

  const [{ homedir }] = await Promise.all([
    import('node:os'),
  ]);

  // Honour process.env.HOME when set (e.g. tests) instead of relying on
  // os.homedir(), which ignores HOME on Windows.
  const home = process.env.HOME || homedir();
  return pathJoin(home, '.config', 'openllm', 'global-rules.md');
}

export async function resolveProjectRules(
  workspaceRoot: string,
  options?: { tokenBudget?: number; globalRulesPath?: string },
): Promise<ProjectRules> {
  const tokenBudget = options?.tokenBudget ?? DEFAULT_TOKEN_BUDGET;

  let workspaceRules = '';
  let safetyPolicy = defaultSafetyPolicy();
  for (const candidate of WORKSPACE_CANDIDATES) {
    const content = await readTextFile(candidate, { workspaceRoot });
    if (content !== null) {
      workspaceRules = content;
      safetyPolicy = parseAgentsMd(content);
      break;
    }
  }

  const globalPath = options?.globalRulesPath ?? await defaultGlobalRulesPath();
  let globalRules = globalPath ? (await readTextFile(globalPath)) ?? '' : '';

  const totalTokens = estimateTokens(workspaceRules) + estimateTokens(globalRules);
  let truncated = false;

  if (totalTokens > tokenBudget) {
    truncated = true;

    // Floor each share at zero: when one side alone exceeds the budget the
    // other side's allowance must clamp to 0, never go negative (truncate
    // already treats <=0 as empty, but the explicit clamp documents intent and
    // survives any helper change). Workspace rules win the remaining budget.
    const maxWorkspaceTokens = Math.max(0, tokenBudget - estimateTokens(globalRules));
    workspaceRules = truncateToTokens(workspaceRules, maxWorkspaceTokens);

    // Global rules are supplemental; cap them at half the budget so workspace
    // rules are never completely starved by a large global ruleset.
    const remainingTokens = tokenBudget - estimateTokens(workspaceRules);
    const maxGlobalTokens = Math.max(
      0,
      Math.min(remainingTokens, Math.floor(tokenBudget / 2)),
    );
    globalRules = truncateToTokens(globalRules, maxGlobalTokens);
  }

  return {
    workspaceRules,
    globalRules,
    truncated,
    tokenBudget,
    safetyPolicy,
  };
}

export function buildRulesBlock(rules: ProjectRules): string {
  const parts: string[] = [];
  if (rules.globalRules.trim()) {
    parts.push(rules.globalRules);
  }
  if (rules.workspaceRules.trim()) {
    parts.push(rules.workspaceRules);
  }

  let block = '<project_rules>';
  if (parts.length > 0) {
    block += '\n' + parts.join('\n\n');
  }
  block += '\n</project_rules>';

  if (rules.truncated) {
    block += '\n\nNote: project rules were truncated to fit the token budget.';
  }

  return block;
}
