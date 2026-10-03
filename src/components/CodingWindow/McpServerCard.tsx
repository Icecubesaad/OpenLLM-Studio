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

// Category dots stay inside the warm-dark palette: the coral accent plus the
// muted violet/blue already used by the inspector, rather than a rainbow.
const CATEGORY_DOT: Record<string, string> = {
  'developer-tools': 'bg-[#8C7BC9]',
  data: 'bg-[#f7a41d]',
  productivity: 'bg-[#6C8FB8]',
  search: 'bg-[#8d9cac]',
  browser: 'bg-[#8C7BC9]',
  ai: 'bg-[#A88BC9]',
  other: 'bg-[#627181]',
};

function entryInitial(name: string): string {
  return name.trim().charAt(0).toUpperCase() || '?';
}

export function McpServerCard({ entry, installed, onInstall }: McpServerCardProps) {
  const requiredEnvCount = (entry.envSchema ?? []).filter((v) => v.required).length;
  const dotClass = CATEGORY_DOT[entry.category] ?? 'bg-[#777]';

  return (
    <div className="flex flex-col gap-2 p-3.5 bg-[rgba(214,228,243,0.02)] hover:bg-[rgba(214,228,243,0.045)] border border-[rgba(214,228,243,0.07)] hover:border-[rgba(214,228,243,0.14)] rounded-lg transition-colors">
      <div className="flex items-start gap-2.5">
        <div
          className={`w-9 h-9 flex-shrink-0 rounded-md bg-[#1c2733] text-[#eef3f8] flex items-center justify-center text-[15px] font-semibold`}
          aria-hidden="true"
        >
          {entryInitial(entry.name)}
        </div>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-1.5 flex-wrap">
            <span className="text-[13px] font-medium text-[#eef3f8] truncate">{entry.name}</span>
            {entry.official && (
              <span className="px-1.5 py-0 text-[9px] uppercase tracking-wider rounded bg-[#1c2733] text-[#f7a41d] border border-[rgba(247,164,29,0.3)]">
                Official
              </span>
            )}
            {!entry.official && (
              <span className="px-1.5 py-0 text-[9px] uppercase tracking-wider rounded bg-[#1c2733] text-[#8d9cac] border border-[rgba(214,228,243,0.08)]">
                Community
              </span>
            )}
          </div>
          <div className="flex items-center gap-1.5 mt-0.5 text-[10px] text-[#777]">
            <span className={`w-1.5 h-1.5 rounded-full ${dotClass}`} />
            <span>{CATEGORY_LABEL[entry.category] ?? entry.category}</span>
            <span className="text-[#555]">·</span>
            <span className="font-mono">{entry.transport}</span>
          </div>
        </div>
      </div>

      <p className="text-[11px] text-[#8d9cac] leading-relaxed line-clamp-3">
        {entry.description}
      </p>

      <div className="flex items-center justify-between mt-1">
        <div className="text-[10px] text-[#777] font-mono">
          {requiredEnvCount === 0
            ? '0 env vars'
            : `${requiredEnvCount} env var${requiredEnvCount === 1 ? '' : 's'} required`}
        </div>
        {installed ? (
          <span className="px-2.5 py-1 text-[10px] rounded bg-[#1f3a2a] text-[#b4ffcd] font-medium">
            Installed
          </span>
        ) : (
          <button
            type="button"
            onClick={() => onInstall(entry)}
            className="click-scale px-3 py-1 bg-[#f7a41d] hover:bg-[#e0920f] text-[#1b1203] rounded text-[10px] font-medium transition-colors"
          >
            Install
          </button>
        )}
      </div>
    </div>
  );
}
