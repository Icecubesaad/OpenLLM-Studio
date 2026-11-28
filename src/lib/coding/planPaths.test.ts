import { describe, expect, it } from 'vitest';
import {
  OPENLLM_PLANS_DIR,
  isOpenllmPlansPath,
  isPlanMarkdownPath,
  resolvePlanWritePath,
} from './planPaths';

describe('planPaths', () => {
  it('OPENLLM_PLANS_DIR is .openllm/plans', () => {
    expect(OPENLLM_PLANS_DIR).toBe('.openllm/plans');
  });

  it('isOpenllmPlansPath only accepts flat .md under plans dir', () => {
    expect(isOpenllmPlansPath('.openllm/plans/my-plan.md')).toBe(true);
    expect(isOpenllmPlansPath('.openllm/plans/nested/x.md')).toBe(false);
    expect(isOpenllmPlansPath('plan.md')).toBe(false);
    expect(isOpenllmPlansPath('src/app.ts')).toBe(false);
  });

  it('resolvePlanWritePath rewrites root plan.md into plans dir', () => {
    expect(resolvePlanWritePath('plan.md')).toBe('.openllm/plans/plan.md');
    expect(resolvePlanWritePath('Discord Text Posts.md')).toBe(
      '.openllm/plans/Discord Text Posts.md',
    );
    expect(resolvePlanWritePath('.openllm/plans/feature.md')).toBe(
      '.openllm/plans/feature.md',
    );
    expect(resolvePlanWritePath('src/app.ts')).toBeNull();
    expect(resolvePlanWritePath('')).toBeNull();
  });

  it('isPlanMarkdownPath covers plans dir and legacy names', () => {
    expect(isPlanMarkdownPath('.openllm/plans/x.md')).toBe(true);
    expect(isPlanMarkdownPath('plan.md')).toBe(true);
    expect(isPlanMarkdownPath('my-plan.md')).toBe(true);
  });
});
