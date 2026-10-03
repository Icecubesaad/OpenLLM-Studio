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
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="cluster-picker-title"
    >
      <div className="w-full max-w-lg rounded-2xl border border-[rgba(214,228,243,0.1)] bg-[#101820] shadow-[0_24px_60px_rgba(0,0,0,0.6)]">
        <div className="border-b border-[rgba(214,228,243,0.07)] p-5">
          <div className="flex items-start justify-between gap-4">
            <div>
              <h2
                id="cluster-picker-title"
                className="text-base font-medium text-[#eef3f8]"
              >
                Insufficient local VRAM
              </h2>
              <p className="mt-1 text-xs text-[#8d9cac]">
                {modelId} needs ~{formatVramGb(estimatedVramGb)} of VRAM.
              </p>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg p-1 text-[#627181] hover:bg-[rgba(214,228,243,0.05)] hover:text-[#eef3f8] transition-colors"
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
            <div className="rounded-xl border border-[rgba(247,164,29,0.3)] bg-[rgba(247,164,29,0.08)] p-4">
              <p className="text-sm text-[#d6dfe9]">
                Cluster mode is currently disabled.
              </p>
              <p className="mt-1 text-xs text-[#8d9cac]">
                Enable cluster mode in Settings &gt; Cluster to offload models across workers.
              </p>
            </div>
          )}

          {error && (
            <div className="rounded-xl border border-[rgba(247,164,29,0.3)] bg-[rgba(247,164,29,0.08)] p-4">
              <p className="text-xs text-[#e0704e]">{error}</p>
            </div>
          )}

          {isLoading ? (
            <div className="flex items-center justify-center py-8">
              <div className="h-5 w-5 animate-spin rounded-full border-2 border-[#f7a41d] border-t-transparent" />
            </div>
          ) : (
            <>
              <div className="rounded-xl border border-[rgba(214,228,243,0.07)] bg-[#151e27] p-4">
                <div className="flex items-center justify-between">
                  <span className="text-xs text-[#8d9cac]">
                    Combined free cluster VRAM
                  </span>
                  <span
                    className={`text-sm font-semibold ${
                      hasEnoughVram ? 'text-[#5fd3b3]' : 'text-[#c15f5c]'
                    }`}
                  >
                    {formatVramGb(totalFreeVramGb)}
                  </span>
                </div>
                <div className="mt-2 h-1.5 w-full rounded-full bg-[#101820] overflow-hidden">
                  <div
                    className={`h-full rounded-full transition-all ${
                      hasEnoughVram ? 'bg-[#5fd3b3]' : 'bg-[#c15f5c]'
                    }`}
                    style={{
                      width: `${Math.min(
                        (totalFreeVramGb / Math.max(estimatedVramGb, 1)) * 100,
                        100
                      )}%`,
                    }}
                  />
                </div>
                <p className="mt-2 text-[11px] text-[#627181]">
                  Required: {formatVramGb(estimatedVramGb)} · Online workers:{' '}
                  {onlineWorkers.length}
                </p>
              </div>

              {onlineWorkers.length > 0 ? (
                <div className="space-y-2">
                  <h3 className="text-xs font-medium uppercase tracking-wider text-[#627181]">
                    Online workers
                  </h3>
                  <div className="max-h-48 space-y-2 overflow-y-auto pr-1">
                    {onlineWorkers.map((worker) => (
                      <div
                        key={worker.id}
                        className="flex items-center justify-between rounded-lg border border-[rgba(214,228,243,0.05)] bg-[#151e27] p-3"
                      >
                        <div className="min-w-0">
                          <p className="truncate text-sm text-[#d6dfe9]">
                            {worker.host}:{worker.port}
                          </p>
                          <p className="text-[11px] text-[#627181]">
                            {worker.gpuBackend} · {worker.vramTotalGb} GB total
                          </p>
                        </div>
                        <span className="shrink-0 text-xs font-medium text-[#5fd3b3]">
                          {formatVramGb(worker.vramFreeGb)} free
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              ) : (
                <div className="rounded-xl border border-dashed border-[rgba(214,228,243,0.1)] bg-[#151e27] p-6 text-center">
                  <p className="text-sm text-[#d6dfe9]">No online workers</p>
                  <p className="mt-1 text-xs text-[#627181]">
                    Add or discover workers to distribute this model.
                  </p>
                </div>
              )}

              {!hasEnoughVram && onlineWorkers.length > 0 && (
                <div className="rounded-xl border border-[rgba(247,164,29,0.2)] bg-[rgba(247,164,29,0.06)] p-4">
                  <p className="text-sm text-[#d6dfe9]">
                    Not enough cluster VRAM
                  </p>
                  <p className="mt-1 text-xs text-[#8d9cac]">
                    The combined free VRAM of online workers is less than the
                    estimated model size. Loading may fail or run very slowly.
                  </p>
                </div>
              )}
            </>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-[rgba(214,228,243,0.07)] p-5">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-[rgba(214,228,243,0.1)] px-4 py-2 text-xs font-medium text-[#8d9cac] transition-colors hover:bg-[rgba(214,228,243,0.05)] hover:text-[#eef3f8]"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleConfirm}
            disabled={!hasEnoughVram || !clusterEnabled || isLoading}
            className="rounded-lg bg-[#f7a41d] px-4 py-2 text-xs font-medium text-[#1b1203] transition-colors hover:bg-[#e0920f] disabled:cursor-not-allowed disabled:opacity-50"
          >
            Load across cluster
          </button>
        </div>
      </div>
    </div>
  );
}
