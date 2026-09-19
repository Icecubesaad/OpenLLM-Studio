import { useState, useEffect, useCallback, useRef, type MouseEvent } from 'react';
import { useAppStore } from '../store/appStore';
import { getRecentProjects, addRecentProject } from '../lib/coding/workspace';
import { forgetProjectLocally } from '../lib/coding/projectLocalState';
import { openFolderDialog } from '../lib/coding/tauri';
import { listModels, checkOllamaHealth } from '../lib/tauri';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { CustomTitleBar } from '../components/CustomTitleBar';
import type { HardwareInfo } from '../lib/types';

interface LandingPageProps {
  onNavigate: (page: 'library' | 'chat' | 'coding' | 'settings') => void;
}

interface DownloadProgress {
  variant: unknown;
  bytes_downloaded: number;
  total_bytes: number;
  percentage: number;
}

interface BinaryStatus {
  variant: unknown;
  installed: boolean;
  version: string | null;
  path: string | null;
}

type Stage = 'loading' | 'scanning' | 'onboarding' | 'ready';

const VARIANT_DISPLAY: Record<string, string> = {
  Cpu: 'CPU Only',
  Cuda12_4: 'NVIDIA GPU (CUDA 12.4)',
  Cuda13_1: 'NVIDIA GPU (CUDA 13.1)',
  Vulkan: 'Vulkan (AMD)',
  Sycl: 'Intel GPU (SYCL)',
  Metal: 'Apple Metal',
};

function extractVariantKey(variant: unknown): string {
  if (typeof variant === 'string') return variant;
  if (typeof variant === 'object' && variant !== null) return Object.keys(variant)[0] || 'Unknown';
  return 'Unknown';
}

function formatPath(path: string): string {
  const parts = path.replace(/\\/g, '/').split('/');
  if (parts.length <= 2) return path;
  const name = parts[parts.length - 1];
  const parent = parts[parts.length - 2];
  return `...${parent}/${name}`;
}

function LoadingGif({ size = 'w-16 h-16' }: { size?: string }) {
  return (
    <img
      src="/animation-logo.gif"
      alt="Loading"
      className={`${size} object-contain`}
    />
  );
}

type LoadStep = 'server' | 'workspace';

