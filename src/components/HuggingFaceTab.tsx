import { useState, useMemo } from 'react';
import { useHfSearch } from '../hooks/useHfSearch';
import { useHfModelFiles } from '../hooks/useHfModelFiles';
import { useHfDownload } from '../hooks/useHfDownload';
import { useHardwareInfo } from '../hooks/useHardwareInfo';
import { useAppStore } from '../store/appStore';
import { HfSearchBar } from './HfSearchBar';
import { HfModelCard } from './HfModelCard';
import { HfModelFileList } from './HfModelFileList';
import { DownloadQueue } from './DownloadQueue';
import { ErrorBanner } from './ErrorBanner';
import { LoadingSpinner } from './LoadingSpinner';
import type { HfModel } from '../lib/types';

type ModelSize = 'all' | 'small' | 'medium' | 'large';
type QuantizationType = 'all' | 'Q2' | 'Q4' | 'Q5' | 'Q8';
type ModelFamily = 'all' | 'llama' | 'mistral' | 'gemma' | 'qwen' | 'other';

const FAMILIES = ['llama', 'mistral', 'gemma', 'qwen'] as const;

function FilterSelect({ label, value, onChange, options }: { label: string; value: string; onChange: (v: string) => void; options: { value: string; label: string }[] }) {
  return (
    <label className="block min-w-[150px] flex-1">
      <span className="mb-1 block text-[12px] font-medium text-[#a09d96]">{label}</span>
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="w-full cursor-pointer appearance-none rounded-md border border-[rgba(250,249,245,0.12)] bg-[#1a1a18] px-3 py-2 text-[13px] text-[#faf9f5] transition-colors focus:border-[#C15F3C]/70 focus:outline-none"
      >
        {options.map((opt) => (
          <option key={opt.value} value={opt.value}>{opt.label}</option>
        ))}
      </select>
    </label>
  );
}

function EmptyNote({ title, children, action }: { title: string; children?: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div className="py-14">
      <h3 className="font-display text-[20px] text-[#faf9f5]">{title}</h3>
      {children && <p className="mt-2 max-w-[56ch] text-[13px] leading-relaxed text-[#a09d96]">{children}</p>}
      {action && <div className="mt-5">{action}</div>}
    </div>
  );
}

const SECONDARY_BTN =
  'rounded-[10px] border border-[rgba(250,249,245,0.12)] px-4 py-2 text-[13px] text-[#faf9f5] transition-colors hover:bg-[#1f1e1b] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#C15F3C]';

