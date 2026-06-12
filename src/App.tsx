import { useState, useEffect, lazy, Suspense } from 'react';
import { useOllamaHealth } from './hooks/useOllamaHealth';
import { useAppStore } from './store/appStore';
import { LandingPage } from './pages/LandingPage';
import { CodingPage } from './pages/CodingPage';
import { ToastContainer } from './components/ToastContainer';
import { BinaryDownloadPrompt } from './components/BinaryDownloadPrompt';
import { APP_VERSION, RELEASE_MANIFEST_URL, isRemoteVersionNewer } from './lib/release';
import { fetchReleaseManifest, listModels } from './lib/tauri';

const ModelLibraryPage = lazy(() => import('./pages/ModelLibraryPage').then(m => ({ default: m.ModelLibraryPage })));
const ChatPage = lazy(() => import('./pages/ChatPage').then(m => ({ default: m.ChatPage })));
const SettingsPage = lazy(() => import('./pages/SettingsPage').then(m => ({ default: m.SettingsPage })));

type Page = 'landing' | 'library' | 'chat' | 'coding' | 'settings';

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
  const [showBinaryPrompt, setShowBinaryPrompt] = useState(false);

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

  // Check if we should show binary download prompt on first run
  useEffect(() => {
    const checkBinaryStatus = async () => {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        const statuses = await invoke<Array<{variant: unknown, installed: boolean}>>('get_binary_statuses');
        // Show prompt if NO binaries are installed
        const anyInstalled = statuses.some(s => s.installed === true);
        setShowBinaryPrompt(!anyInstalled);
        console.log('[App] Binary statuses:', JSON.stringify(statuses), 'anyInstalled:', anyInstalled);
      } catch (err) {
        console.error('Failed to check binary status:', err);
        // Show prompt on error so user can try
        setShowBinaryPrompt(true);
      }
    };
    
    checkBinaryStatus();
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
          <img src="/logo.png" alt="OpenLLM Studio" className="w-10 h-10 rounded-md object-contain animate-pulse-glow" />
          <p className="font-display text-2xl text-[#e8e4dc] tracking-display">OpenLLM Studio</p>
          <p className="text-xs text-[#6c6a64] font-mono">loading workspace…</p>
        </div>
      </div>
    );
  }

  return (
    <div className="h-full overflow-hidden bg-[#141413]">
      <ToastContainer toasts={toasts} onRemove={removeToast} />
      
      {showBinaryPrompt && (
        <BinaryDownloadPrompt onBinaryReady={() => setShowBinaryPrompt(false)} />
      )}
      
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
            {currentPage === 'chat' && (
              <Suspense fallback={<PageLoader />}>
                <ChatPage dbPath={dbPath} />
              </Suspense>
            )}
            {currentPage === 'coding' && (
              <CodingPage />
            )}
            {currentPage === 'settings' && (
              <Suspense fallback={<PageLoader />}>
                <SettingsPage />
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
        <div className="w-2 h-2 rounded-full bg-[#C15F3C] animate-pulse" />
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
  const topItems: NavItem[] = [
    {
      id: 'library',
      label: 'Models',
      icon: (
        <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.8}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M4 7.5A1.5 1.5 0 0 1 5.5 6h13A1.5 1.5 0 0 1 20 7.5v9a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 16.5v-9Z" />
          <path strokeLinecap="round" strokeLinejoin="round" d="M8 10h8M8 14h5" />
        </svg>
      ),
    },
    {
      id: 'chat',
      label: 'Chat',
      icon: (
        <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.8}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M8 10h.01M12 10h.01M16 10h.01M21 12c0 4.418-4.03 8-9 8a9.86 9.86 0 0 1-4.255-.949L3 20l1.395-3.72C3.512 15.042 3 13.574 3 12c0-4.418 4.03-8 9-8s9 3.582 9 8z" />
        </svg>
      ),
    },
    {
      id: 'coding',
      label: 'Code',
      icon: (
        <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.8}>
          <path strokeLinecap="round" strokeLinejoin="round" d="m8 9-4 3 4 3M16 9l4 3-4 3M14 5l-4 14" />
        </svg>
      ),
    },
  ];

  const bottomItems: NavItem[] = [
    {
      id: 'settings',
      label: 'Settings',
      icon: (
        <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.8}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 0 0 2.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 0 0 1.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 0 0-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 0 0-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 0 0-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 0 0-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 0 0 1.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z" />
          <circle cx="12" cy="12" r="3" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      ),
    },
  ];

  const renderItem = (item: NavItem) => {
    const active = currentPage === item.id;
    const showUpdateDot = item.id === 'settings' && updateAvailable;
    return (
      <button
        key={item.id}
        onClick={() => onNavigate(item.id)}
        className={`group relative w-full overflow-hidden flex flex-col items-center justify-center gap-1 py-3 rounded-xl transition-[background-color,color,transform] duration-200 ease-editorial focus:outline-none active:scale-[0.97] ${
          active
            ? 'bg-[#252320] text-[#faf9f5] shadow-inner-soft'
            : 'text-[#6c6a64] hover:text-[#faf9f5] hover:bg-[#1f1e1b]'
        }`}
        title={item.label}
        aria-label={item.label}
        aria-current={active ? 'page' : undefined}
      >
        <span
          className={`absolute left-0 top-1/2 h-7 w-0.5 -translate-y-1/2 rounded-r-full bg-[#C15F3C] transition-all duration-300 ease-editorial ${
            active ? 'opacity-100 scale-y-100 shadow-glow-sm' : 'opacity-0 scale-y-50'
          }`}
        />
        {showUpdateDot && (
          <span className="absolute right-2 top-2 h-2 w-2 rounded-full bg-[#C15F3C] ring-2 ring-[#1a1a18] animate-pulse-glow" />
        )}
        <span className={`transition-transform duration-300 ease-editorial ${active ? 'scale-110' : 'group-hover:scale-105'}`}>
          {item.icon}
        </span>
        <span className={`text-[10px] font-medium tracking-wide transition-colors duration-200 ${active ? 'text-[#faf9f5]' : 'text-[#4a4844] group-hover:text-[#a09d96]'}`}>
          {item.label}
        </span>
      </button>
    );
  };

  return (
    <nav className="w-[72px] bg-[#1a1a18] border-r border-[rgba(250,249,245,0.07)] flex flex-col items-stretch py-4 px-2 gap-1.5 relative">
      {topItems.map(renderItem)}
      <div className="flex-1" />
      {bottomItems.map(renderItem)}
    </nav>
  );
}

export default App;
