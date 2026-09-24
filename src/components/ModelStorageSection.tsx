import { useState, useEffect } from 'react';
import { getModelsRootPath, setModelsRootPath } from '../lib/tauri';
import { openFolderDialog } from '../lib/coding/tauri';
import { SettingsGroup, SettingsRow, GroupHeader } from './settings/SettingsKit';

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
    <div>
      <GroupHeader
        eyebrow="storage"
        title="Model Storage"
        hint="Choose where new models downloaded through OpenLLM Studio are stored. To use existing GGUF models from other locations, add them in External Model Directories below."
      />

      {error && (
        <div className="mb-4 p-3 bg-[rgba(250,249,245,0.03)] border border-[rgba(250,249,245,0.1)] rounded-lg">
          <p className="text-xs text-[#a09d96]">{error}</p>
        </div>
      )}

      <SettingsGroup>
        <SettingsRow
          title="Download location"
          description="Previously installed models remain in their current directory and can still be used. Directories are not moved."
        >
          <span className="text-[12px] font-mono text-[#a09d96] max-w-[300px] truncate" title={currentPath}>
            {isLoading ? 'Loading…' : currentPath || 'Not set'}
          </span>
          <button
            onClick={handleChangeLocation}
            disabled={isSaving || isLoading}
            className="h-9 px-4 bg-[#252320] hover:bg-[#2a2a30] border border-[rgba(250,249,245,0.07)] text-[#e8e4dc] rounded-lg text-xs font-medium transition-colors disabled:opacity-50 whitespace-nowrap"
          >
            {isSaving ? 'Saving…' : 'Change'}
          </button>
        </SettingsRow>
      </SettingsGroup>
    </div>
  );
}
