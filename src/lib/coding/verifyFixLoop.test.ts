import { describe, it, expect, vi, beforeEach } from 'vitest';
import { runVerifyFixLoop } from './verifyFixLoop';
import { runVerificationSuite } from './verifier';

vi.mock('./verifier', () => ({
  runVerificationSuite: vi.fn(),
}));

const mockedRunVerificationSuite = vi.mocked(runVerificationSuite);

function passingResult() {
  return [
    { kind: 'typecheck' as const, passed: true, output: 'ok', durationMs: 1 },
    { kind: 'lint' as const, passed: true, output: 'ok', durationMs: 1 },
    { kind: 'test' as const, passed: true, output: 'ok', durationMs: 1 },
  ];
}

function failingResult(output: string) {
  return [
    { kind: 'typecheck' as const, passed: false, output, durationMs: 1 },
    { kind: 'lint' as const, passed: true, output: 'ok', durationMs: 1 },
    { kind: 'test' as const, passed: true, output: 'ok', durationMs: 1 },
  ];
}

describe('runVerifyFixLoop', () => {
  beforeEach(() => {
    mockedRunVerificationSuite.mockReset();
  });

  it('succeeds immediately when all gates pass', async () => {
    mockedRunVerificationSuite.mockResolvedValueOnce(passingResult());

    const fix = vi.fn().mockResolvedValue(false);
    const result = await runVerifyFixLoop({ workspaceRoot: '/ws' }, fix);

    expect(result.success).toBe(true);
    expect(result.iterations).toHaveLength(1);
    expect(result.loopDetected).toBe(false);
    expect(fix).not.toHaveBeenCalled();
  });

  it('fails then fixes then succeeds', async () => {
    mockedRunVerificationSuite
      .mockResolvedValueOnce(failingResult('type error'))
      .mockResolvedValueOnce(passingResult());

    const fix = vi.fn().mockResolvedValue(true);
    const result = await runVerifyFixLoop({ workspaceRoot: '/ws' }, fix);

    expect(result.success).toBe(true);
    expect(result.iterations).toHaveLength(2);
    expect(fix).toHaveBeenCalledTimes(1);
    expect(fix).toHaveBeenCalledWith(expect.stringContaining('type error'));
  });

  it('detects a loop when the same failure repeats', async () => {
    mockedRunVerificationSuite.mockResolvedValue(failingResult('same error'));

    const fix = vi.fn().mockResolvedValue(true);
    const result = await runVerifyFixLoop({ workspaceRoot: '/ws', maxIterations: 4 }, fix);

    expect(result.success).toBe(false);
    expect(result.loopDetected).toBe(true);
    expect(fix).toHaveBeenCalledTimes(1);
  });

  it('stops when the fix callback reports no changes', async () => {
    mockedRunVerificationSuite.mockResolvedValueOnce(failingResult('type error'));

    const fix = vi.fn().mockResolvedValue(false);
    const result = await runVerifyFixLoop({ workspaceRoot: '/ws' }, fix);

    expect(result.success).toBe(false);
    expect(result.loopDetected).toBe(false);
    expect(result.finalSummary).toContain('no changes');
    expect(fix).toHaveBeenCalledTimes(1);
  });

  it('reaches max iterations', async () => {
    let callCount = 0;
    mockedRunVerificationSuite.mockImplementation(async () => {
      callCount++;
      return failingResult(`error ${callCount}`);
    });

    const fix = vi.fn().mockResolvedValue(true);
    const result = await runVerifyFixLoop({ workspaceRoot: '/ws', maxIterations: 2 }, fix);

    expect(result.success).toBe(false);
    expect(result.loopDetected).toBe(false);
    expect(result.finalSummary).toContain('max iterations');
    expect(fix).toHaveBeenCalledTimes(2);
  });
});
