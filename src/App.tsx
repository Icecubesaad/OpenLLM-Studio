import { useState, useEffect, lazy, Suspense } from 'react';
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
import { Onboarding, onboardingDone } from './components/Onboarding';

const ModelLibraryPage = lazy(() => import('./pages/ModelLibraryPage').then(m => ({ default: m.ModelLibraryPage })));
const ChatPage = lazy(() => import('./pages/ChatPage').then(m => ({ default: m.ChatPage })));
const SettingsPage = lazy(() => import('./pages/SettingsPage').then(m => ({ default: m.SettingsPage })));
const TeamAdminPage = lazy(() => import('./pages/TeamAdminPage').then(m => ({ default: m.TeamAdminPage })));

type Page = 'landing' | 'library' | 'chat' | 'coding' | 'settings' | 'team';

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
  const [dbPathError, setDbPathError] = useState<string | null>(null);
  const [dbPathRetry, setDbPathRetry] = useState(0);
  const [dbVitals, setDbVitals] = useState<{
    ok: boolean;
    open_ms: number; schema_ms: number; write_ms: number; total_ms: number;
    journal_mode: string; user_version: number; agent_sessions: number; agent_messages: number;
    error: string | null;
  } | null>(null);
  const [vitalsRetry, setVitalsRetry] = useState(0);
  const [showOnboarding, setShowOnboarding] = useState(false);
  const openRouterKey = useAppStore((s) => s.openRouterApiKey);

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
        for (const [name, storageKey] of legacySecrets) {
          const value = window.localStorage.getItem(storageKey);
          if (!value) continue;
          if (!migrated[name]) {
            await invokeUnpinned('set_app_secret', { name, value });
            migrated[name] = value;
          }
          if (cancelled) return;
          // If two legacy aliases disagree, retain the un-migrated value
          // rather than deleting plaintext that was never saved natively.
          if (migrated[name] === value) {
            window.localStorage.removeItem(storageKey);
          }
        }
        useAppStore.getState().hydrateAppSecrets(migrated, hydrationRevision);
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
  }, [secretHydrationRetry, setSecretsReady]);

  useEffect(() => {
    const getDbPath = async () => {
      try {
        const path = await invoke<string>('get_db_path');
        console.log('[App] Database path:', path);
        setDbPath(path);
        // Prove the DB actually works before anything can fail at first send:
        // open + schema + a real write, with timings shown on the load screen.
        try {
          const vitals = await invoke<{ ok: boolean; open_ms: number; schema_ms: number; write_ms: number; total_ms: number; journal_mode: string; user_version: number; agent_sessions: number; agent_messages: number; error: string | null }>('db_vitals');
          console.log('[App] DB vitals:', JSON.stringify(vitals));
          setDbVitals(vitals);
        } catch (err) {
          console.error('[App] DB vitals failed:', err);
          setDbVitals({ ok: false, open_ms: 0, schema_ms: 0, write_ms: 0, total_ms: 0, journal_mode: '', user_version: 0, agent_sessions: 0, agent_messages: 0, error: err instanceof Error ? err.message : String(err) });
        }
      } catch (err) {
        // No silent split-brain fallback: a relative './openllm_studio.db' would
        // fork chat history away from the real app-data DB. Stay on the loading
        // screen with the error instead of opening a phantom database.
        console.error('Failed to resolve database path:', err);
        setDbPathError(err instanceof Error ? err.message : String(err));
      }
    };
    
    getDbPath();
  }, [dbPathRetry, vitalsRetry]);

  // First-run onboarding: once the environment is ready, show it until a
  // provider is connected or the user dismisses it.
  useEffect(() => {
    if (dbPath && !onboardingDone()) {
      const t = setTimeout(() => setShowOnboarding(true), 400);
      return () => clearTimeout(t);
    }
  }, [dbPath]);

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
    const handleNavigateToChat = () => {
      setCurrentPage('chat');
    };
    const handleNavigateToSettings = () => {
      setCurrentPage('settings');
    };
    const handleNavigateToLibrary = () => {
      setCurrentPage('library');
    };

    window.addEventListener('navigate-to-chat', handleNavigateToChat);
    window.addEventListener('navigate-to-settings', handleNavigateToSettings);
    window.addEventListener('navigate-to-library', handleNavigateToLibrary);
    return () => {
      window.removeEventListener('navigate-to-chat', handleNavigateToChat);
      window.removeEventListener('navigate-to-settings', handleNavigateToSettings);
      window.removeEventListener('navigate-to-library', handleNavigateToLibrary);
    };
  }, []);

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
  const safePage: Page = (['landing', 'library', 'chat', 'coding', 'settings', 'team'] as Page[]).includes(currentPage)
    ? currentPage
    : 'landing';

  if (!secretsReady) {
    return (
      <div className="flex items-center justify-center h-full bg-[#0b1118]">
        <div className="flex flex-col items-center gap-4 animate-fade-in-soft">
          <img src="/animation-logo.gif" alt="OpenLLM Studio" className="w-20 h-20 rounded-md object-contain" />
          <p className="font-display text-2xl text-[#d6dfe9] tracking-display">OpenLLM Studio</p>
          {secretsError ? (
            <>
              <p className="text-xs text-[#E07070] font-mono max-w-[420px] text-center">
                Could not load encrypted provider secrets: {secretsError}
              </p>
              <button
                type="button"
                onClick={() => setSecretHydrationRetry((attempt) => attempt + 1)}
                className="rounded-lg bg-[#1c2733] px-3 py-1.5 text-xs text-[#d6dfe9] hover:bg-[#243040]"
              >
                Retry secret storage
              </button>
            </>
          ) : (
            <p className="text-xs text-[#627181] font-mono">loading secure storage…</p>
          )}
        </div>
      </div>
    );
  }

  if (!dbPath) {
    return (
      <div className="flex items-center justify-center h-full bg-[#0b1118]">
        <div className="flex flex-col items-center gap-4 animate-fade-in-soft">
          <img src="/animation-logo.gif" alt="OpenLLM Studio" className="w-20 h-20 rounded-md object-contain" />
          <p className="font-display text-2xl text-[#d6dfe9] tracking-display">OpenLLM Studio</p>
          <p className="text-xs text-[#627181] font-mono">loading workspace…</p>
          {dbVitals && (
            <div className="mt-2 flex flex-col items-center gap-1 font-mono text-[11px]">
              <span className={dbVitals.ok ? 'text-[#5fd3b3]' : 'text-[#E07070]'}>
                {dbVitals.ok ? '✓' : '✗'} database {' '}
                <span className="text-[#627181]">
                  open {dbVitals.open_ms}ms · schema {dbVitals.schema_ms}ms · write {dbVitals.write_ms}ms
                </span>
              </span>
              {dbVitals.ok && (
                <span className="text-[#3e4a59]">
                  journal {dbVitals.journal_mode || '?'} · v{dbVitals.user_version} · {dbVitals.agent_sessions} sessions · {dbVitals.agent_messages} messages
                </span>
              )}
            </div>
          )}
          {dbPathError && (
            <>
              <p className="text-xs text-[#E07070] font-mono max-w-[420px] text-center">
                Could not resolve the database path: {dbPathError}
              </p>
              <button
                type="button"
                onClick={() => {
                  setDbPath('');
                  setDbPathError(null);
                  setDbPathRetry((attempt) => attempt + 1);
                }}
                className="rounded-lg bg-[#1c2733] px-3 py-1.5 text-xs text-[#d6dfe9] hover:bg-[#243040]"
              >
                Retry database connection
              </button>
            </>
          )}
          {dbVitals && !dbVitals.ok && (
            <>
              <p className="text-xs text-[#E07070] font-mono max-w-[420px] text-center">
                Database check failed: {dbVitals.error}
              </p>
              <button
                type="button"
                onClick={() => { setDbVitals(null); setVitalsRetry((n) => n + 1); }}
                className="rounded-lg bg-[#1c2733] px-3 py-1.5 text-xs text-[#d6dfe9] hover:bg-[#243040]"
              >
                Run database check again
              </button>
            </>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="h-full overflow-hidden bg-[#0b1118]">
      <ToastContainer toasts={toasts} onRemove={removeToast} />
      {/* P1-3: surfaces the upgrade modal when a Rust gate error fires. */}
      <UpgradeModal />
      {showOnboarding && (
        <Onboarding
          hasProviderKey={Boolean(openRouterKey)}
          onFinished={() => setShowOnboarding(false)}
        />
      )}
      {safePage === 'landing' ? (
        <ErrorBoundary label="Landing" compact>
          <LandingPage onNavigate={setCurrentPage} />
        </ErrorBoundary>
      ) : (
        <div className="flex h-full overflow-hidden">
          {/* The title-bar logo toggle also collapses the page rail, zcode-style. */}
          <div
            className="overflow-hidden transition-[width] duration-200 ease-editorial shrink-0"
            style={{ width: appSidebarOpen ? 64 : 0 }}
          >
            <SideNav currentPage={safePage} onNavigate={setCurrentPage} updateAvailable={Boolean(releaseUpdate)} />
          </div>
          
          <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
            {safePage === 'library' && (
              <ErrorBoundary label="Models" compact>
                <Suspense fallback={<PageLoader />}>
                  <ModelLibraryPage />
                </Suspense>
              </ErrorBoundary>
            )}
            {safePage === 'chat' ? (
              <ErrorBoundary label="Chat" compact>
                <Suspense fallback={<PageLoader />}>
                  <ChatPage dbPath={dbPath} />
                </Suspense>
              </ErrorBoundary>
            ) : (
              // Keep ChatPage mounted (hidden) so the active conversation survives
              // navigating to another section and back. State lives in the global
              // store, so this preserves the open chat without a DB re-read.
              // It still needs its own Suspense boundary because ChatPage is lazy.
              <div style={{ display: 'none' }} className="h-full">
                <Suspense fallback={null}>
                  <ChatPage dbPath={dbPath} />
                </Suspense>
              </div>
            )}
            {/* Keep CodingPage always mounted to preserve terminal/PTY sessions across page switches */}
            <div style={{ display: safePage === 'coding' ? '' : 'none' }} className="h-full min-h-0 flex flex-col overflow-hidden">
              <ErrorBoundary label="Code" compact>
                <CodingPage />
              </ErrorBoundary>
            </div>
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
        </div>
      )}
    </div>
  );
}

function PageLoader() {
  return (
    <div className="flex items-center justify-center h-full bg-[#101820]">
      <div className="flex flex-col items-center gap-3 animate-fade-in-soft">
        <img
          src="/animation-logo.gif"
          alt="Loading"
          className="w-32 h-32 object-contain"
        />
        <p className="text-xs text-[#627181] font-mono">loading…</p>
      </div>
    </div>
  );
}

interface NavItem {
  id: Page;
  label: string;
  icon: React.ReactNode;
}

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

  const topItems: NavItem[] = [
    {
      id: 'library',
      label: 'Models',
      icon: (
        <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.6}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z" />
        </svg>
      ),
    },
    {
      id: 'chat',
      label: 'Chat',
      icon: (
        <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.6}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z" />
        </svg>
      ),
    },
    {
      id: 'coding',
      label: 'Code',
      icon: (
        <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.6}>
          <path strokeLinecap="round" strokeLinejoin="round" d="m9 8-5 4 5 4M15 8l5 4-5 4M13 6l-2 12" />
        </svg>
      ),
    },
  ];

  const bottomItems: NavItem[] = [
    {
      id: 'team',
      label: 'Team',
      icon: (
        <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.6}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M12 4.354a4 4 0 110 5.292M15 21H3v-1a6 6 0 0112 0v1zm0 0h6v-1a6 6 0 00-9-5.197m13.5-9a2.5 2.5 0 11-5 0 2.5 2.5 0 015 0z" />
        </svg>
      ),
    },
    {
      id: 'settings',
      label: 'Settings',
      icon: (
        <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.6}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z" />
          <path strokeLinecap="round" strokeLinejoin="round" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
        </svg>
      ),
    },
  ];

  const renderItem = (item: NavItem) => {
    const active = currentPage === item.id;
    const showUpdateDot = item.id === 'settings' && updateAvailable;
    
    const handleClick = () => {
      onNavigate(item.id);
      if (item.id === 'coding') {
        setActiveMainTab('agent');
        // Do NOT auto-open the most recent project here. That resurrected
        // "deleted" projects from localStorage and re-upserted them into the DB
        // as soon as the user clicked Code. Workspace is restored only via:
        // - explicit Open Folder / landing recent click
        // - openllm-last-workspace-root if the user never cleared it
      }
    };

    return (
      <div key={item.id} className="relative group">
        <button
          onClick={handleClick}
          data-testid={`nav-${item.id}`}
          className={`group/btn relative w-12 h-12 mx-auto flex flex-col items-center justify-center gap-1 rounded-xl transition-[background-color,color,transform] duration-200 ease-editorial focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#f7a41d] active:scale-[0.96] ${
            active
              ? 'text-[#eef3f8]'
              : 'text-[#627181] hover:text-[#d6dfe9] hover:bg-[#151e27]'
          }`}
          aria-label={item.label}
          aria-current={active ? 'page' : undefined}
        >
          <span
            className={`absolute -left-2 top-1/2 -translate-y-1/2 h-5 w-0.5 rounded-r-full bg-[#f7a41d] transition-all duration-300 ease-editorial ${
              active ? 'opacity-100 scale-y-100' : 'opacity-0 scale-y-50'
            }`}
          />
          {showUpdateDot && (
            <span className="absolute right-1.5 top-1.5 h-1.5 w-1.5 rounded-full bg-[#f7a41d] ring-2 ring-[#101820]" />
          )}
          <span className={`transition-transform duration-300 ease-editorial ${active ? 'text-[#f7a41d]' : ''}`}>
            {item.icon}
          </span>
        </button>
        <span className="pointer-events-none absolute left-full top-1/2 -translate-y-1/2 ml-2 px-2 py-1 rounded-md bg-[#1c2733] border border-[rgba(214,228,243,0.07)] text-[11px] font-medium text-[#d6dfe9] whitespace-nowrap opacity-0 group-hover:opacity-100 transition-opacity duration-150 z-50">
          {item.label}
        </span>
      </div>
    );
  };

  return (
    <nav className="w-16 h-full bg-[#101820] border-r border-[rgba(214,228,243,0.05)] flex flex-col items-stretch py-4 relative">
      <div className="flex flex-col items-stretch gap-1">
        {topItems.map(renderItem)}
      </div>
      <div className="flex-1" />
      <div className="flex flex-col items-stretch gap-1">
        {bottomItems.map(renderItem)}
      </div>
    </nav>
  );
}

export default App;
