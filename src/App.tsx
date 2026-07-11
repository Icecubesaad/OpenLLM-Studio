import { useState, useEffect, lazy, Suspense } from 'react';
import { useOllamaHealth } from './hooks/useOllamaHealth';
import { useAppStore } from './store/appStore';
import { LandingPage } from './pages/LandingPage';
import { CodingPage } from './pages/CodingPage';
import { ToastContainer } from './components/ToastContainer';
import { APP_VERSION, RELEASE_MANIFEST_URL, isRemoteVersionNewer } from './lib/release';
import { fetchReleaseManifest, listModels } from './lib/tauri';

const ModelLibraryPage = lazy(() => import('./pages/ModelLibraryPage').then(m => ({ default: m.ModelLibraryPage })));
const ChatPage = lazy(() => import('./pages/ChatPage').then(m => ({ default: m.ChatPage })));
const SettingsPage = lazy(() => import('./pages/SettingsPage').then(m => ({ default: m.SettingsPage })));
const TeamAdminPage = lazy(() => import('./pages/TeamAdminPage').then(m => ({ default: m.TeamAdminPage })));

type Page = 'landing' | 'library' | 'chat' | 'coding' | 'settings' | 'team-admin';

function App() {
  useOllamaHealth();
  const toasts = useAppStore((s) => s.toasts);
  const removeToast = useAppStore((s) => s.removeToast);
  const addToast = useAppStore((s) => s.addToast);
  const setReleaseUpdate = useAppStore((s) => s.setReleaseUpdate);
  const releaseUpdate = useAppStore((s) => s.releaseUpdate);
  const setInstalledModels = useAppStore((s) => s.setInstalledModels);
  const [currentPage, setCurrentPage] = useState<Page>('landing');
  const [dbPath, setDbPath] = useState<string>('');

  useEffect(() => {
    const getDbPath = async () => {
      try {
        // Use the Tauri command to get the correct database path
        const { invoke } = await import('@tauri-apps/api/core');
        const path = await invoke<string>('get_db_path');
        console.log('[App] Database path:', path);
        setDbPath(path);
      } catch (err) {
        console.error('Failed to resolve database path:', err);
        setDbPath('./openllm_studio.db');
      }
    };
    
    getDbPath();
  }, []);

  // Listen for navigation events from model cards
  useEffect(() => {
    const handleNavigateToChat = () => {
      setCurrentPage('chat');
    };

    window.addEventListener('navigate-to-chat', handleNavigateToChat);
    return () => window.removeEventListener('navigate-to-chat', handleNavigateToChat);
  }, []);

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
    listModels().then(setInstalledModels).catch(() => {});
  }, [setInstalledModels]);

  if (!dbPath) {
    return (
      <div className="flex items-center justify-center h-full bg-[#141413]">
        <div className="flex flex-col items-center gap-4 animate-fade-in-soft">
          <img src="/animation-logo.gif" alt="OpenLLM Studio" className="w-20 h-20 rounded-md object-contain" />
          <p className="font-display text-2xl text-[#e8e4dc] tracking-display">OpenLLM Studio</p>
          <p className="text-xs text-[#6c6a64] font-mono">loading workspace…</p>
        </div>
      </div>
    );
  }

  return (
    <div className="h-full overflow-hidden bg-[#141413]">
      <ToastContainer toasts={toasts} onRemove={removeToast} />
      {currentPage === 'landing' ? (
        <LandingPage onNavigate={setCurrentPage} />
      ) : (
        <div className="flex h-full overflow-hidden">
          <SideNav currentPage={currentPage} onNavigate={setCurrentPage} updateAvailable={Boolean(releaseUpdate)} />
          
          <div className="flex-1 min-h-0">
            {currentPage === 'library' && (
              <Suspense fallback={<PageLoader />}>
                <ModelLibraryPage />
              </Suspense>
            )}
            {currentPage === 'chat' ? (
              <Suspense fallback={<PageLoader />}>
                <ChatPage dbPath={dbPath} />
              </Suspense>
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
            <div style={{ display: currentPage === 'coding' ? '' : 'none' }} className="h-full">
              <CodingPage />
            </div>
            {currentPage === 'settings' && (
              <Suspense fallback={<PageLoader />}>
                <SettingsPage />
              </Suspense>
            )}
            {currentPage === 'team-admin' && (
              <Suspense fallback={<PageLoader />}>
                <TeamAdminPage />
              </Suspense>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function PageLoader() {
  return (
    <div className="flex items-center justify-center h-full bg-[#1a1a18]">
      <div className="flex flex-col items-center gap-3 animate-fade-in-soft">
        <img
          src="/animation-logo.gif"
          alt="Loading"
          className="w-32 h-32 object-contain"
        />
        <p className="text-xs text-[#6c6a64] font-mono">loading…</p>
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
  const licenseTier = useAppStore((s) => s.licenseTier);
  const isTeamOrAbove = licenseTier === 'team' || licenseTier === 'enterprise';
  const setActiveMainTab = useAppStore((s) => s.setActiveMainTab);
  const workspaceRoot = useAppStore((s) => s.workspaceRoot);
  const setWorkspaceRoot = useAppStore((s) => s.setWorkspaceRoot);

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
    ...(isTeamOrAbove
      ? [
          {
            id: 'team-admin' as Page,
            label: 'Team',
            icon: (
              <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.6}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M12 4.354a4 4 0 110 5.292M15 21H3v-1a6 6 0 0112 0v1zm0 0h6v-1a6 6 0 00-9-5.197m13.5-9a2.5 2.5 0 11-5 0 2.5 2.5 0 015 0z" />
              </svg>
            ),
          },
        ]
      : []),
    {
      id: 'settings',
      label: 'Settings',
      icon: (
        <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.6}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M9 12h6M9 6h6M9 18h6M4 6h2M4 12h2M4 18h2M18 6h2M18 12h2M18 18h2" />
        </svg>
      ),
    },
  ];

  const renderItem = (item: NavItem) => {
    const active = currentPage === item.id;
    const showUpdateDot = item.id === 'settings' && updateAvailable;
    
    const handleClick = async () => {
      onNavigate(item.id);
      if (item.id === 'coding') {
        setActiveMainTab('agent');
        if (!workspaceRoot) {
          const { getRecentProjects } = await import('./lib/coding/workspace');
          const recent = getRecentProjects();
          if (recent.length > 0) {
            setWorkspaceRoot(recent[0]);
          }
        }
      }
    };

    return (
      <div key={item.id} className="relative group">
        <button
          onClick={handleClick}
          data-testid={`nav-${item.id}`}
          className={`group/btn relative w-12 h-12 mx-auto flex flex-col items-center justify-center gap-1 rounded-xl transition-[background-color,color,transform] duration-200 ease-editorial focus:outline-none active:scale-[0.96] ${
            active
              ? 'bg-[#252320] text-[#faf9f5]'
              : 'text-[#6c6a64] hover:text-[#e8e4dc] hover:bg-[#1f1e1b]'
          }`}
          aria-label={item.label}
          aria-current={active ? 'page' : undefined}
        >
          <span
            className={`absolute -left-2 top-1/2 -translate-y-1/2 h-5 w-0.5 rounded-r-full bg-[#C15F3C] transition-all duration-300 ease-editorial ${
              active ? 'opacity-100 scale-y-100' : 'opacity-0 scale-y-50'
            }`}
          />
          {showUpdateDot && (
            <span className="absolute right-1.5 top-1.5 h-1.5 w-1.5 rounded-full bg-[#C15F3C] ring-2 ring-[#1a1a18]" />
          )}
          <span className={`transition-transform duration-300 ease-editorial ${active ? 'text-[#C15F3C]' : ''}`}>
            {item.icon}
          </span>
        </button>
        <span className="pointer-events-none absolute left-full top-1/2 -translate-y-1/2 ml-2 px-2 py-1 rounded-md bg-[#252320] border border-[rgba(250,249,245,0.07)] text-[11px] font-medium text-[#e8e4dc] whitespace-nowrap opacity-0 group-hover:opacity-100 transition-opacity duration-150 z-50">
          {item.label}
        </span>
      </div>
    );
  };

  return (
    <nav className="w-16 bg-[#1a1a18] border-r border-[rgba(250,249,245,0.05)] flex flex-col items-stretch py-4 relative">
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
