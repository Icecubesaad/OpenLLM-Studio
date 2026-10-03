import type { ClusterWorker, ClusterNodeStatus } from '../../lib/types';

interface ClusterOverviewPanelProps {
  workers: ClusterWorker[];
  enabled: boolean;
  onToggleEnabled: () => void;
  onAddWorker: () => void;
  onDiscover: () => void;
}

function statusLabel(status: ClusterNodeStatus): string {
  return status.charAt(0).toUpperCase() + status.slice(1);
}

function statusClasses(status: ClusterNodeStatus): string {
  switch (status) {
    case 'online':
      return 'bg-[#2d3b2d] text-[#5fd3b3] border-[#5fd3b3]/30';
    case 'busy':
      return 'bg-[#3b3028] text-[#d9a66c] border-[#d9a66c]/30';
    case 'offline':
      return 'bg-[#3b2a2a] text-[#c15f5c] border-[#c15f5c]/30';
    default:
      return 'bg-[#243040] text-[#8d9cac] border-[rgba(214,228,243,0.1)]';
  }
}

function backendLabel(backend: string): string {
  switch (backend) {
    case 'apple_metal':
      return 'Apple Metal';
    case 'cpu_only':
      return 'CPU';
    default:
      return backend.charAt(0).toUpperCase() + backend.slice(1);
  }
}

