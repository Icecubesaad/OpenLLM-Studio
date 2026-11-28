import type { McpMarketplaceEntry, McpMarketplaceCategory } from './mcpMarketplace';

const SMITHERY_BASE = 'https://registry.smithery.ai';
const CACHE_TTL_MS = 60 * 60 * 1000; // 1 hour

interface SmitheryRawServer {
  id: string;
  name: string;
  displayName?: string;
  description: string;
  longDescription?: string;
  category?: string;
  tags?: string[];
  transport?: string;
  command?: string;
  args?: string[];
  url?: string;
  envSchema?: SmitheryRawEnvVar[];
  homepage?: string;
  githubUrl?: string;
  icon?: string;
  official?: boolean;
  verified?: boolean;
  installCount?: number;
}

interface SmitheryRawEnvVar {
  key: string;
  label: string;
  required: boolean;
  secret: boolean;
  placeholder?: string;
  helpUrl?: string;
}

interface CacheEntry {
  data: McpMarketplaceEntry[];
  timestamp: number;
}

let serversCache: CacheEntry | null = null;
let fetchPromise: Promise<McpMarketplaceEntry[]> | null = null;

function normalizeCategory(cat: string | undefined): McpMarketplaceCategory {
  switch (cat?.toLowerCase()) {
    case 'developer-tools':
    case 'developer':
    case 'devtools':
      return 'developer-tools';
    case 'data':
    case 'database':
    case 'databases':
      return 'data';
    case 'productivity':
    case 'communication':
      return 'productivity';
    case 'search':
      return 'search';
    case 'browser':
    case 'automation':
      return 'browser';
    case 'ai':
    case 'machine-learning':
    case 'llm':
      return 'ai';
    default:
      return 'other';
  }
}

function normalizeTransport(transport: string | undefined): 'stdio' | 'sse' {
  if (transport === 'streamable-http' || transport === 'sse' || transport === 'streamable') {
    return 'sse';
  }
  return 'stdio';
}

function normalizeEntry(raw: SmitheryRawServer): McpMarketplaceEntry {
  return {
    id: raw.id,
    name: raw.displayName || raw.name,
    description: raw.description || '',
    longDescription: raw.longDescription,
    category: normalizeCategory(raw.category),
    tags: raw.tags || [],
    transport: normalizeTransport(raw.transport),
    command: raw.command || '',
    args: raw.args || [],
    pathArgs: [],
    url: raw.url || '',
    envSchema: (raw.envSchema || []).map((v) => ({
      key: v.key,
      label: v.label,
      required: v.required || false,
      secret: v.secret || false,
      placeholder: v.placeholder,
      helpUrl: v.helpUrl,
    })),
    homepage: raw.homepage || raw.githubUrl,
    official: raw.official || raw.verified || false,
    popularity: raw.installCount
      ? Math.min(100, raw.installCount / 10)
      : undefined,
    source: 'smithery',
  };
}

export async function fetchSmitheryServers(
  offset = 0,
  limit = 50,
): Promise<McpMarketplaceEntry[]> {
  const url = `${SMITHERY_BASE}/api/servers?offset=${offset}&limit=${limit}`;
  const response = await fetch(url, {
    headers: { Accept: 'application/json' },
  });
  if (!response.ok) {
    throw new Error(`Smithery API returned ${response.status}: ${response.statusText}`);
  }
  const data = await response.json();
  const servers: SmitheryRawServer[] = data.servers || data || [];
  return servers.map(normalizeEntry);
}

export async function fetchSmitheryServer(id: string): Promise<McpMarketplaceEntry | null> {
  try {
    const url = `${SMITHERY_BASE}/api/servers/${encodeURIComponent(id)}`;
    const response = await fetch(url, {
      headers: { Accept: 'application/json' },
    });
    if (!response.ok) return null;
    const raw: SmitheryRawServer = await response.json();
    return normalizeEntry(raw);
  } catch {
    return null;
  }
}

export async function searchSmithery(query: string): Promise<McpMarketplaceEntry[]> {
  try {
    const url = `${SMITHERY_BASE}/api/search?q=${encodeURIComponent(query)}`;
    const response = await fetch(url, {
      headers: { Accept: 'application/json' },
    });
    if (!response.ok) return [];
    const data = await response.json();
    const servers: SmitheryRawServer[] = data.servers || data || [];
    return servers.map(normalizeEntry);
  } catch {
    return [];
  }
}

export async function fetchAllSmitheryServers(): Promise<McpMarketplaceEntry[]> {
  // Check cache
  if (serversCache && Date.now() - serversCache.timestamp < CACHE_TTL_MS) {
    return serversCache.data;
  }

  // Deduplicate concurrent fetches
  if (fetchPromise) return fetchPromise;

  fetchPromise = (async () => {
    try {
      const all: McpMarketplaceEntry[] = [];
      let offset = 0;
      const limit = 50;
      let batch = await fetchSmitheryServers(offset, limit);
      while (batch.length > 0) {
        all.push(...batch);
        offset += limit;
        if (batch.length < limit) break;
        batch = await fetchSmitheryServers(offset, limit);
      }
      serversCache = { data: all, timestamp: Date.now() };
      return all;
    } catch {
      return [];
    } finally {
      fetchPromise = null;
    }
  })();

  return fetchPromise;
}

export function clearSmitheryCache(): void {
  serversCache = null;
  fetchPromise = null;
}
