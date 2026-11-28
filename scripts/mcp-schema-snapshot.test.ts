/**
 * @vitest-environment node
 */

import { describe, it, expect } from 'vitest';
import { canonicalJson, hasMissingEnv, isStdioEntry, main } from './mcp-schema-snapshot';

describe('isStdioEntry', () => {
  it('accepts a stdio marketplace entry', () => {
    expect(
      isStdioEntry({
        id: 'test',
        name: 'Test',
        transport: 'stdio',
        command: 'npx',
        args: ['-y', 'pkg'],
        envSchema: [],
      }),
    ).toBe(true);
  });

  it('rejects non-stdio transports', () => {
    expect(
      isStdioEntry({
        id: 'test',
        transport: 'sse',
        command: 'npx',
        args: ['-y', 'pkg'],
        envSchema: [],
      }),
    ).toBe(false);
  });

  it('rejects entries without command or args', () => {
    expect(isStdioEntry({ id: 'test', transport: 'stdio', envSchema: [] })).toBe(false);
    expect(
      isStdioEntry({ id: 'test', transport: 'stdio', command: 'npx', envSchema: [] }),
    ).toBe(false);
  });
});

describe('canonicalJson', () => {
  it('sorts object keys deterministically', () => {
    const a = canonicalJson({ b: 1, a: 2 });
    const b = canonicalJson({ a: 2, b: 1 });
    expect(a).toBe(b);
    expect(a).toBe('{\n  "a": 2,\n  "b": 1\n}\n');
  });

  it('preserves array order', () => {
    expect(canonicalJson([3, 1, 2])).toBe('[\n  3,\n  1,\n  2\n]\n');
  });
});

describe('hasMissingEnv', () => {
  it('returns undefined when no required env is missing', () => {
    process.env.TEST_MCP_TOKEN = 'set';
    const result = hasMissingEnv({
      id: 'test',
      name: 'Test',
      transport: 'stdio',
      command: 'npx',
      args: ['-y', 'pkg'],
      envSchema: [{ key: 'TEST_MCP_TOKEN', required: true }],
    });
    delete process.env.TEST_MCP_TOKEN;
    expect(result).toBeUndefined();
  });

  it('lists missing required env vars', () => {
    const result = hasMissingEnv({
      id: 'test',
      name: 'Test',
      transport: 'stdio',
      command: 'npx',
      args: ['-y', 'pkg'],
      envSchema: [
        { key: 'MISSING_A', required: true },
        { key: 'MISSING_B', required: true },
      ],
    });
    expect(result).toContain('MISSING_A');
    expect(result).toContain('MISSING_B');
  });

  it('ignores optional env vars', () => {
    expect(
      hasMissingEnv({
        id: 'test',
        name: 'Test',
        transport: 'stdio',
        command: 'npx',
        args: ['-y', 'pkg'],
        envSchema: [{ key: 'OPTIONAL_X', required: false }],
      }),
    ).toBeUndefined();
  });
});

describe('main', () => {
  it('returns 0 for --help without spawning servers', async () => {
    const originalArgv = process.argv;
    process.argv = ['node', 'scripts/mcp-schema-snapshot.ts', '--help'];
    const code = await main();
    process.argv = originalArgv;
    expect(code).toBe(0);
  });
});
