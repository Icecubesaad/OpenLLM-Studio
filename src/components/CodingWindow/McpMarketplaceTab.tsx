import { useState, useMemo } from 'react';
import {
  loadMarketplace,
  filterMarketplace,
  MCP_MARKETPLACE_CATEGORIES,
  type McpMarketplaceEntry,
  type McpMarketplaceCategory,
} from '../../lib/coding/mcpMarketplace';
import { McpServerCard } from './McpServerCard';
import type { McpServerFormValues } from './McpServerForm';

export interface McpMarketplaceTabProps {
  installedNames: Set<string>;
  onInstall: (entry: McpMarketplaceEntry) => void;
}

export function McpMarketplaceTab({ installedNames, onInstall }: McpMarketplaceTabProps) {
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<McpMarketplaceCategory | 'all'>('all');
  const all = useMemo(() => loadMarketplace(), []);
  const filtered = useMemo(
    () => filterMarketplace(all, query, category),
    [all, query, category],
  );

  return (
    <div className="flex flex-col h-full bg-transparent overflow-hidden">
      {/* Header */}
      <div className="px-4 py-3 flex items-center justify-between flex-shrink-0">
        <h2 className="text-[13px] font-semibold text-ink-soft tracking-wide">
          Discover MCP servers
        </h2>
        <div className="text-[10px] text-ink-muted font-mono">
          {filtered.length} of {all.length}
        </div>
      </div>

      {/* Search */}
      <div className="px-4 pb-2">
        <label htmlFor="mcp-marketplace-search" className="sr-only">Search marketplace</label>
        <div className="relative">
          <svg
            className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-ink-muted pointer-events-none"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <circle cx="11" cy="11" r="8" />
            <path d="m21 21-4.35-4.35" />
          </svg>
          <input
            id="mcp-marketplace-search"
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search marketplace..."
            spellCheck={false}
            className="w-full bg-canvas-hairline border border-canvas-hairline focus:border-coral text-[12px] text-ink rounded-lg pl-8 pr-3 py-1.5 focus:outline-none placeholder-ink-muted font-mono transition-colors"
          />
        </div>
      </div>

      {/* Category chips */}
      <div className="px-4 pb-3 flex items-center gap-1.5 overflow-x-auto" role="group" aria-label="Filter by category">
        {MCP_MARKETPLACE_CATEGORIES.map((c) => (
          <button
            key={c.id}
            type="button"
            onClick={() => setCategory(c.id)}
            aria-pressed={category === c.id}
            className={`click-scale flex-shrink-0 px-2.5 py-1 rounded-md text-[11px] transition-colors motion-reduce:transition-none ${
              category === c.id
                ? 'bg-coral text-ink'
                : 'bg-canvas-surface text-ink-muted hover:text-white hover:bg-canvas-elevated border border-canvas-hairline'
            }`}
          >
            {c.label}
          </button>
        ))}
      </div>

      {/* Card grid */}
      <div className="flex-1 overflow-y-auto px-4 pb-4">
        {filtered.length === 0 ? (
          <div className="px-4 py-10 text-center text-ink-muted text-xs">
            No servers match your search.
          </div>
        ) : (
          <div className="grid gap-2.5 grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-3 2xl:grid-cols-4">
            {filtered.map((entry) => (
              <McpServerCard
                key={entry.id}
                entry={entry}
                installed={installedNames.has(entry.id)}
                onInstall={onInstall}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

export function buildPrefillFromEntry(entry: McpMarketplaceEntry): {
  values: Partial<McpServerFormValues>;
  envSchema?: McpMarketplaceEntry['envSchema'];
  marketplaceId: string;
} {
  const env: Record<string, string> = {};
  for (const v of entry.envSchema ?? []) env[v.key] = '';
  return {
    values: {
      name: entry.id,
      transport: entry.transport,
      command: entry.command ?? '',
      args: (entry.args ?? []).join(' '),
      pathArgs: (entry.pathArgs ?? []).join(' '),
      url: entry.url ?? '',
      env,
    },
    envSchema: entry.envSchema,
    marketplaceId: entry.id,
  };
}
