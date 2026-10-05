import { useState, useEffect, useCallback } from 'react';
import { getExternalModelPaths, addExternalModelPath, removeExternalModelPath, listModels } from '../lib/tauri';
import { openFolderDialog } from '../lib/coding/tauri';
import type { ExternalModelPath } from '../lib/types';
import { useAppStore } from '../store/appStore';
import { Button, EmptyState, LoadingRows, Notice, Section, SettingsGroup, SettingsRow, StatusPill, errorMessage } from './settings/SettingsKit';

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
      setInstalledModels(await listModels());
    } catch {
      // Non-fatal — the list refreshes on the next app-wide poll.
    }
  }, [setInstalledModels]);

  const loadPaths = useCallback(async () => {
    try {
      setPaths(await getExternalModelPaths(dbPath));
      setError(null);
    } catch (e) {
      setError(`Couldn’t load your model folders: ${errorMessage(e)}`);
    } finally {
      setIsLoading(false);
    }
  }, [dbPath]);

  useEffect(() => {
    void loadPaths();
  }, [loadPaths]);

  const handleAdd = async () => {
    setError(null);
    if (!dbPath) {
      setError('Settings aren’t ready yet. Wait a moment and try again.');
      return;
    }
    setIsAdding(true);
    try {
      const selectedRaw = await openFolderDialog();
      if (!selectedRaw) return;
      // Drop a trailing separator so "C:\models\" and "C:\models" count as one folder.
      const selected = selectedRaw.replace(/[\\/]+$/, '');
      await addExternalModelPath(dbPath, selected);
      await loadPaths();
      await refreshGlobalModels();
    } catch (err) {
      const message = errorMessage(err);
      setError(/unique constraint failed/i.test(message) ? 'That folder is already in the list.' : `Couldn’t add the folder: ${message}`);
    } finally {
      setIsAdding(false);
    }
  };

  const handleRemove = async (id: number) => {
    setError(null);
    setRemovingId(id);
    try {
      await removeExternalModelPath(dbPath, id);
      await loadPaths();
      await refreshGlobalModels();
    } catch (err) {
      setError(`Couldn’t remove the folder: ${errorMessage(err)}`);
    } finally {
      setRemovingId(null);
    }
  };

  return (
    <Section
      id="external-models"
      icon="folder"
      title="Other model folders"
      description="Studio scans these folders for .gguf files and lists them with your downloads. Removing a folder here never deletes the files."
      action={
        <Button onClick={() => void handleAdd()} loading={isAdding}>
          {isAdding ? 'Adding…' : 'Add folder'}
        </Button>
      }
    >
      {error && (
        <div className="mb-4">
          <Notice tone="danger">{error}</Notice>
        </div>
      )}
      {isLoading ? (
        <LoadingRows rows={2} label="Loading model folders" />
      ) : paths.length === 0 ? (
        <SettingsGroup>
          <EmptyState
            compact
            icon="folder"
            title="No extra folders yet"
            description="Already have models from LM Studio, Ollama exports or a download folder? Add that folder and they show up here."
          />
        </SettingsGroup>
      ) : (
        <SettingsGroup>
          {paths.map((extPath) => (
            <SettingsRow
              key={extPath.id}
              title={<span className="break-all font-mono text-[12px]">{extPath.path}</span>}
              description={extPath.label || undefined}
            >
              <StatusPill dot={false}>
                {extPath.model_count} {extPath.model_count === 1 ? 'model' : 'models'}
              </StatusPill>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => void handleRemove(extPath.id)}
                loading={removingId === extPath.id}
                aria-label={`Remove folder ${extPath.path}`}
              >
                {removingId === extPath.id ? 'Removing…' : 'Remove'}
              </Button>
            </SettingsRow>
          ))}
        </SettingsGroup>
      )}
    </Section>
  );
}

