import { useEffect, useState, useCallback } from 'react';
import type { ClusterWorker } from '../../lib/types';
import { getClusterStatus, listClusterWorkers, discoverClusterWorkers, setClusterModeEnabled, removeClusterWorker } from '../../lib/tauri';
import { ClusterOverviewPanel } from './ClusterOverviewPanel';
import { ClusterMetricsDashboard } from './ClusterMetricsDashboard';
import { AddWorkerModal } from './AddWorkerModal';
import { ClusterSecurityPanel } from './ClusterSecurityPanel';
import { Button, ConfirmDialog, Notice, PageHeader, cx, errorMessage } from '../settings/SettingsKit';

type ClusterSubTab = 'workers' | 'metrics' | 'security';

const subTabs: { id: ClusterSubTab; label: string }[] = [
  { id: 'workers', label: 'Workers' },
  { id: 'metrics', label: 'Metrics' },
  { id: 'security', label: 'Security' },
];

const COACHMARK_KEY = 'cluster-mode-coachmark-dismissed';

export function ClusterModePanel() {
  const [enabled, setEnabled] = useState(false);
  const [workers, setWorkers] = useState<ClusterWorker[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activeSubTab, setActiveSubTab] = useState<ClusterSubTab>('workers');
  const [isAddModalOpen, setIsAddModalOpen] = useState(false);
  const [showCoachmark, setShowCoachmark] = useState(false);
  const [pendingRemove, setPendingRemove] = useState<ClusterWorker | null>(null);
  const [removing, setRemoving] = useState(false);

  const loadClusterState = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    try {
      const [status, workerList] = await Promise.all([getClusterStatus(), listClusterWorkers()]);
      setEnabled(status.enabled);
      setWorkers(workerList ?? []);
    } catch (e) {
      setError(`Couldn’t read the cluster: ${errorMessage(e)}`);
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadClusterState();
  }, [loadClusterState]);

  const handleToggleEnabled = useCallback(async () => {
    const next = !enabled;
    setEnabled(next);
    setError(null);
    try {
      await setClusterModeEnabled(next);
    } catch (e) {
      setEnabled((prev) => !prev);
      setError(`Couldn’t turn cluster mode ${next ? 'on' : 'off'}: ${errorMessage(e)}`);
    }
  }, [enabled]);

  const handleDiscover = useCallback(async () => {
    if (!enabled) return;
    setIsLoading(true);
    setError(null);
    try {
      setWorkers(await discoverClusterWorkers());
    } catch (e) {
      setError(`The scan didn’t finish: ${errorMessage(e)}`);
    } finally {
      setIsLoading(false);
    }
  }, [enabled]);

  const handleWorkerAdded = useCallback(async () => {
    try {
      setWorkers(await listClusterWorkers());
    } catch (e) {
      setError(`The worker connected, but the list didn’t refresh: ${errorMessage(e)}`);
    }
  }, []);

  const handleRemove = async () => {
    if (!pendingRemove) return;
    setRemoving(true);
    try {
      await removeClusterWorker(pendingRemove.id);
      setWorkers((prev) => prev.filter((w) => w.id !== pendingRemove.id));
    } catch (e) {
      setError(`Couldn’t remove ${pendingRemove.host}: ${errorMessage(e)}`);
    } finally {
      setRemoving(false);
      setPendingRemove(null);
    }
  };

  useEffect(() => {
    try {
      setShowCoachmark(localStorage.getItem(COACHMARK_KEY) !== 'true');
    } catch {
      setShowCoachmark(true);
    }
  }, []);

  const dismissCoachmark = useCallback(() => {
    setShowCoachmark(false);
    try {
      localStorage.setItem(COACHMARK_KEY, 'true');
    } catch {
      // Storage can be unavailable; the tip just shows again next time.
    }
  }, []);

  return (
    <div>
      <PageHeader title="Cluster Mode" description="Distribute inference across multiple worker nodes on your network, so large models can use more than one GPU." />

      {showCoachmark && (
        <div className="mb-5">
          <Notice
            tone="info"
            title="How it works"
            action={
              <Button variant="ghost" size="sm" onClick={dismissCoachmark} aria-label="Dismiss cluster mode coachmark">
                Got it
              </Button>
            }
          >
            Turn cluster mode on, then add a worker by scanning your network or entering its address. Workers appear below once they connect.
          </Notice>
        </div>
      )}

      {error && (
        <div className="mb-5">
          <Notice
            tone="danger"
            action={
              <Button size="sm" onClick={() => void loadClusterState()}>
                Try again
              </Button>
            }
          >
            {error}
          </Notice>
        </div>
      )}

      <div role="group" aria-label="Cluster sections" className="mb-6 inline-flex rounded-[10px] border border-[rgba(214,228,243,0.12)] bg-[#070b10] p-0.5">
        {subTabs.map((tab) => {
          const active = activeSubTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              aria-pressed={active}
              onClick={() => setActiveSubTab(tab.id)}
              className={cx(
                'h-8 rounded-lg px-4 text-[12px] font-medium transition-colors focus-visible:rounded-lg motion-reduce:transition-none',
                active ? 'bg-[#263242] text-[#eef3f8] shadow-[inset_0_0_0_1px_rgba(247,164,29,0.55)]' : 'text-[#8d9cac] hover:text-[#eef3f8]',
              )}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      {activeSubTab === 'workers' && (
        <ClusterOverviewPanel
          workers={workers}
          enabled={enabled}
          loading={isLoading}
          onToggleEnabled={() => void handleToggleEnabled()}
          onAddWorker={() => enabled && setIsAddModalOpen(true)}
          onDiscover={() => void handleDiscover()}
          onRemoveWorker={setPendingRemove}
        />
      )}
      {activeSubTab === 'metrics' && <ClusterMetricsDashboard />}
      {activeSubTab === 'security' && <ClusterSecurityPanel />}

      <AddWorkerModal isOpen={isAddModalOpen} onClose={() => setIsAddModalOpen(false)} onAdded={() => void handleWorkerAdded()} />

      <ConfirmDialog
        open={pendingRemove !== null}
        title={`Remove ${pendingRemove ? `${pendingRemove.host}:${pendingRemove.port}` : 'this worker'}?`}
        description="Jobs stop routing to it. You can add it again later, which issues a new token."
        confirmLabel="Remove worker"
        busy={removing}
        onConfirm={() => void handleRemove()}
        onCancel={() => !removing && setPendingRemove(null)}
      />
    </div>
  );
}
