import { useState } from 'react';
import {
  listSharedSessions,
  shareAgentSessionFull,
  getSharedSessionContext,
  continueSharedSession,
  updateSharedSessionPermission,
  deleteSharedSession,
  type SharedSessionEntry,
  type SharedSessionContext,
} from '../../lib/tauri';
import { fromWire } from '../../lib/enterpriseIpc';
import { useAppStore } from '../../store/appStore';
import {
  Button,
  ConfirmDialog,
  Field,
  Notice,
  PageHeader,
  Panel,
  Section,
  Select,
  SettingsGroup,
  SettingsRow,
  StatusPill,
  TextInput,
  errorMessage,
} from '../settings/SettingsKit';
import { DataState, dateTime, useAdminData } from './teamKit';

const PERMISSIONS = [
  { value: 'view', label: 'View only', hint: 'Teammates can read the session.' },
  { value: 'continue', label: 'Can continue', hint: 'Teammates can pick up where it stopped.' },
  { value: 'edit', label: 'Can edit', hint: 'Teammates can continue and change it.' },
];

const STATUS: Record<string, { label: string; tone: 'warn' | 'accent' | 'ok' | 'neutral' }> = {
  waiting: { label: 'Waiting', tone: 'warn' },
  in_progress: { label: 'In progress', tone: 'accent' },
  completed: { label: 'Completed', tone: 'ok' },
};

