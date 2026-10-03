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
      <div className="h-full flex flex-col bg-[#101820]">
        <CustomTitleBar />
        <div className="flex-1 flex flex-col items-center justify-center p-8 select-none">
          <div className="flex flex-col items-center gap-6 animate-fade-in-soft">
            <div className="relative">
              <div className="absolute inset-0 bg-[#f7a41d]/10 rounded-full blur-2xl animate-pulse-glow" />
              <img
                src="/logo.png"
                alt="OpenLLM Studio"
                className="w-14 h-14 rounded-xl object-contain relative z-10"
              />
            </div>
            <div className="text-center">
              <h1 className="font-display text-3xl text-[#d6dfe9] tracking-display mb-4">
                OpenLLM Studio
              </h1>
            </div>
            <div className="flex flex-col items-center gap-3">
              <LoadingGif size="w-32 h-32" />
              <span className="text-xs text-[#a5b3c1] font-mono">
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
      <div className="h-full flex flex-col bg-[#101820]">
        <CustomTitleBar />
        <div className="flex-1 flex flex-col items-center justify-center p-8 select-none">
          <div className="flex flex-col items-center gap-6 max-w-[420px] w-full animate-fade-in-soft">
            <div className="relative">
              <div className="absolute inset-0 bg-[#f7a41d]/10 rounded-full blur-2xl animate-pulse-glow" />
              <img
                src="/animation-logo.gif"
                alt="OpenLLM Studio"
                className="w-12 h-12 rounded-xl object-contain relative z-10"
              />
            </div>
            <div className="text-center">
              <h1 className="font-display text-2xl text-[#d6dfe9] tracking-display mb-2">
                Welcome to OpenLLM Studio
              </h1>
              <p className="text-xs text-[#627181] font-mono">Let's get you set up</p>
            </div>

            <div className="w-full bg-[#151e27] border border-[rgba(214,228,243,0.07)] rounded-xl p-5 space-y-4">
              {/* Scanning animation */}
              <div className="flex items-center gap-3">
                <img src="/animation-logo.gif" alt="Scanning" className="w-12 h-12 rounded-lg object-contain" />
                <div>
                  <p className="text-sm text-[#d6dfe9] font-medium">Scanning your hardware…</p>
                  <p className="text-xs text-[#627181] font-mono">Detecting GPU and system specs</p>
                </div>
              </div>

              {/* Hardware info */}
              {hardwareInfo && (
                <div className="space-y-2 pt-2 border-t border-[rgba(214,228,243,0.07)]">
                  <div className="flex justify-between text-xs">
                    <span className="text-[#627181]">GPU</span>
                    <span className="text-[#a5b3c1] font-mono">{hardwareInfo.gpu_name || 'Not detected'}</span>
                  </div>
                  <div className="flex justify-between text-xs">
                    <span className="text-[#627181]">VRAM</span>
                    <span className="text-[#a5b3c1] font-mono">{hardwareInfo.vram_gb.toFixed(1)} GB</span>
                  </div>
                  <div className="flex justify-between text-xs">
                    <span className="text-[#627181]">System RAM</span>
                    <span className="text-[#a5b3c1] font-mono">{hardwareInfo.ram_gb.toFixed(0)} GB</span>
                  </div>
                  <div className="flex justify-between text-xs">
                    <span className="text-[#627181]">CPU Cores</span>
                    <span className="text-[#a5b3c1] font-mono">{hardwareInfo.cpu_cores}</span>
                  </div>
                </div>
              )}

              {/* Recommended binary */}
              {recommendedVariant && (
                <div className="pt-2 border-t border-[rgba(214,228,243,0.07)]">
                  <p className="text-xs text-[#a5b3c1] mb-3">
                    We detected{' '}
                    <span className="text-[#f7a41d] font-medium">
                      {VARIANT_DISPLAY[recommendedVariant] || recommendedVariant}
                    </span>{' '}
                    on your system. Download the optimized runtime for faster inference?
                  </p>

                  {downloading && progress && (
                    <div className="mb-3">
                      <div className="flex justify-between text-xs text-[#a5b3c1] mb-1">
                        <span>Downloading…</span>
                        <span>{progress.percentage.toFixed(0)}%</span>
                      </div>
                      <div className="h-1.5 bg-[#243040] rounded-full overflow-hidden">
                        <div
                          className="h-full bg-[#f7a41d] transition-all duration-300 rounded-full"
                          style={{ width: `${progress.percentage}%` }}
                        />
                      </div>
                      <p className="text-xs text-[#627181] mt-1 font-mono">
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
                      className="flex-1 px-4 py-2.5 bg-[#f7a41d] hover:bg-[#e0920f] text-[#1b1203] text-xs font-medium rounded-lg transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      {downloading ? 'Downloading…' : 'Download & Enable'}
                    </button>
                    <button
                      onClick={handleSkip}
                      disabled={downloading}
                      className="px-4 py-2.5 bg-[#18222d] hover:bg-[#243040] text-[#a5b3c1] text-xs font-medium rounded-lg border border-[#2c3a4b] transition-colors disabled:opacity-50"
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
    <div className="h-full bg-[#0b1118] flex flex-col">
      <CustomTitleBar />

      <div className="flex min-h-0 flex-1">
        {/* ── Left brand banner ─────────────────────────────────────── */}
        <aside className="hidden md:flex w-[42%] shrink-0 flex-col justify-between border-r border-[rgba(214,228,243,0.05)] bg-[#090e14] p-12 select-none">
          <div>
            <div className="relative w-fit">
              <div className="absolute inset-0 bg-[#f7a41d]/10 rounded-full blur-2xl animate-pulse-glow" />
              <img src="/logo.png" alt="OpenLLM Studio" className="w-16 h-16 rounded-2xl object-contain relative z-10" />
            </div>
            <div className="mt-8 text-[11px] font-mono uppercase tracking-[0.2em] text-[#f7a41d]">local-first ai studio</div>
            <h1 className="mt-3 font-display text-[42px] leading-[1.1] tracking-display text-[#d6dfe9]">
              OpenLLM
              <br />
              Studio
            </h1>
            <p className="mt-5 max-w-[340px] text-[14px] leading-relaxed text-[#8d9cac]">
              A terminal-native coding agent with model management and a full local
              runtime. Your files, your keys, your machine.
            </p>
          </div>

          <div className="space-y-3">
            {[
              ['Agent', 'Reads, edits, runs, and verifies — every change reviewable'],
              ['Models', 'Local runtimes or any provider through one key'],
              ['Privacy', 'Nothing leaves this computer unless you connect a provider'],
            ].map(([title, blurb]) => (
              <div key={title} className="flex gap-3">
                <span className="mt-1.5 h-1 w-1 shrink-0 rounded-full bg-[#f7a41d]" />
                <span>
                  <span className="text-[13px] text-[#d6dfe9]">{title}</span>
                  <span className="block text-[11px] leading-snug text-[#627181]">{blurb}</span>
                </span>
              </div>
            ))}
          </div>

          <div className="flex items-center gap-3 font-mono text-[11px]">
            <button
              onClick={() => onNavigate('chat')}
              data-testid="chat-without-project"
              className="hover:text-[#a5b3c1] transition-colors"
              title="Try the chat with a cloud model or local model — no folder needed"
            >
              chat without a project
            </button>
            <span className="text-[#333]">·</span>
            <button
              onClick={() => onNavigate('library')}
              className="hover:text-[#a5b3c1] transition-colors"
              title="New here? Grab a free model first — it takes about a minute"
            >
              get your first model
            </button>
          </div>
        </aside>

        {/* ── Right: projects ───────────────────────────────────────── */}
        <main className="flex min-w-0 flex-1 flex-col overflow-y-auto">
          <div className="mx-auto w-full max-w-[720px] flex-1 px-10 py-12">
            <div className="flex items-start justify-between">
              <div>
                <div className="text-[11px] font-mono uppercase tracking-[0.2em] text-[#f7a41d]">projects</div>
                <h2 className="mt-2 font-display text-[28px] tracking-display text-[#d6dfe9]">
                  {recentProjects.length > 0 ? 'Pick up where you left off' : 'Open your first project'}
                </h2>
                <p className="mt-2 text-[13px] text-[#8d9cac]">
                  {recentProjects.length > 0
                    ? 'The agent works inside a project folder you choose.'
                    : 'Open a folder and the agent works inside it — your code stays on this machine.'}
                </p>
              </div>
              <button
                onClick={handleOpenFolder}
                className="shrink-0 flex items-center gap-2 rounded-xl bg-[#f7a41d] px-4 py-2.5 text-[12px] font-medium text-[#1b1203] hover:bg-[#e0920f] transition-colors"
              >
                <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.8}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M12 4.5v15m7.5-7.5h-15" />
                </svg>
                Open folder
              </button>
            </div>

            {/* Continue card — the last workspace, one click. */}
            {recentProjects.length > 0 && (
              <button
                type="button"
                onClick={() => handleSelectProject(recentProjects[0])}
                className="group mt-8 flex w-full items-center justify-between rounded-2xl border border-[#f7a41d]/40 bg-[#f7a41d]/10 px-6 py-5 text-left transition-colors hover:bg-[#f7a41d]/15"
                title={recentProjects[0]}
              >
                <span>
                  <span className="text-[10px] font-mono uppercase tracking-[0.2em] text-[#E8A090]">continue</span>
                  <span className="mt-1 block truncate font-display text-lg text-[#d6dfe9]">
                    {recentProjects[0].split(/[\\/]/).pop() || recentProjects[0]}
                  </span>
                  <span className="mt-0.5 block truncate font-mono text-[11px] text-[#8d9cac]">{recentProjects[0]}</span>
                </span>
                <svg className="h-5 w-5 shrink-0 text-[#f7a41d] transition-transform group-hover:translate-x-1" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M5 12h14m-6-6 6 6-6 6" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </button>
            )}

            <div className="mt-8">
              <div className="text-[11px] font-mono uppercase tracking-[0.2em] text-[#627181]">
                all projects {recentProjects.length > 0 ? `(${recentProjects.length})` : ''}
              </div>

              {recentProjects.length === 0 ? (
                <div className="mt-4 rounded-2xl border border-dashed border-[rgba(214,228,243,0.12)] p-10 text-center">
                  <p className="text-[13px] text-[#8d9cac]">No projects yet.</p>
                  <p className="mt-1 text-[11px] text-[#555]">Your code stays on your machine. Nothing uploads anywhere.</p>
                </div>
              ) : (
                <div className="mt-3 space-y-1">
                  {recentProjects.slice(1).map((path) => (
                    <div
                      key={path}
                      className="group flex w-full items-center gap-2 rounded-xl hover:bg-[rgba(214,228,243,0.04)] transition-colors"
                    >
                      <button
                        type="button"
                        onClick={() => handleSelectProject(path)}
                        className="flex min-w-0 flex-1 items-center gap-3 px-4 py-3.5 text-left"
                        title={path}
                      >
                        <svg className="h-5 w-5 shrink-0 text-[#627181] group-hover:text-[#f7a41d] transition-colors" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.5}>
                          <path strokeLinecap="round" strokeLinejoin="round" d="M2.25 12.75V12A2.25 2.25 0 0 1 4.5 9.75h15A2.25 2.25 0 0 1 21.75 12v.75m-8.69-6.44-2.12-2.12a1.5 1.5 0 0 0-1.061-.44H4.5A2.25 2.25 0 0 0 2.25 6v12a2.25 2.25 0 0 0 2.25 2.25h15A2.25 2.25 0 0 0 21.75 18V9a2.25 2.25 0 0 0-2.25-2.25h-5.379a1.5 1.5 0 0 1-1.06-.44Z" />
                        </svg>
                        <span className="min-w-0">
                          <span className="block truncate text-[14px] text-[#d6dfe9]">
                            {path.split(/[\\/]/).pop() || path}
                          </span>
                          <span className="block truncate font-mono text-[11px] text-[#627181]">{path}</span>
                        </span>
                      </button>
                      <button
                        type="button"
                        onClick={(e) => handleRemoveRecentProject(path, e)}
                        className="mr-2 shrink-0 rounded-md p-1.5 text-[#627181] opacity-0 group-hover:opacity-100 hover:bg-[rgba(224,112,112,0.10)] hover:text-[#E07070] transition-all"
                        title="Remove from recent"
                        aria-label={`Remove ${formatPath(path)} from recent projects`}
                      >
                        <svg className="h-3.5 w-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2}>
                          <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                        </svg>
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </main>
      </div>
    </div>
  );
}
