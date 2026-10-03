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

const PRIMARY_BTN =
  'inline-flex items-center justify-center gap-2 rounded-[10px] bg-[#f7a41d] px-4 py-2.5 text-[13px] font-medium text-[#1b1203] transition-colors hover:bg-[#e0920f] disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#ffc15e]';
const SECONDARY_BTN =
  'inline-flex items-center justify-center gap-2 rounded-[10px] border border-[rgba(214,228,243,0.12)] bg-[#151e27] px-4 py-2.5 text-[13px] font-medium text-[#eef3f8] transition-colors hover:bg-[#1c2733] disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#f7a41d]';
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

  return (
    <div className="flex h-full flex-col bg-[#0b1118]">
      <CustomTitleBar sidebarToggle={false} />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto grid w-full max-w-[1120px] gap-x-20 gap-y-14 px-10 py-14 lg:grid-cols-[minmax(0,1fr)_340px]">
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

          <section aria-labelledby="projects-heading" className="min-w-0">
            <h2 id="projects-heading" className="font-display text-[20px] text-[#eef3f8]">
              Projects
            </h2>
            <p className="mt-1.5 text-[13px] leading-relaxed text-[#8d9cac]">
              The agent works inside a folder you choose. Your code stays on this computer.
            </p>
            <button
              type="button"
              onClick={() => void handleOpenFolder()}
              disabled={opening}
              className={`mt-5 w-full ${ready ? PRIMARY_BTN : SECONDARY_BTN}`}
            >
              <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d={FOLDER_PATH} />
                <path d="M12 11v5M9.5 13.5h5" />
              </svg>
              Open folder
            </button>

            {recentProjects.length > 0 ? (
              <div className="mt-8">
                <h3 className="text-[12px] font-medium text-[#8d9cac]">Recent</h3>
                <ul className="mt-2">
                  {recentProjects.map((path) => (
                    <li key={path} className="group relative border-t border-[rgba(214,228,243,0.07)] first:border-t-0">
                      <button
                        type="button"
                        onClick={() => void handleSelectProject(path)}
                        title={path}
                        className="flex w-full min-w-0 items-center gap-3 rounded-md py-3 pr-9 text-left transition-colors hover:bg-[rgba(214,228,243,0.04)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#f7a41d]"
                      >
                        <svg className="h-[18px] w-[18px] shrink-0 text-[#627181] transition-colors group-hover:text-[#f7a41d]" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                          <path d={FOLDER_PATH} />
                        </svg>
                        <span className="min-w-0">
                          <span className="block truncate text-[14px] text-[#eef3f8]">{folderName(path)}</span>
                          <span className="block truncate font-mono text-[11px] text-[#627181]">{path}</span>
                        </span>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleRemoveRecentProject(path)}
                        aria-label={`Remove ${folderName(path)} from recent projects`}
                        title="Remove from recent"
                        className="absolute right-1 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-md text-[#627181] opacity-0 transition-opacity hover:bg-[rgba(224,112,112,0.12)] hover:text-[#e07070] focus-visible:opacity-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#f7a41d] group-hover:opacity-100 group-focus-within:opacity-100"
                      >
                        <svg className="h-3.5 w-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2} aria-hidden="true">
                          <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                        </svg>
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            ) : (
              <p className="mt-8 text-[13px] leading-relaxed text-[#627181]">
                No recent projects yet. Folders you open appear here.
              </p>
            )}

            <div className="mt-8 flex flex-wrap items-center gap-x-5 gap-y-2 border-t border-[rgba(214,228,243,0.07)] pt-5 text-[13px]">
 {resume && <TextLink onClick={resume.go}>Back to {resume.label}</TextLink>}
              <TextLink testId="chat-without-project" onClick={() => onNavigate('chat')} title="Chat with a local or cloud model. No folder needed.">
                Chat without a project
              </TextLink>
              <TextLink onClick={() => onNavigate('library')}>Browse models</TextLink>
              <TextLink onClick={() => onNavigate('settings')}>Settings</TextLink>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}

function TextLink({ children, onClick, testId, title }: { children: ReactNode; onClick: () => void; testId?: string; title?: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      data-testid={testId}
      title={title}
      className="rounded-sm text-[#8d9cac] underline-offset-4 transition-colors hover:text-[#eef3f8] hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#f7a41d]"
    >
      {children}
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
    <section aria-labelledby="machine-heading" className="min-w-0">
      <p className="text-[12px] font-medium text-[#8d9cac]">This computer</p>
      <h1 id="machine-heading" className="mt-3 min-h-[44px] max-w-[18ch] font-display text-[40px] leading-[1.08] text-[#eef3f8]">
        {scanning ? <span className="inline-block h-[40px] w-[11ch] animate-pulse rounded-md bg-[#151e27]" role="status" aria-label="Reading this computer" /> : headline}
      </h1>
      <p className="mt-3 min-h-[22px] max-w-[56ch] text-[14px] leading-relaxed text-[#8d9cac]">{subline}</p>

      {rungs.length > 0 && (
        <ol className="mt-8 grid max-w-[560px] grid-cols-5 gap-2" aria-label="Model sizes this computer can run">
          {rungs.map((r) => (
            <li key={r.sizeB} className="min-w-0">
              <div className={`h-1.5 rounded-full ${r.fits ? 'bg-[#f7a41d]' : 'bg-[#243040]'}`} />
              <p className={`mt-2 font-mono text-[13px] tabular-nums ${r.fits ? 'text-[#eef3f8]' : 'text-[#627181]'}`}>
                {r.sizeB}B<span className="sr-only">{r.fits ? ' fits' : ' does not fit'}</span>
              </p>
              <p className="font-mono text-[11px] tabular-nums text-[#627181]">{formatGb(r.needGb)}</p>
            </li>
          ))}
        </ol>
      )}

      <dl className="mt-10 max-w-[560px] text-[13px]">
        <SpecRow label="Graphics" value={hardware ? `${hardware.selected_gpu_name || hardware.gpu_name}${hardware.vram_gb > 0 ? `, ${formatGb(hardware.vram_gb)}` : ''}` : pending ?? none} />
        <SpecRow label="Memory" value={hardware ? `${formatGb(hardware.ram_gb)} RAM` : pending ?? none} />
        <SpecRow label="Processor" value={hardware ? `${hardware.cpu_name ? `${hardware.cpu_name}, ` : ''}${hardware.cpu_cores} cores` : pending ?? none} />
        <SpecRow
          label="Runtime"
          value={
            scanning ? (
              ''
            ) : runtimeInstalled ? (
              <span className="inline-flex items-center gap-2">
                <span className={`h-1.5 w-1.5 rounded-full ${runtimeRunning ? 'bg-[#5fd3b3]' : 'bg-[#627181]'}`} aria-hidden="true" />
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
                className="rounded-sm font-sans text-[12px] text-[#f7a41d] underline-offset-4 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#f7a41d]"
              >
                Add {variantLabel(upgradeTarget)} build
              </button>
            ) : null
          }
        />
        <SpecRow label="Models" value={scanning ? '' : modelCount > 0 ? `${modelCount} installed` : 'None yet'} last />
      </dl>

      {downloadActive ? (
        <div className="mt-8 max-w-[560px]" role="status" aria-live="polite">
          <div className="flex items-baseline justify-between text-[13px]">
            <span className="text-[#eef3f8]">Installing runtime</span>
            <span className="font-mono tabular-nums text-[#8d9cac]">{progress ? `${Math.round(progress.percentage)}%` : 'Starting…'}</span>
          </div>
          <div
            className="mt-2 h-1.5 overflow-hidden rounded-full bg-[#243040]"
            role="progressbar"
            aria-label="Runtime download"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={progress ? Math.round(progress.percentage) : undefined}
          >
            <div className="h-full rounded-full bg-[#f7a41d] transition-[width] duration-300" style={{ width: `${progress ? progress.percentage : 4}%` }} />
          </div>
          {progress && progress.total_bytes > 0 && (
            <p className="mt-1.5 font-mono text-[11px] tabular-nums text-[#627181]">
              {formatBytes(progress.bytes_downloaded)} of {formatBytes(progress.total_bytes)}
            </p>
          )}
        </div>
      ) : (
        <>
          {installError && (
            <p role="alert" className="mt-8 max-w-[560px] text-[13px] leading-relaxed text-[#e07070]">
              Could not install the runtime: {installError}. Check your connection and try again.
            </p>
          )}
          {step && (
            <div className={`${installError ? 'mt-3' : 'mt-8'} max-w-[560px]`}>
              <button type="button" onClick={step.run} className={PRIMARY_BTN}>
                {installError ? 'Try again' : step.label}
              </button>
              <p className="mt-2 text-[13px] leading-relaxed text-[#8d9cac]">{step.hint}</p>
              {step.label === 'Install runtime' && installTarget !== 'Cpu' && (
                <button
                  type="button"
                  onClick={() => onInstall('Cpu')}
                  className="mt-1 rounded-sm text-[13px] text-[#8d9cac] underline-offset-4 hover:text-[#eef3f8] hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#f7a41d]"
                >
                  Install the CPU build instead
                </button>
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
}

function SpecRow({ label, value, last, action }: { label: string; value: ReactNode; last?: boolean; action?: ReactNode }) {
  return (
    <div className={`flex min-h-[40px] items-baseline justify-between gap-6 border-t border-[rgba(214,228,243,0.07)] py-2.5 ${last ? 'border-b' : ''}`}>
      <dt className="shrink-0 text-[#8d9cac]">{label}</dt>
      <dd className="flex min-w-0 flex-wrap items-baseline justify-end gap-x-4 text-right font-mono text-[12px] tabular-nums text-[#d6dfe9]">
        <span className="min-w-0 break-words">{value}</span>
        {action}
      </dd>
    </div>
  );
}