export function TeamSessions() {
  const addToast = useAppStore((s) => s.addToast);
  const agentSessions = useAppStore((s) => s.agentSessions);
  const { data, loading, error, reload } = useAdminData<SharedSessionEntry[]>(async () => fromWire<SharedSessionEntry[]>(await listSharedSessions()));
  const sessions = data ?? [];
  const [showShare, setShowShare] = useState(false);
  const [shareSessionId, setShareSessionId] = useState('');
  const [shareTitle, setShareTitle] = useState('');
  const [sharePermission, setSharePermission] = useState('view');
  const [sharing, setSharing] = useState(false);
  const [details, setDetails] = useState<SharedSessionContext | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<SharedSessionEntry | null>(null);

  const resetShare = () => {
    setShowShare(false);
    setShareSessionId('');
    setShareTitle('');
    setSharePermission('view');
  };

  const handleShare = async () => {
    if (!shareSessionId || !shareTitle.trim()) return;
    setSharing(true);
    setActionError(null);
    try {
      await shareAgentSessionFull(shareSessionId, shareTitle.trim(), sharePermission);
      addToast('Session shared with your team', 'success');
      resetShare();
      await reload();
    } catch (e) {
      setActionError(`Couldn’t share the session: ${errorMessage(e)}`);
    } finally {
      setSharing(false);
    }
  };

  const openDetails = async (id: string) => {
    setBusyId(id);
    setActionError(null);
    try {
      setDetails(fromWire<SharedSessionContext>(await getSharedSessionContext(id)));
    } catch (e) {
      setActionError(`Couldn’t load the session: ${errorMessage(e)}`);
    } finally {
      setBusyId(null);
    }
  };

  /** The list doesn't carry permissions, so check the session itself before continuing it. */
  const handleContinue = async (id: string) => {
    setBusyId(id);
    setActionError(null);
    try {
      const ctx = fromWire<SharedSessionContext>(await getSharedSessionContext(id));
      if (ctx.permission === 'view') {
        setDetails(ctx);
        setActionError('This session is view-only. Change its permission to “Can continue” below, then continue it.');
        return;
      }
      await continueSharedSession(id);
      addToast('Session continued. Open the agent tab to keep going.', 'success');
      await reload();
    } catch (e) {
      setActionError(`Couldn’t continue the session: ${errorMessage(e)}`);
    } finally {
      setBusyId(null);
    }
  };

  const handlePermission = async (id: string, permission: string) => {
    setActionError(null);
    try {
      await updateSharedSessionPermission(id, permission);
      setDetails((d) => (d && d.id === id ? { ...d, permission } : d));
      addToast('Permission updated', 'success');
    } catch (e) {
      setActionError(`Couldn’t change the permission: ${errorMessage(e)}`);
    }
  };

  const handleDelete = async () => {
    if (!pendingDelete) return;
    const target = pendingDelete;
    setPendingDelete(null);
    try {
      await deleteSharedSession(target.id);
      if (details?.id === target.id) setDetails(null);
      addToast(`Stopped sharing “${target.title}”`, 'success');
      await reload();
    } catch (e) {
      setActionError(`Couldn’t stop sharing: ${errorMessage(e)}`);
    }
  };

  return (
    <div>
      <PageHeader
        title="Shared sessions"
        description="Hand an agent session to a teammate with its full history, so they can read it or pick it up."
        action={
          <Button variant="primary" onClick={() => setShowShare(true)}>
            Share a session
          </Button>
        }
      />

      {actionError && (
        <div className="mb-4">
          <Notice tone="danger">{actionError}</Notice>
        </div>
      )}

      {showShare && (
        <div className="mb-5">
          <Panel>
            {agentSessions.length === 0 ? (
              <p className="text-[13px] text-[#8d9cac]">There are no agent sessions on this computer yet. Start one in the agent tab, then come back to share it.</p>
            ) : (
              <div className="grid gap-4 md:grid-cols-2">
                <Field label="Session" htmlFor="share-session">
                  <Select
                    id="share-session"
                    value={shareSessionId}
                    onChange={(e) => {
                      setShareSessionId(e.target.value);
                      const picked = agentSessions.find((s) => s.id === e.target.value);
                      if (picked && !shareTitle.trim()) setShareTitle(picked.title);
                    }}
                    className="w-full"
                  >
                    <option value="">Choose a session</option>
                    {agentSessions.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.title || 'Untitled session'}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field label="Title teammates see" htmlFor="share-title">
                  <TextInput id="share-title" value={shareTitle} onChange={(e) => setShareTitle(e.target.value)} placeholder="Fix flaky auth test" />
                </Field>
                <Field label="What teammates can do" htmlFor="share-permission" hint={PERMISSIONS.find((p) => p.value === sharePermission)?.hint}>
                  <Select id="share-permission" value={sharePermission} onChange={(e) => setSharePermission(e.target.value)} className="w-full">
                    {PERMISSIONS.map((p) => (
                      <option key={p.value} value={p.value}>
                        {p.label}
                      </option>
                    ))}
                  </Select>
                </Field>
              </div>
            )}
            <div className="mt-4 flex gap-2">
              {agentSessions.length > 0 && (
                <Button variant="primary" onClick={() => void handleShare()} disabled={!shareSessionId || !shareTitle.trim()} loading={sharing}>
                  Share session
                </Button>
              )}
              <Button variant="ghost" onClick={resetShare} disabled={sharing}>
                {agentSessions.length > 0 ? 'Cancel' : 'Close'}
              </Button>
            </div>
          </Panel>
        </div>
      )}

      {details && (
        <div className="mb-5">
          <Panel>
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <h2 className="text-[14px] font-semibold text-[#eef3f8]">{details.title}</h2>
                <p className="mt-0.5 text-[12px] tabular-nums text-[#8d9cac]">
                  {details.messages?.length ?? 0} messages, {details.toolCalls?.length ?? 0} tool calls
                  {details.checkpointRef ? ` · checkpoint ${details.checkpointRef.slice(0, 8)}` : ''}
                </p>
              </div>
              <Button variant="ghost" size="sm" onClick={() => setDetails(null)}>
                Close
              </Button>
            </div>
            <div className="mt-4 flex flex-wrap items-end gap-3">
              <Field label="Permission" htmlFor="detail-permission" hint={PERMISSIONS.find((p) => p.value === details.permission)?.hint}>
                <Select id="detail-permission" value={details.permission} onChange={(e) => void handlePermission(details.id, e.target.value)} className="w-[180px]">
                  {PERMISSIONS.map((p) => (
                    <option key={p.value} value={p.value}>
                      {p.label}
                    </option>
                  ))}
                </Select>
              </Field>
            </div>
          </Panel>
        </div>
      )}

      <DataState
        loading={loading}
        error={error}
        onRetry={() => void reload()}
        hasData={data !== null}
        empty={data !== null && sessions.length === 0 && !showShare}
        emptyTitle="Nothing shared yet"
        emptyDescription="Share a session to hand work to a teammate with the full context."
        emptyAction={
          <Button variant="primary" onClick={() => setShowShare(true)}>
            Share a session
          </Button>
        }
      >
        {sessions.length > 0 && (
          <Section id="shared" title={`${sessions.length} shared`}>
            <SettingsGroup>
              {sessions.map((s) => {
                const st = STATUS[s.status] ?? { label: s.status.replace(/_/g, ' '), tone: 'neutral' as const };
                return (
                  <SettingsRow
                    key={s.id}
                    title={s.title}
                    badge={<StatusPill tone={st.tone}>{st.label}</StatusPill>}
                    description={`By ${s.ownerName}${s.modelName ? ` · ${s.modelName}` : ''} · ${dateTime(s.sharedAt)}`}
                  >
                    <Button size="sm" onClick={() => void openDetails(s.id)} loading={busyId === s.id}>
                      Details
                    </Button>
                    <Button size="sm" onClick={() => void handleContinue(s.id)} disabled={busyId === s.id}>
                      Continue
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => setPendingDelete(s)} aria-label={`Stop sharing ${s.title}`}>
                      Stop sharing
                    </Button>
                  </SettingsRow>
                );
              })}
            </SettingsGroup>
          </Section>
        )}
      </DataState>

      <ConfirmDialog
        open={pendingDelete !== null}
        title={`Stop sharing “${pendingDelete?.title ?? ''}”?`}
        description="Teammates lose access to this session. The original stays on the computer that shared it."
        confirmLabel="Stop sharing"
        onConfirm={() => void handleDelete()}
        onCancel={() => setPendingDelete(null)}
      />
    </div>
  );
}
