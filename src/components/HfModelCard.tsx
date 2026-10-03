import type { HfModel } from '../lib/types';
import { formatTimestamp } from '../lib/utils';

interface HfModelCardProps {
  model: HfModel;
  onSelect: () => void;
  isSelected: boolean;
}

export function HfModelCard({ model, onSelect, isSelected }: HfModelCardProps) {
  const hasStrongQuant = model.tags.some((tag) => /q5|q6|q8|q4_k_m/i.test(tag));

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onSelect();
    }
  };

  return (
    <div
      onClick={onSelect}
      onKeyDown={handleKeyDown}
      role="button"
      tabIndex={0}
      aria-pressed={isSelected}
      className={`bg-[#151e27] rounded-xl p-5 cursor-pointer border transition-all focus:outline-none focus:ring-2 focus:ring-[#f7a41d]/30 ${
        isSelected
          ? 'border-[#f7a41d] bg-[#1c2733]'
          : 'border-[rgba(214,228,243,0.07)] hover:border-[rgba(214,228,243,0.15)] hover:bg-[#1c2733]'
      }`}
    >
      <div className="flex items-start justify-between gap-3 mb-3">
        <h3 className="text-sm font-semibold text-[#d6dfe9] truncate leading-snug">{model.id}</h3>
        {hasStrongQuant && (
          <span className="flex-shrink-0 px-2 py-0.5 bg-[rgba(247,164,29,0.12)] text-[#f7a41d] text-[10px] font-medium rounded-full">
            Strong GGUF
          </span>
        )}
      </div>

      <div className="flex items-center gap-4 mb-3 text-[11px] text-[#8d9cac]">
        <div className="flex items-center gap-1.5">
          <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
          </svg>
          <span className="font-mono">{model.downloads.toLocaleString()}</span>
        </div>
        <div className="flex items-center gap-1.5">
          <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4.318 6.318a4.5 4.5 0 000 6.364L12 20.364l7.682-7.682a4.5 4.5 0 00-6.364-6.364L12 7.636l-1.318-1.318a4.5 4.5 0 00-6.364 0z" />
          </svg>
          <span className="font-mono">{model.likes.toLocaleString()}</span>
        </div>
        <span className="font-mono">{formatTimestamp(model.last_modified)}</span>
      </div>

      {model.tags.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {model.tags.slice(0, 3).map((tag) => (
            <span
              key={tag}
              className="px-2 py-0.5 bg-[#1c2733] text-[#8d9cac] text-[10px] rounded-md border border-[rgba(214,228,243,0.05)]"
            >
              {tag}
            </span>
          ))}
          {model.tags.length > 3 && (
            <span className="px-2 py-0.5 text-[#627181] text-[10px] font-mono">
              +{model.tags.length - 3}
            </span>
          )}
        </div>
      )}
    </div>
  );
}
