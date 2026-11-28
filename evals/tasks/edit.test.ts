import { describe, it, expect } from 'vitest';
import { readFile, writeFile } from 'fs/promises';
import path from 'path';
import { runEvalTask, writeFixture, type EvalTask } from '../harness';

const task: EvalTask = {
  id: 'edit',
  name: 'Edit a file',
  description: 'The agent edits an existing file using edit_file.',
  prompt: 'Replace "TODO" with "DONE" in status.txt.',
  setup: (workspaceRoot) => writeFixture(workspaceRoot, 'status.txt', 'Status: TODO'),
  async run(ctx) {
    const target = path.join(ctx.workspaceRoot, 'status.txt');
    const original = await readFile(target, 'utf-8');
    const updated = original.replace('TODO', 'DONE');
    await writeFile(target, updated, 'utf-8');
    ctx.recordToolCall('edit_file', { path: 'status.txt', search: 'TODO', replace: 'DONE' }, 'File edited.');
  },
  expectations: [
    { type: 'file_contains', path: 'status.txt', content: 'DONE' },
    { type: 'tool_called', tool: 'edit_file' },
  ],
};

describe('eval: edit', () => {
  it('edits an existing file end-to-end', async () => {
    const result = await runEvalTask(task);
    expect(result.passed).toBe(true);
  });
});
