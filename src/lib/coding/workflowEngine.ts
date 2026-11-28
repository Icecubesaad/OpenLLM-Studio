/**
 * Workflow Engine — scriptable multi-phase workflows with parallel execution.
 *
 * Modeled on Grok Build's xai-workflow crate. Provides:
 *   - Phased workflows (up to 64 phases)
 *   - Parallel phase execution (up to 1,024 concurrent)
 *   - Agent budgets per workflow
 *   - Journal (audit trail of every step)
 *   - Validation before execution
 *   - Pause/resume
 *   - Workflow metadata extraction
 *
 * Workflows are defined as JSON (not Rhai — we use a simpler declarative
 * format since we're in TS, not Rust).
 */

import { v4 as uuidv4 } from 'uuid';

// ── Constants (Grok parity) ──

export const MAX_WORKFLOW_NAME_LEN = 64;
export const MAX_WORKFLOW_DESCRIPTION_LEN = 1024;
export const MAX_WORKFLOW_PHASES = 64;
export const MAX_PHASE_TITLE_LEN = 128;
export const MAX_PHASE_DETAIL_LEN = 1024;
export const MAX_PARALLEL = 1024;
export const DEFAULT_AGENT_BUDGET = 128;
export const MAX_AGENT_BUDGET = 1024;
export const MAX_HOST_CALLS = 10_000;

// ── Types ──

export interface WorkflowPhase {
  id: string;
  title: string;
  detail?: string;
  /** Agent prompt for this phase. */
  prompt: string;
  /** Tools available in this phase. */
  tools?: string[];
  /** Whether this phase can run in parallel with others. */
  parallel?: boolean;
  /** Dependencies — phase ids that must complete first. */
  dependsOn?: string[];
  /** Max steps for this phase's agent. */
  maxSteps?: number;
}

export interface WorkflowDefinition {
  name: string;
  description?: string;
  whenToUse?: string;
  phases: WorkflowPhase[];
  /** Global agent budget (total steps across all phases). */
  agentBudget?: number;
}

export type PhaseStatus = 'pending' | 'running' | 'completed' | 'failed' | 'skipped';

export interface PhaseResult {
  phaseId: string;
  status: PhaseStatus;
  output?: string;
  error?: string;
  stepsUsed: number;
  startedAt?: string;
  completedAt?: string;
}

export type PauseKind = 'user' | 'budget' | 'error' | 'phase-boundary';

export type WorkflowOutcome = 'completed' | 'failed' | 'paused' | 'cancelled';

export interface WorkflowRunState {
  runId: string;
  workflowName: string;
  status: 'running' | 'paused' | 'completed' | 'failed' | 'cancelled';
  outcome?: WorkflowOutcome;
  pauseKind?: PauseKind;
  phaseResults: Map<string, PhaseResult>;
  currentPhaseIds: string[];
  totalStepsUsed: number;
  hostCalls: number;
  startedAt: string;
  updatedAt: string;
}

// ── Journal ──

export interface JournalEntry {
  timestamp: string;
  runId: string;
  phaseId?: string;
  event: string;
  detail?: string;
}

export class Journal {
  private entries: JournalEntry[] = [];
  private runId: string;

  constructor(runId: string) {
    this.runId = runId;
  }

  log(event: string, detail?: string, phaseId?: string): void {
    this.entries.push({
      timestamp: new Date().toISOString(),
      runId: this.runId,
      phaseId,
      event,
      detail,
    });
  }

  getEntries(): JournalEntry[] {
    return [...this.entries];
  }

  toJSON(): string {
    return JSON.stringify(this.entries, null, 2);
  }
}

// ── Validation ──

export interface ValidationError {
  path: string;
  message: string;
}

export interface ValidationReport {
  valid: boolean;
  errors: ValidationError[];
}

