import marketplaceData from '../../data/mcpMarketplace.json';

export type McpMarketplaceCategory =
  | 'developer-tools'
  | 'data'
  | 'productivity'
  | 'search'
  | 'browser'
  | 'ai'
  | 'other';

export interface McpMarketplaceEnvVar {
  key: string;
  label: string;
  required: boolean;
  secret: boolean;
  placeholder?: string;
  helpUrl?: string;
}

export interface McpMarketplaceEntry {
  id: string;
  name: string;
  description: string;
  longDescription?: string;
  category: McpMarketplaceCategory;
  tags: string[];
  transport: 'stdio' | 'sse';
  command?: string;
  args?: string[];
  pathArgs?: string[];
  url?: string;
  envSchema?: McpMarketplaceEnvVar[];
  homepage?: string;
  official: boolean;
  popularity?: number;
  source?: 'static' | 'smithery';
}

export interface McpMarketplaceCategoryInfo {
  id: McpMarketplaceCategory | 'all';
  label: string;
}

export const MCP_MARKETPLACE_CATEGORIES: McpMarketplaceCategoryInfo[] = [
  { id: 'all', label: 'All' },
  { id: 'developer-tools', label: 'Developer' },
  { id: 'data', label: 'Data' },
  { id: 'productivity', label: 'Productivity' },
  { id: 'search', label: 'Search' },
  { id: 'browser', label: 'Browser' },
  { id: 'ai', label: 'AI' },
  { id: 'other', label: 'Other' },
];

import { fetchAllSmitheryServers } from './smithery';

let cached: McpMarketplaceEntry[] | null = null;
let smitheryLoaded = false;
type MarketplaceListener = (entries: McpMarketplaceEntry[]) => void;
const listeners: Set<MarketplaceListener> = new Set();

export function loadMarketplace(): McpMarketplaceEntry[] {
  if (cached) return cached;
  const data = marketplaceData as McpMarketplaceEntry[];
  // Tag static entries with their source
  for (const e of data) {
    e.source = 'static';
  }
  cached = data;
  return cached;
}

export function loadStaticMarketplace(): McpMarketplaceEntry[] {
  return loadMarketplace();
}

export function subscribeMarketplace(listener: MarketplaceListener): () => void {
  listeners.add(listener);
  // If Smithery already loaded, call immediately with merged data
  if (smitheryLoaded && cached) {
    listener(cached);
  }
  return () => listeners.delete(listener);
}

export async function refreshMarketplace(): Promise<McpMarketplaceEntry[]> {
  if (smitheryLoaded) return cached || loadMarketplace();

  const base = loadMarketplace();
  const staticIds = new Set(base.map((e) => e.id));

  try {
    const smitheryEntries = await fetchAllSmitheryServers();
    const merged = [...base];
    for (const entry of smitheryEntries) {
      if (!staticIds.has(entry.id)) {
        merged.push(entry);
      }
    }
    cached = merged;
    smitheryLoaded = true;
    for (const l of listeners) l(merged);
    return merged;
  } catch {
    // Smithery failed — just return static entries
    for (const l of listeners) l(base);
    return base;
  }
}

export function findMarketplaceEntry(id: string): McpMarketplaceEntry | undefined {
  return loadMarketplace().find((e) => e.id === id);
}

export function filterMarketplace(
  entries: McpMarketplaceEntry[],
  query: string,
  category: McpMarketplaceCategory | 'all',
): McpMarketplaceEntry[] {
  const q = query.trim().toLowerCase();
  return entries
    .filter((e) => (category === 'all' ? true : e.category === category))
    .filter((e) => {
      if (!q) return true;
      if (e.name.toLowerCase().includes(q)) return true;
      if (e.description.toLowerCase().includes(q)) return true;
      if (e.tags.some((t) => t.toLowerCase().includes(q))) return true;
      return false;
    })
    .sort((a, b) => {
      const pa = a.popularity ?? 0;
      const pb = b.popularity ?? 0;
      if (pa !== pb) return pb - pa;
      if (a.official !== b.official) return a.official ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
}
