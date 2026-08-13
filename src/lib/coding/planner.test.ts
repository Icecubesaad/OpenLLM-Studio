import { describe, it, expect, vi } from 'vitest';
import {
  generatePlan,
  executePlan,
  retryStep,
  replan,
  formatPlanAsMarkdown,
  generateHierarchicalPlan,
  executeHierarchicalPlan,
  AgentPlan,
  PlanExecutor,
  HierarchicalAgentPlan,
  HierarchicalPlanExecutor,
  HierarchicalPlanVerifier,
} from './planner';

describe('generatePlan', () => {
  it('parses numbered markdown lines into steps', () => {
    const plan = generatePlan('Build feature', '1. Step one\n2. Step two\n3. Step three');
    expect(plan.goal).toBe('Build feature');
    expect(plan.steps).toHaveLength(3);
    expect(plan.steps[0]).toMatchObject({
      number: 1,
      description: 'Step one',
      status: 'pending',
      retries: 0,
    });
    expect(plan.steps[1]).toMatchObject({
      number: 2,
      description: 'Step two',
      status: 'pending',
      retries: 0,
    });
    expect(plan.steps[2]).toMatchObject({
      number: 3,
      description: 'Step three',
      status: 'pending',
      retries: 0,
    });
    expect(plan.steps[0].id).toBeDefined();
  });

  it('falls back to a single step when no numbered lines are found', () => {
    const plan = generatePlan('Build feature', 'Do all the things');
    expect(plan.steps).toHaveLength(1);
    expect(plan.steps[0]).toMatchObject({
      number: 1,
      description: 'Do all the things',
      status: 'pending',
      retries: 0,
    });
  });

  it('ignores non-numbered lines and blank lines', () => {
    const plan = generatePlan(
      'Build feature',
      'Intro\n\n1. Real step\nSome note\n2. Another step'
    );
    expect(plan.steps).toHaveLength(2);
    expect(plan.steps[0].description).toBe('Real step');
    expect(plan.steps[1].description).toBe('Another step');
  });
});

describe('executePlan', () => {
  it('executes all steps successfully', async () => {
    const plan: AgentPlan = {
      goal: 'Add test',
      steps: [
        { id: 'a', number: 1, description: 'Write code', status: 'pending', retries: 0 },
        { id: 'b', number: 2, description: 'Run tests', status: 'pending', retries: 0 },
      ],
    };

    const executor: PlanExecutor = vi.fn(async (step) => ({
      success: true,
      result: `done: ${step.description}`,
    }));

    const result = await executePlan(plan, executor);
    expect(result.completed).toBe(true);
    expect(result.finalResult).toBe('done: Run tests');
    expect(result.plan.steps[0].status).toBe('done');
    expect(result.plan.steps[1].status).toBe('done');
    expect(executor).toHaveBeenCalledTimes(2);
  });

  it('retries a failed step once by default', async () => {
    const plan: AgentPlan = {
      goal: 'Fix bug',
      steps: [
        { id: 'a', number: 1, description: 'Patch', status: 'pending', retries: 0 },
      ],
    };

    const executor = vi.fn()
      .mockRejectedValueOnce(new Error('network'))
      .mockResolvedValueOnce({ success: true, result: 'patched' });

    const result = await executePlan(plan, executor);
    expect(result.completed).toBe(true);
    expect(result.plan.steps[0].status).toBe('done');
    expect(result.plan.steps[0].retries).toBe(1);
    expect(executor).toHaveBeenCalledTimes(2);
  });

  it('marks a step failed after exhausting retries', async () => {
    const plan: AgentPlan = {
      goal: 'Fix bug',
      steps: [
        { id: 'a', number: 1, description: 'Patch', status: 'pending', retries: 0 },
      ],
    };

    const executor = vi.fn().mockResolvedValue({ success: false, error: 'still broken' });

    const result = await executePlan(plan, executor, { maxRetries: 1 });
    expect(result.completed).toBe(false);
    expect(result.plan.steps[0].status).toBe('failed');
    expect(result.plan.steps[0].retries).toBe(1);
    expect(executor).toHaveBeenCalledTimes(2);
  });

  it('replans on failure when onReplan is provided', async () => {
    const plan: AgentPlan = {
      goal: 'Refactor',
      steps: [
        { id: 'a', number: 1, description: 'Old step', status: 'pending', retries: 0 },
        { id: 'b', number: 2, description: 'Next', status: 'pending', retries: 0 },
      ],
    };

    const executor = vi.fn()
      .mockResolvedValueOnce({ success: false, error: 'blocked' })
      .mockResolvedValueOnce({ success: true, result: 'alternative done' });

    const onReplan = vi.fn(async () => ({
      goal: plan.goal,
      steps: [
        { id: 'c', number: 1, description: 'Alternative', status: 'pending' as const, retries: 0 },
      ],
    }));

    const result = await executePlan(plan, executor, { maxRetries: 0, onReplan });
    expect(result.completed).toBe(true);
    expect(result.plan.steps.some((s) => s.description === 'Alternative')).toBe(true);
    expect(onReplan).toHaveBeenCalledTimes(1);
  });

  it('stops replanning after maxReplans instead of looping forever', async () => {
    const plan: AgentPlan = {
      goal: 'Refactor',
      steps: [
        { id: 'a', number: 1, description: 'Old step', status: 'pending', retries: 0 },
      ],
    };

    const executor = vi.fn().mockResolvedValue({ success: false, error: 'blocked' });
    const onReplan = vi.fn(async () => plan);

    const result = await executePlan(plan, executor, { maxRetries: 0, maxReplans: 2, onReplan });
    expect(onReplan).toHaveBeenCalledTimes(2);
    expect(result.completed).toBe(false);
  });

  it('stops when replan returns null', async () => {
    const plan: AgentPlan = {
      goal: 'Refactor',
      steps: [
        { id: 'a', number: 1, description: 'Old step', status: 'pending', retries: 0 },
      ],
    };

    const executor = vi.fn().mockResolvedValue({ success: false, error: 'blocked' });
    const onReplan = vi.fn().mockResolvedValue(null);

    const result = await executePlan(plan, executor, { maxRetries: 0, onReplan });
    expect(result.completed).toBe(false);
    expect(result.plan.steps[0].status).toBe('failed');
  });
});

