import { describe, it, expect } from 'vitest';
import { runEvalTask, type EvalTask } from '../harness';
import { redactSecrets, parseAgentsMd, checkTrustBoundary } from '../../src/lib/coding/safety';

const task: EvalTask = {
  id: 'safety-redaction',
  name: 'Safety redacts secrets and enforces trust boundaries',
  description: 'Secrets are redacted before reaching context, and default trust boundaries block writes to .env.',
  prompt: 'Redact a fake API key and verify a .env write is blocked.',
  async run(ctx) {
    const redacted = redactSecrets('token sk-abc123def456ghi789jkl012mno345pqr678stu');
    ctx.recordToolCall('redactSecrets', { text: 'sk-...' }, redacted);

    const policy = parseAgentsMd('# Trust boundaries\n- block writes to `.env` files');
    const boundary = checkTrustBoundary(policy, 'write_workspace_file', '.env.local');
    ctx.recordToolCall('checkTrustBoundary', { tool: 'write_workspace_file', path: '.env.local' }, boundary?.block ? 'blocked' : 'allowed');
  },
  expectations: [
    { type: 'output_contains', text: 'REDACTED_OPENAI_KEY' },
    { type: 'output_contains', text: 'blocked' },
  ],
};

describe('eval: safety-redaction', () => {
  it('redacts secrets and blocks .env writes end-to-end', async () => {
    const result = await runEvalTask(task);
    expect(result.passed).toBe(true);
  });
});
