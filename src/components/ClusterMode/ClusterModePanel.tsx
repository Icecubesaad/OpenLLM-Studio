import { useEffect, useState, useCallback } from 'react';
import type { ClusterWorker } from '../../lib/types';
import {
  getClusterStatus,
  listClusterWorkers,
  discoverClusterWorkers,
  setClusterModeEnabled,
} from '../../lib/tauri';
import { ClusterOverviewPanel } from './ClusterOverviewPanel';
import { ClusterMetricsDashboard } from './ClusterMetricsDashboard';
import { AddWorkerModal } from './AddWorkerModal';
import { ClusterSecurityPanel } from './ClusterSecurityPanel';

type ClusterSubTab = 'workers' | 'metrics' | 'security';

const subTabs: { id: ClusterSubTab; label: string }[] = [
  { id: 'workers', label: 'Workers' },
  { id: 'metrics', label: 'Metrics' },
  { id: 'security', label: 'Security' },
];

const demoWorker: ClusterWorker = {
  id: 'demo-worker-1',
  host: 'localhost',
  port: 11435,
  os: 'Linux',
  gpuBackend: 'nvidia',
  vramTotalGb: 24,
  vramFreeGb: 18,
  status: 'online',
  loadedModels: ['llama3.1:8b'],
};

const COACHMARK_KEY = 'cluster-mode-coachmark-dismissed';

export function ClusterModePanel() {
  const [enabled, setEnabled] = useState(false);
  const [workers, setWorkers] = useState<ClusterWorker[]>([demoWorker]);
  const [isLoading, setIsLoading] = useState(false);
  const [activeSubTab, setActiveSubTab] = useState<ClusterSubTab>('workers');
  const [isAddModalOpen, setIsAddModalOpen] = useState(false);
  const [showCoachmark, setShowCoachmark] = useState(false);

  const loadClusterState = useCallback(async () => {
    if (!enabled) {
      return;
    }
    setIsLoading(true);
    try {
      const [status, workerList] = await Promise.all([
        getClusterStatus(),
        listClusterWorkers(),
      ]);
      setEnabled(status.enabled);
      setWorkers(workerList);
    } catch (error) {
      console.error('Failed to load cluster state:', error);
    } finally {
      setIsLoading(false);
    }
  }, [enabled]);

  useEffect(() => {
    void loadClusterState();
  }, [loadClusterState]);

  const handleToggleEnabled = useCallback(async () => {
    const next = !enabled;
    setEnabled(next);
    try {
      await setClusterModeEnabled(next);
    } catch (error) {
      console.error('Failed to set cluster mode:', error);
      setEnabled((prev) => !prev);
    }
  }, [enabled]);

  const handleDiscover = useCallback(async () => {
    if (!enabled) return;
    setIsLoading(true);
    try {
      const discovered = await discoverClusterWorkers();
      setWorkers(discovered);
    } catch (error) {
      console.error('Failed to discover workers:', error);
    } finally {
      setIsLoading(false);
    }
  }, [enabled]);

  const handleAddWorker = useCallback(() => {
    if (!enabled) return;
    setIsAddModalOpen(true);
  }, [enabled]);

  const handleWorkerAdded = useCallback(async () => {
    setIsLoading(true);
    try {
      const workerList = await listClusterWorkers();
      setWorkers(workerList);
    } catch (error) {
      console.error('Failed to refresh worker list:', error);
    } finally {
      setIsLoading(false);
    }
  }, []);

  const handleCloseAddModal = useCallback(() => {
    setIsAddModalOpen(false);
  }, []);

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
      // ignore storage errors
    }
  }, []);

  return (
    <div className="space-y-6">
      <div>
        <h2 className="font-display text-2xl tracking-display text-[#d6dfe9]">Cluster Mode</h2>
        <p className="text-sm text-[#8d9cac] mt-1">Distribute inference across multiple worker nodes</p>
      </div>

      {showCoachmark && (
        <div className="rounded-xl border border-[rgba(247,164,29,0.24)] bg-[rgba(247,164,29,0.08)] p-4">
          <div className="flex items-start gap-3">
            <div className="mt-0.5 h-4 w-4 rounded-full bg-[#f7a41d] flex items-center justify-center flex-shrink-0">
              <span className="text-[9px] font-bold text-white">?</span>
            </div>
            <div className="flex-1">
              <h3 className="text-sm font-medium text-[#d6dfe9]">Welcome to Cluster Mode</h3>
              <p className="text-xs text-[#8d9cac] mt-1">
                Cluster Mode lets you spread inference across multiple worker GPUs on your LAN.
                Start by enabling cluster mode, then add a worker from the{' '}
                <button
                  type="button"
                  onClick={() => {
                    setActiveSubTab('workers');
                    handleAddWorker();
                  }}
                  className="text-[#f7a41d] hover:underline font-medium"
                >
                  Workers tab
                </button>{' '}
                or use the mDNS discovery flow.
              </p>
            </div>
            <button
              type="button"
              onClick={dismissCoachmark}
              className="text-[#8d9cac] hover:text-[#d6dfe9] transition-colors"
              aria-label="Dismiss cluster mode coachmark"
            >
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>
          </div>
        </div>
      )}

      <div className="bg-[#151e27] rounded-xl border border-[rgba(214,228,243,0.07)] p-6">
        <div className="flex items-center gap-2 mb-5 border-b border-[rgba(214,228,243,0.07)] pb-3">
          {subTabs.map((tab) => {
            const active = activeSubTab === tab.id;
            return (
              <button
                key={tab.id}
                onClick={() => setActiveSubTab(tab.id)}
                className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-all ${active ? 'bg-[#f7a41d] text-[#1b1203]' : 'text-[#8d9cac] hover:text-[#1b1203] hover:bg-[rgba(214,228,243,0.05)]'}`}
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
            onToggleEnabled={handleToggleEnabled}
            onAddWorker={handleAddWorker}
            onDiscover={handleDiscover}
          />
        )}

        {activeSubTab === 'metrics' && <ClusterMetricsDashboard />}

        {activeSubTab === 'security' && <ClusterSecurityPanel />}
      </div>

      {isLoading && (
        <div className="fixed bottom-4 right-4 rounded-lg bg-[#151e27] border border-[rgba(214,228,243,0.07)] px-3 py-2 text-xs text-[#8d9cac]">
          Loading cluster…
        </div>
      )}

      <AddWorkerModal
        isOpen={isAddModalOpen}
        onClose={handleCloseAddModal}
        onAdded={handleWorkerAdded}
      />
    </div>
  );
}
