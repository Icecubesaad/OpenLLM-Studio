import { useEffect, useRef, useState } from 'react';
import { useModels } from '../hooks/useModels';
import { useModelDelete } from '../hooks/useModelDelete';
import { useHfDownload } from '../hooks/useHfDownload';
import { useAppStore } from '../store/appStore';
import { listModels } from '../lib/tauri';
import { ErrorBanner } from './ErrorBanner';
import { DownloadQueue } from './DownloadQueue';
import { formatBytes, parseQuantizationType } from '../lib/utils';
import { formatGb, memoryBudget } from '../lib/machineFit';
import type { HardwareInfo, Model } from '../lib/types';

type Fit = { tone: 'good' | 'warn' | 'bad'; label: string };

/** Compares a model file's size to the memory this computer can give it. */
function fitFor(model: Model, hardware: HardwareInfo | null): Fit | null {
  if (!hardware) return null;
  const needGb = (model.size / 1024 ** 3) * 1.15; // weights plus working memory
  const budget = memoryBudget(hardware);
  if (needGb <= budget.gb) {
    return { tone: 'good', label: budget.kind === 'gpu' ? 'Fits in GPU memory' : 'Fits in memory' };
  }
  if (needGb <= hardware.ram_gb * 0.8) return { tone: 'warn', label: 'Runs on CPU, slower' };
  return { tone: 'bad', label: `Needs about ${formatGb(needGb)}, more than this computer has` };
}

const TONE_CLASS: Record<Fit['tone'], string> = {
  good: 'text-signal',
  warn: 'text-warning',
  bad: 'text-ink-soft',
};

export function MyLibrary({ active = true }: { active?: boolean }) {
  const { installedModels, isLoading, error, refreshModels } = useModels();
  const { deleteModel, error: deleteError } = useModelDelete(refreshModels);
  const { downloads, pauseDownload, resumeDownload, cancelDownload } = useHfDownload();
  const hardware = useAppStore((s) => s.hardwareInfo);
  const setInstalledModels = useAppStore((s) => s.setInstalledModels);
  const [pendingDelete, setPendingDelete] = useState<string | null>(null);

  // The page stays mounted while hidden; catch up quietly when it is shown again.
  const wasActive = useRef(active);
  useEffect(() => {
    if (active && !wasActive.current) {
      listModels().then(setInstalledModels).catch(() => {});
    }
    wasActive.current = active;
  }, [active, setInstalledModels]);

  const handleUseInChat = (modelName: string) => {
    try { localStorage.setItem('selected-model', modelName); } catch { /* storage unavailable */ }
    window.dispatchEvent(new CustomEvent('navigate-to-chat', { detail: { model: modelName } }));
  };

  const handlePause = (name: string) => pauseDownload(name).catch(() => {});
  const handleResume = (name: string) => resumeDownload(name).catch(() => {});
  const handleCancel = (name: string) => cancelDownload(name).catch(() => {});

  if (isLoading && installedModels.length === 0) {
    return (
      <div className="flex h-full items-center justify-center" role="status">
        <p className="text-[13px] text-ink-muted">Loading your models…</p>
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      {(error || deleteError) && (
        <div className="mx-auto w-full max-w-5xl px-8 pt-6">
          <ErrorBanner message={error || deleteError || ''} onRetry={refreshModels} />
        </div>
      )}

      {downloads.size > 0 && (
        <div className="mx-auto w-full max-w-5xl px-8 pt-6">
          <DownloadQueue downloads={downloads} onPause={handlePause} onResume={handleResume} onCancel={handleCancel} />
        </div>
      )}

      {installedModels.length === 0 ? (
        <div className="flex flex-1 items-center justify-center px-8 py-12">
          <div className="w-full max-w-[540px] text-center">
            <h2 className="text-[24px] font-semibold leading-snug tracking-[-0.02em] text-ink">
              No models installed
            </h2>
            <p className="mx-auto mt-3 max-w-[46ch] text-[14px] leading-relaxed text-ink-muted">
              Download an open model to run it here, offline. The wizard suggests models that fit this computer.
            </p>
            <div className="mt-7 border-t border-canvas-hairline pt-6">
              <button
                type="button"
                onClick={() => window.dispatchEvent(new CustomEvent('openllm:show-model-search'))}
                className="rounded-[8px] border border-canvas-hairline bg-transparent px-5 py-2.5 text-[14px] font-medium text-ink transition-colors hover:border-coral hover:bg-canvas-elevated focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-coral motion-reduce:transition-none"
              >
                Search Hugging Face
              </button>
            </div>
          </div>
        </div>
      ) : (
        <section aria-label="Installed models" className="mx-auto w-full max-w-5xl px-8 py-8">
          <div className="hidden grid-cols-[minmax(0,1fr)_88px_minmax(0,220px)_auto] gap-x-4 border-b border-canvas-hairline pb-2 text-[12px] text-ink-faint md:grid">
            <span>Model</span>
            <span className="text-right">Size</span>
            <span>Fit for this computer</span>
            <span className="w-[152px]" />
          </div>
          <ul>
            {installedModels.map((model) => {
              const quant = parseQuantizationType(model.name);
              const fit = fitFor(model, hardware);
              const modified = new Date(model.modified_at);
              const confirming = pendingDelete === model.name;
              return (
                <li
                  key={model.name}
                  className="grid grid-cols-1 items-center gap-x-4 gap-y-2 border-b border-canvas-hairline py-3.5 md:grid-cols-[minmax(0,1fr)_88px_minmax(0,220px)_auto]"
                >
                  <div className="min-w-0">
                    <p className="truncate font-mono text-[13px] text-ink" title={model.name}>{model.name}</p>
                    <p className="mt-0.5 flex flex-wrap items-center gap-x-3 text-[12px] text-ink-faint">
                      {quant && <span className="font-mono">{quant}</span>}
                      {model.source === 'external' && <span>External folder</span>}
                      {!Number.isNaN(modified.getTime()) && <span>Added {modified.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}</span>}
                    </p>
                  </div>
                  <p className="font-mono text-[12px] tabular-nums text-ink-soft md:text-right">{formatBytes(model.size)}</p>
                  <p className={`text-[12px] ${fit ? TONE_CLASS[fit.tone] : 'text-ink-faint'}`}>{fit ? fit.label : ''}</p>
                  <div className="flex items-center justify-start gap-4 md:w-[152px] md:justify-end">
                    {confirming ? (
                      <>
                        <button
                          type="button"
                          onClick={() => { setPendingDelete(null); void deleteModel(model.name); }}
                          className="text-[12px] font-medium text-ink transition-colors hover:text-ink-soft"
                          autoFocus
                        >
                          Delete file
                        </button>
                        <button
                          type="button"
                          onClick={() => setPendingDelete(null)}
                          className="text-[12px] text-ink-muted transition-colors hover:text-ink"
                        >
                          Cancel
                        </button>
                      </>
                    ) : (
                      <>
                        {model.source !== 'external' && (
                          <button
                            type="button"
                            onClick={() => setPendingDelete(model.name)}
                            aria-label={`Delete ${model.name}`}
                            className="text-[12px] text-ink-faint transition-colors hover:text-ink-soft"
                          >
                            Delete
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => handleUseInChat(model.name)}
                          className="text-[12px] font-medium text-ink transition-colors hover:text-ink-soft"
                        >
                          Use in chat
                        </button>
                      </>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </div>
  );
}
