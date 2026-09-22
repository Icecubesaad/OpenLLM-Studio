import { useState, useEffect, useCallback } from 'react';
import { getExternalModelPaths, addExternalModelPath, removeExternalModelPath, listModels } from '../lib/tauri';
import { openFolderDialog } from '../lib/coding/tauri';
import type { ExternalModelPath } from '../lib/types';
import { useAppStore } from '../store/appStore';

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
            <div className="text-[11px] font-mono uppercase tracking-[0.2em] text-[#a09d96]">external models</div>
            <h3 className="mt-1 font-display text-lg tracking-display text-[#faf9f5]">{children}</h3>
          </>
      {hint && <p className="text-xs text-[#6c6a64] mt-1">{hint}</p>}
    </div>
  );
}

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
    <SectionCard>
      <SectionTitle hint="Register directories containing GGUF models from other tools (LM Studio, manual downloads, etc.) to use them in OpenLLM Studio. Files are not moved or copied.">
        External Model Directories
      </SectionTitle>

      {error && (
        <div className="mb-4 p-3 bg-[rgba(250,249,245,0.03)] border border-[rgba(250,249,245,0.1)] rounded-lg">
          <p className="text-xs text-[#a09d96]">{error}</p>
        </div>
      )}

      <div className="space-y-3">
        <button
          onClick={handleAdd}
          disabled={isAdding}
          className="px-4 py-2.5 bg-[#252320] hover:bg-[#2a2a30] border border-[rgba(250,249,245,0.07)] text-[#e8e4dc] rounded-xl text-xs font-medium transition-colors disabled:opacity-50 flex items-center gap-2"
        >
          <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" d="M12 4v16m8-8H4" />
          </svg>
          {isAdding ? 'Adding...' : 'Add Directory'}
        </button>

        {isLoading ? (
          <p className="text-xs text-[#6c6a64]">Loading...</p>
        ) : paths.length === 0 ? (
          <div className="py-6 text-center">
            <div className="w-10 h-10 bg-[rgba(250,249,245,0.03)] rounded-lg flex items-center justify-center mx-auto mb-2">
              <svg className="w-5 h-5 text-[#6c6a64]" fill="none" stroke="currentColor" strokeWidth={1.5} viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" d="M3 7v10a2 2 0 002 2h14a2 2 0 002-2V9a2 2 0 00-2-2h-6l-2-2H5a2 2 0 00-2 2z" />
              </svg>
            </div>
            <p className="text-xs text-[#6c6a64]">No external directories added</p>
            <p className="text-[11px] text-[#555350] mt-0.5">Directories must contain .gguf files to be detected</p>
          </div>
        ) : (
          <div className="space-y-2">
            {paths.map((extPath) => (
              <div
                key={extPath.id}
                className="flex items-center justify-between p-4 bg-[#1a1a18] rounded-xl border border-[rgba(250,249,245,0.05)] hover:border-[rgba(250,249,245,0.1)] transition-colors"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 mb-1">
                    <span className="text-sm text-[#e8e4dc] truncate font-mono">{extPath.path}</span>
                    <span className="px-2 py-0.5 bg-[rgba(250,249,245,0.04)] border border-[rgba(250,249,245,0.08)] rounded-full text-[10px] text-[#a09d96] font-mono flex-shrink-0">
                      {extPath.model_count} {extPath.model_count === 1 ? 'model' : 'models'}
                    </span>
                  </div>
                  {extPath.label && (
                    <p className="text-[11px] text-[#6c6a64] truncate">{extPath.label}</p>
                  )}
                </div>
                <button
                  onClick={() => handleRemove(extPath.id)}
                  disabled={removingId === extPath.id}
                  className="ml-4 px-3 py-1.5 text-xs font-medium text-[#e0704e] hover:text-[#ff6b4a] bg-[rgba(250,249,245,0.04)] hover:bg-[rgba(193,95,60,0.16)] rounded-lg transition-colors disabled:opacity-50 whitespace-nowrap"
                >
                  {removingId === extPath.id ? 'Removing...' : 'Remove'}
                </button>
              </div>
            ))}
          </div>
        )}

        <p className="text-[11px] text-[#6c6a64] leading-relaxed">
          Supports individual .gguf files, split/sharded GGUFs (auto-grouped), and Ollama model directories (manifest + blob format). Files are not moved or copied.
        </p>
      </div>
    </SectionCard>
  );
}
