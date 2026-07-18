import { useEffect, useState, useCallback } from 'react';
import type { ClusterTlsState, ClusterAuditEvent, ClusterAuditEventLevel } from '../../lib/types';
import {
  getClusterTlsState,
  rotateClusterTls,
  getClusterAuditLog,
} from '../../lib/tauri';

function levelBadgeClasses(level: ClusterAuditEventLevel): string {
  switch (level) {
    case 'error':
      return 'bg-[#3b2a2a] text-[#c15f5c] border-[#c15f5c]/30';
    case 'warn':
      return 'bg-[#3b3028] text-[#d9a66c] border-[#d9a66c]/30';
    case 'info':
    default:
      return 'bg-[#2d3b2d] text-[#7fb37f] border-[#7fb37f]/30';
  }
}

function formatTimestamp(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString();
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
  const [auditEvents, setAuditEvents] = useState<ClusterAuditEvent[]>([]);
  const [auditLoading, setAuditLoading] = useState(false);
  const [auditError, setAuditError] = useState<string | null>(null);

  const loadTlsState = useCallback(async () => {
    setTlsLoading(true);
    setTlsError(null);
    try {
      const state = await getClusterTlsState();
      setTlsState(state);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setTlsError(message);
      console.error('Failed to load cluster TLS state:', error);
    } finally {
      setTlsLoading(false);
    }
  }, []);

  const loadAuditLog = useCallback(async () => {
    setAuditLoading(true);
    setAuditError(null);
    try {
      const events = (await getClusterAuditLog(50)) ?? [];
      setAuditEvents(events);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setAuditError(message);
      console.error('Failed to load cluster audit log:', error);
    } finally {
      setAuditLoading(false);
    }
  }, []);

  const loadAll = useCallback(() => {
    void loadTlsState();
    void loadAuditLog();
  }, [loadTlsState, loadAuditLog]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const handleRotate = useCallback(async () => {
    if (rotating) return;
    setRotating(true);
    try {
      const next = await rotateClusterTls();
      setTlsState(next);
      void loadAuditLog();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setTlsError(message);
      console.error('Failed to rotate cluster TLS:', error);
    } finally {
      setRotating(false);
    }
  }, [rotating, loadAuditLog]);

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h3 className="text-base font-medium text-[#faf9f5]">Cluster Security</h3>
          <p className="text-xs text-[#a09d96]">
            Inter-node TLS and cluster audit log.
          </p>
        </div>
        <button
          type="button"
          onClick={handleRotate}
          disabled={rotating || tlsLoading}
          className="rounded-lg bg-[#C15F3C] px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-[#a94e2e] disabled:cursor-not-allowed disabled:opacity-60"
        >
          {rotating ? 'Rotating…' : tlsState?.enabled ? 'Rotate Certificate' : 'Enable TLS'}
        </button>
      </div>

      {tlsError && (
        <div className="rounded-xl border border-[#c15f5c]/30 bg-[#3b2a2a] px-4 py-3 text-xs text-[#c15f5c]">
          {tlsError}
        </div>
      )}

      <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
        <div className="rounded-xl border border-[rgba(250,249,245,0.07)] bg-[#1a1a18] p-4">
          <p className="text-xs text-[#6c6a64]">TLS Status</p>
          <div className="mt-2 flex items-center gap-2">
            <span
              className={`inline-block h-2 w-2 rounded-full ${tlsState?.enabled ? 'bg-[#7fb37f]' : 'bg-[#c15f5c]'}`}
            />
            <p className="text-sm font-medium text-[#e8e4dc]">
              {tlsLoading ? 'Loading…' : tlsState?.enabled ? 'Enabled' : 'Disabled'}
            </p>
          </div>
        </div>

        <div className="rounded-xl border border-[rgba(250,249,245,0.07)] bg-[#1a1a18] p-4">
          <p className="text-xs text-[#6c6a64]">Certificate Fingerprint</p>
          <p
            className="mt-2 text-sm font-medium text-[#e8e4dc]"
            title={tlsState?.certFingerprint ?? ''}
          >
            {tlsLoading ? 'Loading…' : fingerprintPreview(tlsState?.certFingerprint ?? '')}
          </p>
        </div>

        <div className="rounded-xl border border-[rgba(250,249,245,0.07)] bg-[#1a1a18] p-4">
          <p className="text-xs text-[#6c6a64]">Certificate Expiry</p>
          <p className="mt-2 text-sm font-medium text-[#e8e4dc]">
            {tlsState?.certExpiresAt
              ? formatTimestamp(tlsState.certExpiresAt)
              : 'No expiry available'}
          </p>
        </div>
      </div>

      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <h4 className="text-sm font-medium text-[#e8e4dc]">Cluster Audit Log</h4>
          <button
            type="button"
            onClick={() => void loadAuditLog()}
            disabled={auditLoading}
            className="rounded-lg border border-[rgba(250,249,245,0.1)] px-2.5 py-1 text-xs font-medium text-[#a09d96] transition-colors hover:bg-[rgba(250,249,245,0.05)] hover:text-[#faf9f5] disabled:cursor-not-allowed disabled:opacity-40"
          >
            Refresh
          </button>
        </div>

        {auditError && (
          <div className="rounded-xl border border-[#c15f5c]/30 bg-[#3b2a2a] px-4 py-3 text-xs text-[#c15f5c]">
            {auditError}
          </div>
        )}

        <div className="overflow-hidden rounded-xl border border-[rgba(250,249,245,0.07)] bg-[#1a1a18]">
          {auditLoading && (auditEvents ?? []).length === 0 ? (
            <div className="flex items-center justify-center gap-2 py-10">
              <div className="h-4 w-4 animate-spin rounded-full border-2 border-[#C15F3C] border-t-transparent" />
              <span className="text-xs text-[#a09d96]">Loading audit log…</span>
            </div>
          ) : (auditEvents ?? []).length === 0 ? (
            <div className="py-10 text-center">
              <p className="text-sm text-[#e8e4dc]">No cluster events yet</p>
              <p className="mt-1 text-xs text-[#6c6a64]">
                Audit events will appear here when workers join or leave the cluster.
              </p>
            </div>
          ) : (
            <table className="w-full text-left text-xs">
              <thead className="bg-[rgba(250,249,245,0.03)]">
                <tr>
                  <th className="px-4 py-2.5 font-medium text-[#a09d96]">Time</th>
                  <th className="px-4 py-2.5 font-medium text-[#a09d96]">Level</th>
                  <th className="px-4 py-2.5 font-medium text-[#a09d96]">Message</th>
                  <th className="px-4 py-2.5 font-medium text-[#a09d96]">Actor</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[rgba(250,249,245,0.07)]">
                {auditEvents.map((event) => (
                  <tr key={event.id} className="hover:bg-[rgba(250,249,245,0.02)]">
                    <td className="px-4 py-3 whitespace-nowrap text-[#a09d96]">
                      {formatTimestamp(event.timestamp)}
                    </td>
                    <td className="px-4 py-3">
                      <span
                        className={`rounded-full border px-2 py-0.5 text-[10px] font-medium uppercase tracking-wide ${levelBadgeClasses(event.level)}`}
                      >
                        {event.level}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-[#e8e4dc]">{event.message}</td>
                    <td className="px-4 py-3 text-[#6c6a64]">{event.actor ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
}
