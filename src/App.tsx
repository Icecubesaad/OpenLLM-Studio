import { useState, useEffect, useRef, useCallback, lazy, Suspense, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useOllamaHealth } from './hooks/useOllamaHealth';
import { useAppStore } from './store/appStore';
import { LandingPage } from './pages/LandingPage';
import { CodingPage } from './pages/CodingPage';
import { ToastContainer } from './components/ToastContainer';
import { UpgradeModal } from './components/UpgradeModal';
import { ErrorBoundary } from './components/ErrorBoundary';
import { APP_VERSION, RELEASE_MANIFEST_URL, isRemoteVersionNewer } from './lib/release';
import { fetchReleaseManifest, listModels } from './lib/tauri';
import { invoke, invokeUnpinned } from './lib/tauriInvoke';
import { Onboarding, onboardingDone, type OnboardingProviderId } from './components/Onboarding';
import { PrivateAiSetup, privateAiSetupDone } from './components/Onboarding/PrivateAiSetup';
import { ProofRail } from './components/ProofRail';
import { BrandMark } from './components/brand/BrandMark';
import { BootScreen, BootButton } from './components/brand/BootScreen';
import { useDelayedFlag } from './components/brand/motion';
import { CommandPalette, COMMAND_PALETTE_OPEN_EVENT } from './components/CommandPalette';

const ModelLibraryPage = lazy(() => import('./pages/ModelLibraryPage').then(m => ({ default: m.ModelLibraryPage })));
const ChatPage = lazy(() => import('./pages/ChatPage').then(m => ({ default: m.ChatPage })));
const SettingsPage = lazy(() => import('./pages/SettingsPage').then(m => ({ default: m.SettingsPage })));
const TeamAdminPage = lazy(() => import('./pages/TeamAdminPage').then(m => ({ default: m.TeamAdminPage })));
const DashboardPage = lazy(() => import('./pages/DashboardPage').then(m => ({ default: m.DashboardPage })));

type Page = 'landing' | 'dashboard' | 'library' | 'chat' | 'coding' | 'settings' | 'team';

