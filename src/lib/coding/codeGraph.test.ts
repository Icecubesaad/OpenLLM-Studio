import { describe, it, expect, beforeEach } from 'vitest';
import { CodeGraph, type CodeGraphDeps } from './codeGraph';

function mockDeps(files: Record<string, string>): CodeGraphDeps {
  return {
    globSearch: async (_root, pattern) => {
      const matches = Object.keys(files)
        .filter((p) => {
          // Very naive glob matching for tests.
          const ext = pattern.replace('**/*', '');
          return p.endsWith(ext);
        })
        .map((p) => ({ path: p, is_dir: false }));
      return matches;
    },
    readWorkspaceFile: async (path) => files[path] || '',
  };
}

describe('CodeGraph', () => {
  const workspaceRoot = '/test';

  it('builds a symbol index from TypeScript files', async () => {
    const files = {
      'src/utils.ts': `
export function add(a: number, b: number) { return a + b; }
export const PI = 3.14;
`,
      'src/main.ts': `
import { add } from './utils';
export class Calculator {
  compute() { return add(1, 2); }
}
`,
    };
    const graph = new CodeGraph(workspaceRoot, mockDeps(files));
    const result = await graph.build();
    expect(result.symbols.length).toBeGreaterThanOrEqual(4);
    expect(result.symbols.map((s) => s.name)).toContain('add');
    expect(result.symbols.map((s) => s.name)).toContain('Calculator');
    expect(result.symbols.map((s) => s.name)).toContain('compute');
  });

  it('finds symbols by query', async () => {
    const files = {
      'src/utils.ts': `
export function add(a: number, b: number) { return a + b; }
export function subtract(a: number, b: number) { return a - b; }
`,
    };
    const graph = new CodeGraph(workspaceRoot, mockDeps(files));
    await graph.build();
    const found = graph.findSymbol('add', 5);
    expect(found.some((s) => s.name === 'add')).toBe(true);
  });

  it('returns callers of a symbol', async () => {
    const files = {
      'src/utils.ts': `
export function add(a: number, b: number) { return a + b; }
`,
      'src/main.ts': `
import { add } from './utils';
export class Calculator {
  compute() { return add(1, 2); }
}
`,
    };
    const graph = new CodeGraph(workspaceRoot, mockDeps(files));
    await graph.build();
    const add = graph.findSymbol('add', 1)[0];
    expect(add).toBeDefined();
    const callers = graph.getCallers(add.id);
    expect(callers.length).toBeGreaterThan(0);
  });

  it('computes blast radius around a symbol', async () => {
    const files = {
      'src/utils.ts': `
export function add(a: number, b: number) { return a + b; }
`,
      'src/main.ts': `
import { add } from './utils';
export class Calculator {
  compute() { return add(1, 2); }
}
`,
    };
    const graph = new CodeGraph(workspaceRoot, mockDeps(files));
    await graph.build();
    const add = graph.findSymbol('add', 1)[0];
    const radius = graph.blastRadius([add.id], 2);
    expect(radius.symbols.length).toBeGreaterThanOrEqual(2);
  });

  it('identifies class inheritance', async () => {
    const files = {
      'src/base.ts': `
export class Animal { move() {} }
`,
      'src/dog.ts': `
import { Animal } from './base';
export class Dog extends Animal { bark() {} }
`,
    };
    const graph = new CodeGraph(workspaceRoot, mockDeps(files));
    await graph.build();
    const animal = graph.findSymbol('Animal', 1)[0];
    const implementations = graph.getImplementations(animal.id);
    expect(implementations.length).toBeGreaterThan(0);
  });
});
