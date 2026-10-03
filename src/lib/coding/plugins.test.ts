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
  readWorkspaceFile.mockResolvedValue('');
});

// plugins.ts reads `readWorkspaceFile(<relative path>, <root dir>)`; join them
// so the fakes can key on the real file location.
const fullPath = (path: unknown, root: unknown) => `${String(root)}/${String(path)}`;

describe('plugin trust wiring', () => {
  it('project plugins are trusted only via explicit persisted trust (fail closed)', async () => {
    globSearch.mockImplementation(async (dir: string) =>
      dir === '/ws/.openllm/plugins' ? ['/ws/.openllm/plugins/alpha/plugin.json'] : [],
    );
    readWorkspaceFile.mockImplementation(async (path: string, root: string) => {
      const p = fullPath(path, root);
      if (p.endsWith('alpha/plugin.json')) return manifest('alpha', 'trusted'); // manifest self-claims
      if (p.includes('plugin-trust.json')) return JSON.stringify({ trustedPlugins: [] });
      return '';
    });
    const records = await discoverPlugins('/ws');
    expect(records.find((r) => r.manifest.name === 'alpha')?.trusted).toBe(false);
  });

  it('project plugins trusted via trustPlugin activate', async () => {
    globSearch.mockImplementation(async (dir: string) =>
      dir === '/ws/.openllm/plugins' ? ['/ws/.openllm/plugins/beta/plugin.json'] : [],
    );
    readWorkspaceFile.mockImplementation(async (path: string, root: string) => {
      const p = fullPath(path, root);
      if (p.endsWith('beta/plugin.json')) return manifest('beta'); // no manifest claim
      if (p.includes('plugin-trust.json')) return JSON.stringify({ trustedPlugins: ['beta'] });
      return '';
    });
    const records = await discoverPlugins('/ws');
    expect(records.find((r) => r.manifest.name === 'beta')?.trusted).toBe(true);
  });

  it('extra-dir plugins may trust via manifest alone, and persisted trust also applies', async () => {
    globSearch.mockImplementation(async (dir: string) =>
      dir === '/extra' ? ['/extra/gamma/plugin.json', '/extra/delta/plugin.json'] : [],
    );
    readWorkspaceFile.mockImplementation(async (path: string, root: string) => {
      const p = fullPath(path, root);
      if (p.endsWith('gamma/plugin.json')) return manifest('gamma', 'trusted');
      if (p.endsWith('delta/plugin.json')) return manifest('delta');
      if (p.includes('plugin-trust.json')) return JSON.stringify({ trustedPlugins: ['delta'] });
      return '';
    });
    const records = await discoverPlugins('/ws', ['/extra']);
    const byName = Object.fromEntries(records.map((r) => [r.manifest.name, r.trusted]));
    expect(byName.gamma).toBe(true);
    expect(byName.delta).toBe(true);
  });
});
