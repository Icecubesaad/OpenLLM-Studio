import type { ClusterWorker, ClusterNodeStatus } from '../../lib/types';
import { Button, EmptyState, Section, SettingsGroup, StatStrip, StatusPill, cx } from '../settings/SettingsKit';

interface ClusterOverviewPanelProps {
  workers: ClusterWorker[];
  enabled: boolean;
  loading?: boolean;
  onToggleEnabled: () => void;
  onAddWorker: () => void;
  onDiscover: () => void;
  onRemoveWorker?: (worker: ClusterWorker) => void;
}

type Tone = 'ok' | 'warn' | 'danger' | 'neutral';

function statusTone(status: ClusterNodeStatus): Tone {
  if (status === 'online') return 'ok';
  if (status === 'busy') return 'warn';
  if (status === 'offline') return 'danger';
  return 'neutral';
}

function statusLabel(status: ClusterNodeStatus): string {
  return status.charAt(0).toUpperCase() + status.slice(1);
}

function backendLabel(backend: string): string {
  switch (backend) {
    case 'apple_metal':
      return 'Apple Metal';
    case 'cpu_only':
      return 'CPU';
    case 'nvidia':
      return 'NVIDIA';
    case 'amd':
      return 'AMD';
    case 'intel':
      return 'Intel';
    default:
      return backend.charAt(0).toUpperCase() + backend.slice(1);
  }
}

export function ClusterOverviewPanel({ workers, enabled, loading, onToggleEnabled, onAddWorker, onDiscover, onRemoveWorker }: ClusterOverviewPanelProps) {
  const totalWorkers = workers.length;
  const totalVram = workers.reduce((sum, w) => sum + w.vramTotalGb, 0);
  const onlineCount = workers.filter((w) => w.status === 'online').length;
  const offlineCount = workers.filter((w) => w.status === 'offline').length;

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 border-y border-[rgba(214,228,243,0.07)] py-4">
        <div className="min-w-0 flex-1 basis-[260px]">
          <p className="text-[13px] font-medium text-[#d6dfe9]">Use the cluster</p>
          <p className="mt-0.5 text-[12px] leading-relaxed text-[#8d9cac]">
            {enabled ? 'Routing inference across connected workers.' : 'Turn on to coordinate workers and route inference jobs.'}
          </p>
        </div>
        <button
          type="button"
          onClick={onToggleEnabled}
          aria-pressed={enabled}
          aria-label="Toggle cluster mode"
          className={cx(
            'relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors focus-visible:rounded-full motion-reduce:transition-none',
            enabled ? 'border-[#f7a41d] bg-[#f7a41d]' : 'border-[rgba(214,228,243,0.16)] bg-[#1c2733]',
          )}
        >
          <span
            aria-hidden="true"
            className={cx(
              'inline-block h-3.5 w-3.5 rounded-full transition-transform motion-reduce:transition-none',
              enabled ? 'translate-x-[18px] bg-[#1b1203]' : 'translate-x-[3px] bg-[#8d9cac]',
            )}
          />
        </button>
      </div>

      <div className="mt-6">
        <StatStrip
          items={[
            { label: 'Workers', value: totalWorkers },
            { label: 'Combined VRAM', value: `${totalVram} GB` },
            { label: 'Online', value: onlineCount },
            { label: 'Offline', value: offlineCount },
          ]}
        />
      </div>

      <Section
        id="workers"
        title="Connected Workers"
        description={enabled ? `${totalWorkers} ${totalWorkers === 1 ? 'node' : 'nodes'} in this cluster.` : 'Turn on cluster mode above to add or scan for workers.'}
        action={
          <>
            <Button onClick={onDiscover} disabled={!enabled} loading={loading}>
              Discover on LAN
            </Button>
            <Button variant="primary" onClick={onAddWorker} disabled={!enabled}>
              Add Worker
            </Button>
          </>
        }
      >
        {workers.length === 0 ? (
          <div className="rounded-[10px] border border-dashed border-[rgba(214,228,243,0.12)]">
            <EmptyState
              title="No workers connected"
              description="Add a worker by address, or scan your local network, to start distributing inference."
            />
          </div>
        ) : (
          <SettingsGroup>
            {workers.map((worker) => {
              const freeRatio = worker.vramTotalGb > 0 ? Math.min(1, Math.max(0, worker.vramFreeGb / worker.vramTotalGb)) : 0;
              return (
                <div key={worker.id} className="border-t border-[rgba(214,228,243,0.07)] py-4 first:border-t-0">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 flex-1 basis-[240px]">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="font-mono text-[13px] text-[#eef3f8]">
                          {worker.host}:{worker.port}
                        </p>
                        <StatusPill tone={statusTone(worker.status)}>{statusLabel(worker.status)}</StatusPill>
                      </div>
                      <p className="mt-0.5 text-[12px] text-[#8d9cac]">
                        {worker.os}, {backendLabel(worker.gpuBackend)}
                      </p>
                    </div>
                    {onRemoveWorker && (
                      <Button variant="ghost" size="sm" onClick={() => onRemoveWorker(worker)} aria-label={`Remove ${worker.host}:${worker.port}`}>
                        Remove
                      </Button>
                    )}
                  </div>
                  <div className="mt-3 grid gap-x-8 gap-y-3 sm:grid-cols-2">
                    <div>
                      <div className="mb-1.5 flex items-baseline justify-between text-[12px]">
                        <span className="text-[#8d9cac]">VRAM free</span>
                        <span className="font-mono tabular-nums text-[#d6dfe9]">
                          {worker.vramFreeGb} of {worker.vramTotalGb} GB
                        </span>
                      </div>
                      <div
                        className="h-1.5 overflow-hidden rounded-full bg-[rgba(214,228,243,0.1)]"
                        role="meter"
                        aria-label="Free VRAM"
                        aria-valuemin={0}
                        aria-valuemax={worker.vramTotalGb}
                        aria-valuenow={worker.vramFreeGb}
                      >
                        <div className="h-full rounded-full bg-[#5fd3b3]" style={{ width: `${freeRatio * 100}%` }} />
                      </div>
                    </div>
                    <div className="text-[12px]">
                      <p className="text-[#8d9cac]">
                        {worker.loadedModels.length} loaded model{worker.loadedModels.length !== 1 ? 's' : ''}
                      </p>
                      {worker.loadedModels.length > 0 && <p className="mt-0.5 break-words font-mono text-[#d6dfe9]">{worker.loadedModels.join(', ')}</p>}
                    </div>
                  </div>
                </div>
              );
            })}
          </SettingsGroup>
        )}
      </Section>
    </div>
  );
}
