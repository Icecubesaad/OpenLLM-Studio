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

function SettingsSelect({ label, value, onChange, options, hint }: { label: string; value: string; onChange: (v: string) => void; options: { value: string; label: string }[]; hint?: string }) {
  return (
    <div>
      <label className="text-[10px] uppercase tracking-widest font-semibold text-[#627181] block mb-1.5">{label}</label>
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="w-full px-3 py-2 bg-[#101820] border border-[rgba(214,228,243,0.07)] rounded-lg text-xs text-[#d6dfe9] focus:outline-none focus:border-[#f7a41d] transition-colors appearance-none cursor-pointer"
      >
        {options.map((opt) => (
          <option key={opt.value} value={opt.value}>{opt.label}</option>
        ))}
      </select>
      {hint && <p className="text-[10px] text-[#627181] mt-1">{hint}</p>}
    </div>
  );
}

export function HuggingFaceTab() {
  const { hfToken } = useAppStore();
  const addToast = useAppStore((s) => s.addToast);
  const [selectedModel, setSelectedModel] = useState<HfModel | null>(null);
  const [sizeFilter, setSizeFilter] = useState<ModelSize>('all');
  const [quantizationFilter, setQuantizationFilter] = useState<QuantizationType>('all');
  const [familyFilter, setFamilyFilter] = useState<ModelFamily>('all');

  const { searchResults, isSearching, error: searchError, searchQuery, activeSearchQuery, setQuery, searchModels, loadMore, hasMore } = useHfSearch();
  const { modelFiles, modelDetails, isLoading: isLoadingFiles, error: filesError, loadFiles } = useHfModelFiles();
  const { downloads, downloadModel, pauseDownload, resumeDownload, cancelDownload } = useHfDownload();
  const { hardwareInfo: detectedHardware } = useHardwareInfo();
  const { installedModels } = useAppStore();

  const filteredResults = useMemo(() => {
    return searchResults.filter((model) => {
      if (sizeFilter !== 'all') {
        const paramMatch = model.id.match(/(\d+\.?\d*)b/i) || model.tags.find(t => t.match(/(\d+\.?\d*)b/i))?.match(/(\d+\.?\d*)b/i);
        if (paramMatch) {
          const params = parseFloat(paramMatch[1]);
          if (sizeFilter === 'small' && params >= 3) return false;
          if (sizeFilter === 'medium' && (params < 3 || params > 10)) return false;
          if (sizeFilter === 'large' && params <= 10) return false;
        } else {
          return false;
        }
      }

      if (quantizationFilter !== 'all') {
        const modelText = `${model.id} ${model.tags.join(' ')}`.toLowerCase();
        const hasQuantization = modelText.includes(quantizationFilter.toLowerCase());
        if (!hasQuantization) return false;
      }

      if (familyFilter !== 'all') {
        const modelIdLower = model.id.toLowerCase();
        const tagsLower = model.tags.map(t => t.toLowerCase()).join(' ');
        const searchText = `${modelIdLower} ${tagsLower}`;

        if (familyFilter === 'llama' && !searchText.includes('llama')) return false;
        if (familyFilter === 'mistral' && !searchText.includes('mistral')) return false;
        if (familyFilter === 'gemma' && !searchText.includes('gemma')) return false;
        if (familyFilter === 'qwen' && !searchText.includes('qwen')) return false;
        if (familyFilter === 'other') {
          if (searchText.includes('llama') || searchText.includes('mistral') ||
              searchText.includes('gemma') || searchText.includes('qwen')) {
            return false;
          }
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
    const existingDownload = downloads.get(modelName);

    if (existingDownload) {
      try { await cancelDownload(modelName); } catch (err) { console.error('Failed to cancel download:', err); }
      return;
    }

    if (selectedModel.tags.includes('gated') && !hfToken) {
      addToast('This model needs a HuggingFace token first — add it in Settings, then try again.', 'error');
      window.dispatchEvent(new CustomEvent('navigate-to-settings'));
      return;
    }

    try {
      await downloadModel(selectedModel.id, filename, modelName);
    } catch (err) {
      console.error('Failed to start download:', err);
      addToast(`Could not start the download: ${err instanceof Error ? err.message : 'Unknown error'}`, 'error');
    }
  };

  const handleBackToSearch = () => setSelectedModel(null);

  const handleLoadMore = () => {
    if (!isSearching && hasMore) loadMore();
  };

  if (!hfToken) {
    return (
      <div className="flex items-center justify-center h-full">
        <div className="text-center max-w-md px-6">
          <svg className="w-16 h-16 mx-auto mb-4 text-[#627181] opacity-60" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M15 7a2 2 0 012 2m4 0a6 6 0 01-7.743 5.743L11 17H9v2H7v2H4a1 1 0 01-1-1v-2.586a1 1 0 01.293-.707l5.964-5.964A6 6 0 1121 9z" />
          </svg>
          <h3 className="font-display text-xl tracking-display text-[#d6dfe9] mb-2">Connect HuggingFace to keep browsing</h3>
          <p className="text-sm text-[#8d9cac] mb-5">
            Add your free HuggingFace token in Settings — it takes about a minute and unlocks downloads.
          </p>
          <button
            type="button"
            onClick={() => window.dispatchEvent(new CustomEvent('navigate-to-settings'))}
            className="px-5 py-2.5 bg-[#f7a41d] hover:bg-[#e0920f] text-[#1b1203] rounded-lg text-xs font-medium transition-colors"
          >
            Open Settings
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full gap-5">
      {/* Search bar */}
      <HfSearchBar
        searchQuery={searchQuery}
        onChange={setQuery}
        onSearch={() => searchModels()}
        isSearching={isSearching}
        autoFocus={!selectedModel}
      />

      {/* Filter bar — only when searching */}
      {!selectedModel && activeSearchQuery && (
        <div className="bg-[#151e27] rounded-xl border border-[rgba(214,228,243,0.07)] p-5">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <SettingsSelect label="Model Size" value={sizeFilter} onChange={(v) => setSizeFilter(v as ModelSize)}
              options={[
                { value: 'all', label: 'All sizes' },
                { value: 'small', label: 'Small (<3B)' },
                { value: 'medium', label: 'Medium (3-10B)' },
                { value: 'large', label: 'Large (>10B)' },
              ]}
            />
            <SettingsSelect label="Quantization" value={quantizationFilter} onChange={(v) => setQuantizationFilter(v as QuantizationType)}
              options={[
                { value: 'all', label: 'All types' },
                { value: 'Q2', label: 'Q2 (smallest)' },
                { value: 'Q4', label: 'Q4 (balanced)' },
                { value: 'Q5', label: 'Q5 (high quality)' },
                { value: 'Q8', label: 'Q8 (best quality)' },
              ]}
            />
            <SettingsSelect label="Model Family" value={familyFilter} onChange={(v) => setFamilyFilter(v as ModelFamily)}
              options={[
                { value: 'all', label: 'All families' },
                { value: 'llama', label: 'Llama' },
                { value: 'mistral', label: 'Mistral' },
                { value: 'gemma', label: 'Gemma' },
                { value: 'qwen', label: 'Qwen' },
                { value: 'other', label: 'Other' },
              ]}
            />
          </div>
          {searchResults.length > 0 && (
            <div className="mt-4 pt-4 border-t border-[rgba(214,228,243,0.07)] text-[11px] text-[#627181] font-mono">
              Showing {filteredResults.length} of {searchResults.length} results
            </div>
          )}
        </div>
      )}

      {downloads.size > 0 && (
        <DownloadQueue downloads={downloads} onPause={pauseDownload} onResume={resumeDownload} onCancel={cancelDownload} />
      )}

      {searchError && <ErrorBanner message={searchError} onRetry={() => searchModels()} />}
      {filesError && <ErrorBanner message={filesError} onRetry={() => selectedModel && loadFiles(selectedModel.id)} />}

      <div className="flex-1 overflow-y-auto">
        {selectedModel ? (
          <div>
            <div className="mb-5">
              <button
                onClick={handleBackToSearch}
                className="flex items-center gap-2 text-xs font-medium text-[#f7a41d] hover:text-[#ffc15e] transition-colors rounded px-2 py-1 -ml-2 mb-4"
              >
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
                </svg>
                Back to search
              </button>

              <h2 className="font-display text-2xl tracking-display text-[#d6dfe9] mb-3">{selectedModel.id}</h2>

              {modelDetails && (
                <div className="rounded-xl border border-[rgba(214,228,243,0.07)] bg-[#151e27] p-5 space-y-3">
                  <div className="flex flex-wrap items-center gap-3 text-[11px] text-[#8d9cac]">
                    {modelDetails.author && <span>By <span className="text-[#d6dfe9]">{modelDetails.author}</span></span>}
                    {modelDetails.pipeline_tag && <span className="px-2 py-0.5 rounded-md bg-[#1c2733] border border-[rgba(214,228,243,0.05)] font-mono">{modelDetails.pipeline_tag}</span>}
                    {modelDetails.license && <span className="px-2 py-0.5 rounded-md bg-[#1c2733] border border-[rgba(214,228,243,0.05)] font-mono">{modelDetails.license}</span>}
                    <span className="font-mono">{modelDetails.downloads.toLocaleString()} downloads</span>
                    <span className="font-mono">{modelDetails.likes.toLocaleString()} likes</span>
                  </div>
                  {modelDetails.description && (
                    <p className="text-sm text-[#8d9cac] leading-relaxed">{modelDetails.description}</p>
                  )}
                </div>
              )}

              {selectedModel.tags.includes('gated') && !hfToken && (
                <div className="mt-4 bg-[#1c2733] border border-[rgba(247,164,29,0.32)] rounded-xl p-4 flex items-start gap-3">
                  <svg className="w-5 h-5 text-[#f7a41d] flex-shrink-0 mt-0.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z" />
                  </svg>
                  <div>
                    <p className="text-sm font-medium text-[#d6dfe9]">Authentication required</p>
                    <p className="text-xs text-[#8d9cac] mt-0.5">This is a gated model. Configure your HuggingFace token in Settings to download.</p>
                  </div>
                </div>
              )}
            </div>

            {isLoadingFiles ? (
              <div className="flex justify-center py-12">
                <LoadingSpinner size="lg" color="coral" />
              </div>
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
        ) : (
          <div>
            {activeSearchQuery && !isSearching && filteredResults.length === 0 && searchResults.length === 0 ? (
              <div className="text-center py-16 text-[#627181]">
                <p className="text-sm text-[#d6dfe9] font-medium mb-1">Nothing found for “<span className="text-[#8d9cac]">{activeSearchQuery}</span>”</p>
                <p className="text-xs mb-5">Check the spelling, or try a broader term like “llama” or “qwen”.</p>
                <button
                  type="button"
                  onClick={() => { setQuery(''); searchModels(''); }}
                  className="px-4 py-2 bg-[#1c2733] hover:bg-[#263242] border border-[rgba(214,228,243,0.07)] text-[#d6dfe9] rounded-lg text-xs font-medium transition-colors"
                >
                  Clear search
                </button>
              </div>
            ) : activeSearchQuery && !isSearching && filteredResults.length === 0 && searchResults.length > 0 ? (
              <div className="text-center py-16 text-[#627181]">
                <p className="text-sm text-[#d6dfe9] font-medium mb-1">These results are hidden by your filters</p>
                <p className="text-xs mb-5">Try widening the size, quantization, or family filters.</p>
                <button
                  type="button"
                  onClick={() => { setSizeFilter('all'); setQuantizationFilter('all'); setFamilyFilter('all'); }}
                  className="px-4 py-2 bg-[#1c2733] hover:bg-[#263242] border border-[rgba(214,228,243,0.07)] text-[#d6dfe9] rounded-lg text-xs font-medium transition-colors"
                >
                  Clear filters
                </button>
              </div>
            ) : filteredResults.length > 0 ? (
              <>
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                  {filteredResults.map((model) => (
                    <HfModelCard
                      key={model.id}
                      model={model}
                      onSelect={() => handleSelectModel(model)}
                      isSelected={false}
                    />
                  ))}
                </div>
                {hasMore && (
                  <div className="mt-6 flex justify-center">
                    <button
                      onClick={handleLoadMore}
                      disabled={isSearching}
                      className="px-6 py-3 bg-[#f7a41d] hover:bg-[#e0920f] text-[#1b1203] rounded-xl text-xs font-medium transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                    >
                      {isSearching ? <span className="flex items-center gap-2"><LoadingSpinner size="sm" color="coral" /> Loading…</span> : 'Load more'}
                    </button>
                  </div>
                )}
              </>
            ) : !activeSearchQuery ? (
              <div className="text-center py-16">
                <svg className="w-12 h-12 mx-auto mb-4 text-[#627181] opacity-60" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
                </svg>
                <h3 className="font-display text-xl tracking-display text-[#d6dfe9] mb-1">Find your first model</h3>
                <p className="text-sm text-[#627181] font-mono">
                  {searchQuery.trim() ? `Press Search to look up "${searchQuery.trim()}"` : 'Try “llama 3 q4” or “qwen coder” — downloads land in My Library'}
                </p>
              </div>
            ) : null}
          </div>
        )}
      </div>
    </div>
  );
}

function deriveModelName(repoId: string, filename: string): string {
  const baseName = repoId.split('/').pop() || repoId;
  const quantization = filename.match(/Q\d+_K_[MSL]|Q\d+_\d+|Q\d+|F\d+/i)?.[0] || '';
  return `${baseName}-${quantization}`.toLowerCase().replace(/[^a-z0-9-]/g, '-');
}