export function HuggingFaceTab() {
  const hfToken = useAppStore((s) => s.hfToken);
  const addToast = useAppStore((s) => s.addToast);
  const installedModels = useAppStore((s) => s.installedModels);
  const [selectedModel, setSelectedModel] = useState<HfModel | null>(null);
  const [sizeFilter, setSizeFilter] = useState<ModelSize>('all');
  const [quantizationFilter, setQuantizationFilter] = useState<QuantizationType>('all');
  const [familyFilter, setFamilyFilter] = useState<ModelFamily>('all');

  const { searchResults, isSearching, error: searchError, searchQuery, activeSearchQuery, setQuery, searchModels, loadMore, hasMore } = useHfSearch();
  const { modelFiles, modelDetails, isLoading: isLoadingFiles, error: filesError, loadFiles } = useHfModelFiles();
  const { downloads, downloadModel, pauseDownload, resumeDownload, cancelDownload } = useHfDownload();
  const { hardwareInfo: detectedHardware } = useHardwareInfo();

  const filteredResults = useMemo(() => {
    return searchResults.filter((model) => {
      if (sizeFilter !== 'all') {
        const paramMatch = model.id.match(/(\d+\.?\d*)b/i) || model.tags.find((t) => t.match(/(\d+\.?\d*)b/i))?.match(/(\d+\.?\d*)b/i);
        if (!paramMatch) return false;
        const params = parseFloat(paramMatch[1]);
        if (sizeFilter === 'small' && params >= 3) return false;
        if (sizeFilter === 'medium' && (params < 3 || params > 10)) return false;
        if (sizeFilter === 'large' && params <= 10) return false;
      }

      if (quantizationFilter !== 'all') {
        const modelText = `${model.id} ${model.tags.join(' ')}`.toLowerCase();
        if (!modelText.includes(quantizationFilter.toLowerCase())) return false;
      }

      if (familyFilter !== 'all') {
        const text = `${model.id} ${model.tags.join(' ')}`.toLowerCase();
        if (familyFilter === 'other') {
          if (FAMILIES.some((f) => text.includes(f))) return false;
        } else if (!text.includes(familyFilter)) {
          return false;
        }
      }

      return true;
    });
  }, [searchResults, sizeFilter, quantizationFilter, familyFilter]);

  const handleSelectModel = (model: HfModel) => {
    setSelectedModel(model);
    loadFiles(model.id);
  };

  const handleDownload = async (filename: string) => {
    if (!selectedModel) return;
    const modelName = deriveModelName(selectedModel.id, filename);

    // Pressing the button again while the file downloads cancels it.
    if (downloads.get(modelName)) {
      try { await cancelDownload(modelName); } catch (err) { console.error('Failed to cancel download:', err); }
      return;
    }

    if (selectedModel.tags.includes('gated') && !hfToken) {
      addToast('This model is gated. Add your Hugging Face token in Settings, then try again.', 'error');
      window.dispatchEvent(new CustomEvent('navigate-to-settings'));
      return;
    }

    try {
      await downloadModel(selectedModel.id, filename, modelName);
    } catch (err) {
      // useHfDownload has already toasted the reason.
      console.error('Failed to start download:', err);
    }
  };

  const openSettings = () => window.dispatchEvent(new CustomEvent('navigate-to-settings'));
  const filtersActive = sizeFilter !== 'all' || quantizationFilter !== 'all' || familyFilter !== 'all';

  return (
    <div className="flex max-w-5xl flex-col gap-5">
      <HfSearchBar
        searchQuery={searchQuery}
        onChange={setQuery}
        onSearch={() => searchModels()}
        isSearching={isSearching}
        autoFocus={!selectedModel}
      />

      {!hfToken && !selectedModel && (
        <p className="-mt-2 text-[12px] text-[#6c6a64]">
          Most models download without an account. For gated models, add a Hugging Face token in{' '}
          <button type="button" onClick={openSettings} className="rounded-sm text-[#a09d96] underline underline-offset-2 hover:text-[#faf9f5] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#C15F3C]">
            Settings
          </button>
          .
        </p>
      )}

      {!selectedModel && activeSearchQuery && searchResults.length > 0 && (
        <div>
          <div className="flex flex-wrap gap-3">
            <FilterSelect label="Size" value={sizeFilter} onChange={(v) => setSizeFilter(v as ModelSize)}
              options={[
                { value: 'all', label: 'Any size' },
                { value: 'small', label: 'Small, under 3B' },
                { value: 'medium', label: 'Medium, 3B to 10B' },
                { value: 'large', label: 'Large, over 10B' },
              ]}
            />
            <FilterSelect label="Quantization" value={quantizationFilter} onChange={(v) => setQuantizationFilter(v as QuantizationType)}
              options={[
                { value: 'all', label: 'Any' },
                { value: 'Q2', label: 'Q2, smallest' },
                { value: 'Q4', label: 'Q4, balanced' },
                { value: 'Q5', label: 'Q5, higher quality' },
                { value: 'Q8', label: 'Q8, best quality' },
              ]}
            />
            <FilterSelect label="Family" value={familyFilter} onChange={(v) => setFamilyFilter(v as ModelFamily)}
              options={[
                { value: 'all', label: 'Any' },
                { value: 'llama', label: 'Llama' },
                { value: 'mistral', label: 'Mistral' },
                { value: 'gemma', label: 'Gemma' },
                { value: 'qwen', label: 'Qwen' },
                { value: 'other', label: 'Other' },
              ]}
            />
          </div>
          {filtersActive && (
            <p className="mt-2 font-mono text-[11px] tabular-nums text-[#6c6a64]" aria-live="polite">
              Showing {filteredResults.length} of {searchResults.length}
            </p>
          )}
        </div>
      )}

      {downloads.size > 0 && (
        <DownloadQueue downloads={downloads} onPause={pauseDownload} onResume={resumeDownload} onCancel={cancelDownload} />
      )}

      {searchError && <ErrorBanner message={searchError} onRetry={() => searchModels()} />}
      {filesError && <ErrorBanner message={filesError} onRetry={() => selectedModel && loadFiles(selectedModel.id)} />}

      {selectedModel ? (
        <div>
          <button
            type="button"
            onClick={() => setSelectedModel(null)}
            className="-ml-2 mb-4 flex items-center gap-1.5 rounded-md px-2 py-1 text-[13px] text-[#a09d96] transition-colors hover:text-[#faf9f5] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#C15F3C]"
          >
            <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2} aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" d="M15 19l-7-7 7-7" /></svg>
            Back to results
          </button>

          <h2 className="break-all font-mono text-[18px] text-[#faf9f5]">{selectedModel.id}</h2>

          {modelDetails && (
            <div className="mt-3">
              <p className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px] text-[#a09d96]">
                {modelDetails.author && <span>By {modelDetails.author}</span>}
                {modelDetails.license && <span className="font-mono">{modelDetails.license}</span>}
                {modelDetails.pipeline_tag && <span className="font-mono">{modelDetails.pipeline_tag}</span>}
                <span className="font-mono tabular-nums">{modelDetails.downloads.toLocaleString()} downloads</span>
                <span className="font-mono tabular-nums">{modelDetails.likes.toLocaleString()} likes</span>
              </p>
              {modelDetails.description && (
                <p className="mt-3 max-w-[70ch] text-[13px] leading-relaxed text-[#a09d96]">{modelDetails.description}</p>
              )}
            </div>
          )}

          {selectedModel.tags.includes('gated') && !hfToken && (
            <p className="mt-4 border-l-2 border-[#d4a843] pl-3 text-[13px] leading-relaxed text-[#e8e4dc]">
              This model is gated. Add your Hugging Face token in Settings to download it.
            </p>
          )}

          <div className="mt-6">
            {isLoadingFiles ? (
              <div className="flex justify-center py-12"><LoadingSpinner size="lg" color="coral" /></div>
            ) : (
              <HfModelFileList
                repoId={selectedModel.id}
                files={modelFiles}
                hardwareInfo={detectedHardware}
                onDownload={handleDownload}
                downloads={downloads}
                installedModels={installedModels}
              />
            )}
          </div>
        </div>
      ) : activeSearchQuery && !isSearching && searchResults.length === 0 ? (
        <EmptyNote
          title={`Nothing found for “${activeSearchQuery}”`}
          action={<button type="button" onClick={() => { setQuery(''); searchModels(''); }} className={SECONDARY_BTN}>Clear search</button>}
        >
          Check the spelling, or try a broader term such as “llama” or “qwen”.
        </EmptyNote>
      ) : activeSearchQuery && !isSearching && filteredResults.length === 0 ? (
        <EmptyNote
          title="Your filters hide every result"
          action={<button type="button" onClick={() => { setSizeFilter('all'); setQuantizationFilter('all'); setFamilyFilter('all'); }} className={SECONDARY_BTN}>Clear filters</button>}
        >
          Widen the size, quantization or family filter to see {searchResults.length} {searchResults.length === 1 ? 'result' : 'results'}.
        </EmptyNote>
      ) : filteredResults.length > 0 ? (
        <>
          <ul className="border-t border-[rgba(250,249,245,0.07)]">
            {filteredResults.map((model) => (
              <HfModelCard key={model.id} model={model} onSelect={() => handleSelectModel(model)} isSelected={false} hardware={detectedHardware} />
            ))}
          </ul>
          {hasMore && (
            <div className="flex">
              <button
                type="button"
                onClick={() => { if (!isSearching && hasMore) loadMore(); }}
                disabled={isSearching}
                className={`${SECONDARY_BTN} disabled:opacity-40`}
              >
                {isSearching ? <span className="flex items-center gap-2"><LoadingSpinner size="sm" color="coral" /> Loading…</span> : 'Load more'}
              </button>
            </div>
          )}
        </>
      ) : !activeSearchQuery ? (
        <EmptyNote title="Search Hugging Face">
          {searchQuery.trim()
            ? `Press Enter to search for “${searchQuery.trim()}”.`
            : 'Try “qwen coder” or “llama 3 q4”. Downloads appear in My library when they finish.'}
        </EmptyNote>
      ) : null}
    </div>
  );
}

function deriveModelName(repoId: string, filename: string): string {
  const baseName = repoId.split('/').pop() || repoId;
  const quantization = filename.match(/Q\d+_K_[MSL]|Q\d+_\d+|Q\d+|F\d+/i)?.[0] || '';
  return `${baseName}-${quantization}`.toLowerCase().replace(/[^a-z0-9-]/g, '-');
}