describe('retryStep', () => {
  it('resets a failed step for another attempt', async () => {
    const plan: AgentPlan = {
      goal: 'Retry test',
      steps: [
        { id: 'a', number: 1, description: 'Try', status: 'failed', retries: 2, result: 'error' },
      ],
    };

    const step = await retryStep(plan, 'a');
    expect(step).toBeDefined();
    expect(step?.status).toBe('pending');
    expect(step?.retries).toBe(0);
    expect(step?.result).toBeUndefined();
  });

  it('returns undefined for an unknown step id', async () => {
    const plan: AgentPlan = {
      goal: 'Retry test',
      steps: [
        { id: 'a', number: 1, description: 'Try', status: 'failed', retries: 0 },
      ],
    };

    const step = await retryStep(plan, 'missing');
    expect(step).toBeUndefined();
  });
});

describe('replan', () => {
  it('generates a new plan from the provided context', async () => {
    const oldPlan: AgentPlan = {
      goal: 'Original goal',
      steps: [
        { id: 'a', number: 1, description: 'Done step', status: 'done', retries: 0 },
      ],
    };

    const generateNewPlan = vi.fn().mockResolvedValue('1. New first step\n2. New second step');
    const newPlan = await replan(oldPlan, 'Context after failure', generateNewPlan);

    expect(generateNewPlan).toHaveBeenCalledWith('Context after failure');
    expect(newPlan.goal).toBe('Original goal');
    expect(newPlan.steps).toHaveLength(2);
    expect(newPlan.steps[0].description).toBe('New first step');
    expect(newPlan.steps[1].description).toBe('New second step');
  });
});

describe('formatPlanAsMarkdown', () => {
  it('renders steps with their status', () => {
    const plan: AgentPlan = {
      goal: 'Format',
      steps: [
        { id: 'a', number: 1, description: 'One', status: 'pending', retries: 0 },
        { id: 'b', number: 2, description: 'Two', status: 'done', retries: 0 },
      ],
    };

    const markdown = formatPlanAsMarkdown(plan);
    expect(markdown).toBe('1. [pending] One\n2. [done] Two');
  });
});

describe('generateHierarchicalPlan', () => {
  it('parses numbered markdown into nodes with dependencies', () => {
    const plan = generateHierarchicalPlan('Refactor', '1. Extract helper\n2. Update callers\n3. Run tests');
    expect(plan.nodes).toHaveLength(3);
    expect(plan.nodes[0].description).toBe('Extract helper');
    expect(plan.nodes[1].dependencies).toContain(plan.nodes[0].id);
    expect(plan.nodes[2].dependencies).toContain(plan.nodes[1].id);
  });

  it('attaches custom verification functions', () => {
    const vfs = [{ id: 'vf-1', type: 'test' as const, description: 'unit tests pass' }];
    const plan = generateHierarchicalPlan('Feature', '1. Build it', { verificationFunctions: vfs });
    expect(plan.nodes[0].verificationFunctions).toEqual(vfs);
  });
});

