import { describe, it, expect, vi, beforeEach } from 'vitest';
import { discoverPlugins } from './plugins';
import * as tauri from './tauri';

vi.mock('./tauri', () => ({
  readWorkspaceFile: vi.fn(),
  globSearch: vi.fn(),
}));

const readWorkspaceFile = vi.mocked(tauri.readWorkspaceFile);
const globSearch = vi.mocked(tauri.globSearch);

const manifest = (name: string, trust?: 'trusted' | 'untrusted') =>
  JSON.stringify({ name, version: '1.0.0', ...(trust ? { trust } : {}) });

beforeEach(() => {
  vi.resetAllMocks();
  readWorkspaceFile.mockImplementation(async (_p: string, ws: string) => {
    // loadPluginTrust reads <ws>/.openllm/plugin-trust.json
    if (/_p\.endsWith/.test('')) return '';
    return '';
  });
});

describe('plugin trust wiring', () => {
  it('project plugins are trusted only via explicit persisted trust (fail closed)', async () => {
    globSearch.mockResolvedValue(['/ws/.openllm/plugins/alpha/plugin.json']);
    readWorkspaceFile.mockImplementation(async (path: string) => {
      const p = String(path);
      if (p.endsWith('plugin.json')) return manifest('alpha', 'trusted'); // manifest self-claims
      if (p.includes('plugin-trust.json')) return JSON.stringify({ trustedPlugins: [] });
      return '';
    });
    const records = await discoverPlugins('/ws');
    expect(records[0]?.trusted).toBe(false);
  });

  it('project plugins trusted via trustPlugin activate', async () => {
    globSearch.mockResolvedValue(['/ws/.openllm/plugins/beta/plugin.json']);
    readWorkspaceFile.mockImplementation(async (path: string) => {
      const p = String(path);
      if (p.endsWith('plugin.json')) return manifest('beta'); // no manifest claim
      if (p.includes('plugin-trust.json')) return JSON.stringify({ trustedPlugins: ['beta'] });
      return '';
    });
    const records = await discoverPlugins('/ws');
    expect(records[0]?.trusted).toBe(true);
  });

  it('global plugins may trust via manifest alone, and persisted trust also applies', async () => {
    // Patch the global plugins dir lookup by stubbing node os module path.
    globSearch.mockImplementation(async (dir: string) =>
      String(dir).includes('.openllm/plugins')
        ? [`${dir}/gamma/plugin.json`, `${dir}/delta/plugin.json`]
        : [],
    );
    readWorkspaceFile.mockImplementation(async (path: string) => {
      const p = String(path);
      if (p.endsWith('gamma/plugin.json')) return manifest('gamma', 'trusted');
      if (p.endsWith('delta/plugin.json')) return manifest('delta');
      if (p.includes('plugin-trust.json')) return JSON.stringify({ trustedPlugins: ['delta'] });
      return '';
    });
    vi.doMock('node:os', () => ({ homedir: () => '/home/tester' }));
    const records = await discoverPlugins('/ws', []);
    const byName = Object.fromEntries(records.map((r) => [r.manifest.name, r.trusted]));
    expect(byName.gamma).toBe(true);
    expect(byName.delta).toBe(true);
  });
});
