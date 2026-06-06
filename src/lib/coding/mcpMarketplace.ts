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

let cached: McpMarketplaceEntry[] | null = null;

export function loadMarketplace(): McpMarketplaceEntry[] {
  if (cached) return cached;
  const data = marketplaceData as McpMarketplaceEntry[];
  cached = data;
  return cached;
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
