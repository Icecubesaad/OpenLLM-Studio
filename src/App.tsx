import { useState, useEffect } from 'react';
import { useOllamaHealth } from './hooks/useOllamaHealth';
import { useAppStore } from './store/appStore';
import { ModelLibraryPage } from './pages/ModelLibraryPage';
import { ChatPage } from './pages/ChatPage';
import { SettingsPage } from './pages/SettingsPage';
import { CodingPage } from './pages/CodingPage';
import { ToastContainer } from './components/ToastContainer';
import { BinaryDownloadPrompt } from './components/BinaryDownloadPrompt';
import { APP_VERSION, RELEASE_MANIFEST_URL, isRemoteVersionNewer } from './lib/release';
import { fetchReleaseManifest } from './lib/tauri';

type Page = 'library' | 'chat' | 'coding' | 'settings';

function App() {
  useOllamaHealth();
  const { toasts, removeToast, addToast, setReleaseUpdate, releaseUpdate } = useAppStore();
  const [currentPage, setCurrentPage] = useState<Page>('library');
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
      } catch (err) {
        console.warn('Release manifest check failed:', err);
      }
    };

    checkForUpdate();
  }, [addToast, setReleaseUpdate]);

  if (!dbPath) {
    return (
      <div className="flex items-center justify-center h-full bg-dark-bg">
        <p className="text-dark-text">Loading...</p>
      </div>
    );
  }

  return (
    <div className="h-full overflow-hidden bg-dark-bg">
      <ToastContainer toasts={toasts} onRemove={removeToast} />
      
      {showBinaryPrompt && (
        <BinaryDownloadPrompt onBinaryReady={() => setShowBinaryPrompt(false)} />
      )}
      
      <div className="flex h-full overflow-hidden">
        <SideNav currentPage={currentPage} onNavigate={setCurrentPage} updateAvailable={Boolean(releaseUpdate)} />
        
        <div className="flex-1 min-h-0">
          <div className="h-full" style={{ display: currentPage === 'library' ? 'contents' : 'none' }}>
            <ModelLibraryPage />
          </div>
          <div className="h-full" style={{ display: currentPage === 'chat' ? 'contents' : 'none' }}>
            <ChatPage dbPath={dbPath} />
          </div>
          <div className="h-full" style={{ display: currentPage === 'coding' ? 'contents' : 'none' }}>
            <CodingPage />
          </div>
          <div className="h-full" style={{ display: currentPage === 'settings' ? 'contents' : 'none' }}>
            <SettingsPage />
          </div>
        </div>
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
        className={`group relative w-full overflow-hidden flex flex-col items-center justify-center gap-1 py-2.5 rounded-xl transition-[background-color,color,transform] duration-200 ease-out focus:outline-none active:scale-[0.98] ${
          active
            ? 'bg-[#1C1C1C] text-white'
            : 'text-[#7A7A7A] hover:text-white hover:bg-[#141414]'
        }`}
        title={item.label}
        aria-label={item.label}
        aria-current={active ? 'page' : undefined}
      >
        <span
          className={`absolute left-0 top-1/2 h-6 w-0.5 -translate-y-1/2 rounded-r-full bg-[#C15F3C] transition-all duration-200 ease-out ${
            active ? 'opacity-100 scale-y-100' : 'opacity-0 scale-y-0'
          }`}
        />
        {showUpdateDot && (
          <span className="absolute right-2 top-2 h-2.5 w-2.5 rounded-full bg-[#C15F3C] ring-2 ring-[#0A0A0A]" />
        )}
        {item.icon}
        <span className={`text-[10px] font-medium tracking-wide transition-colors duration-200 ${active ? 'text-white' : 'text-[#6B6B6B] group-hover:text-[#B1ADA1]'}`}>
          {item.label}
        </span>
      </button>
    );
  };

  return (
    <nav className="w-[68px] bg-[#0A0A0A] border-r border-[#1F1F1F] flex flex-col items-stretch py-3 px-2 gap-1">
      {topItems.map(renderItem)}
      <div className="flex-1" />
      {bottomItems.map(renderItem)}
    </nav>
  );
}

export default App;
