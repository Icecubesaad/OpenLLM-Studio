import { describe, expect, it } from 'vitest';
import { parseToolCallsFromResponse } from './toolCallParser';

describe('tool-call recovery provenance', () => {
  it('marks generic code-block writes as recovered', () => {
    const [call] = parseToolCallsFromResponse('```ts src/example.ts\nexport const value = 1;\n```');

    expect(call).toMatchObject({
      tool: 'write_file',
      recovered: true,
      args: { path: 'src/example.ts', content: 'export const value = 1;' },
    });
  });

  it('marks truncated write calls as recovered', () => {
    const [call] = parseToolCallsFromResponse(
      '```json\n{"name":"write_file","arguments":{"path":"src/example.ts","content":"export const value = 1;',
    );

    expect(call).toMatchObject({
      tool: 'write_file',
      recovered: true,
      args: { path: 'src/example.ts', content: 'export const value = 1;' },
    });
  });

  it('does not mark complete structured calls as recovered', () => {
    const [call] = parseToolCallsFromResponse(
      '{"name":"write_file","arguments":{"path":"src/example.ts","content":"export const value = 1;"}}',
    );

    expect(call).toMatchObject({
      tool: 'write_file',
      args: { path: 'src/example.ts', content: 'export const value = 1;' },
    });
    expect(call.recovered).toBeUndefined();
  });
});
