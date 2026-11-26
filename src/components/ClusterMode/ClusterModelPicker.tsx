import { useEffect, useMemo, useState } from 'react';
import type { ClusterWorker } from '../../lib/types';
import { getClusterStatus, listClusterWorkers } from '../../lib/tauri';
import { formatVramGb } from '../../lib/modelSize';

interface ClusterModelPickerProps {
  modelId: string;
  estimatedVramGb: number;
  isOpen: boolean;
  onClose: () => void;
  onConfirm: (options: { cluster: boolean }) => void;
}

export function ClusterModelPicker({
  modelId,
  estimatedVramGb,
  isOpen,
  onClose,
  onConfirm,
}: ClusterModelPickerProps) {
  const [workers, setWorkers] = useState<ClusterWorker[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [clusterEnabled, setClusterEnabled] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) {
      setWorkers([]);
      setError(null);
      return;
    }

    let cancelled = false;
    setIsLoading(true);

    const load = async () => {
      try {
        const [status, workerList] = await Promise.all([
          getClusterStatus(),
          listClusterWorkers(),
        ]);
        if (cancelled) return;
        setClusterEnabled(status.enabled);
        setWorkers(workerList);
      } catch (err) {
        if (cancelled) return;
        const message = err instanceof Error ? err.message : String(err);
        setError(`Failed to load cluster workers: ${message}`);
      } finally {
        if (!cancelled) {
          setIsLoading(false);
        }
      }
    };

    void load();

    return () => {
      cancelled = true;
    };
  }, [isOpen]);

  const onlineWorkers = useMemo(
    () => workers.filter((w) => w.status === 'online'),
    [workers]
  );

  const totalFreeVramGb = useMemo(
    () => onlineWorkers.reduce((sum, w) => sum + w.vramFreeGb, 0),
    [onlineWorkers]
  );

  const hasEnoughVram = totalFreeVramGb >= estimatedVramGb;

  const handleConfirm = () => {
    onConfirm({ cluster: true });
  };

  if (!isOpen) {
    return null;
  }

  return (
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black/60 p-4 "
      role="dialog"
      aria-modal="true"
      aria-labelledby="cluster-picker-title"
    >
      <div className="w-full max-w-lg rounded-2xl border border-hairline-strong bg-canvas-raised shadow-glow-sm">
        <div className="border-b border-canvas-hairline p-5">
          <div className="flex items-start justify-between gap-4">
            <div>
              <h2
                id="cluster-picker-title"
                className="text-base font-medium text-ink"
              >
                Insufficient local VRAM
              </h2>
              <p className="mt-1 text-xs text-ink-muted">
                {modelId} needs ~{formatVramGb(estimatedVramGb)} of VRAM.
              </p>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg p-1 text-ink-faint hover:bg-canvas-hairline hover:text-ink transition-colors"
              aria-label="Close"
            >
              <svg
                className="h-4 w-4"
                fill="none"
                stroke="currentColor"
                viewBox="0 0 24 24"
                strokeWidth={2}
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M6 18L18 6M6 6l12 12"
                />
              </svg>
            </button>
          </div>
        </div>

        <div className="p-5 space-y-5">
          {!clusterEnabled && (
            <div className="rounded-xl border border-coral-tint bg-coral-tint p-4">
              <p className="text-sm text-ink-soft">
                Cluster mode is currently disabled.
              </p>
              <p className="mt-1 text-xs text-ink-muted">
                Enable cluster mode in Settings &gt; Cluster to offload models across workers.
              </p>
            </div>
          )}

          {error && (
            <div className="rounded-xl border border-coral-tint bg-coral-tint p-4">
              <p className="text-xs text-coral">{error}</p>
            </div>
          )}

          {isLoading ? (
            <div className="flex items-center justify-center py-8">
              <div className="h-5 w-5 animate-spin rounded-full border-2 border-coral border-t-transparent" />
            </div>
          ) : (
            <>
              <div className="rounded-xl border border-canvas-hairline bg-canvas-surface p-4">
                <div className="flex items-center justify-between">
                  <span className="text-xs text-ink-muted">
                    Combined free cluster VRAM
                  </span>
                  <span
                    className={`text-sm font-semibold ${
                      hasEnoughVram ? 'text-signal' : 'text-coral'
                    }`}
                  >
                    {formatVramGb(totalFreeVramGb)}
                  </span>
                </div>
                <div className="mt-2 h-1.5 w-full rounded-full bg-canvas-raised overflow-hidden">
                  <div
                    className={`h-full rounded-full transition-[width] duration-150 motion-reduce:transition-none ${
                      hasEnoughVram ? 'bg-signal' : 'bg-coral'
                    }`}
                    style={{
                      width: `${Math.min(
                        (totalFreeVramGb / Math.max(estimatedVramGb, 1)) * 100,
                        100
                      )}%`,
                    }}
                  />
                </div>
                <p className="mt-2 text-[11px] text-ink-faint">
                  Required: {formatVramGb(estimatedVramGb)} · Online workers:{' '}
                  {onlineWorkers.length}
                </p>
              </div>

              {onlineWorkers.length > 0 ? (
                <div className="space-y-2">
                  <h3 className="text-xs font-medium text-ink-muted">
                    Online workers
                  </h3>
                  <div className="max-h-48 space-y-2 overflow-y-auto pr-1">
                    {onlineWorkers.map((worker) => (
                      <div
                        key={worker.id}
                        className="flex items-center justify-between rounded-lg border border-canvas-hairline bg-canvas-surface p-3"
                      >
                        <div className="min-w-0">
                          <p className="truncate text-sm text-ink-soft">
                            {worker.host}:{worker.port}
                          </p>
                          <p className="text-[11px] text-ink-faint">
                            {worker.gpuBackend} · {worker.vramTotalGb} GB total
                          </p>
                        </div>
                        <span className="shrink-0 text-xs font-medium text-signal">
                          {formatVramGb(worker.vramFreeGb)} free
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              ) : (
                <div className="rounded-xl border border-dashed border-hairline-strong bg-canvas-surface p-6 text-center">
                  <p className="text-sm text-ink-soft">No online workers</p>
                  <p className="mt-1 text-xs text-ink-faint">
                    Add or discover workers to distribute this model.
                  </p>
                </div>
              )}

              {!hasEnoughVram && onlineWorkers.length > 0 && (
                <div className="rounded-xl border border-coral-tint bg-coral-tint p-4">
                  <p className="text-sm text-ink-soft">
                    Not enough cluster VRAM
                  </p>
                  <p className="mt-1 text-xs text-ink-muted">
                    The combined free VRAM of online workers is less than the
                    estimated model size. Loading may fail or run very slowly.
                  </p>
                </div>
              )}
            </>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-canvas-hairline p-5">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-hairline-strong px-4 py-2 text-xs font-medium text-ink-muted transition-colors hover:bg-canvas-hairline hover:text-ink"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleConfirm}
            disabled={!hasEnoughVram || !clusterEnabled || isLoading}
            className="rounded-lg bg-coral px-4 py-2 text-xs font-medium text-ink transition-colors hover:bg-coral-strong disabled:cursor-not-allowed disabled:opacity-50"
          >
            Load across cluster
          </button>
        </div>
      </div>
    </div>
  );
}
