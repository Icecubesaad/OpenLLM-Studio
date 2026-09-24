import { useState, useEffect } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { SettingsGroup, SettingsRow, GroupHeader } from './settings/SettingsKit';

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
    <div>
      <GroupHeader
        eyebrow="runtime"
        title="Runtime Engine"
        hint={`${installedCount} backend${installedCount !== 1 ? 's' : ''} installed`}
        action={
          <button
            onClick={() => setExpanded(!expanded)}
            className="h-9 px-4 bg-[#252320] hover:bg-[#2A2A30] border border-[rgba(250,249,245,0.07)] text-[#e8e4dc] rounded-lg text-xs font-medium transition-colors"
          >
            {expanded ? 'Collapse' : 'Manage backends'}
          </button>
        }
      />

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
        <SettingsGroup>
          {statuses.map((status) => {
            const variantKey = extractVariantKey(status.variant);
            const info = VARIANT_LABELS[variantKey] || { name: variantKey, description: '', size: '' };
            const isRecommended = variantKey === recommended;
            const isDownloading = downloading === variantKey;

            return (
              <SettingsRow
                key={variantKey}
                title={
                  <span className="flex items-center gap-2">
                    <span
                      className={`h-1.5 w-1.5 rounded-full ${status.installed ? 'bg-[#5a9a6e]' : 'bg-[#4a4844]'}`}
                    />
                    {info.name}
                    {isRecommended && <span className="px-1.5 py-0.5 text-[10px] font-medium bg-[rgba(250,249,245,0.04)] text-[#a09d96] rounded-full">Recommended</span>}
                  </span>
                }
                description={info.description}
              >
                {status.installed ? (
                  <span className="text-[11px] font-mono text-[#5a9a6e]">installed</span>
                ) : (
                  <button
                    onClick={() => handleDownload(variantKey)}
                    disabled={downloading !== null}
                    className={`h-8 px-3 text-[11px] font-medium rounded-lg transition-colors disabled:opacity-50 ${isDownloading ? 'bg-[#C15F3C]/50 text-white cursor-wait' : 'bg-[#C15F3C] hover:bg-[#A84E2F] text-white'}`}
                  >
                    {isDownloading ? 'Downloading…' : `Download ${info.size}`}
                  </button>
                )}
              </SettingsRow>
            );
          })}
          <p className="text-[11px] text-[#6c6a64] px-5 py-3">Binaries are stored in your app data folder and used for local inference.</p>
        </SettingsGroup>
      )}
    </div>
  );
}
