import { useEffect, useMemo, useRef, useState } from 'react';
import { BorderBeam } from 'border-beam';
import { ThinkingOrb } from 'thinking-orbs';
import type { ClusterGpuBackend, ClusterWorker } from '../../lib/types';
import { Notice, errorMessage, usePrefersReducedMotion } from '../settings/SettingsKit';
import {
  addClusterWorkerByIp,
  discoverClusterWorkers,
  listClusterWorkers,
  setClipboardText,
} from '../../lib/tauri';

type AddTab = 'discover' | 'manual';
type AddPhase = 'idle' | 'waiting' | 'connected';

interface AddWorkerModalProps {
  isOpen: boolean;
  onClose: () => void;
  onAdded?: (worker: ClusterWorker) => void;
}

const gpuOptions: { value: ClusterGpuBackend; label: string }[] = [
  { value: 'nvidia', label: 'NVIDIA' },
  { value: 'amd', label: 'AMD' },
  { value: 'intel', label: 'Intel' },
  { value: 'apple_metal', label: 'Apple Metal' },
  { value: 'cpu_only', label: 'CPU only' },
];

const osOptions = ['Linux', 'Windows', 'macOS'];

function detectHostPlatform(): 'windows' | 'macos' | 'linux' {
  const p = navigator.platform?.toLowerCase() ?? '';
  const ua = navigator.userAgent?.toLowerCase() ?? '';
  if (p.includes('win') || ua.includes('windows')) return 'windows';
  if (p.includes('mac') || p.includes('darwin')) return 'macos';
  return 'linux';
}

function generateInstallerCommand(
  platform: 'windows' | 'macos' | 'linux',
  host: string,
  authToken: string
): string {
  if (platform === 'windows') {
    return `powershell -ExecutionPolicy Bypass -File scripts\\install-rpc-worker.ps1 -Host "${host}" -Token "${authToken}"`;
  }
  return `./scripts/install-rpc-worker.sh --host "${host}" --token "${authToken}"`;
}

function generateWorkerId(): string {
  return `worker-${Date.now()}-${Math.floor(Math.random() * 10000)}`;
}

