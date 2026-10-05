import { useState, useEffect, useCallback } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { Button, Notice, Section, SettingsGroup, SettingsRow, StatusPill, errorMessage } from './settings/SettingsKit';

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
  Cpu: { name: 'CPU only', description: 'Runs on any machine, no GPU needed. Slowest option.', size: '~120 MB' },
  Cuda12_4: { name: 'NVIDIA GPU (CUDA 12.4)', description: 'For NVIDIA cards with recent drivers.', size: '~200 MB' },
  Cuda13_1: { name: 'NVIDIA GPU (CUDA 13.1)', description: 'For the newest NVIDIA cards and drivers.', size: '~200 MB' },
  Vulkan: { name: 'Vulkan (AMD and others)', description: 'Cross-platform GPU acceleration, including AMD cards.', size: '~180 MB' },
  Sycl: { name: 'Intel GPU (SYCL)', description: 'For Intel Arc and Xe graphics.', size: '~220 MB' },
  Metal: { name: 'Apple Metal', description: 'For Apple Silicon Macs.', size: '~150 MB' },
};

function extractVariantKey(variant: unknown): string {
  if (typeof variant === 'string') return variant;
  if (typeof variant === 'object' && variant !== null) return Object.keys(variant)[0] || 'Unknown';
  return 'Unknown';
}

export function RuntimeSection() {
  const [statuses, setStatuses] = useState<BinaryStatus[] | null>(null);
  const [recommended, setRecommended] = useState('');
  const [downloading, setDownloading] = useState<string | null>(null);
  const [progress, setProgress] = useState<DownloadProgress | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    try {
      const [rec, stats] = await Promise.all([
        invoke<unknown>('get_recommended_binary'),
        invoke<BinaryStatus[]>('get_binary_statuses'),
      ]);
      setRecommended(extractVariantKey(rec));
      setStatuses(stats.map((s) => ({ ...s, variant: extractVariantKey(s.variant) })));
      setError(null);
    } catch (e) {
      setError(`Couldn’t read which runtimes are installed: ${errorMessage(e)}`);
      setStatuses((prev) => prev ?? []);
    }
  }, []);

  useEffect(() => {
    void loadData();
    let unlisten: (() => void) | null = null;
    let disposed = false;
    listen<DownloadProgress>('binary-download-progress', (e) => setProgress(e.payload))
      .then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      })
      .catch(() => undefined);
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [loadData]);

  async function handleDownload(variantKey: string) {
    setDownloading(variantKey);
    setError(null);
    try {
      await invoke('download_binary', { variant: variantKey });
      await loadData();
    } catch (e) {
      setError(`Download failed: ${errorMessage(e)}. Check your connection and try again.`);
    } finally {
      setDownloading(null);
      setProgress(null);
    }
  }

  const installedCount = statuses?.filter((s) => s.installed).length ?? 0;

  return (
    <Section
      id="runtime-engine"
      icon="server"
      title="Runtime engines"
      description={`The llama.cpp builds Studio uses to run models. Install the one that matches your GPU. ${statuses ? `${installedCount} installed.` : ''}`}
    >
      {error && (
        <div className="mb-4">
          <Notice
            tone="danger"
            action={
              !downloading && (
                <Button size="sm" onClick={() => void loadData()}>
                  Try again
                </Button>
              )
            }
          >
            {error}
          </Notice>
        </div>
      )}

      {statuses === null && (
        <div className="space-y-2" data-testid="runtime-loading" role="status" aria-label="Loading runtime engines">
          {[0, 1, 2].map((i) => (
            <div key={i} className="h-14 animate-pulse rounded-2xl bg-[rgba(250,249,245,0.05)] motion-reduce:animate-none" />
          ))}
        </div>
      )}

      {downloading && progress && (
        <div className="mb-4 rounded-2xl border border-[rgba(193,95,60,0.22)] bg-[rgba(193,95,60,0.06)] p-4">
          <div className="mb-2.5 flex justify-between text-[13px]">
            <span className="font-medium text-[#e8e4dc]">{VARIANT_LABELS[downloading]?.name || downloading}</span>
            <span className="font-mono tabular-nums text-[#a09d96]">{progress.percentage.toFixed(0)}%</span>
          </div>
          <div
            role="progressbar"
            aria-label={`Downloading ${VARIANT_LABELS[downloading]?.name || downloading}`}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(progress.percentage)}
            className="h-2 overflow-hidden rounded-full bg-[rgba(14,14,13,0.7)] shadow-[inset_0_1px_2px_rgba(0,0,0,0.4)]"
          >
            <div className="h-full rounded-full bg-[linear-gradient(90deg,#c15f3c,#d47a5a)] transition-[width] duration-300 motion-reduce:transition-none" style={{ width: `${progress.percentage}%` }} />
          </div>
        </div>
      )}

      {statuses !== null && statuses.length > 0 && (
        <SettingsGroup>
          {statuses.map((status) => {
            const variantKey = extractVariantKey(status.variant);
            const info = VARIANT_LABELS[variantKey] || { name: variantKey, description: '', size: '' };
            const isRecommended = variantKey === recommended;
            const isDownloading = downloading === variantKey;
            return (
              <SettingsRow
                key={variantKey}
                title={info.name}
                badge={isRecommended ? <StatusPill tone="accent">Recommended for you</StatusPill> : undefined}
                description={info.description}
              >
                {status.installed ? (
                  <StatusPill tone="ok">Installed</StatusPill>
                ) : (
                  <Button
                    size="sm"
                    variant={isRecommended ? 'primary' : 'secondary'}
                    onClick={() => void handleDownload(variantKey)}
                    disabled={downloading !== null && !isDownloading}
                    loading={isDownloading}
                  >
                    {isDownloading ? 'Downloading…' : `Download${info.size ? ` ${info.size}` : ''}`}
                  </Button>
                )}
              </SettingsRow>
            );
          })}
        </SettingsGroup>
      )}
    </Section>
  );
}
