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
  'developer-tools': 'bg-[#C15F3C]',
  data: 'bg-[#D47A5A]',
  productivity: 'bg-[#a09d96]',
  search: 'bg-[#a09d96]',
  browser: 'bg-[#e8e4dc]',
  ai: 'bg-[#A84E2F]',
  other: 'bg-[#6c6a64]',
};

function entryInitial(name: string): string {
  return name.trim().charAt(0).toUpperCase() || '?';
}

export function McpServerCard({ entry, installed, onInstall }: McpServerCardProps) {
  const requiredEnvCount = (entry.envSchema ?? []).filter((v) => v.required).length;
  const dotClass = CATEGORY_DOT[entry.category] ?? 'bg-[#6c6a64]';

  return (
    <div className="flex flex-col gap-2 p-3.5 bg-[rgba(250,249,245,0.02)] hover:bg-[rgba(250,249,245,0.045)] border border-[rgba(250,249,245,0.07)] hover:border-[rgba(250,249,245,0.14)] rounded-lg transition-colors">
      <div className="flex items-start gap-2.5">
        <div
          className={`w-9 h-9 flex-shrink-0 rounded-md bg-[#252320] text-[#faf9f5] flex items-center justify-center text-[15px] font-semibold`}
          aria-hidden="true"
        >
          {entryInitial(entry.name)}
        </div>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-1.5 flex-wrap">
            <span className="text-[13px] font-medium text-[#faf9f5] truncate">{entry.name}</span>
            {entry.official && (
              <span className="px-1.5 py-0 text-[11px] rounded bg-[#252320] text-[#C15F3C] border border-[rgba(193,95,60,0.3)]">
                Official
              </span>
            )}
            {!entry.official && (
              <span className="px-1.5 py-0 text-[11px] rounded bg-[#252320] text-[#a09d96] border border-[rgba(250,249,245,0.08)]">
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

      <p className="text-[11px] text-[#a09d96] leading-relaxed line-clamp-3">
        {entry.description}
      </p>

      <div className="flex items-center justify-between mt-1">
        <div className="text-[10px] text-[#777] font-mono">
          {requiredEnvCount === 0
            ? '0 env vars'
            : `${requiredEnvCount} env var${requiredEnvCount === 1 ? '' : 's'} required`}
        </div>
        {installed ? (
          <span className="px-2.5 py-1 text-[10px] rounded bg-[rgba(95,211,179,0.10)] text-[#b4ffcd] font-medium">
            Installed
          </span>
        ) : (
          <button
            type="button"
            onClick={() => onInstall(entry)}
            className="click-scale px-3 py-1 bg-[#C15F3C] hover:bg-[#A84E2F] text-[#ffffff] rounded text-[10px] font-medium transition-colors"
          >
            Install
          </button>
        )}
      </div>
    </div>
  );
}