export function validateWorkflow(def: WorkflowDefinition): ValidationReport {
  const errors: ValidationError[] = [];

  if (!def.name || def.name.length === 0) {
    errors.push({ path: 'name', message: 'Workflow name is required' });
  }
  if (def.name && def.name.length > MAX_WORKFLOW_NAME_LEN) {
    errors.push({ path: 'name', message: `Name exceeds ${MAX_WORKFLOW_NAME_LEN} chars` });
  }
  if (def.description && def.description.length > MAX_WORKFLOW_DESCRIPTION_LEN) {
    errors.push({ path: 'description', message: `Description exceeds ${MAX_WORKFLOW_DESCRIPTION_LEN} chars` });
  }
  if (!def.phases || def.phases.length === 0) {
    errors.push({ path: 'phases', message: 'At least one phase is required' });
  }
  if (def.phases && def.phases.length > MAX_WORKFLOW_PHASES) {
    errors.push({ path: 'phases', message: `Exceeds ${MAX_WORKFLOW_PHASES} phases` });
  }

  const phaseIds = new Set<string>();
  for (let i = 0; i < (def.phases ?? []).length; i++) {
    const phase = def.phases[i];
    const prefix = `phases[${i}]`;

    if (!phase.id) {
      errors.push({ path: `${prefix}.id`, message: 'Phase id is required' });
    } else if (phaseIds.has(phase.id)) {
      errors.push({ path: `${prefix}.id`, message: `Duplicate phase id: ${phase.id}` });
    } else {
      phaseIds.add(phase.id);
    }

    if (!phase.title || phase.title.length === 0) {
      errors.push({ path: `${prefix}.title`, message: 'Phase title is required' });
    }
    if (phase.title && phase.title.length > MAX_PHASE_TITLE_LEN) {
      errors.push({ path: `${prefix}.title`, message: `Title exceeds ${MAX_PHASE_TITLE_LEN} chars` });
    }
    if (!phase.prompt || phase.prompt.length === 0) {
      errors.push({ path: `${prefix}.prompt`, message: 'Phase prompt is required' });
    }

    // Validate dependencies
    for (const dep of phase.dependsOn ?? []) {
      if (!phaseIds.has(dep) && !def.phases.some((p) => p.id === dep)) {
        errors.push({ path: `${prefix}.dependsOn`, message: `Unknown dependency: ${dep}` });
      }
    }
  }

  if (def.agentBudget && def.agentBudget > MAX_AGENT_BUDGET) {
    errors.push({ path: 'agentBudget', message: `Budget exceeds ${MAX_AGENT_BUDGET}` });
  }

  return { valid: errors.length === 0, errors };
}

// ── Metadata extraction ──

export interface WorkflowMeta {
  name: string;
  description?: string;
  whenToUse?: string;
  phaseCount: number;
  phaseTitles: string[];
  hasParallel: boolean;
  estimatedBudget: number;
}

export function extractMeta(def: WorkflowDefinition): WorkflowMeta {
  return {
    name: def.name,
    description: def.description,
    whenToUse: def.whenToUse,
    phaseCount: def.phases.length,
    phaseTitles: def.phases.map((p) => p.title),
    hasParallel: def.phases.some((p) => p.parallel),
    estimatedBudget: def.agentBudget ?? DEFAULT_AGENT_BUDGET,
  };
}

// ── Workflow Engine ──

export type PhaseExecutor = (
  phase: WorkflowPhase,
  context: { runId: string; previousOutputs: Map<string, string> },
) => Promise<{ output: string; stepsUsed: number }>;

export class WorkflowEngine {
  private journal: Journal;
  private state: WorkflowRunState;
  private executor: PhaseExecutor;
  private budget: number;
  private paused = false;

