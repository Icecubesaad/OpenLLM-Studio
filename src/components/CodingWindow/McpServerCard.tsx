import type { McpMarketplaceEntry } from '../../lib/coding/mcpMarketplace';

export interface McpServerCardProps {
  entry: McpMarketplaceEntry;
  installed: boolean;
  onInstall: (entry: McpMarketplaceEntry) => void;
}

const CATEGORY_LABEL: Record<string, string> = {
  'developer-tools': 'Developer',
  data: 'Data',
  productivity: 'Productivity',
  search: 'Search',
  browser: 'Browser',
  ai: 'AI',
  other: 'Other',
};

// Category dots stay on the slate-and-amber palette rather than a rainbow.
const CATEGORY_DOT: Record<string, string> = {
  'developer-tools': 'bg-coral',
  data: 'bg-coral-soft',
  productivity: 'bg-ink-muted',
  search: 'bg-ink-muted',
  browser: 'bg-ink-soft',
  ai: 'bg-coral-strong',
  other: 'bg-ink-faint',
};

function entryInitial(name: string): string {
  return name.trim().charAt(0).toUpperCase() || '?';
}

export function McpServerCard({ entry, installed, onInstall }: McpServerCardProps) {
  const requiredEnvCount = (entry.envSchema ?? []).filter((v) => v.required).length;
  const dotClass = CATEGORY_DOT[entry.category] ?? 'bg-ink-faint';

  return (
    <div className="flex flex-col gap-2 p-3.5 bg-canvas-hairline hover:bg-canvas-hairline border border-canvas-hairline hover:border-canvas-hairline-strong rounded-lg transition-colors">
      <div className="flex items-start gap-2.5">
        <div
          className={`w-9 h-9 flex-shrink-0 rounded-md bg-canvas-elevated text-ink flex items-center justify-center text-[15px] font-semibold`}
          aria-hidden="true"
        >
          {entryInitial(entry.name)}
        </div>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-1.5 flex-wrap">
            <span className="text-[13px] font-medium text-ink truncate">{entry.name}</span>
            {entry.official && (
              <span className="px-1.5 py-0 text-[11px] rounded bg-canvas-elevated text-coral border border-coral-tint">
                Official
              </span>
            )}
            {!entry.official && (
              <span className="px-1.5 py-0 text-[11px] rounded bg-canvas-elevated text-ink-muted border border-canvas-hairline">
                Community
              </span>
            )}
          </div>
          <div className="flex items-center gap-1.5 mt-0.5 text-[10px] text-ink-muted">
            <span className={`w-1.5 h-1.5 rounded-full ${dotClass}`} />
            <span>{CATEGORY_LABEL[entry.category] ?? entry.category}</span>
            <span className="text-ink-muted">·</span>
            <span className="font-mono">{entry.transport}</span>
          </div>
        </div>
      </div>

      <p className="text-[11px] text-ink-muted leading-relaxed line-clamp-3">
        {entry.description}
      </p>

      <div className="flex items-center justify-between mt-1">
        <div className="text-[10px] text-ink-muted font-mono">
          {requiredEnvCount === 0
            ? '0 env vars'
            : `${requiredEnvCount} env var${requiredEnvCount === 1 ? '' : 's'} required`}
        </div>
        {installed ? (
          <span className="px-2.5 py-1 text-[10px] rounded bg-[rgba(95,211,179,0.10)] text-signal font-medium">
            Installed
          </span>
        ) : (
          <button
            type="button"
            onClick={() => onInstall(entry)}
            className="click-scale px-3 py-1 bg-coral hover:bg-coral-strong text-ink rounded text-[10px] font-medium transition-colors"
          >
            Install
          </button>
        )}
      </div>
    </div>
  );
}
