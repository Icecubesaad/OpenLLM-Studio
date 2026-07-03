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
    onReplan?: (
      failedStep: PlanStep,
      context: { goal: string; previousResults: string[] }
    ) => Promise<AgentPlan | null>;
  }
): Promise<PlanExecutionResult> {
  const maxRetries = options?.maxRetries ?? 1;
  const workingPlan = clonePlan(plan);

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

    if (options?.onReplan) {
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
