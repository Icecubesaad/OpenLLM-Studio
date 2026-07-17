import { describe, it, expect } from 'vitest';
import {
  loadMarketplace,
  filterMarketplace,
  MCP_MARKETPLACE_CATEGORIES,
  type McpMarketplaceEntry,
} from '../../lib/coding/mcpMarketplace';
import { buildPrefillFromEntry } from '../../components/CodingWindow/McpMarketplaceTab';
import { buildMcpConfigEntry, configEntryToFormValues, tokenizeShell } from '../../components/CodingWindow/McpServerForm';

describe('mcpMarketplace', () => {
  it('loadMarketplace returns the expected number of entries', () => {
    const all = loadMarketplace();
    expect(all.length).toBeGreaterThanOrEqual(20);
  });

  it('every entry has a unique id', () => {
    const all = loadMarketplace();
    const ids = all.map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('every entry has a known category', () => {
    const all = loadMarketplace();
    const known = new Set(MCP_MARKETPLACE_CATEGORIES.map((c) => c.id).filter((c) => c !== 'all' && c !== 'other'));
    for (const e of all) {
      expect(known.has(e.category)).toBe(true);
    }
  });

  it('every entry uses a valid transport', () => {
    const all = loadMarketplace();
    for (const e of all) {
      expect(['stdio', 'sse']).toContain(e.transport);
    }
  });

  it('stdio entries have a command', () => {
    const all = loadMarketplace();
    for (const e of all) {
      if (e.transport === 'stdio') {
        expect(e.command).toBeTruthy();
      }
    }
  });

  it('popularity is a non-negative number when present', () => {
    const all = loadMarketplace();
    for (const e of all) {
      if (e.popularity !== undefined) {
        expect(e.popularity).toBeGreaterThanOrEqual(0);
      }
    }
  });

  it('filesystem has pathArgs to prompt for a directory', () => {
    const fs = loadMarketplace().find((e) => e.id === 'filesystem');
    expect(fs).toBeDefined();
    expect(fs!.pathArgs).toBeDefined();
    expect(fs!.pathArgs!.length).toBeGreaterThan(0);
  });

  it('sqlite has pathArgs to prompt for a database path', () => {
    const sqlite = loadMarketplace().find((e) => e.id === 'sqlite');
    expect(sqlite).toBeDefined();
    expect(sqlite!.pathArgs).toBeDefined();
    expect(sqlite!.pathArgs!.length).toBeGreaterThan(0);
  });
});

describe('filterMarketplace', () => {
  const sample: McpMarketplaceEntry[] = [
    {
      id: 'a', name: 'Alpha', description: 'first tool', category: 'developer-tools', tags: ['git'],
      transport: 'stdio', command: 'x', args: [], official: true, popularity: 50,
    },
    {
      id: 'b', name: 'Beta', description: 'second tool', category: 'data', tags: ['sql'],
      transport: 'stdio', command: 'y', args: [], official: false, popularity: 80,
    },
    {
      id: 'c', name: 'Gamma', description: 'third tool', category: 'browser', tags: ['browser', 'git'],
      transport: 'stdio', command: 'z', args: [], official: true, popularity: 30,
    },
  ];

  it('returns all entries when query is empty and category is all', () => {
    const r = filterMarketplace(sample, '', 'all');
    expect(r.map((e) => e.id)).toEqual(['b', 'a', 'c']); // sorted by popularity desc, then official, then name
  });

  it('filters by name (case insensitive)', () => {
    const r = filterMarketplace(sample, 'BETA', 'all');
    expect(r).toHaveLength(1);
    expect(r[0].id).toBe('b');
  });

  it('filters by description', () => {
    const r = filterMarketplace(sample, 'first', 'all');
    expect(r).toHaveLength(1);
    expect(r[0].id).toBe('a');
  });

  it('filters by tag', () => {
    const r = filterMarketplace(sample, 'git', 'all');
    expect(r.map((e) => e.id).sort()).toEqual(['a', 'c']);
  });

  it('filters by category', () => {
    const r = filterMarketplace(sample, '', 'data');
    expect(r).toHaveLength(1);
    expect(r[0].id).toBe('b');
  });

  it('combines query and category', () => {
    const r = filterMarketplace(sample, 'git', 'browser');
    expect(r).toHaveLength(1);
    expect(r[0].id).toBe('c');
  });

  it('official entries come before community when popularity ties', () => {
    const r = filterMarketplace(sample, '', 'all');
    // b (pop 80), a (pop 50, official), c (pop 30, official)
    expect(r[0].id).toBe('b');
    expect(r[1].id).toBe('a');
    expect(r[2].id).toBe('c');
  });
});

describe('buildPrefillFromEntry', () => {
  it('prefills args and pathArgs separately', () => {
    const entry: McpMarketplaceEntry = {
      id: 'filesystem',
      name: 'Filesystem',
      description: 'test',
      category: 'developer-tools',
      tags: [],
      transport: 'stdio',
      command: 'npx',
      args: ['-y', '@modelcontextprotocol/server-filesystem'],
      pathArgs: ['/path/to/dir'],
      official: true,
    };
    const prefill = buildPrefillFromEntry(entry);
    expect(prefill.values.name).toBe('filesystem');
    expect(prefill.values.command).toBe('npx');
    expect(prefill.values.args).toBe('-y @modelcontextprotocol/server-filesystem');
    expect(prefill.values.pathArgs).toBe('/path/to/dir');
  });

  it('emits envSchema for required env vars', () => {
    const entry: McpMarketplaceEntry = {
      id: 'github',
      name: 'GitHub',
      description: 'test',
      category: 'developer-tools',
      tags: [],
      transport: 'stdio',
      command: 'npx',
      args: [],
      envSchema: [
        { key: 'GITHUB_TOKEN', label: 'Token', required: true, secret: true },
        { key: 'OPTIONAL', label: 'Opt', required: false, secret: false },
      ],
      official: true,
    };
    const prefill = buildPrefillFromEntry(entry);
    expect(prefill.envSchema).toEqual(entry.envSchema);
    expect(prefill.values.env).toEqual({ GITHUB_TOKEN: '', OPTIONAL: '' });
  });

  it('handles missing pathArgs', () => {
    const entry: McpMarketplaceEntry = {
      id: 'github',
      name: 'GitHub',
      description: 'test',
      category: 'developer-tools',
      tags: [],
      transport: 'stdio',
      command: 'npx',
      args: ['-y', 'pkg'],
      official: true,
    };
    const prefill = buildPrefillFromEntry(entry);
    expect(prefill.values.pathArgs).toBe('');
  });
});

describe('buildMcpConfigEntry', () => {
  it('merges args and pathArgs into a single args array', () => {
    const entry = buildMcpConfigEntry({
      name: 'filesystem',
      transport: 'stdio',
      command: 'npx',
      args: '-y @modelcontextprotocol/server-filesystem',
      pathArgs: '/Users/me/Documents',
      url: '',
      env: {},
    });
    expect(entry.args).toEqual([
      '-y',
      '@modelcontextprotocol/server-filesystem',
      '/Users/me/Documents',
    ]);
  });

  it('handles multiple path args (one per line)', () => {
    const entry = buildMcpConfigEntry({
      name: 'filesystem',
      transport: 'stdio',
      command: 'npx',
      args: '-y @modelcontextprotocol/server-filesystem',
      pathArgs: '/Users/me/Documents\n/Users/me/Code',
      url: '',
      env: {},
    });
    expect(entry.args).toEqual([
      '-y',
      '@modelcontextprotocol/server-filesystem',
      '/Users/me/Documents',
      '/Users/me/Code',
    ]);
  });

  it('returns empty args if both are empty', () => {
    const entry = buildMcpConfigEntry({
      name: 'x',
      transport: 'stdio',
      command: 'npx',
      args: '',
      url: '',
      env: {},
    });
    expect(entry.args).toEqual([]);
  });

  it('handles shell-quoted args', () => {
    const entry = buildMcpConfigEntry({
      name: 'x',
      transport: 'stdio',
      command: 'npx',
      args: '--header "Authorization: Bearer xyz"',
      url: '',
      env: {},
    });
    expect(entry.args).toEqual(['--header', 'Authorization: Bearer xyz']);
  });
});

describe('configEntryToFormValues', () => {
  it('joins args as space-separated for the form', () => {
    const form = configEntryToFormValues({
      name: 'github',
      transport: 'stdio',
      command: 'npx',
      args: ['-y', '@modelcontextprotocol/server-github'],
      url: '',
      env: {},
    });
    expect(form.args).toBe('-y @modelcontextprotocol/server-github');
    expect(form.command).toBe('npx');
  });
});

describe('tokenizeShell', () => {
  it('splits on whitespace', () => {
    expect(tokenizeShell('a b c')).toEqual(['a', 'b', 'c']);
  });
  it('respects double quotes', () => {
    expect(tokenizeShell('--key "value with spaces"')).toEqual(['--key', 'value with spaces']);
  });
  it('respects single quotes', () => {
    expect(tokenizeShell("--path '/tmp/with spaces/dir'")).toEqual(['--path', '/tmp/with spaces/dir']);
  });
  it('respects backslash escapes', () => {
    expect(tokenizeShell('--key=val\\ with\\ space')).toEqual(['--key=val with space']);
  });
  it('handles mixed quotes', () => {
    expect(tokenizeShell(`a "b c" 'd e' f`)).toEqual(['a', 'b c', 'd e', 'f']);
  });
  it('handles empty string', () => {
    expect(tokenizeShell('')).toEqual([]);
  });
  it('handles multiple spaces', () => {
    expect(tokenizeShell('a    b\tc')).toEqual(['a', 'b', 'c']);
  });
  it('preserves backslash escapes inside double quotes', () => {
    expect(tokenizeShell('--key "val\\"ue"')).toEqual(['--key', 'val"ue']);
  });
});
