/**
 * P-7: Fleet background agents — on-prem task execution on team host GPU pool.
 *
 * This is the Codex-cloud equivalent that runs on YOUR infrastructure:
 *   openllm task "migrate tests to vitest" --fleet
 *   → task queued on team host → agent runs in worktree + sandbox on GPU node
 *   → PR + full hash-chained session recording in audit log
 *
 * Triggers: GitHub/GitLab webhook, schedule ("nightly dependency bump"), chat.
 * Governance: policy hooks apply fleet-wide, budgets per seat, ZDR by architecture.
 *
 * This module defines the TypeScript interface. The actual task execution
 * happens on the team host (Rust backend). This file provides:
 * 1. Task submission API
 * 2. Task status polling
 * 3. Fleet configuration
 * 4. Trigger definitions (webhook, schedule, manual)
 */

import { invoke } from '@tauri-apps/api/core';

// ── Fleet task types ──

export type FleetTaskStatus =
  | 'queued'
  | 'running'
  | 'completed'
  | 'failed'
  | 'cancelled';

export interface FleetTask {
  id: string;
  /** The task prompt (what the agent should do). */
  prompt: string;
  /** Git branch to work on (created automatically if doesn't exist). */
  branch?: string;
  /** Repository URL (for remote repos). */
  repoUrl?: string;
  /** Workspace path (for local repos). */
  workspacePath?: string;
  /** Model to use for this task. */
  modelName?: string;
  /** Maximum steps allowed. */
  maxSteps?: number;
  /** Priority (higher = executed first). */
  priority?: number;
  /** Trigger that created this task. */
  trigger: FleetTrigger;
  /** Current status. */
  status: FleetTaskStatus;
  /** Result summary (set on completion). */
  result?: string;
  /** PR URL (if the task created a PR). */
  prUrl?: string;
  /** Session recording ID (for audit trail). */
  sessionId?: string;
  /** Timestamps. */
  createdAt: string;
  startedAt?: string;
  completedAt?: string;
  /** Token usage. */
  totalTokens?: number;
  /** Steps used. */
  stepsUsed?: number;
}

export type FleetTrigger =
  | { type: 'manual'; userId: string }
  | { type: 'webhook'; provider: 'github' | 'gitlab'; event: string; payload: Record<string, unknown> }
  | { type: 'schedule'; cron: string; description: string }
  | { type: 'chat'; sessionId: string; message: string };

// ── Fleet configuration ──

export interface FleetConfig {
  /** Team host URL (the GPU pool server). */
  teamHostUrl: string;
  /** API key for the team host. */
  apiKey: string;
  /** Maximum concurrent tasks. */
  maxConcurrentTasks: number;
  /** Default model for fleet tasks. */
  defaultModel: string;
  /** Default max steps. */
  defaultMaxSteps: number;
  /** Sandbox mode for fleet tasks. */
  sandboxMode: 'workspace-write' | 'read-only';
  /** Whether to create PRs automatically. */
  autoCreatePR: boolean;
  /** Budget per seat (tokens per day). */
  budgetPerSeat?: number;
  /** Policy hooks that apply fleet-wide. */
  policyHooks?: string[];
}

// ── Fleet API ──

/**
 * Submit a task to the fleet for background execution.
 */
export async function submitFleetTask(
  prompt: string,
  options?: {
    branch?: string;
    repoUrl?: string;
    workspacePath?: string;
    modelName?: string;
    maxSteps?: number;
    priority?: number;
    trigger?: FleetTrigger;
  },
): Promise<FleetTask> {
  return await invoke<FleetTask>('submit_fleet_task', {
    prompt,
    branch: options?.branch ?? null,
    repoUrl: options?.repoUrl ?? null,
    workspacePath: options?.workspacePath ?? null,
    modelName: options?.modelName ?? null,
    maxSteps: options?.maxSteps ?? null,
    priority: options?.priority ?? 0,
    trigger: options?.trigger ?? { type: 'manual', userId: 'local' },
  });
}

/**
 * Get the status of a fleet task.
 */
export async function getFleetTaskStatus(taskId: string): Promise<FleetTask> {
  return await invoke<FleetTask>('get_fleet_task_status', { taskId });
}

/**
 * List all fleet tasks, optionally filtered by status.
 */
export async function listFleetTasks(filter?: {
  status?: FleetTaskStatus;
  limit?: number;
  offset?: number;
}): Promise<FleetTask[]> {
  return await invoke<FleetTask[]>('list_fleet_tasks', {
    status: filter?.status ?? null,
    limit: filter?.limit ?? 50,
    offset: filter?.offset ?? 0,
  });
}

/**
 * Cancel a queued or running fleet task.
 */
export async function cancelFleetTask(taskId: string): Promise<void> {
  await invoke('cancel_fleet_task', { taskId });
}

/**
 * Get the fleet configuration.
 */
export async function getFleetConfig(): Promise<FleetConfig | null> {
  try {
    return await invoke<FleetConfig>('get_fleet_config');
  } catch {
    return null;
  }
}

/**
 * Save fleet configuration.
 */
export async function saveFleetConfig(config: FleetConfig): Promise<void> {
  await invoke('save_fleet_config', { config });
}

// ── Trigger management ──

export interface ScheduleTrigger {
  id: string;
  cron: string;
  prompt: string;
  description: string;
  enabled: boolean;
  lastRunAt?: string;
  nextRunAt?: string;
}

/**
 * Create a scheduled trigger (e.g. "nightly dependency bump").
 */
export async function createScheduleTrigger(
  cron: string,
  prompt: string,
  description: string,
): Promise<ScheduleTrigger> {
  return await invoke<ScheduleTrigger>('create_schedule_trigger', {
    cron,
    prompt,
    description,
  });
}

/**
 * List all schedule triggers.
 */
export async function listScheduleTriggers(): Promise<ScheduleTrigger[]> {
  return await invoke<ScheduleTrigger[]>('list_schedule_triggers');
}

/**
 * Delete a schedule trigger.
 */
export async function deleteScheduleTrigger(triggerId: string): Promise<void> {
  await invoke('delete_schedule_trigger', { triggerId });
}

// ── Webhook configuration ──

export interface WebhookConfig {
  id: string;
  provider: 'github' | 'gitlab';
  /** Repository pattern (e.g. "org/*" or "org/repo"). */
  repoPattern: string;
  /** Events to trigger on (e.g. ["pull_request.opened", "issue.opened"]). */
  events: string[];
  /** Prompt template (can use {{event}}, {{repo}}, {{author}} placeholders). */
  promptTemplate: string;
  enabled: boolean;
}

/**
 * Create a webhook trigger configuration.
 */
export async function createWebhookConfig(config: Omit<WebhookConfig, 'id'>): Promise<WebhookConfig> {
  return await invoke<WebhookConfig>('create_webhook_config', { config });
}

/**
 * List all webhook configurations.
 */
export async function listWebhookConfigs(): Promise<WebhookConfig[]> {
  return await invoke<WebhookConfig[]>('list_webhook_configs');
}
