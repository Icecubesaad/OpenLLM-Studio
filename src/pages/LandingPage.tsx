import { useState, useEffect, useCallback } from 'react';
import { useAppStore } from '../store/appStore';
import { getRecentProjects, addRecentProject } from '../lib/coding/workspace';
import { openFolderDialog } from '../lib/coding/tauri';
import { CustomTitleBar } from '../components/CustomTitleBar';

interface LandingPageProps {
  onNavigate: (page: 'library' | 'chat' | 'coding' | 'settings') => void;
}

function formatPath(path: string): string {
  const parts = path.replace(/\\/g, '/').split('/');
  if (parts.length <= 2) return path;
  const name = parts[parts.length - 1];
  const parent = parts[parts.length - 2];
  return `...${parent}/${name}`;
}

export function LandingPage({ onNavigate }: LandingPageProps) {
  const setWorkspaceRoot = useAppStore((s) => s.setWorkspaceRoot);
  const [recentProjects, setRecentProjects] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const timer = setTimeout(() => {
      setRecentProjects(getRecentProjects());
      setLoading(false);
    }, 400);
    return () => clearTimeout(timer);
  }, []);

  const handleOpenFolder = useCallback(async () => {
    try {
      const selected = await openFolderDialog();
      if (selected && typeof selected === 'string') {
        addRecentProject(selected);
        setWorkspaceRoot(selected);
        onNavigate('coding');
      }
    } catch (err) {
      console.error('Failed to open directory:', err);
    }
  }, [setWorkspaceRoot, onNavigate]);

  const handleSelectProject = useCallback((path: string) => {
    addRecentProject(path);
    setWorkspaceRoot(path);
    onNavigate('coding');
  }, [setWorkspaceRoot, onNavigate]);

  return (
    <div className="h-full bg-[#1a1a18] flex flex-col">
      <CustomTitleBar />
      <div className="flex-1 flex flex-col items-center justify-center p-8 select-none">
      <div className="flex flex-col items-center gap-6 max-w-[400px] w-full animate-fade-in-soft">
        {/* Logo */}
        <div className="relative">
          <div className="absolute inset-0 bg-[#C15F3C]/10 rounded-full blur-2xl animate-pulse-glow" />
          <img
            src="/logo.png"
            alt="OpenLLM Studio"
            className="w-14 h-14 rounded-xl object-contain relative z-10"
          />
        </div>

        {/* Title */}
        <div className="text-center">
          <h1 className="font-display text-3xl text-[#e8e4dc] tracking-display mb-1">
            OpenLLM Studio
          </h1>
          <p className="text-xs text-[#6c6a64] font-mono">
            {loading ? 'Initializing…' : 'Select a project to begin'}
          </p>
        </div>

        {/* Loading state */}
        {loading && (
          <div className="flex items-center gap-3 text-[#6c6a64] text-xs font-mono">
            <span className="w-1.5 h-1.5 rounded-full bg-[#C15F3C] animate-pulse" />
            loading workspace…
          </div>
        )}

        {/* Recent projects */}
        {!loading && (
          <div className="w-full bg-[#1f1e1b] border border-[rgba(250,249,245,0.07)] rounded-xl p-4 space-y-2">
            <h2 className="text-[10px] font-semibold uppercase tracking-widest text-[#6c6a64] mb-3">
              Recent Projects
            </h2>

            {recentProjects.length === 0 && (
              <p className="text-xs text-[#555] text-center py-6">
                No projects yet — open a folder to get started
              </p>
            )}

            {recentProjects.map((path) => (
              <button
                key={path}
                onClick={() => handleSelectProject(path)}
                className="w-full text-left px-3 py-2 rounded-lg text-xs text-[#B1ADA1] hover:text-[#e8e4dc] hover:bg-[#2A2A30] transition-all flex items-center gap-2 group"
              >
                <svg className="w-4 h-4 shrink-0 text-[#6c6a64] group-hover:text-[#C15F3C] transition-colors" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.5}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M2.25 12.75V12A2.25 2.25 0 0 1 4.5 9.75h15A2.25 2.25 0 0 1 21.75 12v.75m-8.69-6.44-2.12-2.12a1.5 1.5 0 0 0-1.061-.44H4.5A2.25 2.25 0 0 0 2.25 6v12a2.25 2.25 0 0 0 2.25 2.25h15A2.25 2.25 0 0 0 21.75 18V9a2.25 2.25 0 0 0-2.25-2.25h-5.379a1.5 1.5 0 0 1-1.06-.44Z" />
                </svg>
                <span className="truncate flex-1">{formatPath(path)}</span>
                <svg className="w-3.5 h-3.5 text-[#6c6a64] opacity-0 group-hover:opacity-100 transition-all -translate-x-1 group-hover:translate-x-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="m9 4.5 6 6-6 6" />
                </svg>
              </button>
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
        )}

        {/* Links */}
        {!loading && (
          <div className="flex items-center gap-4 text-xs text-[#555]">
            <button
              onClick={() => onNavigate('chat')}
              className="hover:text-[#B1ADA1] transition-colors"
            >
              Chat without a project
            </button>
            <span className="text-[#333]">·</span>
            <button
              onClick={() => onNavigate('library')}
              className="hover:text-[#B1ADA1] transition-colors"
            >
              Browse Models
            </button>
          </div>
        )}
      </div>
    </div>
    </div>
  );
}
