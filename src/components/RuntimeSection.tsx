import { useState, useEffect } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';

interface BinaryStatus {
  variant: string;
  installed: boolean;
  version: string | null;
  path: string | null;
}

interface DownloadProgress {
  variant: string;
  bytes_downloaded: number;
  total_bytes: number;
  percentage: number;
}

const VARIANT_LABELS: Record<string, { name: string; description: string; size: string }> = {
  Cpu: { name: 'CPU Only', description: 'Runs on CPU, no GPU required', size: '~120 MB' },
  Cuda12_4: { name: 'NVIDIA GPU (CUDA 12.4)', description: 'Optimized for NVIDIA GPUs with CUDA 12.4', size: '~200 MB' },
  Cuda13_1: { name: 'NVIDIA GPU (CUDA 13.1)', description: 'Optimized for NVIDIA GPUs with CUDA 13.1', size: '~200 MB' },
  Vulkan: { name: 'Vulkan (AMD)', description: 'Cross-platform GPU acceleration for AMD GPUs', size: '~180 MB' },
  Sycl: { name: 'Intel GPU (SYCL)', description: 'Optimized for Intel Arc and Xe graphics', size: '~220 MB' },
  Metal: { name: 'Apple Metal', description: 'Optimized for Apple Silicon', size: '~150 MB' },
};

function extractVariantKey(variant: unknown): string {
  if (typeof variant === 'string') return variant;
  if (typeof variant === 'object' && variant !== null) return Object.keys(variant)[0] || 'Unknown';
  return 'Unknown';
}