function App() {
  useOllamaHealth();
  const toasts = useAppStore((s) => s.toasts);
  const removeToast = useAppStore((s) => s.removeToast);
  const addToast = useAppStore((s) => s.addToast);
  const setReleaseUpdate = useAppStore((s) => s.setReleaseUpdate);
  const releaseUpdate = useAppStore((s) => s.releaseUpdate);
  const appSidebarOpen = useAppStore((s) => s.appSidebarOpen ?? true);
  const setInstalledModels = useAppStore((s) => s.setInstalledModels);
  const secretsReady = useAppStore((s) => s.secretsReady);
  const secretsError = useAppStore((s) => s.secretsError);
  const setSecretsReady = useAppStore((s) => s.setSecretsReady);
  const [secretHydrationRetry, setSecretHydrationRetry] = useState(0);
  const [currentPage, setCurrentPage] = useState<Page>('landing');
  const [dbPath, setDbPath] = useState<string>('');
  // Path is resolved before the health check finishes; it only becomes the
  // active dbPath once the database has proven it can open and write.
  const [pendingDbPath, setPendingDbPath] = useState<string>('');
  const [dbPathError, setDbPathError] = useState<string | null>(null);
  const [dbRetry, setDbRetry] = useState(0);
  const [dbVitals, setDbVitals] = useState<DbVitals | null>(null);
  const [showOnboarding, setShowOnboarding] = useState(false);
  const [showPrivateAiSetup, setShowPrivateAiSetup] = useState(false);
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  // Mirrors palette state so the keydown listener never goes stale.
  const commandPaletteOpenRef = useRef(false);
  const setPalette = useCallback((next: boolean) => {
    commandPaletteOpenRef.current = next;
    setCommandPaletteOpen(next);
  }, []);
  // The Private AI wizard follows the legacy first-run flow rather than
  // stacking on top of it. Existing installations that already finished that
  // flow are not interrupted; the localStorage flag keeps it a one-time path.
  const onboardingWasShown = useRef(false);
  // The shell mounts on first departure from the landing screen and then stays
  // mounted, so navigating Home never tears down a running agent or a chat.
  const shellMounted = useRef(false);
  const chatOpened = useRef(false);
  const libraryOpened = useRef(false);
  const lastShellPage = useRef<Page>('coding');
  const openRouterKey = useAppStore((s) => s.openRouterApiKey);
  const claudeKey = useAppStore((s) => s.claudeApiKey);
  const openAiKey = useAppStore((s) => s.openAiApiKey);
  const savedProviderKeys: OnboardingProviderId[] = [
    ...(openRouterKey ? ['openrouter' as const] : []),
    ...(claudeKey ? ['claude' as const] : []),
    ...(openAiKey ? ['openai' as const] : []),
  ];

  useEffect(() => {
    let cancelled = false;
    const hydrationRevision = useAppStore.getState().secretHydrationRevision;
    setSecretsReady(false, null);
    void invokeUnpinned<Record<string, string>>('get_app_secrets')
      .then(async (secrets) => {
        if (cancelled) return;

        // Migrate keys written by pre-vault packaged builds once. Do not
        // remove a legacy value until native storage confirms the write.
        const legacySecrets = [
          ['openrouter', 'openllm-openrouter-api-key'],
          ['openrouter', 'openllm-recommendation-api-key'],
          ['claude', 'openllm-claude-api-key'],
          ['openai', 'openllm-openai-api-key'],
          ['huggingface', 'openllm-hf-token'],
          ['huggingface', 'openllm-huggingface-api-key'],
        ] as const;
        const migrated = { ...secrets };
        const migrationFailures: string[] = [];
        for (const [name, storageKey] of legacySecrets) {
          const value = window.localStorage.getItem(storageKey);
          if (!value) continue;
          if (!migrated[name]) {
            try {
              await invokeUnpinned('set_app_secret', { name, value });
              migrated[name] = value;
            } catch (error) {
              // One bad legacy value must not block hydration of the others.
              // Keep the plaintext in place so it can be retried next launch.
              migrationFailures.push(storageKey);
              console.warn(`[App] Could not migrate legacy secret ${storageKey}:`, error);
              if (cancelled) return;
              continue;
            }
          }
          if (cancelled) return;
          // If two legacy aliases disagree, retain the un-migrated value
          // rather than deleting plaintext that was never saved natively.
          if (migrated[name] === value) {
            window.localStorage.removeItem(storageKey);
          }
        }
        // Always hydrate with whatever migrated successfully, even if some
        // legacy keys failed — a partial migration is not a boot failure.
        useAppStore.getState().hydrateAppSecrets(migrated, hydrationRevision);
        if (migrationFailures.length > 0) {
          addToast(
            `Some legacy keys could not be migrated (${migrationFailures.join(', ')}). They are still on this computer; re-enter them in Settings.`,
            'error',
          );
        }
      })
      .catch((error) => {
        if (!cancelled) {
          const message = error instanceof Error ? error.message : String(error);
          setSecretsReady(false, message);
          console.error('[App] Failed to load encrypted app secrets:', error);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [secretHydrationRetry, setSecretsReady, addToast]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      let path: string;
      try {
        path = await invoke<string>('get_db_path');
      } catch (err) {
        // No silent split-brain fallback: a relative './openllm_studio.db' would
        // fork chat history away from the real app-data DB. Stay on the boot
        // screen with the error instead of opening a phantom database.
        console.error('Failed to resolve database path:', err);
        if (!cancelled) setDbPathError(err instanceof Error ? err.message : String(err));
        return;
      }
      if (cancelled) return;
      setPendingDbPath(path);
      // Prove the DB works (open + schema + a real write) before anything can
      // fail at first send.
      try {
        const vitals = await invoke<DbVitals>('db_vitals');
        if (cancelled) return;
        setDbVitals(vitals);
        if (vitals.ok) setDbPath(path);
      } catch (err) {
        console.error('[App] DB vitals failed:', err);
        if (!cancelled) setDbVitals({ ...EMPTY_VITALS, ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [dbRetry]);

  // First-run onboarding: show it as soon as the workspace is ready, until a
  // provider is connected or the user skips.
  useEffect(() => {
    if (dbPath && !onboardingDone()) setShowOnboarding(true);
  }, [dbPath]);

  useEffect(() => {
    if (showOnboarding) onboardingWasShown.current = true;
  }, [showOnboarding]);

  useEffect(() => {
    if (dbPath && !showOnboarding && onboardingWasShown.current && !privateAiSetupDone()) {
      setShowPrivateAiSetup(true);
    }
  }, [dbPath, showOnboarding]);

  // Load optimization settings (incl. num_ctx) at app start so the agent
  // context dial / budget use Settings → Context Length everywhere — not only
  // after the user visits the Settings page once.
  useEffect(() => {
    if (!dbPath) return;
    let cancelled = false;
    (async () => {
      try {
        const { getOptimizationSettings } = await import('./lib/tauri');
        const settings = await getOptimizationSettings(dbPath);
        if (!cancelled) {
          useAppStore.getState().setOptimizationSettings(settings);
        }
      } catch (err) {
        console.error('[App] Failed to load optimization settings:', err);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [dbPath]);

  // Listen for navigation events from model cards / upgrade modal
  useEffect(() => {
    const handleNavigateToChat = (event: Event) => {
      // "Use in chat" names the model it wants; ChatPage may not be mounted
      // yet, so leave the choice where it can read it on mount.
      const model = (event as CustomEvent<{ model?: string }>).detail?.model;
      if (model) {
        try { window.localStorage.setItem('selected-model', model); } catch { /* storage unavailable */ }
      }
      setCurrentPage('chat');
    };
    const handleNavigateToSettings = () => {
      setCurrentPage('settings');
    };
    const handleNavigateToLibrary = () => {
      setCurrentPage('library');
    };
    // Command palette project / agent-session commands already select their
    // workspace and tab in the store; the shell only has to show the Agent page.
    const handleNavigateToCoding = () => {
      setCurrentPage('coding');
    };
    // Settings clears the one-time flag before dispatching this; the shell
    // only needs to mount the wizard overlay again.
    const handleNavigateToPrivateAiSetup = () => {
      setShowPrivateAiSetup(true);
    };

    window.addEventListener('navigate-to-chat', handleNavigateToChat);
    window.addEventListener('navigate-to-settings', handleNavigateToSettings);
    window.addEventListener('navigate-to-library', handleNavigateToLibrary);
    window.addEventListener('navigate-to-coding', handleNavigateToCoding);
    window.addEventListener('navigate-to-private-ai-setup', handleNavigateToPrivateAiSetup);
    return () => {
      window.removeEventListener('navigate-to-chat', handleNavigateToChat);
      window.removeEventListener('navigate-to-settings', handleNavigateToSettings);
      window.removeEventListener('navigate-to-library', handleNavigateToLibrary);
      window.removeEventListener('navigate-to-coding', handleNavigateToCoding);
      window.removeEventListener('navigate-to-private-ai-setup', handleNavigateToPrivateAiSetup);
    };
  }, []);

  // Global command palette (Ctrl/Cmd+K). This chord belongs to the palette
  // unconditionally: the Agent session sidebar only handles Ctrl/Cmd+N now
  // and never preventDefaults this key.
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.altKey || event.shiftKey) return;
      if (!(event.ctrlKey || event.metaKey)) return;
      if (event.key.toLowerCase() !== 'k') return;
      // One microtask of breathing room lets a genuinely modal surface claim
      // the key first; in normal use nothing else owns this chord.
      const shouldToggle = !commandPaletteOpenRef.current;
      queueMicrotask(() => {
        if (event.defaultPrevented) return;
        event.preventDefault();
        setPalette(shouldToggle);
      });
    };
    const handleOpen = () => setPalette(true);
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener(COMMAND_PALETTE_OPEN_EVENT, handleOpen);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener(COMMAND_PALETTE_OPEN_EVENT, handleOpen);
    };
  }, [setPalette]);

  // BE-02: one-time toast when Rust falls back on default optimization settings.
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    void import('@tauri-apps/api/event').then(({ listen }) => {
      void listen<string>('settings-load-warning', (event) => {
        addToast(event.payload || 'Optimization settings could not be loaded', 'error');
      }).then((fn) => {
        unlisten = fn;
      }).catch(() => {});
    });
    return () => {
      unlisten?.();
    };
  }, [addToast]);

  useEffect(() => {
    const checkForUpdate = async () => {
      try {
        const manifest = await fetchReleaseManifest(RELEASE_MANIFEST_URL);
        if (isRemoteVersionNewer(APP_VERSION, manifest.latestVersion)) {
          setReleaseUpdate({
            ...manifest,
            detectedAt: new Date().toISOString(),
          });
          addToast(`Update ${manifest.latestVersion} is available`, 'info');
        } else {
          setReleaseUpdate(null);
        }
      } catch {
        // Silently ignore — endpoint may not be set up yet
      }
    };

    checkForUpdate();
  }, [addToast, setReleaseUpdate]);

  // Load models on startup so ChatPage works immediately
  useEffect(() => {
    if (!secretsReady) return;
    listModels().then(setInstalledModels).catch(() => {});
  }, [secretsReady, setInstalledModels]);

  // Keep a corrupted/future route from rendering a blank shell. The landing
  // surface is the safe entry point when no known page matches.
  const safePage: Page = (['landing', 'dashboard', 'library', 'chat', 'coding', 'settings', 'team'] as Page[]).includes(currentPage)
    ? currentPage
    : 'landing';

  if (!secretsReady) {
    return (
      <BootScreen
        status={secretsError ? 'Secure storage did not unlock.' : 'Unlocking secure storage…'}
        error={secretsError ? `Could not load encrypted provider secrets: ${secretsError}` : null}
        actions={
          secretsError ? (
            <BootButton onClick={() => setSecretHydrationRetry((attempt) => attempt + 1)}>
              Retry secret storage
            </BootButton>
          ) : undefined
        }
      />
    );
  }

  if (!dbPath) {
    const dbFailed = Boolean(dbVitals && !dbVitals.ok);
    return (
      <BootScreen
        status={dbPathError || dbFailed ? 'Your workspace could not open.' : 'Opening your workspace…'}
        error={
          dbPathError
            ? `Could not resolve the database path: ${dbPathError}`
            : dbFailed
              ? `Database check failed: ${dbVitals?.error ?? 'unknown error'}`
              : null
        }
        actions={
          dbPathError ? (
            <BootButton
              onClick={() => {
                setDbPathError(null);
                setDbRetry((n) => n + 1);
              }}
            >
              Retry database connection
            </BootButton>
          ) : dbFailed ? (
            <>
              <BootButton
                onClick={() => {
                  setDbVitals(null);
                  setDbRetry((n) => n + 1);
                }}
              >
                Run database check again
              </BootButton>
              {pendingDbPath && (
                <BootButton onClick={() => setDbPath(pendingDbPath)}>Continue anyway</BootButton>
              )}
            </>
          ) : undefined
        }
        details={dbVitals ? <DbVitalsDetails vitals={dbVitals} /> : undefined}
      />
    );
  }

  if (safePage !== 'landing') shellMounted.current = true;
  if (safePage === 'chat') chatOpened.current = true;
  if (safePage === 'library') libraryOpened.current = true;
  if (safePage !== 'landing') lastShellPage.current = safePage;
  const onLanding = safePage === 'landing';

  return (
    <div className="h-full overflow-hidden bg-canvas">
      <ToastContainer toasts={toasts} onRemove={removeToast} />
      <CommandPalette open={commandPaletteOpen} onClose={() => setPalette(false)} />
      {/* P1-3: surfaces the upgrade modal when a Rust gate error fires. */}
      <UpgradeModal />
      {showOnboarding && (
        <Onboarding
          savedProviderKeys={savedProviderKeys}
          onFinished={() => setShowOnboarding(false)}
        />
      )}
      {showPrivateAiSetup && (
        <PrivateAiSetup onFinished={() => setShowPrivateAiSetup(false)} />
      )}
      {onLanding && (
        <ErrorBoundary label="Home" compact>
          <LandingPage
            onNavigate={setCurrentPage}
            resume={shellMounted.current ? { label: PAGE_LABELS[lastShellPage.current], go: () => setCurrentPage(lastShellPage.current) } : undefined}
          />
        </ErrorBoundary>
      )}
      {shellMounted.current && (
        <div className="flex h-full overflow-hidden" style={{ display: onLanding ? 'none' : undefined }}>
          {/* The title-bar logo toggle also collapses the page rail. */}
          <div
            className={`shrink-0 transition-width duration-200 ${appSidebarOpen ? '' : 'overflow-hidden'}`}
            style={{ width: appSidebarOpen ? RAIL_WIDTH : 0 }}
          >
            <SideNav currentPage={safePage} onNavigate={setCurrentPage} updateAvailable={Boolean(releaseUpdate)} />
          </div>

          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            {/* Models stays mounted once opened: its listeners are what finish
                a download that is still running after the user navigates away. */}
            {(safePage === 'library' || libraryOpened.current) && (
              <div
                className="h-full min-h-0 flex-col overflow-hidden"
                style={{ display: safePage === 'library' ? 'flex' : 'none' }}
              >
                <ErrorBoundary label="Models" compact>
                  <Suspense fallback={<PageLoader />}>
                    <ModelLibraryPage active={safePage === 'library'} />
                  </Suspense>
                </ErrorBoundary>
              </div>
            )}
            {/* Chat stays mounted once opened so the open conversation and any
                reply that is still streaming survive a trip to another page. */}
            {(safePage === 'chat' || chatOpened.current) && (
              <div
                className="h-full min-h-0 flex-col overflow-hidden"
                style={{ display: safePage === 'chat' ? 'flex' : 'none' }}
              >
                <ErrorBoundary label="Chat" compact>
                  <Suspense fallback={<PageLoader />}>
                    <ChatPage dbPath={dbPath} />
                  </Suspense>
                </ErrorBoundary>
              </div>
            )}
            {/* Keep CodingPage always mounted to preserve terminal/PTY sessions across page switches */}
            <div style={{ display: safePage === 'coding' ? '' : 'none' }} className="flex h-full min-h-0 flex-col overflow-hidden">
              <ErrorBoundary label="Agent" compact>
                <CodingPage />
              </ErrorBoundary>
            </div>
            {safePage === 'dashboard' && (
              <ErrorBoundary label="Dashboard" compact>
                <Suspense fallback={<PageLoader />}>
                  <DashboardPage onNavigate={setCurrentPage} />
                </Suspense>
              </ErrorBoundary>
            )}
            {safePage === 'settings' && (
              <ErrorBoundary label="Settings" compact>
                <Suspense fallback={<PageLoader />}>
                  <SettingsPage />
                </Suspense>
              </ErrorBoundary>
            )}
            {safePage === 'team' && (
              <ErrorBoundary label="Team" compact>
                <Suspense fallback={<PageLoader />}>
                  <TeamAdminPage />
                </Suspense>
              </ErrorBoundary>
            )}
          </div>
          <ProofRail />
        </div>
      )}
    </div>
  );
}

const RAIL_WIDTH = 72;

const PAGE_LABELS: Record<Page, string> = {
  landing: 'Home',
  dashboard: 'the dashboard',
  coding: 'the agent',
  chat: 'chat',
  library: 'models',
  settings: 'settings',
  team: 'team',
};

interface DbVitals {
  ok: boolean;
  open_ms: number;
  schema_ms: number;
  write_ms: number;
  total_ms: number;
  journal_mode: string;
  user_version: number;
  agent_sessions: number;
  agent_messages: number;
  error: string | null;
}

const EMPTY_VITALS: DbVitals = {
  ok: true,
  open_ms: 0,
  schema_ms: 0,
  write_ms: 0,
  total_ms: 0,
  journal_mode: '',
  user_version: 0,
  agent_sessions: 0,
  agent_messages: 0,
  error: null,
};

function DbVitalsDetails({ vitals }: { vitals: DbVitals }) {
  const rows: Array<[string, string]> = [
    ['Database', vitals.ok ? 'ready' : 'failed'],
    ['Open', `${vitals.open_ms} ms`],
    ['Schema', `${vitals.schema_ms} ms`],
    ['Write', `${vitals.write_ms} ms`],
    ['Journal mode', vitals.journal_mode || 'unknown'],
    ['Schema version', String(vitals.user_version)],
    ['Sessions', String(vitals.agent_sessions)],
    ['Messages', String(vitals.agent_messages)],
  ];
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1">
      {rows.map(([label, value]) => (
        <div key={label} className="contents">
          <dt className="text-ink-muted">{label}</dt>
          <dd className="text-right text-ink-soft">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function PageLoader() {
  // Route chunks load in well under a second; only show the loader if one
  // actually takes a moment.
  const visible = useDelayedFlag(true, 250);
  if (!visible) return <div className="h-full bg-canvas" />;
  return (
    <div className="flex h-full items-center justify-center bg-canvas">
      <div className="flex items-center gap-3 rounded-full border border-canvas-hairline bg-canvas-hairline py-2 pl-3 pr-5 text-[13px] text-ink-muted" role="status">
        <BrandMark size={24} spinning />
        Loading…
      </div>
    </div>
  );
}

interface NavItem {
  id: Page;
  label: string;
  icon: ReactNode;
}

function NavIcon({ children }: { children: ReactNode }) {
  return (
    <svg
      className="h-5 w-5"
      fill="none"
      stroke="currentColor"
      viewBox="0 0 24 24"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}

const TOP_ITEMS: NavItem[] = [
  { id: 'landing', label: 'Home', icon: <NavIcon><path d="M3.5 11.2 12 4l8.5 7.2M5.5 9.8V19a1 1 0 0 0 1 1h11a1 1 0 0 0 1-1V9.8M10 20v-5.5h4V20" /></NavIcon> },
  { id: 'dashboard', label: 'Dashboard', icon: <NavIcon><rect x="3" y="3.5" width="18" height="17" rx="2" /><path d="M3 9h18M9 9v11.5M12.5 13h5M12.5 17h5" /></NavIcon> },
  { id: 'coding', label: 'Agent', icon: <NavIcon><path d="m5 8 4.5 4L5 16M12.5 17H19" /><rect x="2.5" y="3.5" width="19" height="17" rx="3" /></NavIcon> },
  { id: 'chat', label: 'Chat', icon: <NavIcon><path d="M20.5 11.5a7.7 7.7 0 0 1-8.2 7.6 8.6 8.6 0 0 1-3-.6L4 20l1.4-4.3a7.6 7.6 0 0 1-.9-4.2A7.9 7.9 0 0 1 12.5 4a8 8 0 0 1 8 7.5Z" /></NavIcon> },
  { id: 'library', label: 'Models', icon: <NavIcon><path d="M12 3.5 3.5 8 12 12.5 20.5 8 12 3.5ZM3.5 12 12 16.5 20.5 12M3.5 16 12 20.5 20.5 16" /></NavIcon> },
];

const BOTTOM_ITEMS: NavItem[] = [
  { id: 'team', label: 'Team', icon: <NavIcon><path d="M16 19v-1.2a3.8 3.8 0 0 0-3.8-3.8H7.8A3.8 3.8 0 0 0 4 17.8V19M10 11a3.2 3.2 0 1 0 0-6.4 3.2 3.2 0 0 0 0 6.4ZM20 19v-1.2a3.8 3.8 0 0 0-2.8-3.7M15.5 4.8a3.2 3.2 0 0 1 0 6.2" /></NavIcon> },
  { id: 'settings', label: 'Settings', icon: <NavIcon><path d="M4 7h8m4 0h4M4 17h3m4 0h9" /><circle cx="14" cy="7" r="2" /><circle cx="9" cy="17" r="2" /></NavIcon> },
];

function SideNav({
  currentPage,
  onNavigate,
  updateAvailable,
}: {
  currentPage: Page;
  onNavigate: (p: Page) => void;
  updateAvailable: boolean;
}) {
  const setActiveMainTab = useAppStore((s) => s.setActiveMainTab);
  const [tip, setTip] = useState<{ label: string; x: number; y: number } | null>(null);

  const showTip = (label: string, el: HTMLElement) => {
    const r = el.getBoundingClientRect();
    setTip({ label, x: r.right + 12, y: r.top + r.height / 2 });
  };

  const renderItem = (item: NavItem) => {
    const active = currentPage === item.id;
    const hasUpdate = item.id === 'settings' && updateAvailable;
    const accessibleName = hasUpdate ? `${item.label}, update available` : item.label;

    return (
      <button
        key={item.id}
        type="button"
        onClick={() => {
          setTip(null);
          onNavigate(item.id);
          // Do NOT auto-open the most recent project here: that resurrected
          // "deleted" projects from localStorage. The workspace is restored
          // only through an explicit open or a recent-project click.
          if (item.id === 'coding') setActiveMainTab('agent');
        }}
        onMouseEnter={(e) => showTip(accessibleName, e.currentTarget)}
        onMouseLeave={() => setTip(null)}
        // A mouse click leaves focus behind; only keyboard focus earns a tooltip.
        onFocus={(e) => { if (e.currentTarget.matches(':focus-visible')) showTip(accessibleName, e.currentTarget); }}
        onBlur={() => setTip(null)}
        data-testid={`nav-${item.id}`}
        aria-label={accessibleName}
        aria-current={active ? 'page' : undefined}
        className={`relative mx-auto flex h-11 w-11 items-center justify-center rounded-cta border transition-colors duration-150 focus-visible:outline focus-visible:outline-2 focus-visible:outline-coral ${
          active
            ? 'border-canvas-surface bg-canvas-surface text-ink'
            : 'border-transparent text-ledger-soft hover:bg-ledger-rail hover:text-ledger-text'
        }`}
      >
        {item.icon}
        {hasUpdate && (
          <span aria-hidden="true" className="absolute right-1.5 top-1.5 h-2.5 w-2.5 rounded-full bg-coral ring-2 ring-canvas-raised" />
        )}
      </button>
    );
  };

  return (
    <nav
      aria-label="Main"
      className="relative flex h-full w-[72px] flex-col items-stretch border-r border-ledger-rail bg-ledger-rail py-4"
    >
      <div className="flex flex-col items-stretch gap-2">{TOP_ITEMS.map(renderItem)}</div>
      <div className="flex-1" />
      <div className="flex flex-col items-stretch gap-2">{BOTTOM_ITEMS.map(renderItem)}</div>
      {/* Portaled so the collapsing rail wrapper can never clip it. */}
      {tip &&
        createPortal(
          <div
            role="tooltip"
            style={{ left: tip.x, top: tip.y }}
            className="menu-surface pointer-events-none fixed z-[200] -translate-y-1/2 whitespace-nowrap rounded-xl px-3 py-1.5 text-[13px] font-medium text-ink"
          >
            {tip.label}
          </div>,
          document.body,
        )}
    </nav>
  );
}

export default App;
