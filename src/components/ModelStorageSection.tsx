import { useState, useEffect } from 'react';
import { getModelsRootPath, setModelsRootPath } from '../lib/tauri';
import { openFolderDialog } from '../lib/coding/tauri';

function SectionCard({ children }: { children: React.ReactNode }) {
  return (
    <div className="bg-[#1f1e1b] rounded-xl border border-[rgba(250,249,245,0.07)] p-6">
      {children}
    </div>
  );
}

function SectionTitle({ children, hint }: { children: React.ReactNode; hint?: string }) {
  return (
    <div className="mb-5">
      <>
            <div className="text-[11px] font-mono uppercase tracking-[0.2em] text-[#a09d96]">storage</div>
            <h3 className="mt-1 font-display text-lg tracking-display text-[#faf9f5]">{children}</h3>
          </>
      {hint && <p className="text-xs text-[#6c6a64] mt-1">{hint}</p>}
    </div>
  );
}

interface ModelStorageSectionProps {
  dbPath: string;
}

export function ModelStorageSection({ dbPath }: ModelStorageSectionProps) {
  const [currentPath, setCurrentPath] = useState<string>('');
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadPath = async () => {
    try {
      const path = await getModelsRootPath(dbPath);
      setCurrentPath(path);
    } catch {
      setError('Failed to load model storage path');
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    loadPath();
  }, [dbPath]);

  const handleChangeLocation = async () => {
    try {
      setError(null);
      const selected = await openFolderDialog();
      if (!selected) return;

      setIsSaving(true);
      await setModelsRootPath(dbPath, selected);
      setCurrentPath(selected);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to set storage location');
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <SectionCard>
      <SectionTitle hint="Choose where new models downloaded through OpenLLM Studio are stored. To use existing GGUF models from other locations, add them in External Model Directories below.">
        Model Storage
      </SectionTitle>

      {error && (
        <div className="mb-4 p-3 bg-[rgba(250,249,245,0.03)] border border-[rgba(250,249,245,0.1)] rounded-lg">
          <p className="text-xs text-[#a09d96]">{error}</p>
        </div>
      )}

      <div className="space-y-3">
        <div>
          <label className="text-xs font-medium text-[#a09d96] block mb-2">Download Location</label>
          <div className="flex items-center gap-2">
            <div className="flex-1 px-4 py-3 bg-[#1a1a18] border border-[rgba(250,249,245,0.07)] rounded-xl text-sm text-[#e8e4dc] truncate font-mono">
              {isLoading ? (
                <span className="text-[#6c6a64]">Loading...</span>
              ) : (
                currentPath || 'Not set'
              )}
            </div>
            <button
              onClick={handleChangeLocation}
              disabled={isSaving || isLoading}
              className="px-4 py-3 bg-[#252320] hover:bg-[#2a2a30] border border-[rgba(250,249,245,0.07)] text-[#e8e4dc] rounded-xl text-xs font-medium transition-colors disabled:opacity-50 whitespace-nowrap"
            >
              {isSaving ? 'Saving...' : 'Change'}
            </button>
          </div>
        </div>

        <p className="text-[11px] text-[#6c6a64] leading-relaxed">
          New models downloaded through OpenLLM Studio will be stored here. Previously installed models remain in their current directory and can still be used. Directories are not moved.
        </p>
      </div>
    </SectionCard>
  );
}
