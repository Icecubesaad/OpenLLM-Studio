import { useEffect, useState, useCallback } from 'react';
import type { ClusterTlsState, ClusterAuditEvent, ClusterAuditEventLevel } from '../../lib/types';
import { getClusterTlsState, rotateClusterTls, getClusterAuditLog } from '../../lib/tauri';
import { Button, ConfirmDialog, Notice, Section, SettingsGroup, SettingsRow, StatusPill, TableShell, errorMessage, tdClass, thClass } from '../settings/SettingsKit';

const LEVEL_TONE: Record<ClusterAuditEventLevel, 'danger' | 'warn' | 'neutral'> = { error: 'danger', warn: 'warn', info: 'neutral' };

function formatTimestamp(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString();
}

function fingerprintPreview(fingerprint: string): string {
  if (!fingerprint) return '—';
  if (fingerprint.length <= 16) return fingerprint;
  return `${fingerprint.slice(0, 8)}…${fingerprint.slice(-8)}`;
}

export function ClusterSecurityPanel() {
  const [tlsState, setTlsState] = useState<ClusterTlsState | null>(null);
  const [tlsLoading, setTlsLoading] = useState(false);
  const [tlsError, setTlsError] = useState<string | null>(null);
  const [rotating, setRotating] = useState(false);
  const [confirmRotate, setConfirmRotate] = useState(false);
  const [auditEvents, setAuditEvents] = useState<ClusterAuditEvent[]>([]);
  const [auditLoading, setAuditLoading] = useState(false);
  const [auditError, setAuditError] = useState<string | null>(null);

  const loadTlsState = useCallback(async () => {
    setTlsLoading(true);
    setTlsError(null);
    try {
      setTlsState(await getClusterTlsState());
    } catch (e) {
      setTlsError(`Couldn’t read the TLS state: ${errorMessage(e)}`);
    } finally {
      setTlsLoading(false);
    }
  }, []);

  const loadAuditLog = useCallback(async () => {
    setAuditLoading(true);
    setAuditError(null);
    try {
      setAuditEvents((await getClusterAuditLog(50)) ?? []);
    } catch (e) {
      setAuditError(`Couldn’t load the audit log: ${errorMessage(e)}`);
    } finally {
      setAuditLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadTlsState();
    void loadAuditLog();
  }, [loadTlsState, loadAuditLog]);

  const handleRotate = useCallback(async () => {
    if (rotating) return;
    setRotating(true);
    setTlsError(null);
    try {
      setTlsState(await rotateClusterTls());
      void loadAuditLog();
    } catch (e) {
      setTlsError(`Couldn’t ${tlsState?.enabled ? 'rotate the certificate' : 'turn on TLS'}: ${errorMessage(e)}`);
    } finally {
      setRotating(false);
      setConfirmRotate(false);
    }
  }, [rotating, loadAuditLog, tlsState?.enabled]);

  return (
    <div>
      <div className="mb-6">
        <h3 className="text-[16px] font-semibold text-[#eef3f8]">Cluster Security</h3>
        <p className="mt-1 text-[12px] leading-relaxed text-[#8d9cac]">Encryption between nodes, and a record of who joined or left.</p>
      </div>

      {tlsError && (
        <div className="mb-4">
          <Notice
            tone="danger"
            action={
              <Button size="sm" onClick={() => void loadTlsState()}>
                Try again
              </Button>
            }
          >
            {tlsError}
          </Notice>
        </div>
      )}

      <SettingsGroup>
        <SettingsRow
          title="TLS between nodes"
          description={tlsState?.enabled ? 'Traffic between this host and its workers is encrypted.' : 'Traffic between nodes is not encrypted. Turn TLS on if your network isn’t fully trusted.'}
        >
          {tlsLoading && !tlsState ? (
            <span className="text-[12px] text-[#8d9cac]">Loading…</span>
          ) : (
            <StatusPill tone={tlsState?.enabled ? 'ok' : 'warn'}>{tlsState?.enabled ? 'Enabled' : 'Disabled'}</StatusPill>
          )}
          <Button
            variant={tlsState?.enabled ? 'secondary' : 'primary'}
            onClick={() => (tlsState?.enabled ? setConfirmRotate(true) : void handleRotate())}
            loading={rotating}
            disabled={tlsLoading}
          >
            {rotating ? 'Working…' : tlsState?.enabled ? 'Rotate Certificate' : 'Enable TLS'}
          </Button>
        </SettingsRow>
        <SettingsRow title="Certificate fingerprint" description="Compare this with what a worker reports to confirm you’re talking to the right host.">
          <span className="font-mono text-[12px] text-[#d6dfe9]" title={tlsState?.certFingerprint ?? ''}>
            {tlsLoading && !tlsState ? 'Loading…' : fingerprintPreview(tlsState?.certFingerprint ?? '')}
          </span>
        </SettingsRow>
        <SettingsRow title="Certificate expires">
          <span className="text-[13px] tabular-nums text-[#d6dfe9]">{tlsState?.certExpiresAt ? formatTimestamp(tlsState.certExpiresAt) : 'No expiry available'}</span>
        </SettingsRow>
      </SettingsGroup>

      <Section
        id="cluster-audit"
        title="Cluster Audit Log"
        description="Joins, departures and certificate changes."
        action={
          <Button onClick={() => void loadAuditLog()} loading={auditLoading}>
            Refresh
          </Button>
        }
      >
        {auditError && (
          <div className="mb-3">
            <Notice tone="danger">{auditError}</Notice>
          </div>
        )}
        {auditLoading && auditEvents.length === 0 ? (
          <p className="border-y border-[rgba(214,228,243,0.07)] py-6 text-[13px] text-[#8d9cac]" role="status">
            Loading audit log…
          </p>
        ) : auditEvents.length === 0 ? (
          <p className="border-y border-[rgba(214,228,243,0.07)] py-6 text-[13px] text-[#8d9cac]">No cluster events yet. They appear when workers join or leave.</p>
        ) : (
          <TableShell caption="Cluster audit events">
            <thead>
              <tr className="border-b border-[rgba(214,228,243,0.07)]">
                <th className={thClass}>Time</th>
                <th className={thClass}>Level</th>
                <th className={thClass}>Message</th>
                <th className={thClass}>Actor</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[rgba(214,228,243,0.06)]">
              {auditEvents.map((event) => (
                <tr key={event.id}>
                  <td className={`${tdClass} whitespace-nowrap tabular-nums text-[12px] text-[#8d9cac]`}>{formatTimestamp(event.timestamp)}</td>
                  <td className={tdClass}>
                    <StatusPill tone={LEVEL_TONE[event.level] ?? 'neutral'}>{event.level}</StatusPill>
                  </td>
                  <td className={tdClass}>{event.message}</td>
                  <td className={`${tdClass} text-[12px] text-[#8d9cac]`}>{event.actor ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </TableShell>
        )}
      </Section>

      <ConfirmDialog
        open={confirmRotate}
        tone="primary"
        title="Rotate the certificate?"
        description="Workers must trust the new certificate. Connected workers may drop and reconnect while it changes."
        confirmLabel="Rotate certificate"
        busy={rotating}
        onConfirm={() => void handleRotate()}
        onCancel={() => !rotating && setConfirmRotate(false)}
      />
    </div>
  );
}
