import { describe, expect, it, vi, beforeEach } from 'vitest';
import {
  CodebaseGraphIndex,
  detectLanguage,
  extractSymbolsWithTreeSitter,
  spawnIndexManager,
  type GraphLocation,
} from './codebaseGraph';

const readWorkspaceFile = vi.hoisted(() => vi.fn(async () => ''));
const globSearch = vi.hoisted(() => vi.fn(async () => []));
vi.mock('./tauri', () => ({ readWorkspaceFile, globSearch }));

const TS_SOURCE = `
import { helper } from './util';
export interface User { id: string }
export function getUser(id: string): User {
  return { id };
}
export class UserService {
  async fetch(id: string): Promise<User> { return getUser(id); }
}
export const DEFAULT_LIMIT = 10;
`;

const GO_SOURCE = `
package main
type Server struct { Port int }
func (s *Server) Start() error { return nil }
func main() { _ = &Server{} }
`;

describe('detectLanguage', () => {
  it('maps extensions to languages and rejects unknown files', () => {
    expect(detectLanguage('a.ts')).toBe('typescript');
    expect(detectLanguage('a.tsx')).toBe('typescript');
    expect(detectLanguage('b.py')).toBe('python');
    expect(detectLanguage('c.rs')).toBe('rust');
    expect(detectLanguage('d.go')).toBe('go');
    expect(detectLanguage('README.md')).toBeNull();
    expect(detectLanguage('noextension')).toBeNull();
  });
});

describe('CodebaseGraphIndex', () => {
  beforeEach(() => {
    vi.mocked(readWorkspaceFile).mockReset();
    vi.mocked(globSearch).mockReset();
    vi.mocked(readWorkspaceFile).mockImplementation(async (path: string) =>
      path.endsWith('.go') ? GO_SOURCE : TS_SOURCE,
    );
  });

  it('builds an index from glob matches', async () => {
    vi.mocked(globSearch).mockResolvedValue([
      { path: '/ws/src/user.ts', line: 0 },
      { path: '/ws/src/server.go', line: 0 },
    ] as never);
    const index = spawnIndexManager({ repoPath: '/ws' });
    const stats = await index.build();
    expect(stats.files).toBe(2);
    expect(stats.symbols).toBeGreaterThan(0);
    // TS source: User (interface), getUser (function), UserService (class), DEFAULT_LIMIT (const)
    expect(index.hasDefinition('getUser')).toBe(true);
    expect(index.hasDefinition('UserService')).toBe(true);
    // Go source: Server (struct), Start (function)
    expect(index.hasDefinition('Server')).toBe(true);
  });

  it('excludes node_modules-style paths', async () => {
    vi.mocked(globSearch).mockResolvedValue([
      { path: '/ws/src/app.ts', line: 0 },
      { path: '/ws/node_modules/pkg/index.ts', line: 0 },
    ] as never);
    const index = spawnIndexManager({ repoPath: '/ws' });
    await index.build();
    expect(index.getFileCount()).toBe(1);
  });

  it('answers goto-definition and symbol-kind queries', async () => {
    vi.mocked(globSearch).mockResolvedValue([{ path: '/ws/src/user.ts', line: 0 }] as never);
    const index = spawnIndexManager({ repoPath: '/ws' });
    await index.build();

    const defs: GraphLocation[] = index.gotoDefinition('getUser').locations;
    expect(defs.length).toBeGreaterThan(0);
    expect(defs[0].path).toBe('/ws/src/user.ts');
    expect(defs[0].line).toBeGreaterThan(0);

    const interfaces = index.getSymbolsByKind('interface');
    expect(interfaces.some((s) => s.name === 'User')).toBe(true);
  });

  it('gotoDefinitionAt finds the nearest symbol on a line', async () => {
    vi.mocked(globSearch).mockResolvedValue([{ path: '/ws/src/user.ts', line: 0 }] as never);
    const index = spawnIndexManager({ repoPath: '/ws' });
    await index.build();
    const result = index.gotoDefinitionAt('/ws/src/user.ts', 4);
    expect(result.symbol).toBe('getUser');
  });

  it('supports serialize/deserialize round trips', async () => {
    vi.mocked(globSearch).mockResolvedValue([{ path: '/ws/src/user.ts', line: 0 }] as never);
    const index = spawnIndexManager({ repoPath: '/ws' });
    await index.build();
    const serialized = index.serialize();

    const restored = new CodebaseGraphIndex({ repoPath: '/ws' });
    restored.deserialize(serialized);
    expect(restored.hasDefinition('getUser')).toBe(true);
    expect(restored.getSymbolCount()).toBe(index.getSymbolCount());
    expect(restored.getFileCount()).toBe(index.getFileCount());
  });

  it('processes incremental events (modify + delete)', async () => {
    vi.mocked(globSearch).mockResolvedValue([{ path: '/ws/src/user.ts', line: 0 }] as never);
    const index = spawnIndexManager({ repoPath: '/ws' });
    await index.build();
    expect(index.hasDefinition('getUser')).toBe(true);

    // Modify: new symbol appears
    vi.mocked(readWorkspaceFile).mockImplementation(async () => `${TS_SOURCE}\nexport function brandNew() {}\n`);
    index.sendEvent({ path: '/ws/src/user.ts', type: 'modified' });
    await index.processEvents();
    expect(index.hasDefinition('brandNew')).toBe(true);

    // Delete: symbols disappear
    vi.mocked(readWorkspaceFile).mockImplementation(async () => '');
    index.sendEvent({ path: '/ws/src/user.ts', type: 'deleted' });
    await index.processEvents();
    expect(index.hasDefinition('getUser')).toBe(false);
    expect(index.getFileCount()).toBe(0);
  });

  it('falls back to regex extraction when tree-sitter is unavailable', async () => {
    const symbols = await extractSymbolsWithTreeSitter('/ws/src/user.ts', TS_SOURCE, 'typescript');
    expect(symbols.length).toBeGreaterThan(0);
    expect(symbols.some((s) => s.name === 'getUser')).toBe(true);
  });
});
