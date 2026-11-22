/**
 * Typed wrappers for the fleet background task queue commands.
 * Mirrors the `invoke` pattern used in `src/lib/tauri.ts`.
 */

import { invoke } from '@tauri-apps/api/core';

export type FleetTaskStatus = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';

export interface FleetTask {
  id: string;
  title: string;
  prompt: string;
  status: FleetTaskStatus;
  assigned_node: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
  result: string | null;
  error: string | null;
  attempts: number;
  max_attempts: number;
}

export interface FleetTaskStats {
  queued: number;
  running: number;
  completed: number;
  failed: number;
  cancelled: number;
  total: number;
}

export interface FleetCreateTaskInput {
  title: string;
  prompt: string;
  /** Required actor identity. Pass a validated identity from the host. */
  created_by: string;
  max_attempts?: number | null;
}

export async function fleetCreateTask(input: FleetCreateTaskInput): Promise<FleetTask> {
  return invoke<FleetTask>('fleet_create_task', {
    title: input.title,
    prompt: input.prompt,
    // The Rust command uses rename_all = "snake_case"; camelCase keys are
    // silently ignored by Tauri, which made the actor default to an empty
    // identity on a governed install.
    created_by: input.created_by,
    max_attempts: input.max_attempts ?? null,
  });
}

/** List tasks oldest-first; optionally filter by status. */
export async function fleetListTasks(
  status: FleetTaskStatus | null = null,
  limit: number | null = null,
): Promise<FleetTask[]> {
  return invoke<FleetTask[]>('fleet_list_tasks', { status, limit });
}

/** Atomically claim the oldest queued task with retry budget, or null if none. */
export async function fleetClaimTask(node: string, actor: string): Promise<FleetTask | null> {
  return invoke<FleetTask | null>('fleet_claim_task', { node, actor });
}

export async function fleetCompleteTask(
  id: string,
  result: string,
  actor: string,
): Promise<FleetTask> {
  return invoke<FleetTask>('fleet_complete_task', { id, result, actor });
}

/** Record a failure; the task is requeued while attempts < max_attempts. */
export async function fleetFailTask(
  id: string,
  error: string,
  actor: string,
): Promise<FleetTask> {
  return invoke<FleetTask>('fleet_fail_task', { id, error, actor });
}

export async function fleetCancelTask(id: string, actor: string): Promise<FleetTask> {
  return invoke<FleetTask>('fleet_cancel_task', { id, actor });
}

export async function fleetTaskStats(): Promise<FleetTaskStats> {
  return invoke<FleetTaskStats>('fleet_task_stats');
}