export function AddWorkerModal({ isOpen, onClose, onAdded }: AddWorkerModalProps) {
  const [activeTab, setActiveTab] = useState<AddTab>('discover');
  const [discovered, setDiscovered] = useState<ClusterWorker[]>([]);
  const [isDiscovering, setIsDiscovering] = useState(false);
  const [phase, setPhase] = useState<AddPhase>('idle');
  const [pendingHost, setPendingHost] = useState<string>('');
  const [addedWorker, setAddedWorker] = useState<ClusterWorker | null>(null);
  const [authToken, setAuthToken] = useState<string>('');
  const [copyStatus, setCopyStatus] = useState<'idle' | 'copied'>('idle');

  const [manualHost, setManualHost] = useState('');
  const [manualPort, setManualPort] = useState('11435');
  const [manualOs, setManualOs] = useState('Linux');
  const [manualGpu, setManualGpu] = useState<ClusterGpuBackend>('nvidia');
  const [manualError, setManualError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [discoverError, setDiscoverError] = useState<string | null>(null);
  const [addError, setAddError] = useState<string | null>(null);
  const [timedOut, setTimedOut] = useState(false);
  const reduceMotion = usePrefersReducedMotion();

  const hostInputRef = useRef<HTMLInputElement>(null);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const abortPollRef = useRef(false);

  const platform = useMemo(() => detectHostPlatform(), []);
  const installerCommand = useMemo(
    () => generateInstallerCommand(platform, addedWorker?.host ?? pendingHost, authToken),
    [platform, addedWorker, pendingHost, authToken]
  );

  const clearPoll = () => {
    if (pollRef.current) {
      clearInterval(pollRef.current);
      pollRef.current = null;
    }
  };

  const resetState = () => {
    clearPoll();
    abortPollRef.current = true;
    setActiveTab('discover');
    setDiscovered([]);
    setIsDiscovering(false);
    setPhase('idle');
    setPendingHost('');
    setAddedWorker(null);
    setAuthToken('');
    setCopyStatus('idle');
    setManualHost('');
    setManualPort('11435');
    setManualOs('Linux');
    setManualGpu('nvidia');
    setManualError(null);
    setIsSubmitting(false);
    setDiscoverError(null);
    setAddError(null);
    setTimedOut(false);
  };

  const handleClose = () => {
    resetState();
    onClose();
  };

  const runDiscovery = async () => {
    setIsDiscovering(true);
    setDiscoverError(null);
    try {
      const workers = await discoverClusterWorkers();
      setDiscovered(workers);
    } catch (error) {
      console.error('Failed to discover workers:', error);
      setDiscovered([]);
      setDiscoverError(`The scan didn’t finish: ${errorMessage(error)}. You can still add a worker by address on the Manual tab.`);
    } finally {
      setIsDiscovering(false);
    }
  };

  const waitForWorkerOnline = async (host: string, port: number) => {
    abortPollRef.current = false;
    setTimedOut(false);
    setPhase('waiting');
    setPendingHost(host);

    const maxAttempts = 60;
    let attempts = 0;

    pollRef.current = setInterval(async () => {
      if (abortPollRef.current) {
        clearPoll();
        return;
      }
      attempts += 1;
      try {
        const workers = await listClusterWorkers();
        const match = workers.find((w) => w.host === host && w.port === port);
        if (match?.status === 'online') {
          clearPoll();
          setAddedWorker(match);
          setPhase('connected');
          onAdded?.(match);
          return;
        }
      } catch (error) {
        console.error('Failed to poll workers:', error);
      }
      if (attempts >= maxAttempts) {
        clearPoll();
        setTimedOut(true);
      }
    }, 1000);
  };

  const handleAddDiscovered = async (worker: ClusterWorker) => {
    if (phase !== 'idle') return;
    setAddError(null);
    try {
      const response = await addClusterWorkerByIp({
        id: generateWorkerId(),
        host: worker.host,
        port: worker.port,
        os: worker.os,
        gpuBackend: worker.gpuBackend,
        vramTotalGb: worker.vramTotalGb,
        vramFreeGb: worker.vramFreeGb,
        loadedModels: worker.loadedModels,
      });
      setAuthToken(response.authToken);
      void waitForWorkerOnline(worker.host, worker.port);
    } catch (error) {
      console.error('Failed to add discovered worker:', error);
      setAddError(`Couldn’t add ${worker.host}:${worker.port}: ${errorMessage(error)}. Check that the worker is running and reachable.`);
    }
  };

  const handleManualSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setManualError(null);

    if (!manualHost.trim()) {
      setManualError('Host is required.');
      hostInputRef.current?.focus();
      return;
    }

    const portNumber = parseInt(manualPort, 10);
    if (Number.isNaN(portNumber) || portNumber < 1 || portNumber > 65535) {
      setManualError('Port must be a number between 1 and 65535.');
      return;
    }

    setIsSubmitting(true);
    try {
      const response = await addClusterWorkerByIp({
        id: generateWorkerId(),
        host: manualHost.trim(),
        port: portNumber,
        os: manualOs,
        gpuBackend: manualGpu,
        vramTotalGb: 0,
        vramFreeGb: 0,
      });
      setAuthToken(response.authToken);
      void waitForWorkerOnline(manualHost.trim(), portNumber);
    } catch (error) {
      console.error('Failed to add worker by IP:', error);
      setManualError('Failed to add worker. Check the host and port.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleCopy = async (text: string) => {
    try {
      await setClipboardText(text);
      setCopyStatus('copied');
      setTimeout(() => setCopyStatus('idle'), 2000);
    } catch (error) {
      console.error('Failed to copy to clipboard:', error);
    }
  };

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') handleClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen]);

  useEffect(() => {
    if (isOpen) {
      abortPollRef.current = false;
      void runDiscovery();
    } else {
      resetState();
    }
    return () => {
      clearPoll();
    };
  }, [isOpen]);

  if (!isOpen) return null;

  const modalContent = (
    <div className="space-y-4">
      <button
        type="button"
        onClick={handleClose}
        className="absolute right-4 top-4 rounded-md p-1 text-[#a09d96] transition-colors hover:bg-[rgba(250,249,245,0.05)] hover:text-[#faf9f5]"
        aria-label="Close"
      >
        <svg
          className="h-4 w-4"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <line x1="18" y1="6" x2="6" y2="18" />
          <line x1="6" y1="6" x2="18" y2="18" />
        </svg>
      </button>

      <div>
        <h3 id="add-worker-title" className="text-lg font-medium text-[#faf9f5]">Add Worker</h3>
        <p className="text-sm text-[#a09d96]">
          Add a worker node to distribute inference across your cluster.
        </p>
      </div>

      {phase === 'waiting' && (
        <BorderBeam size="line" colorVariant="sunset" theme="dark" active={!timedOut && !reduceMotion}>
          <div className="flex flex-col items-start gap-3 rounded-[10px] border border-[rgba(250,249,245,0.09)] bg-[#1a1a18] p-5">
            <div className="flex items-center gap-2.5" role="status">
              {!timedOut && <ThinkingOrb state="connecting" size={20} />}
              <p className="text-sm font-medium text-[#faf9f5]">Waiting for worker to connect…</p>
            </div>
            <p className="text-xs leading-relaxed text-[#a09d96]">Run the command below on the worker node, then keep this window open.</p>
            {timedOut && (
              <Notice tone="warn" title="The worker hasn’t connected yet">
                Check that the installer finished and the worker can reach this computer. You can close this window and try again.
              </Notice>
            )}
          </div>
        </BorderBeam>
      )}

      {phase === 'connected' && addedWorker && (
        <div className="space-y-4 rounded-xl border border-[rgba(250,249,245,0.07)] bg-[#1a1a18] p-5">
          <div className="flex items-start gap-3">
            <div className="flex h-8 w-8 items-center justify-center rounded-full bg-[rgba(95,211,179,0.12)] text-[#7ac090]">
              <svg
                className="h-4 w-4"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <polyline points="20 6 9 17 4 12" />
              </svg>
            </div>
            <div>
              <p className="text-sm font-medium text-[#faf9f5]">Worker connected</p>
              <p className="text-xs text-[#a09d96]">
                <span className="font-mono text-[#e8e4dc]">{addedWorker.host}:{addedWorker.port}</span> is now online.
              </p>
            </div>
          </div>

          <div className="space-y-2">
            <label className="text-xs font-medium text-[#a09d96]">Auth token</label>
            <div className="flex items-center gap-2">
              <input
                type="password"
                readOnly
                value={authToken}
                className="block w-full rounded-lg border border-[rgba(250,249,245,0.1)] bg-[#1f1e1b] px-3 py-2 text-xs text-[#faf9f5] focus:border-[#C15F3C] focus:outline-none"
              />
              <button
                type="button"
                onClick={() => handleCopy(authToken)}
                className="shrink-0 rounded-lg bg-[#C15F3C] px-3 py-2 text-xs font-medium text-[#ffffff] transition-colors hover:bg-[#A84E2F]"
              >
                {copyStatus === 'copied' ? 'Copied' : 'Copy'}
              </button>
            </div>
          </div>
        </div>
      )}

      {(phase === 'idle' || phase === 'waiting') && (
        <>
          <div className="flex items-center gap-2 border-b border-[rgba(250,249,245,0.07)] pb-2">
            <button
              type="button"
              onClick={() => setActiveTab('discover')}
              className={`rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${activeTab === 'discover' ? 'bg-[#C15F3C] text-[#ffffff]' : 'text-[#a09d96] hover:bg-[rgba(250,249,245,0.05)] hover:text-[#ffffff]'}`}
            >
              Discover
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('manual')}
              className={`rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${activeTab === 'manual' ? 'bg-[#C15F3C] text-[#ffffff]' : 'text-[#a09d96] hover:bg-[rgba(250,249,245,0.05)] hover:text-[#ffffff]'}`}
            >
              Manual
            </button>
          </div>

          {activeTab === 'discover' && (
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <p className="text-xs text-[#a09d96]">
                  {isDiscovering
                    ? 'Scanning LAN for worker nodes…'
                    : `${discovered.length} node${discovered.length !== 1 ? 's' : ''} found`}
                </p>
                <button
                  type="button"
                  onClick={() => void runDiscovery()}
                  disabled={isDiscovering}
                  className="rounded-lg border border-[rgba(250,249,245,0.1)] px-2.5 py-1 text-xs font-medium text-[#a09d96] transition-colors hover:bg-[rgba(250,249,245,0.05)] hover:text-[#faf9f5] disabled:cursor-not-allowed disabled:opacity-40"
                >
                  Refresh
                </button>
              </div>

              {discoverError && <Notice tone="warn">{discoverError}</Notice>}
              {addError && <Notice tone="danger">{addError}</Notice>}

              {isDiscovering && discovered.length === 0 && (
                <div className="flex items-center justify-center gap-2 rounded-xl border border-dashed border-[rgba(250,249,245,0.1)] bg-[#1a1a18] py-10">
                  <ThinkingOrb state="searching" size={20} />
                  <span className="text-xs text-[#a09d96]">Discovering workers…</span>
                </div>
              )}

              {!isDiscovering && discovered.length === 0 && (
                <div className="rounded-xl border border-dashed border-[rgba(250,249,245,0.1)] bg-[#1a1a18] py-10 text-center">
                  <p className="text-sm text-[#e8e4dc]">No workers found</p>
                  <p className="mt-1 text-xs text-[#6c6a64]">
                    Make sure worker nodes are running on your local network.
                  </p>
                </div>
              )}

              {discovered.length > 0 && (
                <div className="max-h-60 space-y-2 overflow-y-auto pr-1">
                  {discovered.map((worker) => (
                    <div
                      key={worker.id}
                      className="flex items-center justify-between rounded-lg border border-[rgba(250,249,245,0.07)] bg-[#1a1a18] p-3"
                    >
                      <div className="min-w-0">
                        <p className="truncate text-sm font-medium text-[#faf9f5]">
                          {worker.host}:{worker.port}
                        </p>
                        <p className="text-xs text-[#6c6a64]">
                          {worker.os} · {worker.gpuBackend}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleAddDiscovered(worker)}
                        disabled={phase !== 'idle'}
                        className="ml-3 shrink-0 rounded-lg bg-[#C15F3C] px-3 py-1.5 text-xs font-medium text-[#ffffff] transition-colors hover:bg-[#A84E2F] disabled:cursor-not-allowed disabled:opacity-60"
                      >
                        Add
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {activeTab === 'manual' && (
            <form onSubmit={handleManualSubmit} className="space-y-3">
              <div className="grid grid-cols-3 gap-3">
                <div className="col-span-2 space-y-1.5">
                  <label htmlFor="worker-host" className="text-xs font-medium text-[#a09d96]">
                    Host
                  </label>
                  <input
                    id="worker-host"
                    ref={hostInputRef}
                    type="text"
                    value={manualHost}
                    onChange={(e) => setManualHost(e.target.value)}
                    placeholder="192.168.1.42"
                    disabled={isSubmitting}
                    className="block w-full rounded-lg border border-[rgba(250,249,245,0.1)] bg-[#1f1e1b] px-3 py-2 text-sm text-[#faf9f5] placeholder-[#6c6a64] focus:border-[#C15F3C] focus:outline-none disabled:opacity-60"
                  />
                </div>
                <div className="space-y-1.5">
                  <label htmlFor="worker-port" className="text-xs font-medium text-[#a09d96]">
                    Port
                  </label>
                  <input
                    id="worker-port"
                    type="number"
                    min={1}
                    max={65535}
                    value={manualPort}
                    onChange={(e) => setManualPort(e.target.value)}
                    disabled={isSubmitting}
                    className="block w-full rounded-lg border border-[rgba(250,249,245,0.1)] bg-[#1f1e1b] px-3 py-2 text-sm text-[#faf9f5] placeholder-[#6c6a64] focus:border-[#C15F3C] focus:outline-none disabled:opacity-60"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <label htmlFor="worker-os" className="text-xs font-medium text-[#a09d96]">
                    OS
                  </label>
                  <select
                    id="worker-os"
                    value={manualOs}
                    onChange={(e) => setManualOs(e.target.value)}
                    disabled={isSubmitting}
                    className="block w-full rounded-lg border border-[rgba(250,249,245,0.1)] bg-[#1f1e1b] px-3 py-2 text-sm text-[#faf9f5] focus:border-[#C15F3C] focus:outline-none disabled:opacity-60"
                  >
                    {osOptions.map((os) => (
                      <option key={os} value={os}>
                        {os}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="space-y-1.5">
                  <label htmlFor="worker-gpu" className="text-xs font-medium text-[#a09d96]">
                    GPU Backend
                  </label>
                  <select
                    id="worker-gpu"
                    value={manualGpu}
                    onChange={(e) => setManualGpu(e.target.value as ClusterGpuBackend)}
                    disabled={isSubmitting}
                    className="block w-full rounded-lg border border-[rgba(250,249,245,0.1)] bg-[#1f1e1b] px-3 py-2 text-sm text-[#faf9f5] focus:border-[#C15F3C] focus:outline-none disabled:opacity-60"
                  >
                    {gpuOptions.map((gpu) => (
                      <option key={gpu.value} value={gpu.value}>
                        {gpu.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {manualError && (
                <p className="text-xs text-[#e07070]">{manualError}</p>
              )}

              <button
                type="submit"
                disabled={isSubmitting}
                className="w-full rounded-lg bg-[#C15F3C] px-3 py-2 text-sm font-medium text-[#ffffff] transition-colors hover:bg-[#A84E2F] disabled:cursor-not-allowed disabled:opacity-60"
              >
                {isSubmitting ? 'Adding…' : 'Add Worker'}
              </button>
            </form>
          )}
        </>
      )}

      {(phase === 'waiting' || phase === 'connected') && (
        <div className="space-y-2 rounded-xl border border-[rgba(250,249,245,0.07)] bg-[#1a1a18] p-4">
          <div className="flex items-center justify-between">
            <p className="text-xs font-medium text-[#a09d96]">Installer command</p>
            <button
              type="button"
              onClick={() => void handleCopy(installerCommand)}
              className="text-xs font-medium text-[#C15F3C] transition-colors hover:text-[#A84E2F]"
            >
              {copyStatus === 'copied' ? 'Copied' : 'Copy'}
            </button>
          </div>
          <code className="block whitespace-pre-wrap rounded-lg bg-[#1f1e1b] p-3 text-xs text-[#e8e4dc]">
            {installerCommand}
          </code>
          <p className="text-xs text-[#6c6a64]">
            Run this command on the worker node to install and register it with this host.
          </p>
        </div>
      )}

      {phase === 'idle' && (
        <div className="flex justify-end">
          <button
            type="button"
            onClick={handleClose}
            className="rounded-lg border border-[rgba(250,249,245,0.1)] px-3 py-1.5 text-xs font-medium text-[#a09d96] transition-colors hover:bg-[rgba(250,249,245,0.05)] hover:text-[#faf9f5]"
          >
            Cancel
          </button>
        </div>
      )}
    </div>
  );

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="add-worker-title"
        className="relative w-full max-w-lg rounded-[14px] border border-[rgba(250,249,245,0.12)] bg-[#1f1e1b] p-6 shadow-xl"
      >
        {modalContent}
      </div>
    </div>
  );
}
