import { useState, useEffect, useCallback, type ReactNode } from 'react';
import { useAppStore } from '../store/appStore';
import { getRecentProjects, addRecentProject } from '../lib/coding/workspace';
import { forgetProjectLocally } from '../lib/coding/projectLocalState';
import { openFolderDialog } from '../lib/coding/tauri';
import { listModels, checkOllamaHealth } from '../lib/tauri';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { CustomTitleBar } from '../components/CustomTitleBar';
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

  return (
    <div className="landing flex h-full flex-col bg-canvas">
      <CustomTitleBar sidebarToggle={false} />
      <div className="landing__scroll min-h-0 flex-1 overflow-y-auto overflow-x-clip">
        <div className="landing__inner mx-auto w-full max-w-[1160px] px-5 pb-5 pt-5 lg:px-5 lg:pb-5 lg:pt-5">
          <div className="grid gap-x-5 gap-y-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,400px)]">
            <section aria-labelledby="home-heading" className="min-w-0">
              <h1 id="home-heading" className="font-display text-[42px] leading-[1.06] tracking-[-0.03em] text-ink sm:text-[46px]">
                <span className="block">Local models.</span>
                <span className="block">Signed evidence.</span>
              </h1>
              <p className="mt-4 max-w-[52ch] text-[14px] leading-relaxed text-ink-muted">
                Open a project and work locally. Every run leaves a signed receipt.
              </p>

              <div className="mt-5 flex flex-wrap items-center gap-x-5 gap-y-3">
                <button
                  type="button"
                  onClick={() => void handleOpenFolder()}
                  disabled={opening}
                  className="btn-primary h-10 rounded-md px-5 text-[13.5px] disabled:opacity-60"
                >
                  {opening ? 'Opening…' : 'Open folder'}
                </button>
                <TextAction
                  testId="chat-without-project"
                  onClick={() => onNavigate('chat')}
                  title="Chat with a local or cloud model. No folder needed."
                >
                  Chat without a project
                </TextAction>
              </div>

              <div className="mt-5">
                <div className="landing__section-head flex items-baseline justify-between gap-4">
                  <h2 className="text-[12.5px] font-medium text-ink-muted">Recent projects</h2>
                  {recentProjects.length > 1 && <span className="font-mono text-[11px] tabular-nums text-ink-faint">{recentProjects.length}</span>}
                </div>
                {recentProjects.length > 0 ? (
                  <ul>
                    {recentProjects.map((path) => (
                      <li key={path} className="landing__recent-row group relative">
                        <button
                          type="button"
                          onClick={() => void handleSelectProject(path)}
                          title={path}
                          className="landing__recent-open flex w-full min-w-0 items-baseline gap-4 py-3 pr-8 text-left"
                        >
                          <span className="landing__recent-name shrink-0 text-[13.5px] font-medium text-ink">{folderName(path)}</span>
                          <span className="landing__recent-path min-w-0 truncate font-mono text-[11px] text-ink-muted">{path}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => handleRemoveRecentProject(path)}
                          aria-label={`Remove ${folderName(path)} from recent projects`}
                          title="Remove from recent"
                          className="landing__remove absolute right-0 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center text-ink-muted opacity-0 transition-opacity focus-visible:opacity-100 group-hover:opacity-100 group-focus-within:opacity-100"
                        >
                          <svg className="h-3.5 w-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.8} aria-hidden="true">
                            <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                          </svg>
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p data-testid="open-first-project" className="mt-3 text-[13px] leading-relaxed text-ink-muted">
                    Open a folder to get started
                  </p>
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

          <nav aria-label="Shortcuts" className="landing__shortcuts w-full">
            {resume && <TextAction onClick={resume.go}>Back to {resume.label}</TextAction>}
            <TextAction onClick={() => onNavigate('library')}>Browse models</TextAction>
            <TextAction onClick={() => onNavigate('settings')}>Settings</TextAction>
          </nav>
        </div>
      </div>
    </div>
  );
}

/** A plain ruled text action. No tile, no pill, no fill, no trailing glyph. */
function TextAction({
  onClick,
  children,
  title,
  testId,
  muted = false,
}: {
  onClick: () => void;
  children: ReactNode;
  title?: string;
  testId?: string;
  muted?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      data-testid={testId}
      className={`landing__link ${muted ? 'landing__link--muted' : ''}`}
    >
      <span className="landing__link-text">{children}</span>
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
    <section aria-labelledby="machine-heading" className="landing__machine min-w-0 self-start">
      <div className="landing__machine-head">
        <h2 id="machine-heading" className="font-display text-[22px] leading-[1.15] tracking-[-0.02em] text-ink">
          {scanning ? <span role="status" className="font-sans text-[15px] font-normal text-ink-muted">Reading hardware…</span> : headline}
        </h2>
        {subline && <p className="mt-2 max-w-[42ch] text-[12.5px] leading-relaxed text-ink-muted">{subline}</p>}
      </div>

      <dl className="mt-1">
        <SpecRow label="Graphics" value={hardware ? `${hardware.selected_gpu_name || hardware.gpu_name}${hardware.vram_gb > 0 ? `, ${formatGb(hardware.vram_gb)}` : ''}` : pending ?? none} />
        <SpecRow label="Memory" value={hardware ? `${formatGb(hardware.ram_gb)} RAM` : pending ?? none} />
        <SpecRow label="Processor" value={hardware ? `${hardware.cpu_name ? `${hardware.cpu_name}, ` : ''}${hardware.cpu_cores} cores` : pending ?? none} />
        <SpecRow
          label="Runtime"
          value={
            scanning ? '' : runtimeInstalled ? (
              <span className="tabular-nums">
                {variantLabel(installedVariant)}
                {installedVersion ? ` ${installedVersion}` : ''}, {runtimeRunning ? 'running' : 'idle'}
              </span>
            ) : (
              'Not installed'
            )
          }
          action={
            upgradeTarget && !downloadActive ? (
              <TextAction muted onClick={() => onInstall(upgradeTarget)}>
                Add {variantLabel(upgradeTarget)} build
              </TextAction>
            ) : null
          }
        />
        <SpecRow label="Models" value={scanning ? '' : modelCount > 0 ? `${modelCount} installed` : 'None yet'} />
      </dl>

      {rungs.length > 0 && (
        <ol className="landing__fit-row mt-1" aria-label="Model sizes this computer can run">
          {rungs.map((r) => (
            <li key={r.sizeB} className="landing__fit-cell">
              <span className={`block text-[13px] tabular-nums ${r.fits ? 'font-semibold text-ink' : 'text-ink-faint'}`}>
                {r.sizeB}B<span className="sr-only">{r.fits ? ' fits' : ' does not fit'}</span>
              </span>
              <span className={`mt-0.5 block text-[11.5px] tabular-nums ${r.fits ? 'text-ink-muted' : 'text-ink-faint'}`}>
                {formatGb(r.needGb)}
              </span>
            </li>
          ))}
        </ol>
      )}

      {downloadActive ? (
        <div className="landing__step" role="status" aria-live="polite">
          <div className="flex items-baseline justify-between text-[12px]">
            <span className="font-medium text-ink">Installing runtime</span>
            <span className="font-mono tabular-nums text-ink-muted">{progress ? `${Math.round(progress.percentage)}%` : 'Starting…'}</span>
          </div>
          <div
            className="landing__progress meter mt-2"
            role="progressbar"
            aria-label="Runtime download"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={progress ? Math.round(progress.percentage) : undefined}
          >
            <div className="meter-fill" style={{ width: `${progress ? progress.percentage : 4}%` }} />
          </div>
          {progress && progress.total_bytes > 0 && (
            <p className="mt-2 text-[12px] leading-snug tabular-nums text-ink-muted">
              {formatBytes(progress.bytes_downloaded)} of {formatBytes(progress.total_bytes)}
            </p>
          )}
        </div>
      ) : (
        <div className="landing__step">
          {installError && (
            <p role="alert" className="landing__error text-[12.5px] leading-relaxed">
              Could not install the runtime: {installError}. Check your connection and try again.
            </p>
          )}
          {step && (
            <div className={installError ? 'mt-3' : ''}>
              <p className="max-w-[44ch] text-[12.5px] leading-relaxed text-ink-muted">{step.hint}</p>
              <div className="mt-3 flex flex-wrap items-center gap-x-6 gap-y-2">
                <TextAction onClick={step.run}>{installError ? 'Try again' : step.label}</TextAction>
                {step.label === 'Install runtime' && installTarget !== 'Cpu' && (
                  <TextAction muted onClick={() => onInstall('Cpu')}>
                    Install the CPU build instead
                  </TextAction>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

function SpecRow({ label, value, action, className = '' }: { label: string; value: ReactNode; action?: ReactNode; className?: string }) {
  return (
    <div className={`landing__spec-row flex min-w-0 items-baseline justify-between gap-4 py-2.5 ${className}`}>
      <dt className="shrink-0 text-[11.5px] leading-tight text-ink-muted">{label}</dt>
      <dd className="min-w-0 break-words text-right text-[12.5px] font-medium leading-snug text-ink">
        {value}
        {action && <span className="ml-3 whitespace-nowrap">{action}</span>}
      </dd>
    </div>
  );
}
