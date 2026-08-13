import { v4 as uuidv4 } from 'uuid';

export interface PlanStep {
  id: string;
  number: number;
  description: string;
  status: 'pending' | 'in_progress' | 'done' | 'failed';
  retries: number;
  result?: string;
}

export interface AgentPlan {
  goal: string;
  steps: PlanStep[];
}

export interface PlanExecutionResult {
  plan: AgentPlan;
  completed: boolean;
  finalResult?: string;
}

// ─── Hierarchical planning with verification functions ─────────────────────

export type VerificationType = 'typecheck' | 'test' | 'lint' | 'file_exists' | 'contains' | 'custom';

export interface VerificationFunction {
  id: string;
  type: VerificationType;
  /** Human-readable acceptance criterion. */
  description: string;
  /** Type-specific payload (test filter, file path, search text, custom function ID). */
  payload?: string;
}

export interface PlanNode {
  id: string;
  description: string;
  status: 'pending' | 'in_progress' | 'done' | 'failed';
  retries: number;
  result?: string;
  error?: string;
  /** IDs of nodes that must complete before this node can run. */
  dependencies: string[];
  /** Verification functions that define "done" for this node. */
  verificationFunctions: VerificationFunction[];
  /** Child nodes for hierarchical decomposition. */
  children: PlanNode[];
}

export interface HierarchicalAgentPlan {
  goal: string;
  nodes: PlanNode[];
}

export interface HierarchicalPlanExecutionResult {
  plan: HierarchicalAgentPlan;
  completed: boolean;
  finalResult?: string;
}

export type HierarchicalPlanExecutor = (
  node: PlanNode,
  context: { goal: string; previousResults: string[] }
) => Promise<{ success: boolean; result?: string; error?: string }>;

export type HierarchicalPlanVerifier = (
  node: PlanNode,
  vf: VerificationFunction,
  context: { goal: string; previousResults: string[] }
) => Promise<{ passed: boolean; output?: string; error?: string }>;

function cloneNode(node: PlanNode): PlanNode {
  return {
    ...node,
    children: node.children.map(cloneNode),
  };
}

function cloneHierarchicalPlan(plan: HierarchicalAgentPlan): HierarchicalAgentPlan {
  return {
    goal: plan.goal,
    nodes: plan.nodes.map(cloneNode),
  };
}

function flattenNodes(nodes: PlanNode[]): PlanNode[] {
  const result: PlanNode[] = [];
  for (const node of nodes) {
    result.push(node);
    result.push(...flattenNodes(node.children));
  }
  return result;
}

function allDependenciesDone(node: PlanNode, byId: Map<string, PlanNode>): boolean {
  return node.dependencies.every((depId) => {
    const dep = byId.get(depId);
    return dep?.status === 'done';
  });
}

/**
 * Convert a flat markdown plan into a hierarchical plan where each step is a
 * top-level node. Dependencies and verification functions can be supplied by
 * the caller or injected by a model-driven planner.
 */
export function generateHierarchicalPlan(
  goal: string,
  rawPlanText: string,
  options?: {
    verificationFunctions?: VerificationFunction[];
    dependencies?: string[][];
  }
): HierarchicalAgentPlan {
  const lines = rawPlanText.split('\n');
  const nodes: PlanNode[] = [];
  const numberPattern = /^\s*(\d+)\.\s+(.*)$/;

  for (const line of lines) {
    const match = numberPattern.exec(line);
    if (match) {
      const number = parseInt(match[1], 10);
      const description = match[2].trim();
      if (description) {
        const previousIds = nodes.map((n) => n.id);
        nodes.push({
          id: uuidv4(),
          description,
          status: 'pending',
          retries: 0,
          dependencies: options?.dependencies?.[number - 1] ?? previousIds,
          verificationFunctions: options?.verificationFunctions ?? [],
          children: [],
        });
      }
    }
  }

  if (nodes.length === 0) {
    nodes.push({
      id: uuidv4(),
      description: rawPlanText.trim(),
      status: 'pending',
      retries: 0,
      dependencies: [],
      verificationFunctions: options?.verificationFunctions ?? [],
      children: [],
    });
  }

  return { goal, nodes };
}

/**
 * Execute a hierarchical plan, respecting dependencies and running verification
 * functions after each node. Supports retries and replanning.
 */
