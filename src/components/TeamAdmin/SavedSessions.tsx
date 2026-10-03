import { useEffect, useState } from 'react';
import { listSavedSessions, restoreAgentSession, deleteSavedSession } from '../../lib/tauri';
import type { SavedAgentSession } from '../../lib/types';
import { Button, ConfirmDialog, LoadingRows, Notice, PageHeader, Section, SettingsGroup, SettingsRow, StatusPill, errorMessage } from '../settings/SettingsKit';
import { dateTime } from './teamKit';

export function SavedSessions({ workspaceRoot }: { workspaceRoot: string }) {
  const [sessions, setSessions] = useState<SavedAgentSession[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [restoringId, setRestoringId] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<SavedAgentSession | null>(null);

  const load = async () => {
    if (!workspaceRoot) return;
    setLoading(true);
    setError(null);
    try {
      setSessions((await listSavedSessions(workspaceRoot)) || []);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workspaceRoot]);

  const handleRestore = async (id: string) => {
    setRestoringId(id);
    setError(null);
    setMessage(null);
    try {
      await restoreAgentSession(id);
      setMessage('Session restored. Open the agent tab to continue where it left off.');
    } catch (e) {
      setError(`Couldn’t restore the session: ${errorMessage(e)}`);
    } finally {
      setRestoringId(null);
    }
  };

  const handleDelete = async () => {
    if (!pendingDelete) return;
    const id = pendingDelete.id;
    setPendingDelete(null);
    try {
      await deleteSavedSession(id);
      await load();
    } catch (e) {
      setError(`Couldn’t delete the checkpoint: ${errorMessage(e)}`);
    }
  };

  return (
    <div>
      <PageHeader title="Saved checkpoints" description="Restore an earlier agent session, including the state of your workspace when you saved it." />
      {!workspaceRoot && (
        <Notice tone="info" title="No project is open">
          Open a project in the agent tab to see its saved checkpoints.
        </Notice>
      )}
      {error && (
        <div className="mb-4">
          <Notice tone="danger">{error}</Notice>
        </div>
      )}
      {message && (
        <div className="mb-4">
          <Notice tone="ok">{message}</Notice>
        </div>
      )}
      {workspaceRoot && loading && sessions.length === 0 && <LoadingRows rows={3} label="Loading checkpoints" />}
      {workspaceRoot && !loading && sessions.length === 0 && !error && (
        <p className="border-y border-[rgba(214,228,243,0.07)] py-6 text-[13px] text-[#8d9cac]">
          No saved checkpoints for this workspace. Save one from the agent tab and it will show up here.
        </p>
      )}
      {sessions.length > 0 && (
        <Section id="checkpoints" title={`${sessions.length} ${sessions.length === 1 ? 'checkpoint' : 'checkpoints'}`}>
          <SettingsGroup>
            {sessions.map((s) => (
              <SettingsRow
                key={s.id}
                title={s.title}
                description={
                  <span className="tabular-nums">
                    {s.model_name} · {s.messages.length} messages · {dateTime(s.updated_at)}
                  </span>
                }
                badge={s.checkpoint_ref ? <StatusPill tone="ok">Git checkpoint {s.checkpoint_ref.slice(0, 8)}</StatusPill> : undefined}
              >
                <Button size="sm" variant="primary" onClick={() => void handleRestore(s.id)} loading={restoringId === s.id} aria-label={`Restore ${s.title}`}>
                  Restore
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setPendingDelete(s)} aria-label={`Delete ${s.title}`}>
                  Delete
                </Button>
              </SettingsRow>
            ))}
          </SettingsGroup>
        </Section>
      )}
      <ConfirmDialog
        open={pendingDelete !== null}
        title="Delete this checkpoint?"
        description={`“${pendingDelete?.title ?? ''}” is removed and can’t be restored.`}
        confirmLabel="Delete checkpoint"
        onConfirm={() => void handleDelete()}
        onCancel={() => setPendingDelete(null)}
      />
    </div>
  );
}