export function LandingPage({ onNavigate }: LandingPageProps) {
  const setWorkspaceRoot = useAppStore((s) => s.setWorkspaceRoot);
  const addToast = useAppStore((s) => s.addToast);
  const setInstalledModels = useAppStore((s) => s.setInstalledModels);
  const setOllamaConnected = useAppStore((s) => s.setOllamaConnected);
  const setOllamaVersion = useAppStore((s) => s.setOllamaVersion);
  const [stage, setStage] = useState<Stage>('loading');
  const [recentProjects, setRecentProjects] = useState<string[]>([]);
  const [hardwareInfo, setHardwareInfo] = useState<HardwareInfo | null>(null);
  const [recommendedVariant, setRecommendedVariant] = useState<string>('');
  const [binaryStatuses, setBinaryStatuses] = useState<BinaryStatus[]>([]);
  const [downloading, setDownloading] = useState(false);
  const [progress, setProgress] = useState<DownloadProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [timerDone, setTimerDone] = useState(false);
  const [dataLoaded, setDataLoaded] = useState(false);
  const [currentLoadStep, setCurrentLoadStep] = useState<LoadStep>('server');
  const stageDecision = useRef(false);

  useEffect(() => {
    const t0 = performance.now();

    const load = async () => {
      // Step 1: Start llama server (health check)
      setCurrentLoadStep('server');
      try {
        const version = await checkOllamaHealth();
        setOllamaConnected(true);
        setOllamaVersion(version.version);
      } catch {
        setOllamaConnected(false);
        setOllamaVersion(null);
      }

      // Step 2: Load workspace data
      setCurrentLoadStep('workspace');
      setRecentProjects(getRecentProjects());

      try {
        const [hw, rec, statuses] = await Promise.all([
          invoke<HardwareInfo>('detect_hardware').catch(() => null),
          invoke<unknown>('get_recommended_binary').catch(() => null),
          invoke<BinaryStatus[]>('get_binary_statuses').catch<BinaryStatus[]>(() => []),
        ]);

        setHardwareInfo(hw);
        if (rec) setRecommendedVariant(extractVariantKey(rec));
        setBinaryStatuses(statuses);
      } catch { /* background only */ }

      listModels().then(setInstalledModels).catch(() => {});
      setDataLoaded(true);

      const elapsed = performance.now() - t0;
      const remaining = Math.max(0, 2000 - elapsed);
      // APP-19: track the timer so unmount can clear it (not only the event unlisten).
      timerId = window.setTimeout(() => setTimerDone(true), remaining);
    };

    let timerId: number | undefined;
    let cancelled = false;
    void load().finally(() => {
      if (cancelled && timerId !== undefined) {
        window.clearTimeout(timerId);
      }
    });

    const unlisten = listen<DownloadProgress>('binary-download-progress', (event) => {
      setProgress(event.payload);
    });

    return () => {
      cancelled = true;
      if (timerId !== undefined) window.clearTimeout(timerId);
      unlisten.then((fn) => fn());
    };
  }, [setInstalledModels, setOllamaConnected, setOllamaVersion]);

  useEffect(() => {
    if (!timerDone || !dataLoaded || stageDecision.current) return;
    stageDecision.current = true;
    const noBinaries = !binaryStatuses.some(s => s.installed);
    if (noBinaries) {
      setStage('scanning');
    } else {
      setStage('ready');
    }
  }, [timerDone, dataLoaded, binaryStatuses]);

  async function handleDownload() {
    setDownloading(true);
    setError(null);
    try {
      await invoke('download_binary', { variant: recommendedVariant });
      const statuses = await invoke<BinaryStatus[]>('get_binary_statuses');
      setBinaryStatuses(statuses);
      setStage('ready');
    } catch (e) {
      setError(`Download failed: ${e}`);
    } finally {
      setDownloading(false);
    }
  }

  const handleSkip = useCallback(() => {
    setStage('ready');
  }, []);

  const handleOpenFolder = useCallback(async () => {
    try {
      const selected = await openFolderDialog();
      if (selected && typeof selected === 'string') {
        addRecentProject(selected);
        await setWorkspaceRoot(selected);
        onNavigate('coding');
      }
    } catch (err) {
      console.error('Failed to open directory:', err);
      addToast('Could not open that folder — try again or pick a different one.', 'error');
    }
  }, [setWorkspaceRoot, onNavigate, addToast]);

  const handleSelectProject = useCallback(async (path: string) => {
    addRecentProject(path);
    try {
      await setWorkspaceRoot(path);
    } catch {
      addToast('Could not activate that workspace — try again or pick a different folder.', 'error');
      return;
    }
    onNavigate('coding');
  }, [setWorkspaceRoot, onNavigate, addToast]);

  const handleRemoveRecentProject = useCallback((path: string, e: MouseEvent) => {
    e.stopPropagation();
    e.preventDefault();
    forgetProjectLocally(path);
    setRecentProjects(getRecentProjects());
    // If the removed project is the currently restored workspace, clear it so
    // reopening the app does not jump back into a "deleted" recent project.
    const current = useAppStore.getState().workspaceRoot;
    if (current) {
      const a = current.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
      const b = path.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
      if (a === b) setWorkspaceRoot(null);
    }
  }, [setWorkspaceRoot]);

  if (stage === 'loading') {
    return (
      <div className="h-full flex flex-col bg-[#1a1a18]">
        <CustomTitleBar />
        <div className="flex-1 flex flex-col items-center justify-center p-8 select-none">
          <div className="flex flex-col items-center gap-6 animate-fade-in-soft">
            <div className="relative">
              <div className="absolute inset-0 bg-[#C15F3C]/10 rounded-full blur-2xl animate-pulse-glow" />
              <img
                src="/logo.png"
                alt="OpenLLM Studio"
                className="w-14 h-14 rounded-xl object-contain relative z-10"
              />
            </div>
            <div className="text-center">
              <h1 className="font-display text-3xl text-[#e8e4dc] tracking-display mb-4">
                OpenLLM Studio
              </h1>
            </div>
            <div className="flex flex-col items-center gap-3">
              <LoadingGif size="w-32 h-32" />
              <span className="text-xs text-[#B1ADA1] font-mono">
                {currentLoadStep === 'server' ? 'Starting llama server' : 'Loading workspace'}
              </span>
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (stage === 'scanning' || stage === 'onboarding') {
    return (
      <div className="h-full flex flex-col bg-[#1a1a18]">
        <CustomTitleBar />
        <div className="flex-1 flex flex-col items-center justify-center p-8 select-none">
          <div className="flex flex-col items-center gap-6 max-w-[420px] w-full animate-fade-in-soft">
            <div className="relative">
              <div className="absolute inset-0 bg-[#C15F3C]/10 rounded-full blur-2xl animate-pulse-glow" />
              <img
                src="/animation-logo.gif"
                alt="OpenLLM Studio"
                className="w-12 h-12 rounded-xl object-contain relative z-10"
              />
            </div>
            <div className="text-center">
              <h1 className="font-display text-2xl text-[#e8e4dc] tracking-display mb-2">
                Welcome to OpenLLM Studio
              </h1>
              <p className="text-xs text-[#6c6a64] font-mono">Let's get you set up</p>
            </div>

            <div className="w-full bg-[#1f1e1b] border border-[rgba(250,249,245,0.07)] rounded-xl p-5 space-y-4">
              {/* Scanning animation */}
              <div className="flex items-center gap-3">
                <img src="/animation-logo.gif" alt="Scanning" className="w-12 h-12 rounded-lg object-contain" />
                <div>
                  <p className="text-sm text-[#e8e4dc] font-medium">Scanning your hardware…</p>
                  <p className="text-xs text-[#6c6a64] font-mono">Detecting GPU and system specs</p>
                </div>
              </div>

              {/* Hardware info */}
              {hardwareInfo && (
                <div className="space-y-2 pt-2 border-t border-[rgba(250,249,245,0.07)]">
                  <div className="flex justify-between text-xs">
                    <span className="text-[#6c6a64]">GPU</span>
                    <span className="text-[#B1ADA1] font-mono">{hardwareInfo.gpu_name || 'Not detected'}</span>
                  </div>
                  <div className="flex justify-between text-xs">
                    <span className="text-[#6c6a64]">VRAM</span>
                    <span className="text-[#B1ADA1] font-mono">{hardwareInfo.vram_gb.toFixed(1)} GB</span>
                  </div>
                  <div className="flex justify-between text-xs">
                    <span className="text-[#6c6a64]">System RAM</span>
                    <span className="text-[#B1ADA1] font-mono">{hardwareInfo.ram_gb.toFixed(0)} GB</span>
                  </div>
                  <div className="flex justify-between text-xs">
                    <span className="text-[#6c6a64]">CPU Cores</span>
                    <span className="text-[#B1ADA1] font-mono">{hardwareInfo.cpu_cores}</span>
                  </div>
                </div>
              )}

              {/* Recommended binary */}
              {recommendedVariant && (
                <div className="pt-2 border-t border-[rgba(250,249,245,0.07)]">
                  <p className="text-xs text-[#B1ADA1] mb-3">
                    We detected{' '}
                    <span className="text-[#C15F3C] font-medium">
                      {VARIANT_DISPLAY[recommendedVariant] || recommendedVariant}
                    </span>{' '}
                    on your system. Download the optimized runtime for faster inference?
                  </p>

                  {downloading && progress && (
                    <div className="mb-3">
                      <div className="flex justify-between text-xs text-[#B1ADA1] mb-1">
                        <span>Downloading…</span>
                        <span>{progress.percentage.toFixed(0)}%</span>
                      </div>
                      <div className="h-1.5 bg-[#2A2A2A] rounded-full overflow-hidden">
                        <div
                          className="h-full bg-[#C15F3C] transition-all duration-300 rounded-full"
                          style={{ width: `${progress.percentage}%` }}
                        />
                      </div>
                      <p className="text-xs text-[#6c6a64] mt-1 font-mono">
                        {(progress.bytes_downloaded / 1024 / 1024).toFixed(0)} MB / {(progress.total_bytes / 1024 / 1024).toFixed(0)} MB
                      </p>
                    </div>
                  )}

                  {error && (
                    <div className="mb-3 p-2.5 bg-red-500/10 border border-red-500/20 rounded-lg">
                      <p className="text-xs text-red-400">{error}</p>
                    </div>
                  )}

                  <div className="flex gap-2.5">
                    <button
                      onClick={handleDownload}
                      disabled={downloading}
                      className="flex-1 px-4 py-2.5 bg-[#C15F3C] hover:bg-[#A84E2F] text-white text-xs font-medium rounded-lg transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      {downloading ? 'Downloading…' : 'Download & Enable'}
                    </button>
                    <button
                      onClick={handleSkip}
                      disabled={downloading}
                      className="px-4 py-2.5 bg-[#1F1F1F] hover:bg-[#2A2A2A] text-[#B1ADA1] text-xs font-medium rounded-lg border border-[#333333] transition-colors disabled:opacity-50"
                    >
                      Use CPU Only
                    </button>
                  </div>

                  <p className="text-xs text-[#555] mt-2.5 text-center">
                    ~200 MB download. You can change this later in Settings.
                  </p>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="h-full bg-[#1a1a18] flex flex-col">
      <CustomTitleBar />
      <div className="flex-1 flex flex-col items-center justify-center p-8 select-none">
        <div className="flex flex-col items-center gap-6 max-w-[400px] w-full animate-fade-in-soft">
          <div className="relative">
            <div className="absolute inset-0 bg-[#C15F3C]/10 rounded-full blur-2xl animate-pulse-glow" />
            <img
              src="/logo.png"
              alt="OpenLLM Studio"
              className="w-14 h-14 rounded-xl object-contain relative z-10"
            />
          </div>

          <div className="text-center">
            <h1 className="font-display text-3xl text-[#e8e4dc] tracking-display mb-1">
              OpenLLM Studio
            </h1>
            <p className="text-xs text-[#6c6a64] font-mono">
              {recentProjects.length > 0 ? 'Pick up where you left off, or start fresh' : 'Your private AI workspace — everything runs on your machine'}
            </p>
          </div>

          {/* Resume the last workspace with one click — avoids the dead-end of
              scanning recents when the user just wants to keep working. */}
          {recentProjects.length > 0 && (
            <button
              type="button"
              onClick={() => handleSelectProject(recentProjects[0])}
              className="w-full flex items-center justify-center gap-2 px-3 py-2.5 rounded-lg text-xs font-medium text-white bg-[#C15F3C] hover:bg-[#A84E2F] transition-all"
              title={recentProjects[0]}
            >
              Continue in {formatPath(recentProjects[0])}
            </button>
          )}

          <div className="w-full bg-[#1f1e1b] border border-[rgba(250,249,245,0.07)] rounded-xl p-4 space-y-2">
            <h2 className="text-[10px] font-semibold uppercase tracking-widest text-[#6c6a64] mb-3">
              Recent Projects
            </h2>

            {recentProjects.length === 0 && (
              <div className="text-center py-6">
                <p className="text-xs text-[#a09d96] mb-1">No projects yet — open a folder and the agent works inside it</p>
                <p className="text-[11px] text-[#555]">Your code stays on your machine. Nothing uploads anywhere.</p>
              </div>
            )}

            {recentProjects.map((path) => (
              <div
                key={path}
                className="w-full flex items-center gap-1 rounded-lg hover:bg-[#2A2A30] transition-all group"
              >
                <button
                  type="button"
                  onClick={() => handleSelectProject(path)}
                  className="flex-1 min-w-0 text-left px-3 py-2 text-xs text-[#B1ADA1] hover:text-[#e8e4dc] transition-all flex items-center gap-2"
                  title={path}
                >
                  <svg className="w-4 h-4 shrink-0 text-[#6c6a64] group-hover:text-[#C15F3C] transition-colors" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.5}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M2.25 12.75V12A2.25 2.25 0 0 1 4.5 9.75h15A2.25 2.25 0 0 1 21.75 12v.75m-8.69-6.44-2.12-2.12a1.5 1.5 0 0 0-1.061-.44H4.5A2.25 2.25 0 0 0 2.25 6v12a2.25 2.25 0 0 0 2.25 2.25h15A2.25 2.25 0 0 0 21.75 18V9a2.25 2.25 0 0 0-2.25-2.25h-5.379a1.5 1.5 0 0 1-1.06-.44Z" />
                  </svg>
                  <span className="truncate flex-1">{formatPath(path)}</span>
                </button>
                <button
                  type="button"
                  onClick={(e) => handleRemoveRecentProject(path, e)}
                  className="shrink-0 mr-1.5 p-1.5 rounded-md text-[#6c6a64] opacity-0 group-hover:opacity-100 hover:text-[#E07070] hover:bg-[rgba(224,112,112,0.10)] transition-all"
                  title="Remove from recent"
                  aria-label={`Remove ${formatPath(path)} from recent projects`}
                >
                  <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                  </svg>
                </button>
              </div>
            ))}

            <button
              onClick={handleOpenFolder}
              className="w-full mt-2 flex items-center justify-center gap-2 px-3 py-2.5 rounded-lg text-xs font-medium text-[#e8e4dc] bg-[#2A2A30] hover:bg-[#C15F3C] hover:text-white transition-all border border-[rgba(250,249,245,0.07)]"
            >
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.5}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M12 4.5v15m7.5-7.5h-15" />
              </svg>
              Open Folder
            </button>
          </div>

          <div className="flex items-center gap-4 text-xs text-[#555]">
            <button
              onClick={() => onNavigate('chat')}
              data-testid="chat-without-project"
              className="hover:text-[#B1ADA1] transition-colors"
              title="Try the chat with a cloud model or local model — no folder needed"
            >
              Chat without a project
            </button>
            <span className="text-[#333]">·</span>
            <button
              onClick={() => onNavigate('library')}
              className="hover:text-[#B1ADA1] transition-colors"
              title="New here? Grab a free model first — it takes about a minute"
            >
              Get your first model
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