export async function executeHierarchicalPlan(
  plan: HierarchicalAgentPlan,
  executor: HierarchicalPlanExecutor,
  verifier: HierarchicalPlanVerifier,
  options?: {
    maxRetries?: number;
    /** Upper bound on replan passes; stops the loop when a model keeps
     *  returning plans that fail the same way (prevents an unbounded
     *  hot loop / OOM). */
    maxReplans?: number;
    onReplan?: (
      failedNode: PlanNode,
      context: { goal: string; previousResults: string[] }
    ) => Promise<HierarchicalAgentPlan | null>;
  }
): Promise<HierarchicalPlanExecutionResult> {
  const maxRetries = options?.maxRetries ?? 1;
  const maxReplans = options?.maxReplans ?? 3;
  const workingPlan = cloneHierarchicalPlan(plan);
  let replansUsed = 0;

  while (true) {
    const allNodes = flattenNodes(workingPlan.nodes);
    const byId = new Map(allNodes.map((n) => [n.id, n]));
    const pending = allNodes.filter(
      (n) => n.status === 'pending' && allDependenciesDone(n, byId)
    );

    if (pending.length === 0) {
      const failed = allNodes.some((n) => n.status === 'failed');
      const done = allNodes.every((n) => n.status === 'done');
      if (done) {
        const finalResult = allNodes.filter((n) => n.status === 'done' && n.result).pop()?.result;
        return { plan: workingPlan, completed: true, finalResult };
      }
      if (failed) {
        return { plan: workingPlan, completed: false };
      }
      // Cycle or stuck state — exit.
      return { plan: workingPlan, completed: false };
    }

    const node = pending[0];
    node.status = 'in_progress';

    const previousResults = allNodes
      .filter((n) => n.status === 'done' && n.result !== undefined)
      .map((n) => n.result as string);

    let outcome: { success: boolean; result?: string; error?: string };
    try {
      outcome = await executor(node, {
        goal: workingPlan.goal,
        previousResults,
      });
    } catch (err) {
      outcome = {
        success: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }

    if (outcome.success) {
      // Run verification functions.
      let allPassed = true;
      for (const vf of node.verificationFunctions) {
        try {
          const v = await verifier(node, vf, { goal: workingPlan.goal, previousResults });
          if (!v.passed) {
            allPassed = false;
            outcome.success = false;
            outcome.error = `Verification failed: ${vf.description}\n${v.error || v.output || ''}`;
            break;
          }
        } catch (err) {
          allPassed = false;
          outcome.success = false;
          outcome.error = `Verifier error for ${vf.description}: ${err instanceof Error ? err.message : String(err)}`;
          break;
        }
      }

      if (allPassed) {
        node.status = 'done';
        node.result = outcome.result;
        continue;
      }
    }

    // Failure path: retry or replan.
    if (node.retries < maxRetries) {
      node.retries++;
      node.status = 'pending';
      continue;
    }

    if (options?.onReplan && replansUsed < maxReplans) {
      replansUsed++;
      const newPlan = await options.onReplan(node, {
        goal: workingPlan.goal,
        previousResults,
      });
      if (newPlan) {
        workingPlan.nodes = cloneHierarchicalPlan(newPlan).nodes;
        continue;
      }
    }

    node.status = 'failed';
    node.error = outcome.error;
    return { plan: workingPlan, completed: false };
  }
}

/**
 * Replan a hierarchical plan from a context string.
 */
export async function replanHierarchical(
  plan: HierarchicalAgentPlan,
  newGoalContext: string,
  generateNewPlan: (context: string) => Promise<string>,
  options?: {
    verificationFunctions?: VerificationFunction[];
    dependencies?: string[][];
  }
): Promise<HierarchicalAgentPlan> {
  const rawPlanText = await generateNewPlan(newGoalContext);
  return generateHierarchicalPlan(plan.goal, rawPlanText, options);
}

export type PlanExecutor = (
  step: PlanStep,
  context: { goal: string; previousResults: string[] }
) => Promise<{ success: boolean; result?: string; error?: string }>;

function clonePlan(plan: AgentPlan): AgentPlan {
  return JSON.parse(JSON.stringify(plan)) as AgentPlan;
}

/**
 * Parse a numbered markdown plan into an AgentPlan.
 *
 * Falls back to a single-step plan if no numbered lines are found.
 */
export function generatePlan(goal: string, rawPlanText: string): AgentPlan {
  const lines = rawPlanText.split('\n');
  const steps: PlanStep[] = [];
  const numberPattern = /^\s*(\d+)\.\s+(.*)$/;

  for (const line of lines) {
    const match = numberPattern.exec(line);
    if (match) {
      const number = parseInt(match[1], 10);
      const description = match[2].trim();
      if (description) {
        steps.push({
          id: uuidv4(),
          number,
          description,
          status: 'pending',
          retries: 0,
        });
      }
    }
  }

  if (steps.length === 0) {
    steps.push({
      id: uuidv4(),
      number: 1,
      description: rawPlanText.trim(),
      status: 'pending',
      retries: 0,
    });
  }

  return { goal, steps };
}

/**
 * Execute a plan step-by-step, retrying failed steps and optionally replanning.
 */
export async function executePlan(
  plan: AgentPlan,
  executor: PlanExecutor,
  options?: {
    maxRetries?: number;
    /** Upper bound on replan passes; stops the loop when a model keeps
     *  returning plans that fail the same way (prevents an unbounded
     *  hot loop / OOM). */
    maxReplans?: number;
    onReplan?: (
      failedStep: PlanStep,
      context: { goal: string; previousResults: string[] }
    ) => Promise<AgentPlan | null>;
  }
): Promise<PlanExecutionResult> {
  const maxRetries = options?.maxRetries ?? 1;
  const maxReplans = options?.maxReplans ?? 3;
  const workingPlan = clonePlan(plan);
  let replansUsed = 0;

  let index = 0;
  while (index < workingPlan.steps.length) {
    const step = workingPlan.steps[index];
    if (step.status === 'done') {
      index++;
      continue;
    }

    const previousResults = workingPlan.steps
      .slice(0, index)
      .filter((s) => s.status === 'done' && s.result !== undefined)
      .map((s) => s.result as string);

    step.status = 'in_progress';
    let outcome: { success: boolean; result?: string; error?: string };
    try {
      outcome = await executor(step, {
        goal: workingPlan.goal,
        previousResults,
      });
    } catch (err) {
      outcome = {
        success: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }

    if (outcome.success) {
      step.status = 'done';
      step.result = outcome.result;
      index++;
      continue;
    }

    if (step.retries < maxRetries) {
      step.retries++;
      step.status = 'pending';
      continue;
    }

    if (options?.onReplan && replansUsed < maxReplans) {
      replansUsed++;
      const newPlan = await options.onReplan(step, {
        goal: workingPlan.goal,
        previousResults,
      });

      if (newPlan) {
        const completedSteps = workingPlan.steps
          .slice(0, index)
          .filter((s) => s.status === 'done')
          .map((s) => ({ ...s }));
        const newPlanSteps = newPlan.steps.map((s) => ({
          ...s,
          id: s.id || uuidv4(),
          status: 'pending' as const,
        }));

        // Replace the remainder of the plan with the replanned steps.
        workingPlan.steps = [...completedSteps, ...newPlanSteps];
        index = completedSteps.length > 0 ? completedSteps.length - 1 : 0;
        continue;
      }
    }

    step.status = 'failed';
    step.result = outcome.error;
    return { plan: workingPlan, completed: false };
  }

  const finalResult =
    workingPlan.steps.length > 0
      ? workingPlan.steps[workingPlan.steps.length - 1].result
      : undefined;

  return { plan: workingPlan, completed: true, finalResult };
}

/**
 * Reset a failed step so it can be retried again.
 */
export async function retryStep(
  plan: AgentPlan,
  stepId: string
): Promise<PlanStep | undefined> {
  const step = plan.steps.find((s) => s.id === stepId);
  if (!step) return undefined;

  step.status = 'pending';
  step.retries = 0;
  step.result = undefined;
  return step;
}

/**
 * Generate a new plan from a context string.
 */
export async function replan(
  plan: AgentPlan,
  newGoalContext: string,
  generateNewPlan: (context: string) => Promise<string>
): Promise<AgentPlan> {
  const rawPlanText = await generateNewPlan(newGoalContext);
  return generatePlan(plan.goal, rawPlanText);
}

/**
 * Format a plan as a markdown numbered list.
 */
export function formatPlanAsMarkdown(plan: AgentPlan): string {
  return plan.steps
    .map((step) => `${step.number}. [${step.status}] ${step.description}`)
    .join('\n');
}
