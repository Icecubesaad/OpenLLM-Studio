import { useState, useEffect, useCallback } from 'react';
import { getExternalModelPaths, addExternalModelPath, removeExternalModelPath, listModels } from '../lib/tauri';
import { openFolderDialog } from '../lib/coding/tauri';
import type { ExternalModelPath } from '../lib/types';
import { useAppStore } from '../store/appStore';
import { SettingsGroup, SettingsRow, GroupHeader } from './settings/SettingsKit';

interface ExternalModelsSectionProps {
  dbPath: string;
}

export function ExternalModelsSection({ dbPath }: ExternalModelsSectionProps) {
  const [paths, setPaths] = useState<ExternalModelPath[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isAdding, setIsAdding] = useState(false);
  const [removingId, setRemovingId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const setInstalledModels = useAppStore((s) => s.setInstalledModels);

  const refreshGlobalModels = useCallback(async () => {
    try {
      const models = await listModels();
      setInstalledModels(models);
    } catch {
      // Non-fatal — the local list still updates on next app-wide poll.
    }
  }, [setInstalledModels]);

  const loadPaths = useCallback(async () => {
    try {
      const data = await getExternalModelPaths(dbPath);
      setPaths(data);
      setError(null);
    } catch {
      setError('Failed to load external model directories');
    } finally {
      setIsLoading(false);
    }
  }, [dbPath]);

  useEffect(() => {
    loadPaths();
  }, [loadPaths]);

  const handleAdd = async () => {
    try {
      setError(null);
      if (!dbPath) {
        setError('Settings database is not ready yet — please wait a moment and try again');
        return;
      }
      const selectedRaw = await openFolderDialog();
      if (!selectedRaw) return;
      // Normalize: drop a trailing path separator so the same directory added
      // again (e.g. "C:\models\" vs "C:\models") is treated as a duplicate
      // rather than a confusing "directory does not exist" from the backend.
      const selected = selectedRaw.replace(/[\\/]+$/, '');

      setIsAdding(true);
      await addExternalModelPath(dbPath, selected);
      await loadPaths();
      await refreshGlobalModels();
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to add directory';
      // Surface a friendly message for the UNIQUE-constraint case.
      if (/unique constraint failed/i.test(message)) {
        setError('That directory is already registered');
      } else {
        setError(message);
      }
    } finally {
      setIsAdding(false);
    }
  };

  const handleRemove = async (id: number) => {
    try {
      setError(null);
      setRemovingId(id);
      await removeExternalModelPath(dbPath, id);
      await loadPaths();
      await refreshGlobalModels();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to remove directory');
    } finally {
      setRemovingId(null);
    }
  };

  return (
    <div>
      <GroupHeader
        eyebrow="external models"
        title="External Model Directories"
        hint="Register directories containing GGUF models from other tools (LM Studio, manual downloads, etc.) to use them in OpenLLM Studio. Files are not moved or copied."
        action={
          <button
            onClick={handleAdd}
            disabled={isAdding}
            className="h-9 px-4 bg-[#faf9f5] hover:bg-white text-[#141413] rounded-lg text-xs font-medium transition-colors disabled:opacity-50 flex items-center gap-1.5"
          >
            <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" d="M12 4v16m8-8H4" />
            </svg>
            {isAdding ? 'Adding…' : 'Add Directory'}
          </button>
        }
      />

      {error && (
        <div className="mb-4 p-3 bg-[rgba(250,249,245,0.03)] border border-[rgba(250,249,245,0.1)] rounded-lg">
          <p className="text-xs text-[#a09d96]">{error}</p>
        </div>
      )}

      <div>
        {isLoading ? (
          <p className="text-xs text-[#6c6a64]">Loading...</p>
        ) : paths.length === 0 ? (
          <SettingsGroup>
            <SettingsRow title="No external directories" description="Added directories must contain .gguf files to be detected.">
              <span />
            </SettingsRow>
          </SettingsGroup>
        ) : (
          <SettingsGroup>
            {paths.map((extPath) => (
              <SettingsRow
                key={extPath.id}
                title={<span className="font-mono text-[12.5px]">{extPath.path}</span>}
                description={extPath.label || undefined}
              >
                <span className="px-2 py-0.5 bg-[rgba(250,249,245,0.04)] border border-[rgba(250,249,245,0.08)] rounded-full text-[10px] text-[#a09d96] font-mono">
                  {extPath.model_count} {extPath.model_count === 1 ? 'model' : 'models'}
                </span>
                <button
                  onClick={() => handleRemove(extPath.id)}
                  disabled={removingId === extPath.id}
                  className="h-8 px-3 text-xs font-medium text-[#E07070] hover:bg-[rgba(224,112,112,0.1)] rounded-lg transition-colors disabled:opacity-50"
                >
                  {removingId === extPath.id ? 'Removing...' : 'Remove'}
                </button>
              </SettingsRow>
            ))}
          </SettingsGroup>
        )}
      </div>
    </div>
  );
}
