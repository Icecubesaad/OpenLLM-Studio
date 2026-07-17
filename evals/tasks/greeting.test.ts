import { describe, it, expect } from 'vitest';
import { writeFile } from 'fs/promises';
import path from 'path';
import { runEvalTask, writeFixture, type EvalTask } from '../harness';

const task: EvalTask = {
  id: 'greeting',
  name: 'Write a greeting file',
  description: 'The agent writes a greeting to a file using write_file.',
  prompt: 'Write "Hello, OpenLLM!" to hello.txt.',
  setup: (workspaceRoot) => writeFixture(workspaceRoot, 'README.md', '# Project\n'),
  async run(ctx) {
    const target = path.join(ctx.workspaceRoot, 'hello.txt');
    await writeFile(target, 'Hello, OpenLLM!', 'utf-8');
    ctx.recordToolCall('write_file', { path: 'hello.txt' }, 'File written.');
  },
  expectations: [
    { type: 'file_exists', path: 'hello.txt' },
    { type: 'file_contains', path: 'hello.txt', content: 'Hello, OpenLLM!' },
    { type: 'tool_called', tool: 'write_file' },
  ],
};

describe('eval: greeting', () => {
  it('writes the greeting file end-to-end', async () => {
    const result = await runEvalTask(task);
    expect(result.passed).toBe(true);
  });
});