export function RuntimeSection() {
  const [statuses, setStatuses] = useState<BinaryStatus[] | null>(null);
  const [recommended, setRecommended] = useState<string>('');
  const [downloading, setDownloading] = useState<string | null>(null);
  const [progress, setProgress] = useState<DownloadProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(true);

  useEffect(() => {
    loadData();
    const ul = listen<DownloadProgress>('binary-download-progress', (e) => setProgress(e.payload));
    return () => { ul.then(fn => fn()); };
  }, []);

  async function loadData() {
    try {
      const [rec, stats] = await Promise.all([
        invoke<unknown>('get_recommended_binary'),
        invoke<BinaryStatus[]>('get_binary_statuses'),
      ]);
      const recKey = extractVariantKey(rec);
      const normalized = stats.map(s => ({ ...s, variant: extractVariantKey(s.variant) }));
      setRecommended(recKey);
      setStatuses(normalized as unknown as BinaryStatus[]);
    } catch (e) {
      setError(`Failed to load binary information: ${e}`);
    }
  }

  async function handleDownload(variantKey: string) {
    setDownloading(variantKey);
    setError(null);
    try {
      await invoke('download_binary', { variant: variantKey });
      await loadData();
    } catch (e) {
      setError(`Download failed: ${e}`);
    } finally {
      setDownloading(null);
      setProgress(null);
    }
  }

  const installedCount = statuses?.filter(s => s.installed).length ?? 0;

  return (
    <div className="bg-[#1f1e1b] rounded-xl border border-[rgba(250,249,245,0.07)] p-6">
      <div className="flex items-center justify-between mb-2">
        <div>
          <>
            <div className="text-[11px] font-mono uppercase tracking-[0.2em] text-[#a09d96]">runtime</div>
            <h3 className="mt-1 font-display text-lg tracking-display text-[#faf9f5]">Runtime Engine</h3>
          </>
          <p className="text-xs text-[#6c6a64] mt-0.5 font-mono">
            {installedCount} backend{installedCount !== 1 ? 's' : ''} installed
          </p>
        </div>
        <button
          onClick={() => setExpanded(!expanded)}
          className="text-[11px] font-medium text-[#a09d96] hover:text-[#D47A5A] transition-colors"
        >
          {expanded ? 'Collapse' : 'Manage backends'}
        </button>
      </div>

      {statuses === null && (
        <div className="mt-4 space-y-2" data-testid="runtime-loading">
          {[0, 1, 2, 3, 4].map((i) => (
            <div key={i} className="p-3 rounded-lg border border-[rgba(250,249,245,0.05)] bg-[#1a1a18] animate-pulse">
              <div className="flex items-center gap-3">
                <div className="w-7 h-7 rounded-md bg-[#252320]" />
                <div className="flex-1 space-y-1.5">
                  <div className="h-2.5 w-40 rounded bg-[#252320]" />
                  <div className="h-2 w-56 rounded bg-[#202020]" />
                </div>
              </div>
            </div>
          ))}
          <p className="text-center font-mono text-[11px] text-[#6c6a64]">loading runtime engines…</p>
        </div>
      )}

      {error && (
        <div className="mt-3 p-3 bg-[#252320] border border-[rgba(250,249,245,0.08)] rounded-xl">
          <p className="text-xs text-red-400">{error}</p>
        </div>
      )}

      {downloading && progress && (
        <div className="mt-4 p-4 bg-[#252320] rounded-xl border border-[rgba(250,249,245,0.07)]">
          <div className="flex justify-between text-xs mb-2">
            <span className="text-[#e8e4dc] font-medium">{VARIANT_LABELS[downloading]?.name || downloading}</span>
            <span className="text-[#6c6a64] font-mono">{progress.percentage.toFixed(0)}%</span>
          </div>
          <div className="h-1.5 bg-[#1a1a18] rounded-full overflow-hidden">
            <div className="h-full bg-[#C15F3C] transition-all duration-300" style={{ width: `${progress.percentage}%` }} />
          </div>
        </div>
      )}

      {statuses !== null && expanded && (
        <div className="mt-4 space-y-2">
          {statuses.map((status) => {
            const variantKey = extractVariantKey(status.variant);
            const info = VARIANT_LABELS[variantKey] || { name: variantKey, description: '', size: '' };
            const isRecommended = variantKey === recommended;
            const isDownloading = downloading === variantKey;

            return (
              <div key={variantKey} className={`p-3 rounded-lg border border-[rgba(250,249,245,0.05)] transition-all ${status.installed ? 'bg-[#252320]' : 'bg-[#1a1a18]'}`}>
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-3">
                    {status.installed ? (
                      <div className="w-7 h-7 rounded-md bg-[rgba(90,154,110,0.12)] flex items-center justify-center">
                        <svg className="w-3.5 h-3.5 text-[#5a9a6e]" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M5 13l4 4L19 7" /></svg>
                      </div>
                    ) : (
                      <div className="w-7 h-7 rounded-md bg-[#252320] flex items-center justify-center">
                        <svg className="w-3.5 h-3.5 text-[#6c6a64]" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" /></svg>
                      </div>
                    )}
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-medium text-[#e8e4dc]">{info.name}</span>
                        {isRecommended && <span className="px-1.5 py-0.5 text-[10px] font-medium bg-[rgba(250,249,245,0.04)] text-[#a09d96] rounded-full">Recommended</span>}
                        {status.installed && <span className="px-1.5 py-0.5 text-[10px] font-medium bg-[rgba(90,154,110,0.12)] text-[#5a9a6e] rounded-full">Installed</span>}
                      </div>
                      <p className="text-[11px] text-[#6c6a64] mt-0.5">{info.description}</p>
                    </div>
                  </div>
                  {!status.installed && (
                    <button
                      onClick={() => handleDownload(variantKey)}
                      disabled={downloading !== null}
                      className={`px-3 py-1.5 text-[11px] font-medium rounded-lg transition-colors disabled:opacity-50 ${isDownloading ? 'bg-[#C15F3C]/50 text-white cursor-wait' : 'bg-[#C15F3C] hover:bg-[#A84E2F] text-white'}`}
                    >
                      {isDownloading ? 'Downloading...' : `Download ${info.size}`}
                    </button>
                  )}
                </div>
              </div>
            );
          })}
          <p className="text-[11px] text-[#6c6a64] mt-3">Binaries are stored in your app data folder and used for local inference.</p>
        </div>
      )}
    </div>
  );
}
