import type { AgentPhase } from './agentState';
import type { ModelCapabilityTier } from './modelTiers';
import type { ProjectContext } from './projectDetector';

export type ContextPack = {
  text: string;
  tokens: number;
};

export type PackAgentContextInput = {
  phase: AgentPhase;
  stepCount: number;
  maxSteps: number;
  stepsRemaining: number;
  todos: string[];
  editedFiles: string[];
  verificationResults: string[];
  runningProcesses: string[];
  lastResults: string[];
  repairAttempts: number;
  projectContext?: ProjectContext | undefined;
  modelTier: ModelCapabilityTier;
  recentlyReadFiles?: string[];
};

const DEFAULT_BUDGET = 2048;

const TIER_BUDGETS: Record<ModelCapabilityTier, number> = {
  limited: 1024,
  standard: 2048,
  full: 4096,
  cloud: 4096,
};

/**
 * Simple character-based token estimator.
 * Uses ~4 characters per token as a fast, dependency-free fallback.
 */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  return Math.ceil(text.length / 4);
}

function budgetForTier(tier: ModelCapabilityTier | undefined): number {
  if (!tier) return DEFAULT_BUDGET;
  return TIER_BUDGETS[tier] ?? DEFAULT_BUDGET;
}

function formatList(items: string[]): string {
  if (items.length === 0) return 'none';
  return items.map((i) => `- ${i}`).join('\n');
}

function formatProjectContext(ctx: ProjectContext | undefined): string {
  if (!ctx) return 'none';
  const parts: string[] = [];
  if (ctx.language) parts.push(`language: ${ctx.language}`);
  if (ctx.framework) parts.push(`framework: ${ctx.framework}`);
  if (ctx.entryPoint) parts.push(`entryPoint: ${ctx.entryPoint}`);
  if (ctx.packageManager) parts.push(`packageManager: ${ctx.packageManager}`);
  if (ctx.buildCommand) parts.push(`buildCommand: ${ctx.buildCommand}`);
  if (ctx.testCommand) parts.push(`testCommand: ${ctx.testCommand}`);
  return parts.join(', ') || JSON.stringify(ctx);
}

function buildFullText(input: PackAgentContextInput): string {
  const lines: string[] = [];
  lines.push(`## Phase`);
  lines.push(`${input.phase}`);
  lines.push(`## Step budget`);
  lines.push(`${input.stepCount} of ${input.maxSteps} used, ${input.stepsRemaining} remaining`);
  lines.push(`## Todos`);
  lines.push(formatList(input.todos));
  lines.push(`## Changed`);
  lines.push(formatList(input.editedFiles));
  lines.push(`## Verification`);
  lines.push(formatList(input.verificationResults));
  lines.push(`## Running`);
  lines.push(formatList(input.runningProcesses));
  lines.push(`## Last results`);
  lines.push(formatList(input.lastResults));
  lines.push(`## Recently Read`);
  lines.push(formatList(input.recentlyReadFiles ?? []));
  lines.push(`## Project`);
  lines.push(formatProjectContext(input.projectContext));
  return lines.join('\n');
}

/**
 * Pack the current agent execution context into a compact markdown block.
 *
 * The result is truncated to stay within the token budget inferred from the
 * model tier. Sections are reduced in priority order (project context first,
 * then running processes, last results, verification, changed files, todos)
 * before a hard character truncation is applied as a final safety net.
 */
export function packAgentContext(input: PackAgentContextInput): ContextPack {
  const budget = budgetForTier(input.modelTier);

  let text = buildFullText(input);
  if (estimateTokens(text) <= budget) {
    return { text, tokens: estimateTokens(text) };
  }

  // Priority order for trimming: least useful first.
  const trimmable: Array<keyof Pick<PackAgentContextInput, 'projectContext' | 'runningProcesses' | 'lastResults' | 'verificationResults' | 'editedFiles' | 'todos' | 'recentlyReadFiles'>> = [
    'projectContext',
    'runningProcesses',
    'lastResults',
    'verificationResults',
    'editedFiles',
    'recentlyReadFiles',
    'todos',
  ];

  for (const key of trimmable) {
    if (key === 'projectContext') {
      input = { ...input, projectContext: undefined };
    } else {
      input = { ...input, [key]: [] as string[] } as PackAgentContextInput;
    }
    text = buildFullText(input);
    if (estimateTokens(text) <= budget) {
      return { text, tokens: estimateTokens(text) };
    }
  }

  // Final safety truncation with ellipsis.
  const maxChars = Math.max(0, budget * 4 - 4);
  text = text.slice(0, maxChars) + '\n...';
  return { text, tokens: estimateTokens(text) };
}
