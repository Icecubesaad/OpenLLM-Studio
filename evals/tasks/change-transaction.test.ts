import { describe, it, expect, vi, beforeEach } from 'vitest';
import { runEvalTask, type EvalTask } from '../harness';
import { ChangeTransaction } from '../../src/lib/coding/changeTransaction';
import { readWorkspaceFile, writeWorkspaceFile } from '../../src/lib/coding/tauri';

vi.mock('../../src/lib/coding/tauri', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/lib/coding/tauri')>();
  return {
    ...actual,
    readWorkspaceFile: vi.fn(),
    writeWorkspaceFile: vi.fn(),
  };
});

const mockedReadWorkspaceFile = vi.mocked(readWorkspaceFile);
const mockedWriteWorkspaceFile = vi.mocked(writeWorkspaceFile);

const task: EvalTask = {
  id: 'change-transaction',
  name: 'ChangeTransaction rolls back on validation failure',
  description: 'A multi-file edit is staged and rolled back when validation fails.',
  prompt: 'Stage two file edits and apply with a failing validator; confirm no files are modified.',
  async run(ctx) {
    mockedReadWorkspaceFile.mockResolvedValue('original');
    mockedWriteWorkspaceFile.mockResolvedValue(undefined);

    const tx = new ChangeTransaction(ctx.workspaceRoot, [{ command: 'exit 1', label: 'fail' }]);
    await tx.addEdit('a.txt', 'new A');
    await tx.addEdit('b.txt', 'new B');
    const result = await tx.apply();
    ctx.recordToolCall('changeTransaction.apply', { paths: ['a.txt', 'b.txt'] }, result.committed ? 'committed' : 'rolled-back');
  },
  expectations: [
    { type: 'output_contains', text: 'rolled-back' },
    { type: 'tool_called', tool: 'changeTransaction.apply' },
  ],
};

describe('eval: change-transaction', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('rolls back a transaction when validation fails', async () => {
    const result = await runEvalTask(task);
    expect(result.passed).toBe(true);
  });
});