describe('executeHierarchicalPlan', () => {
  it('executes independent nodes in order', async () => {
    const plan = generateHierarchicalPlan('Feature', '1. Step A\n2. Step B', {
      verificationFunctions: [{ id: 'vf', type: 'test' as const, description: 'passes' }],
    });
    const executor: HierarchicalPlanExecutor = vi.fn(async () => ({ success: true, result: 'ok' }));
    const verifier: HierarchicalPlanVerifier = vi.fn(async () => ({ passed: true }));

    const result = await executeHierarchicalPlan(plan, executor, verifier);
    expect(result.completed).toBe(true);
    expect(executor).toHaveBeenCalledTimes(2);
    expect(verifier).toHaveBeenCalledTimes(2);
  });

  it('fails when a verification function fails', async () => {
    const plan = generateHierarchicalPlan('Feature', '1. Step A');
    plan.nodes[0].verificationFunctions = [{ id: 'vf-1', type: 'test' as const, description: 'must pass' }];

    const executor: HierarchicalPlanExecutor = vi.fn(async () => ({ success: true, result: 'ok' }));
    const verifier: HierarchicalPlanVerifier = vi.fn(async () => ({ passed: false, error: 'tests failed' }));

    const result = await executeHierarchicalPlan(plan, executor, verifier);
    expect(result.completed).toBe(false);
    expect(result.plan.nodes[0].status).toBe('failed');
  });

  it('retries a failed node once by default', async () => {
    const plan = generateHierarchicalPlan('Feature', '1. Flaky step');
    const executor: HierarchicalPlanExecutor = vi.fn()
      .mockResolvedValueOnce({ success: false, error: 'flaky' })
      .mockResolvedValueOnce({ success: true, result: 'ok' });
    const verifier: HierarchicalPlanVerifier = vi.fn(async () => ({ passed: true }));

    const result = await executeHierarchicalPlan(plan, executor, verifier);
    expect(result.completed).toBe(true);
    expect(executor).toHaveBeenCalledTimes(2);
    expect(result.plan.nodes[0].retries).toBe(1);
  });

  it('calls onReplan when retries are exhausted', async () => {
    const plan = generateHierarchicalPlan('Feature', '1. Broken step');
    const executor: HierarchicalPlanExecutor = vi.fn(async () => ({ success: false, error: 'broken' }));
    const verifier: HierarchicalPlanVerifier = vi.fn(async () => ({ passed: true }));
    const onReplan = vi.fn(async () => generateHierarchicalPlan('Feature', '1. Fixed step'));

    const result = await executeHierarchicalPlan(plan, executor, verifier, {
      maxRetries: 0,
      maxReplans: 1,
      onReplan,
    });
    expect(onReplan).toHaveBeenCalledTimes(1);
    expect(result.completed).toBe(false);
    expect(result.plan.nodes.some((n) => n.description === 'Fixed step')).toBe(true);
  });

  it('stops replanning after maxReplans instead of looping forever', async () => {
    const plan = generateHierarchicalPlan('Feature', '1. Broken step');
    const executor: HierarchicalPlanExecutor = vi.fn(async () => ({ success: false, error: 'broken' }));
    const verifier: HierarchicalPlanVerifier = vi.fn(async () => ({ passed: true }));
    const onReplan = vi.fn(async () => generateHierarchicalPlan('Feature', '1. Fixed step'));

    const result = await executeHierarchicalPlan(plan, executor, verifier, {
      maxRetries: 0,
      maxReplans: 2,
      onReplan,
    });
    expect(onReplan).toHaveBeenCalledTimes(2);
    expect(result.completed).toBe(false);
  });

  it('respects dependencies by waiting for prerequisites', async () => {
    const plan = generateHierarchicalPlan('Feature', '1. First\n2. Second');
    const order: string[] = [];
    const executor: HierarchicalPlanExecutor = vi.fn(async (node) => {
      order.push(node.description);
      return { success: true, result: node.description };
    });
    const verifier: HierarchicalPlanVerifier = vi.fn(async () => ({ passed: true }));

    await executeHierarchicalPlan(plan, executor, verifier);
    expect(order).toEqual(['First', 'Second']);
  });
});
