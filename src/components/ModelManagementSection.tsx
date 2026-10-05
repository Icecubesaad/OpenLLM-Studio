import { useState } from 'react';
import { useModels } from '../hooks/useModels';
import { deleteModel } from '../lib/tauri';
import { useAppStore } from '../store/appStore';
import {
  Button,
  ConfirmDialog,
  EmptyState,
  LoadingRows,
  Notice,
  Section,
  SettingsGroup,
  SettingsRow,
  StatusPill,
  errorMessage,
} from './settings/SettingsKit';

function formatSize(bytes: number): string {
  const gb = bytes / (1024 * 1024 * 1024);
  return gb >= 1 ? `${gb.toFixed(1)} GB` : `${Math.round(bytes / (1024 * 1024))} MB`;
}

export function ModelManagementSection() {
  const { installedModels, isLoading, error, refreshModels } = useModels();
  const addToast = useAppStore((s) => s.addToast);
  const [pendingDelete, setPendingDelete] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const confirmDelete = async () => {
    if (!pendingDelete) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      await deleteModel(pendingDelete);
      addToast(`Deleted ${pendingDelete}`, 'success');
      setPendingDelete(null);
      await refreshModels();
    } catch (e) {
      setDeleteError(`Couldn’t delete ${pendingDelete}: ${errorMessage(e)}. Close any chat that’s using it and try again.`);
      setPendingDelete(null);
    } finally {
      setDeleting(false);
    }
  };

  return (
    <Section id="installed-models" icon="cube" title="Installed models" description="Delete models you no longer use to free disk space.">
      {(error || deleteError) && (
        <div className="mb-4">
          <Notice tone="danger">{deleteError || error}</Notice>
        </div>
      )}

      {isLoading ? (
        <LoadingRows rows={3} label="Loading installed models" />
      ) : installedModels.length === 0 ? (
        <EmptyState
          icon="cube"
          title="No models yet"
          description="Download your first model and it will appear here."
          action={
            <Button variant="primary" onClick={() => window.dispatchEvent(new CustomEvent('navigate-to-library'))}>
              Browse models
            </Button>
          }
        />
      ) : (
        <SettingsGroup>
          {installedModels.map((model) => (
            <SettingsRow
              key={model.name}
              title={
                <span className="flex items-center gap-2">
                  <span className="break-all">{model.name}</span>
                  {model.source === 'external' && <StatusPill dot={false}>External</StatusPill>}
                </span>
              }
              description={
                <span className="font-mono tabular-nums">
                  {formatSize(model.size)} · {new Date(model.modified_at).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })}
                </span>
              }
            >
              {model.source === 'external' ? (
                <span className="text-[12.5px] text-[#8a877f]">Remove its folder under Other model folders</span>
              ) : (
                <Button variant="danger" size="sm" onClick={() => setPendingDelete(model.name)} aria-label={`Delete ${model.name}`}>
                  Delete
                </Button>
              )}
            </SettingsRow>
          ))}
        </SettingsGroup>
      )}

      <ConfirmDialog
        open={pendingDelete !== null}
        title={`Delete ${pendingDelete ?? 'this model'}?`}
        description="The model files are removed from your disk. You can download it again later, but it can’t be undone from here."
        confirmLabel="Delete model"
        busy={deleting}
        onConfirm={() => void confirmDelete()}
        onCancel={() => !deleting && setPendingDelete(null)}
      />
    </Section>
  );
}

