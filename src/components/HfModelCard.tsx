import type { HardwareInfo, HfModel } from '../lib/types';
import { formatTimestamp } from '../lib/utils';
import { estimateModelVramGb } from '../lib/modelSize';
import { formatGb, memoryBudget } from '../lib/machineFit';

interface HfModelCardProps {
  model: HfModel;
  onSelect: () => void;
  isSelected: boolean;
  hardware?: HardwareInfo | null;
}

/** One search result, as a row. Fit is only shown when the name carries a size such as "7b". */
export function HfModelCard({ model, onSelect, isSelected, hardware }: HfModelCardProps) {
  const slash = model.id.indexOf('/');
  const author = slash >= 0 ? model.id.slice(0, slash + 1) : '';
  const name = slash >= 0 ? model.id.slice(slash + 1) : model.id;
  const gated = model.tags.includes('gated');

  const needGb = estimateModelVramGb(model.id);
  const budget = hardware ? memoryBudget(hardware) : null;
  const fit = needGb > 0 && budget
    ? needGb <= budget.gb
      ? { label: 'Fits this computer', cls: 'text-[#7ac090]' }
      : needGb <= (hardware?.ram_gb ?? 0) * 0.8
        ? { label: 'Runs on CPU, slower', cls: 'text-[#d4a843]' }
        : { label: 'Too large for this computer', cls: 'text-[#e07070]' }
    : null;

  return (
    <li className="border-b border-[rgba(250,249,245,0.07)]">
      <button
        type="button"
        onClick={onSelect}
        aria-pressed={isSelected}
        className="flex w-full items-center gap-4 rounded-md px-1 py-3.5 text-left transition-colors hover:bg-[rgba(250,249,245,0.04)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#C15F3C]"
      >
        <span className="min-w-0 flex-1">
          <span className="block truncate font-mono text-[13px]">
            <span className="text-[#a09d96]">{author}</span>
            <span className="text-[#faf9f5]">{name}</span>
          </span>
          <span className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-0.5 text-[12px] text-[#6c6a64]">
            <span className="font-mono tabular-nums">{model.downloads.toLocaleString()} downloads</span>
            <span className="font-mono tabular-nums">{model.likes.toLocaleString()} likes</span>
            <span>Updated {formatTimestamp(model.last_modified)}</span>
            {gated && <span className="text-[#d4a843]">Needs a token</span>}
            {fit && (
              <span className={fit.cls}>
                About {formatGb(needGb)} at Q4, {fit.label.toLowerCase()}
              </span>
            )}
          </span>
        </span>
        <svg className="h-4 w-4 shrink-0 text-[#6c6a64]" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2} aria-hidden="true">
          <path strokeLinecap="round" strokeLinejoin="round" d="m9 6 6 6-6 6" />
        </svg>
      </button>
    </li>
  );
}