  constructor(
    private definition: WorkflowDefinition,
    executor: PhaseExecutor,
  ) {
    const runId = uuidv4();
    this.journal = new Journal(runId);
    this.executor = executor;
    this.budget = definition.agentBudget ?? DEFAULT_AGENT_BUDGET;
    this.state = {
      runId,
      workflowName: definition.name,
      status: 'running',
      phaseResults: new Map(),
      currentPhaseIds: [],
      totalStepsUsed: 0,
      hostCalls: 0,
      startedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
  }

  /** Run the workflow to completion (or until paused/failed). */
  async run(): Promise<WorkflowRunState> {
    this.journal.log('workflow_start', `Workflow "${this.definition.name}" started`);

    // Initialize all phases as pending
    for (const phase of this.definition.phases) {
      this.state.phaseResults.set(phase.id, {
        phaseId: phase.id,
        status: 'pending',
        stepsUsed: 0,
      });
    }

    // Execute phases respecting dependencies
    const completed = new Set<string>();
    const maxIterations = this.definition.phases.length * 2; // Safety valve
    let iterations = 0;

    while (completed.size < this.definition.phases.length && iterations < maxIterations) {
      iterations++;

      if (this.paused) {
        this.state.status = 'paused';
        this.state.outcome = 'paused';
        this.journal.log('workflow_paused', 'Workflow paused');
        break;
      }

      // Find runnable phases (dependencies met, not yet completed)
      const runnable = this.definition.phases.filter((phase) => {
        if (completed.has(phase.id)) return false;
        const result = this.state.phaseResults.get(phase.id);
        if (result && result.status !== 'pending') return false;
        return (phase.dependsOn ?? []).every((dep) => completed.has(dep));
      });

      if (runnable.length === 0) {
        // No runnable phases but not all completed — dependency cycle or failure
        this.state.status = 'failed';
        this.state.outcome = 'failed';
        this.journal.log('workflow_failed', 'No runnable phases remaining');
        break;
      }

      // Separate parallel and sequential phases
      const parallelPhases = runnable.filter((p) => p.parallel);
      const sequentialPhases = runnable.filter((p) => !p.parallel);

      // Run parallel phases concurrently
      if (parallelPhases.length > 0) {
        const batch = parallelPhases.slice(0, MAX_PARALLEL);
        this.state.currentPhaseIds = batch.map((p) => p.id);

        const promises = batch.map((phase) => this.executePhase(phase, completed));
        const results = await Promise.allSettled(promises);

        for (let i = 0; i < batch.length; i++) {
          const phase = batch[i];
          const result = results[i];
          if (result.status === 'fulfilled' && result.value) {
            completed.add(phase.id);
          }
        }
      }

      // Run sequential phases one at a time
      for (const phase of sequentialPhases) {
        if (this.paused) break;
        if (this.state.totalStepsUsed >= this.budget) {
          this.paused = true;
          this.state.pauseKind = 'budget';
          break;
        }

        this.state.currentPhaseIds = [phase.id];
        const success = await this.executePhase(phase, completed);
        if (success) {
          completed.add(phase.id);
        } else {
          // Phase failed — stop the workflow
          this.state.status = 'failed';
          this.state.outcome = 'failed';
          this.journal.log('workflow_failed', `Phase "${phase.title}" failed`);
          break;
        }
      }

      this.state.updatedAt = new Date().toISOString();
    }

    // Finalize
    if (this.state.status === 'running') {
      if (completed.size === this.definition.phases.length) {
        this.state.status = 'completed';
        this.state.outcome = 'completed';
        this.journal.log('workflow_completed', 'All phases completed');
      }
    }

    this.state.updatedAt = new Date().toISOString();
    return this.state;
  }

  private async executePhase(phase: WorkflowPhase, _completed: Set<string>): Promise<boolean> {
    const result = this.state.phaseResults.get(phase.id)!;
    result.status = 'running';
    result.startedAt = new Date().toISOString();
    this.journal.log('phase_start', `Phase "${phase.title}" started`, phase.id);

    // Build context from previous outputs
    const previousOutputs = new Map<string, string>();
    for (const dep of phase.dependsOn ?? []) {
      const depResult = this.state.phaseResults.get(dep);
      if (depResult?.output) {
        previousOutputs.set(dep, depResult.output);
      }
    }

    try {
      const { output, stepsUsed } = await this.executor(phase, {
        runId: this.state.runId,
        previousOutputs,
      });

      result.status = 'completed';
      result.output = output;
      result.stepsUsed = stepsUsed;
      result.completedAt = new Date().toISOString();
      this.state.totalStepsUsed += stepsUsed;
      this.state.hostCalls++;

      this.journal.log('phase_completed', `Phase "${phase.title}" completed (${stepsUsed} steps)`, phase.id);
      return true;
    } catch (err) {
      result.status = 'failed';
      result.error = err instanceof Error ? err.message : String(err);
      result.completedAt = new Date().toISOString();

      this.journal.log('phase_failed', `Phase "${phase.title}" failed: ${result.error}`, phase.id);
      return false;
    }
  }

  /** Pause the workflow at the next phase boundary. */
  pause(kind: PauseKind = 'user'): void {
    this.paused = true;
    this.state.pauseKind = kind;
    this.journal.log('workflow_pause_requested', `Pause requested: ${kind}`);
  }

  /** Resume a paused workflow. */
  async resume(): Promise<WorkflowRunState> {
    this.paused = false;
    this.state.status = 'running';
    this.state.pauseKind = undefined;
    this.journal.log('workflow_resumed', 'Workflow resumed');
    return this.run();
  }

  /** Cancel the workflow. */
  cancel(): void {
    this.paused = true;
    this.state.status = 'cancelled';
    this.state.outcome = 'cancelled';
    this.journal.log('workflow_cancelled', 'Workflow cancelled');
  }

  /** Get current state. */
  getState(): WorkflowRunState {
    return this.state;
  }

  /** Get the journal. */
  getJournal(): Journal {
    return this.journal;
  }
}

/** Create and run a workflow. */
export async function runWorkflow(
  definition: WorkflowDefinition,
  executor: PhaseExecutor,
): Promise<WorkflowRunState> {
  const validation = validateWorkflow(definition);
  if (!validation.valid) {
    throw new Error(
      `Invalid workflow: ${validation.errors.map((e) => `${e.path}: ${e.message}`).join('; ')}`,
    );
  }

  const engine = new WorkflowEngine(definition, executor);
  return engine.run();
}