export function ClusterOverviewPanel({
  workers,
  enabled,
  onToggleEnabled,
  onAddWorker,
  onDiscover,
}: ClusterOverviewPanelProps) {
  const totalWorkers = workers.length;
  const totalVram = workers.reduce((sum, w) => sum + w.vramTotalGb, 0);
  const onlineCount = workers.filter((w) => w.status === 'online').length;
  const offlineCount = workers.filter((w) => w.status === 'offline').length;

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-3">
          <h3 className="text-base font-medium text-[#eef3f8]">Connected Workers</h3>
          <span className="rounded-full bg-[rgba(214,228,243,0.08)] px-2 py-0.5 text-xs text-[#8d9cac]">
            {totalWorkers}
          </span>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onDiscover}
            disabled={!enabled}
            className="rounded-lg border border-[rgba(214,228,243,0.1)] px-3 py-1.5 text-xs font-medium text-[#8d9cac] transition-colors hover:bg-[rgba(214,228,243,0.05)] hover:text-[#eef3f8] disabled:cursor-not-allowed disabled:opacity-40"
          >
            Discover on LAN
          </button>
          <button
            type="button"
            onClick={onAddWorker}
            disabled={!enabled}
            className="rounded-lg bg-[#f7a41d] px-3 py-1.5 text-xs font-medium text-[#1b1203] transition-colors hover:bg-[#e0920f] disabled:cursor-not-allowed disabled:opacity-60"
          >
            Add Worker
          </button>
        </div>
      </div>

      <div className="flex items-center justify-between rounded-xl border border-[rgba(214,228,243,0.07)] bg-[#101820] p-4">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-full bg-[rgba(247,164,29,0.15)]">
            <svg
              className="h-5 w-5 text-[#f7a41d]"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <rect x="2" y="2" width="20" height="8" rx="2" />
              <rect x="2" y="14" width="20" height="8" rx="2" />
              <line x1="6" y1="6" x2="6" y2="6" />
              <line x1="6" y1="18" x2="6" y2="18" />
            </svg>
          </div>
          <div>
            <p className="text-sm font-medium text-[#eef3f8]">Cluster Mode</p>
            <p className="text-xs text-[#627181]">
              {enabled
                ? 'Routing inference across connected workers.'
                : 'Turn on to coordinate workers and route inference jobs.'}
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={onToggleEnabled}
          className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors ${enabled ? 'bg-[#f7a41d]' : 'bg-[#3e4a59]'}`}
          aria-pressed={enabled}
          aria-label="Toggle cluster mode"
        >
          <span
            className={`inline-block h-4 w-4 transform rounded-full bg-[#eef3f8] transition-transform ${enabled ? 'translate-x-6' : 'translate-x-1'}`}
          />
        </button>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-xl border border-[rgba(214,228,243,0.07)] bg-[#101820] p-4">
          <p className="text-xs text-[#627181]">Total Workers</p>
          <p className="mt-1 text-2xl font-semibold text-[#eef3f8]">{totalWorkers}</p>
        </div>
        <div className="rounded-xl border border-[rgba(214,228,243,0.07)] bg-[#101820] p-4">
          <p className="text-xs text-[#627181]">Combined VRAM</p>
          <p className="mt-1 text-2xl font-semibold text-[#eef3f8]">{totalVram} GB</p>
        </div>
        <div className="rounded-xl border border-[rgba(214,228,243,0.07)] bg-[#101820] p-4">
          <p className="text-xs text-[#627181]">Online</p>
          <p className="mt-1 text-2xl font-semibold text-[#5fd3b3]">{onlineCount}</p>
        </div>
        <div className="rounded-xl border border-[rgba(214,228,243,0.07)] bg-[#101820] p-4">
          <p className="text-xs text-[#627181]">Offline</p>
          <p className="mt-1 text-2xl font-semibold text-[#c15f5c]">{offlineCount}</p>
        </div>
      </div>

      {workers.length === 0 ? (
        <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-[rgba(214,228,243,0.1)] bg-[#101820] py-12 text-center">
          <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-[rgba(214,228,243,0.05)]">
            <svg
              className="h-6 w-6 text-[#627181]"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <rect x="2" y="2" width="20" height="8" rx="2" />
              <rect x="2" y="14" width="20" height="8" rx="2" />
              <line x1="6" y1="6" x2="6.01" y2="6" />
              <line x1="6" y1="18" x2="6.01" y2="18" />
            </svg>
          </div>
          <p className="text-sm font-medium text-[#d6dfe9]">No workers connected</p>
          <p className="mt-1 max-w-xs text-xs text-[#627181]">
            Add a worker manually or discover nodes on your local network to start
            distributing inference.
          </p>
          <div className="mt-4 flex items-center gap-2">
            <button
              type="button"
              onClick={onDiscover}
              disabled={!enabled}
              className="rounded-lg border border-[rgba(214,228,243,0.1)] px-3 py-1.5 text-xs font-medium text-[#8d9cac] transition-colors hover:bg-[rgba(214,228,243,0.05)] hover:text-[#eef3f8] disabled:cursor-not-allowed disabled:opacity-40"
            >
              Discover on LAN
            </button>
            <button
              type="button"
              onClick={onAddWorker}
              disabled={!enabled}
              className="rounded-lg bg-[#f7a41d] px-3 py-1.5 text-xs font-medium text-[#1b1203] transition-colors hover:bg-[#e0920f] disabled:cursor-not-allowed disabled:opacity-60"
            >
              Add Worker
            </button>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
          {workers.map((worker) => (
            <div
              key={worker.id}
              className="rounded-xl border border-[rgba(214,228,243,0.07)] bg-[#101820] p-4 transition-colors hover:border-[rgba(214,228,243,0.12)]"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium text-[#eef3f8]">
                    {worker.host}:{worker.port}
                  </p>
                  <p className="mt-0.5 text-xs text-[#627181]">
                    {worker.os} · {backendLabel(worker.gpuBackend)}
                  </p>
                </div>
                <span
                  className={`shrink-0 rounded-full border px-2 py-0.5 text-xs font-medium ${statusClasses(worker.status)}`}
                >
                  {statusLabel(worker.status)}
                </span>
              </div>

              <div className="mt-4 grid grid-cols-2 gap-3">
                <div>
                  <p className="text-xs text-[#627181]">VRAM Total</p>
                  <p className="text-sm font-medium text-[#d6dfe9]">
                    {worker.vramTotalGb} GB
                  </p>
                </div>
                <div>
                  <p className="text-xs text-[#627181]">VRAM Free</p>
                  <p className="text-sm font-medium text-[#d6dfe9]">
                    {worker.vramFreeGb} GB
                  </p>
                </div>
              </div>

              <div className="mt-3 flex items-center justify-between border-t border-[rgba(214,228,243,0.07)] pt-3">
                <p className="text-xs text-[#8d9cac]">
                  {worker.loadedModels.length} loaded model
                  {worker.loadedModels.length !== 1 ? 's' : ''}
                </p>
                {worker.loadedModels.length > 0 && (
                  <p className="max-w-[60%] truncate text-xs text-[#627181]">
                    {worker.loadedModels.join(', ')}
                  </p>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
