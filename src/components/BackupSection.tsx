import { useCallback, useEffect, useState } from 'react';
import {
  backupDatabase,
  deleteDatabaseBackup,
  listDatabaseBackups,
  restoreDatabase,
  type DatabaseBackupInfo,
} from '../lib/coding/tauri';
import {
  Button,
  ConfirmDialog,
  EmptyState,
  LoadingRows,
  Notice,
  Section,
  SettingsGroup,
  SettingsRow,
  errorMessage,
} from './settings/SettingsKit';

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatDate(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString();
}

/**
 * One-click snapshots of the app database. Restoring always takes a safety
 * snapshot first, and takes effect after Studio restarts.
 */
export function BackupSection() {
  const [backups, setBackups] = useState<DatabaseBackupInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [backingUp, setBackingUp] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [confirm, setConfirm] = useState<{ kind: 'restore' | 'delete'; backup: DatabaseBackupInfo } | null>(null);
  const [notice, setNotice] = useState<{ tone: 'ok' | 'danger'; text: string } | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      setBackups(await listDatabaseBackups());
    } catch (e) {
      setNotice({ tone: 'danger', text: `Couldn’t list your backups: ${errorMessage(e)}` });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const handleBackup = async () => {
    setBackingUp(true);
    setNotice(null);
    try {
      const created = await backupDatabase();
      setNotice({ tone: 'ok', text: `Backup created: ${created.name}` });
      await refresh();
    } catch (e) {
      setNotice({ tone: 'danger', text: `Backup failed: ${errorMessage(e)}. Check that you have free disk space.` });
    } finally {
      setBackingUp(false);
    }
  };

  const handleConfirm = async () => {
    if (!confirm) return;
    const { kind, backup } = confirm;
    setNotice(null);
    if (kind === 'restore') {
      setRestoring(true);
      try {
        setNotice({ tone: 'ok', text: await restoreDatabase(backup.path) });
        await refresh();
      } catch (e) {
        setNotice({ tone: 'danger', text: `Restore failed: ${errorMessage(e)}` });
      } finally {
        setRestoring(false);
        setConfirm(null);
      }
    } else {
      setConfirm(null);
      try {
        await deleteDatabaseBackup(backup.path);
        await refresh();
      } catch (e) {
        setNotice({ tone: 'danger', text: `Couldn’t delete the backup: ${errorMessage(e)}` });
      }
    }
  };

  return (
    <Section
      id="backups"
      icon="database"
      title="Backups"
      description="Snapshots of your conversations, sessions and settings. Studio also takes one automatically before each version update."
      action={
        <Button variant="primary" onClick={() => void handleBackup()} loading={backingUp}>
          {backingUp ? 'Backing up…' : 'Back up now'}
        </Button>
      }
    >
      {notice && (
        <div className="mb-4">
          <Notice tone={notice.tone}>{notice.text}</Notice>
        </div>
      )}

      {loading ? (
        <LoadingRows rows={2} label="Loading backups" />
      ) : backups.length === 0 ? (
        <SettingsGroup>
          <EmptyState
            compact
            icon="database"
            title="No backups yet"
            description="Choose “Back up now” to save your first snapshot. Backups are stored in your app data folder."
          />
        </SettingsGroup>
      ) : (
        <SettingsGroup>
          {backups.map((backup) => (
            <SettingsRow
              key={backup.path}
              title={<span className="break-all font-mono text-[12px]">{backup.name}</span>}
              description={<span className="tabular-nums">{formatSize(backup.sizeBytes)} · {formatDate(backup.createdAt)}</span>}
            >
              <Button size="sm" onClick={() => setConfirm({ kind: 'restore', backup })} aria-label={`Restore ${backup.name}`}>
                Restore
              </Button>
              <Button variant="ghost" size="sm" onClick={() => setConfirm({ kind: 'delete', backup })} aria-label={`Delete ${backup.name}`}>
                Delete
              </Button>
            </SettingsRow>
          ))}
        </SettingsGroup>
      )}

      <ConfirmDialog
        open={confirm !== null}
        tone={confirm?.kind === 'restore' ? 'primary' : 'danger'}
        title={confirm?.kind === 'restore' ? 'Restore this backup?' : 'Delete this backup?'}
        description={
          confirm?.kind === 'restore'
            ? 'Studio saves a safety backup of your current data first, then restores this one. Restart Studio afterwards to finish.'
            : `${confirm?.backup.name ?? 'This backup'} is removed from disk and can’t be recovered.`
        }
        confirmLabel={confirm?.kind === 'restore' ? 'Restore backup' : 'Delete backup'}
        busy={restoring}
        onConfirm={() => void handleConfirm()}
        onCancel={() => !restoring && setConfirm(null)}
      />
    </Section>
  );
}
