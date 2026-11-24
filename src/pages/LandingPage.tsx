import { useState, useEffect, useCallback, type ReactNode } from 'react';
import { useAppStore } from '../store/appStore';
import { getRecentProjects, addRecentProject } from '../lib/coding/workspace';
import { forgetProjectLocally } from '../lib/coding/projectLocalState';
import { openFolderDialog } from '../lib/coding/tauri';
import { listModels, checkOllamaHealth } from '../lib/tauri';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { CustomTitleBar } from '../components/CustomTitleBar';
import { BrandMark } from '../components/brand/BrandMark';
import { fitRungs, formatGb, largestFit, memoryBudget } from '../lib/machineFit';
import { formatBytes } from '../lib/utils';
import type { HardwareInfo } from '../lib/types';
import './landing.css';

interface LandingPageProps {
  onNavigate: (page: 'library' | 'chat' | 'coding' | 'settings') => void;
  /** Present once the app shell has been opened: a way back to where the user was. */
  resume?: { label: string; go: () => void };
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

const VARIANT_DISPLAY: Record<string, string> = {
  Cpu: 'CPU',
  Cuda12_4: 'NVIDIA CUDA 12.4',
  Cuda13_1: 'NVIDIA CUDA 13.1',
  Vulkan: 'Vulkan',
  Sycl: 'Intel SYCL',
  Metal: 'Apple Metal',
};

function extractVariantKey(variant: unknown): string {
  if (typeof variant === 'string') return variant;
  if (typeof variant === 'object' && variant !== null) return Object.keys(variant)[0] || 'Unknown';
  return 'Unknown';
}

function variantLabel(key: string): string {
  return VARIANT_DISPLAY[key] || key;
}

function folderName(path: string): string {
  return path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || path;
}

const FOLDER_PATH = 'M3 7.5A2.5 2.5 0 0 1 5.5 5h3.4a1.5 1.5 0 0 1 1.1.5l1.2 1.5h7.3A2.5 2.5 0 0 1 21 9.5v8A2.5 2.5 0 0 1 18.5 20h-13A2.5 2.5 0 0 1 3 17.5v-10Z';

export function LandingPage({ onNavigate, resume }: LandingPageProps) {
  const setWorkspaceRoot = useAppStore((s) => s.setWorkspaceRoot);
  const addToast = useAppStore((s) => s.addToast);
  const setInstalledModels = useAppStore((s) => s.setInstalledModels);
  const setOllamaConnected = useAppStore((s) => s.setOllamaConnected);
  const setOllamaVersion = useAppStore((s) => s.setOllamaVersion);
  const setHardwareInfo = useAppStore((s) => s.setHardwareInfo);
  const installedModels = useAppStore((s) => s.installedModels);
  const runtimeRunning = useAppStore((s) => s.ollamaConnected);
  const hasCloudKey = useAppStore((s) => Boolean(s.openRouterApiKey || s.claudeApiKey || s.openAiApiKey));

  const [recentProjects, setRecentProjects] = useState<string[]>(() => getRecentProjects());
  const [hardware, setHardware] = useState<HardwareInfo | null>(null);
  const [recommendedVariant, setRecommendedVariant] = useState('');
  const [binaryStatuses, setBinaryStatuses] = useState<BinaryStatus[]>([]);
  const [scanning, setScanning] = useState(true);
  const [installing, setInstalling] = useState(false);
  const [progress, setProgress] = useState<DownloadProgress | null>(null);
  const [installError, setInstallError] = useState<string | null>(null);
  const [opening, setOpening] = useState(false);

  useEffect(() => {
    let cancelled = false;

    void (async () => {
      const [health, hw, rec, statuses, models] = await Promise.all([
        checkOllamaHealth().catch(() => null),
        invoke<HardwareInfo>('detect_hardware').catch(() => null),
        invoke<unknown>('get_recommended_binary').catch(() => null),
        invoke<BinaryStatus[]>('get_binary_statuses').catch((): BinaryStatus[] => []),
        listModels().catch(() => null),
      ]);
      if (cancelled) return;
      setOllamaConnected(Boolean(health));
      setOllamaVersion(health ? health.version : null);
      setHardware(hw);
      if (hw) setHardwareInfo(hw);
      if (rec) setRecommendedVariant(extractVariantKey(rec));
      setBinaryStatuses(statuses);
      if (models) setInstalledModels(models);
      setScanning(false);
    })();

    const unlisten = listen<DownloadProgress>('binary-download-progress', (event) => {
      if (!cancelled) setProgress(event.payload);
    }).catch(() => null);

    return () => {
      cancelled = true;
      void unlisten.then((fn) => fn?.());
    };
  }, [setInstalledModels, setOllamaConnected, setOllamaVersion, setHardwareInfo]);

  const installedBinary = binaryStatuses.find((s) => s.installed);
  const runtimeInstalled = Boolean(installedBinary);
  const installedVariant = installedBinary ? extractVariantKey(installedBinary.variant) : '';
  // Progress events keep arriving if the user leaves and comes back mid-download.
  const downloadActive = installing || (progress !== null && progress.percentage > 0 && progress.percentage < 100);

  const ready = hasCloudKey || (runtimeInstalled && installedModels.length > 0);

  const installRuntime = useCallback(async (variant: string) => {
    setInstalling(true);
    setInstallError(null);
    setProgress(null);
    try {
      await invoke('download_binary', { variant });
      const statuses = await invoke<BinaryStatus[]>('get_binary_statuses');
      setBinaryStatuses(statuses);
    } catch (e) {
      setInstallError(e instanceof Error ? e.message : String(e));
    } finally {
      setInstalling(false);
      setProgress(null);
    }
  }, []);

  const handleOpenFolder = useCallback(async () => {
    if (opening) return;
    setOpening(true);
    try {
      const selected = await openFolderDialog();
      if (selected && typeof selected === 'string') {
        addRecentProject(selected);
        await setWorkspaceRoot(selected);
        onNavigate('coding');
      }
    } catch (err) {
      console.error('Failed to open directory:', err);
      addToast('Could not open that folder. Pick a different one and try again.', 'error');
    } finally {
      setOpening(false);
    }
  }, [opening, setWorkspaceRoot, onNavigate, addToast]);

  const handleSelectProject = useCallback(
    async (path: string) => {
      addRecentProject(path);
      try {
        await setWorkspaceRoot(path);
      } catch {
        addToast('Could not open that project. Check that the folder still exists, or pick another.', 'error');
        return;
      }
      onNavigate('coding');
    },
    [setWorkspaceRoot, onNavigate, addToast],
  );

  const handleRemoveRecentProject = useCallback(
    (path: string) => {
      forgetProjectLocally(path);
      setRecentProjects(getRecentProjects());
      // Clear the restored workspace too, so relaunching does not jump back
      // into a project the user just removed.
      const current = useAppStore.getState().workspaceRoot;
      if (current) {
        const norm = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
        if (norm(current) === norm(path)) void setWorkspaceRoot(null);
      }
    },
    [setWorkspaceRoot],
  );

  const greeting = greetingFor(new Date());
  const resumeTile = resume ? (
    <QuickLink
      onClick={resume.go}
      icon={<path d="M9 14 4 9l5-5M4 9h10.5a5.5 5.5 0 0 1 0 11H11" />}
      title={`Back to ${resume.label}`}
      hint="Pick up where you left off."
    />
  ) : null;

  return (
    <div className="landing flex h-full flex-col bg-canvas">
      <CustomTitleBar sidebarToggle={false} />
      <div className="landing__scroll min-h-0 flex-1 overflow-y-auto overflow-x-clip">
        <div className="glow-hero relative">
          <div className="landing__inner relative z-10 mx-auto w-full max-w-[1120px] px-6 pb-6 pt-6 lg:px-8 lg:pt-8">
            <div className="grid gap-x-8 gap-y-5 lg:grid-cols-[minmax(0,1fr)_380px]">
              <section aria-labelledby="home-heading" className="min-w-0">
                <span className="flex h-10 w-10 items-center justify-center rounded-xl border border-coral-tint bg-canvas-surface">
                  <BrandMark size={26} />
                </span>
                <h1 id="home-heading" className="mt-3 font-display text-[40px] leading-[1.05] text-ink">
                  {greeting}.
                </h1>
                <p className="mt-2 max-w-[46ch] text-[15px] leading-relaxed text-ink-muted">
                  Open a project folder and the agent works inside it. Your code stays on this computer.
                </p>

                <div className="mt-4 flex flex-wrap items-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => void handleOpenFolder()}
                    disabled={opening}
                    className="btn-primary h-10 rounded-lg px-5 text-[14px] disabled:opacity-60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-coral"
                  >
                    <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d={FOLDER_PATH} />
                      <path d="M12 11v5M9.5 13.5h5" />
                    </svg>
                    {opening ? 'Opening…' : 'Open folder'}
                  </button>
                  <button
                    type="button"
                    data-testid="chat-without-project"
                    onClick={() => onNavigate('chat')}
                    title="Chat with a local or cloud model. No folder needed."
                    className="btn-secondary h-10 rounded-lg px-4 text-[13.5px] focus-visible:outline focus-visible:outline-2 focus-visible:outline-coral"
                  >
                    Chat without a project
                  </button>
                </div>

                <div className="mt-5">
                  <h2 className="text-[15px] font-semibold text-ink">Recent projects</h2>
                  {recentProjects.length > 0 ? (
                    <ul className="panel mt-2 space-y-0.5 p-1.5">
                      {recentProjects.map((path) => (
                        <li key={path} className="group relative">
                          <button
                            type="button"
                            onClick={() => void handleSelectProject(path)}
                            title={path}
                            className="row-soft flex w-full min-w-0 items-center gap-3 py-1.5 pl-2 pr-10 text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-coral"
                          >
                            <span className="landing-tile shrink-0">
                              <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                <path d={FOLDER_PATH} />
                              </svg>
                            </span>
                            <span className="min-w-0">
                              <span className="block truncate text-[14px] font-medium text-ink">{folderName(path)}</span>
                              <span className="mt-0.5 block truncate font-mono text-[11px] text-ink-muted">{path}</span>
                            </span>
                          </button>
                          <button
                            type="button"
                            onClick={() => handleRemoveRecentProject(path)}
                            aria-label={`Remove ${folderName(path)} from recent projects`}
                            title="Remove from recent"
                            className="absolute right-2 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-full text-ink-muted opacity-0 transition-opacity hover:bg-accent-crail-tint hover:text-coral focus-visible:opacity-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-coral group-hover:opacity-100 group-focus-within:opacity-100"
                          >
                            <svg className="h-3.5 w-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2} aria-hidden="true">
                              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                            </svg>
                          </button>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <div className="panel-quiet mt-2 flex items-center gap-3 p-3">
                      <span className="landing-tile shrink-0">
                        <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                          <path d={FOLDER_PATH} />
                        </svg>
                      </span>
                      <p className="text-[13px] leading-relaxed text-ink-muted">No recent projects yet. Folders you open appear here.</p>
                    </div>
                  )}
                </div>
              </section>

              <MachineSection
                hardware={hardware}
                scanning={scanning}
                runtimeInstalled={runtimeInstalled}
                runtimeRunning={runtimeRunning}
                installedVariant={installedVariant}
                installedVersion={installedBinary?.version ?? null}
                recommendedVariant={recommendedVariant}
                modelCount={installedModels.length}
                ready={ready}
                downloadActive={downloadActive}
                progress={progress}
                installError={installError}
                onInstall={(variant) => void installRuntime(variant)}
                onAddModel={() => onNavigate('library')}
              />
            </div>

            <nav aria-label="Shortcuts" className={`landing__shortcuts mt-5 grid gap-2.5 ${resumeTile ? 'sm:grid-cols-3' : 'sm:grid-cols-2'}`}>
              {resumeTile}
              <QuickLink
                onClick={() => onNavigate('library')}
                icon={<path d="M12 3.5 3.5 8 12 12.5 20.5 8 12 3.5ZM3.5 12 12 16.5 20.5 12M3.5 16 12 20.5 20.5 16" />}
                title="Browse models"
                hint="Download open models that fit this computer."
              />
              <QuickLink
                onClick={() => onNavigate('settings')}
                icon={<path d="M4 7h8m4 0h4M4 17h3m4 0h9M14 7m-2 0a2 2 0 1 0 4 0 2 2 0 1 0-4 0M9 17m-2 0a2 2 0 1 0 4 0 2 2 0 1 0-4 0" />}
                title="Settings"
                hint="Provider keys, runtime and team options."
              />
            </nav>
          </div>
        </div>
      </div>
    </div>
  );
}

function greetingFor(now: Date): string {
  const hour = now.getHours();
  if (hour < 12) return 'Good morning';
  if (hour < 18) return 'Good afternoon';
  return 'Good evening';
}

function QuickLink({ onClick, icon, title, hint }: { onClick: () => void; icon: ReactNode; title: string; hint: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="panel-quiet group flex items-center gap-3 p-3 text-left transition-colors hover:border-canvas-hairline-strong hover:bg-canvas-hairline focus-visible:outline focus-visible:outline-2 focus-visible:outline-coral"
    >
      <span className="landing-tile shrink-0 transition-colors group-hover:border-coral-tint group-hover:text-coral">
        <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          {icon}
        </svg>
      </span>
      <span className="min-w-0">
        <span className="block text-[13.5px] font-medium text-ink">{title}</span>
        <span className="mt-0.5 block text-[12px] leading-snug text-ink-muted">{hint}</span>
      </span>
    </button>
  );
}

interface MachineSectionProps {
  hardware: HardwareInfo | null;
  scanning: boolean;
  runtimeInstalled: boolean;
  runtimeRunning: boolean;
  installedVariant: string;
  installedVersion: string | null;
  recommendedVariant: string;
  modelCount: number;
  ready: boolean;
  downloadActive: boolean;
  progress: DownloadProgress | null;
  installError: string | null;
  onInstall: (variant: string) => void;
  onAddModel: () => void;
}

function MachineSection(props: MachineSectionProps) {
  const { hardware, scanning, runtimeInstalled, runtimeRunning, installedVariant, installedVersion, recommendedVariant, modelCount, ready, downloadActive, progress, installError, onInstall, onAddModel } = props;

  const budget = hardware ? memoryBudget(hardware) : null;
  const rungs = budget ? fitRungs(budget) : [];
  const top = largestFit(rungs);

  let headline = '';
  let subline = '';
  if (!scanning && !hardware) {
    headline = 'Could not read this computer’s hardware.';
    subline = 'Model size estimates need your GPU and memory. You can still open a project or add a model.';
  } else if (hardware && budget) {
    headline = top ? `Runs models up to ${top.sizeB}B.` : 'Best for models under 3B.';
    subline = `${formatGb(budget.gb)} of ${budget.kind === 'gpu' ? 'GPU memory' : 'system memory'} for models. Sizes assume Q4 quantization.`;
  }

  const installTarget = runtimeInstalled ? '' : recommendedVariant || 'Cpu';
  const upgradeTarget =
    runtimeInstalled && recommendedVariant && recommendedVariant !== installedVariant && hardware && hardware.gpu_backend !== 'cpu_only'
      ? recommendedVariant
      : '';

  let step: { label: string; hint: string; run: () => void } | null = null;
  if (!ready && !scanning) {
    step = !runtimeInstalled
      ? { label: 'Install runtime', hint: `Downloads the ${variantLabel(installTarget)} build of llama.cpp so models can run on this computer.`, run: () => onInstall(installTarget) }
      : { label: 'Add a model', hint: 'The runtime is installed. Pick a model that fits this computer’s memory.', run: onAddModel };
  }

  const pending = scanning ? '' : undefined;
  const none = 'Not detected';

  return (
    <section aria-labelledby="machine-heading" className="panel-warm landing__machine min-w-0 self-start p-4">
      <div className="flex items-start gap-2.5">
        <span className="mt-0.5 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-coral-tint bg-canvas-elevated text-coral">
          <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <rect x="7" y="7" width="10" height="10" rx="2" />
            <path d="M9.5 3.5v3.5M14.5 3.5v3.5M9.5 17v3.5M14.5 17v3.5M3.5 9.5H7M3.5 14.5H7M17 9.5h3.5M17 14.5h3.5" />
          </svg>
        </span>
        <h2 id="machine-heading" className="landing__machine-heading font-display text-[26px] leading-[1.12] text-ink">
          {scanning ? <span className="inline-block h-[26px] w-[11ch] animate-pulse rounded-lg bg-canvas-hairline" role="status" aria-label="Reading this computer" /> : headline}
        </h2>
      </div>
      <p className="mt-1 text-[13px] leading-relaxed text-ink-muted text-pretty">{subline}</p>

      {rungs.length > 0 && (
        <ol className="landing__rungs mt-3 grid grid-cols-5 gap-2" aria-label="Model sizes this computer can run">
          {rungs.map((r) => (
            <li key={r.sizeB} className="min-w-0">
              <div className="meter">{r.fits && <div className="meter-fill w-full" />}</div>
              <p className={`mt-1.5 text-[13px] font-semibold tabular-nums ${r.fits ? 'text-ink' : 'text-ink-faint'}`}>
                {r.sizeB}B<span className="sr-only">{r.fits ? ' fits' : ' does not fit'}</span>
              </p>
              <p className={`font-mono text-[11px] tabular-nums ${r.fits ? 'text-ink-muted' : 'text-ink-faint'}`}>{formatGb(r.needGb)}</p>
            </li>
          ))}
        </ol>
      )}

      <dl className="landing__specs mt-3 grid grid-cols-2 gap-2 text-[12px]">
        <SpecTile className="col-span-2" label="Graphics" value={hardware ? `${hardware.selected_gpu_name || hardware.gpu_name}${hardware.vram_gb > 0 ? `, ${formatGb(hardware.vram_gb)}` : ''}` : pending ?? none} />
        <SpecTile label="Memory" value={hardware ? `${formatGb(hardware.ram_gb)} RAM` : pending ?? none} />
        <SpecTile label="Processor" value={hardware ? `${hardware.cpu_name ? `${hardware.cpu_name}, ` : ''}${hardware.cpu_cores} cores` : pending ?? none} />
        <SpecTile
          className="col-span-2"
          label="Runtime"
          value={
            scanning ? (
              ''
            ) : runtimeInstalled ? (
              <span className="inline-flex items-center gap-2">
                <span className={`h-2 w-2 rounded-full ${runtimeRunning ? 'bg-signal shadow-glow-sm' : 'bg-ink-faint'}`} aria-hidden="true" />
                {variantLabel(installedVariant)}
                {installedVersion ? ` ${installedVersion}` : ''}, {runtimeRunning ? 'running' : 'idle'}
              </span>
            ) : (
              'Not installed'
            )
          }
          action={
            upgradeTarget && !downloadActive ? (
              <button
                type="button"
                onClick={() => onInstall(upgradeTarget)}
                className="shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium text-coral transition-colors hover:bg-coral-tint focus-visible:outline focus-visible:outline-2 focus-visible:outline-coral"
              >
                Add {variantLabel(upgradeTarget)} build
              </button>
            ) : null
          }
        />
        <SpecTile className="col-span-2" label="Models" value={scanning ? '' : modelCount > 0 ? `${modelCount} installed` : 'None yet'} />
      </dl>

      {downloadActive ? (
        <div className="mt-3" role="status" aria-live="polite">
          <div className="flex items-baseline justify-between text-[12px]">
            <span className="font-medium text-ink">Installing runtime</span>
            <span className="font-mono tabular-nums text-ink-muted">{progress ? `${Math.round(progress.percentage)}%` : 'Starting…'}</span>
          </div>
          <div
            className="meter mt-2"
            role="progressbar"
            aria-label="Runtime download"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={progress ? Math.round(progress.percentage) : undefined}
          >
            <div className="meter-fill" style={{ width: `${progress ? progress.percentage : 4}%` }} />
          </div>
          {progress && progress.total_bytes > 0 && (
            <p className="mt-1.5 font-mono text-[11px] tabular-nums text-ink-muted">
              {formatBytes(progress.bytes_downloaded)} of {formatBytes(progress.total_bytes)}
            </p>
          )}
        </div>
      ) : (
        <>
          {installError && (
            <p role="alert" className="mt-3 rounded-lg border border-hairline-coral bg-accent-crail-tint px-3 py-2 text-[12px] leading-relaxed text-coral">
              Could not install the runtime: {installError}. Check your connection and try again.
            </p>
          )}
          {step && (
            <div className={`${installError ? 'mt-2' : 'mt-3'} rounded-xl border border-coral-tint bg-coral-tint p-3`}>
              <p className="text-[12.5px] leading-relaxed text-ink-soft">{step.hint}</p>
              <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1.5">
                <button type="button" onClick={step.run} className="btn-secondary h-9 rounded-lg border-coral-tint bg-coral-tint text-ink hover:bg-coral-tint focus-visible:outline focus-visible:outline-2 focus-visible:outline-coral">
                  {installError ? 'Try again' : step.label}
                </button>
                {step.label === 'Install runtime' && installTarget !== 'Cpu' && (
                  <button
                    type="button"
                    onClick={() => onInstall('Cpu')}
                    className="rounded-full px-2 py-1 text-[12px] text-ink-muted underline-offset-4 hover:text-ink hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-coral"
                  >
                    Install the CPU build instead
                  </button>
                )}
              </div>
            </div>
          )}
        </>
      )}
    </section>
  );
}

function SpecTile({ label, value, action, className = '' }: { label: string; value: ReactNode; action?: ReactNode; className?: string }) {
  return (
    <div className={`flex min-h-0 items-center justify-between gap-2 border-b border-hairline px-1 py-1.5 last:border-b-0 ${className}`}>
      <div className="min-w-0">
        <dt className="text-[11px] leading-tight text-ink-muted">{label}</dt>
        <dd className="mt-0.5 break-words text-[12.5px] font-medium leading-snug text-ink">{value}</dd>
      </div>
      {action}
    </div>
  );
}
