import { useCallback, useEffect, useState } from 'react';
import {
  backupDatabase,
  deleteDatabaseBackup,
  listDatabaseBackups,
  restoreDatabase,
  type DatabaseBackupInfo,
} from '../lib/coding/tauri';

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatDate(iso: string): string {
  try {
    return new Date(iso).toLocaleString();
  } catch {
    return iso;
  }
}

/**
 * Backup & restore (P2-2): one-click snapshots of the app database plus a
 * restore flow with a confirm guard. A pre-restore safety snapshot is always
 * taken by the backend before overwriting, and restores take effect after the
 * app restarts.
 */
export function BackupSection() {
  const [backups, setBackups] = useState<DatabaseBackupInfo[]>([]);
  const [loading, setLoading] = useState(false);
  const [backingUp, setBackingUp] = useState(false);
  const [restoringPath, setRestoringPath] = useState<string | null>(null);
  const [confirmingPath, setConfirmingPath] = useState<string | null>(null);
  const [confirmingDeletePath, setConfirmingDeletePath] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    setNotice(null);
    try {
      setBackups(await listDatabaseBackups());
    } catch (e) {
      setNotice({ tone: 'err', text: `Could not list backups: ${e}` });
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
      setNotice({ tone: 'ok', text: `Backup created — ${created.name}` });
      await refresh();
    } catch (e) {
      setNotice({ tone: 'err', text: `Backup failed: ${e}` });
    } finally {
      setBackingUp(false);
    }
  };

  const handleRestore = async (path: string) => {
    setRestoringPath(path);
    setNotice(null);
    try {
      const message = await restoreDatabase(path);
      setNotice({ tone: 'ok', text: message });
      setConfirmingPath(null);
      await refresh();
    } catch (e) {
      setNotice({ tone: 'err', text: `Restore failed: ${e}` });
    } finally {
      setRestoringPath(null);
    }
  };

  const handleDelete = async (path: string) => {
    setNotice(null);
    try {
      await deleteDatabaseBackup(path);
      await refresh();
    } catch (e) {
      setNotice({ tone: 'err', text: `Delete failed: ${e}` });
    }
  };

  return (
    <div className="bg-[#1f1e1b] rounded-xl border border-[rgba(250,249,245,0.07)] p-6">
      <div className="flex items-center justify-between mb-2">
        <div>
          <>
            <div className="text-[11px] font-mono uppercase tracking-[0.2em] text-[#a09d96]">backup</div>
            <h3 className="mt-1 font-display text-lg tracking-display text-[#faf9f5]">Backup & restore</h3>
          </>
          <p className="text-xs text-[#6c6a64] mt-0.5">
            Snapshot your conversations, sessions and settings. A safety backup is taken
            automatically before every app-version migration.
          </p>
        </div>
        <button
          onClick={() => void handleBackup()}
          disabled={backingUp}
          className="flex-shrink-0 px-3 py-1.5 text-[11px] font-medium rounded-lg bg-[#5a9a6e] hover:bg-[#4A8460] text-white transition-colors disabled:opacity-50"
        >
          {backingUp ? 'Backing up…' : 'Back up now'}
        </button>
      </div>

      {notice && (
        <div
          className={`mt-3 p-3 rounded-xl border text-xs ${
            notice.tone === 'ok'
              ? 'bg-[rgba(90,154,110,0.08)] border-[rgba(90,154,110,0.25)] text-[#8ecba4]'
              : 'bg-[#252320] border-[rgba(250,249,245,0.08)] text-red-400'
          }`}
        >
          {notice.text}
        </div>
      )}

      <div className="mt-4">
        {loading ? (
          <p className="text-[11px] text-[#6c6a64]">Loading backups…</p>
        ) : backups.length === 0 ? (
          <div className="p-4 rounded-lg border border-dashed border-[rgba(250,249,245,0.08)] text-center">
            <p className="text-[12px] text-[#6c6a64]">No backups yet.</p>
            <p className="text-[11px] text-[#4a4844] mt-0.5">
              Backups live in <span className="font-mono">app-data/backups/</span>
            </p>
          </div>
        ) : (
          <ul className="divide-y divide-[rgba(250,249,245,0.05)] border border-[rgba(250,249,245,0.05)] rounded-lg overflow-hidden">
            {backups.map((backup) => (
              <li key={backup.path} className="flex items-center gap-3 px-3 py-2.5 bg-[#252320]">
                <div className="min-w-0 flex-1">
                  <p className="text-[12px] text-[#e8e4dc] font-mono truncate">{backup.name}</p>
                  <p className="text-[10px] text-[#6c6a64] mt-0.5">
                    {formatSize(backup.sizeBytes)} · {formatDate(backup.createdAt)}
                  </p>
                </div>
                {confirmingPath === backup.path ? (
                  <div className="flex items-center gap-1.5 flex-shrink-0">
                    <span className="text-[10px] text-[#a09d96] mr-1">Restore this backup?</span>
                    <button
                      onClick={() => void handleRestore(backup.path)}
                      disabled={restoringPath === backup.path}
                      className="px-2.5 py-1 text-[10px] font-medium rounded-md bg-[#C15F3C] hover:bg-[#A84E2F] text-white transition-colors disabled:opacity-50"
                    >
                      {restoringPath === backup.path ? 'Restoring…' : 'Confirm'}
                    </button>
                    <button
                      onClick={() => setConfirmingPath(null)}
                      className="px-2.5 py-1 text-[10px] font-medium rounded-md bg-[#3a3833] hover:bg-[#4a4844] text-[#e8e4dc] transition-colors"
                    >
                      Cancel
                    </button>
                  </div>
                ) : confirmingDeletePath === backup.path ? (
                  <div className="flex items-center gap-1.5 flex-shrink-0">
                    <span className="text-[10px] text-[#a09d96] mr-1">Delete this backup?</span>
                    <button
                      onClick={() => {
                        setConfirmingDeletePath(null);
                        void handleDelete(backup.path);
                      }}
                      className="px-2.5 py-1 text-[10px] font-medium rounded-md bg-[rgba(190,80,80,0.85)] hover:bg-[#BE5050] text-white transition-colors"
                    >
                      Confirm
                    </button>
                    <button
                      onClick={() => setConfirmingDeletePath(null)}
                      className="px-2.5 py-1 text-[10px] font-medium rounded-md bg-[#3a3833] hover:bg-[#4a4844] text-[#e8e4dc] transition-colors"
                    >
                      Cancel
                    </button>
                  </div>
                ) : (
                  <div className="flex items-center gap-1.5 flex-shrink-0">
                    <button
                      onClick={() => setConfirmingPath(backup.path)}
                      className="px-2.5 py-1 text-[10px] font-medium rounded-md bg-[#3a3833] hover:bg-[#4a4844] text-[#e8e4dc] transition-colors"
                      title="Restore this backup"
                    >
                      Restore
                    </button>
                    <button
                      onClick={() => setConfirmingDeletePath(backup.path)}
                      className="px-2.5 py-1 text-[10px] font-medium rounded-md bg-[#3a3833] hover:bg-[rgba(190,80,80,0.2)] hover:text-red-400 text-[#a09d96] transition-colors"
                      title="Delete this backup"
                    >
                      Delete
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
