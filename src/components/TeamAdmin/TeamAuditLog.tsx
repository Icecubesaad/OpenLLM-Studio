import { useState, useEffect, useCallback, useMemo } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { useAppStore } from '../../store/appStore';

export type AuditSeverity = 'info' | 'warning' | 'critical';

export interface AuditEvent {
  id: number;
  event_type: string;
  severity: AuditSeverity;
  user_id?: string | null;
  session_id?: string | null;
  conversation_id?: string | null;
  details: string;
  ip_address?: string | null;
  timestamp: string;
  integrity_hash?: string | null;
}

interface AuditFilter {
  event_type?: string | null;
  severity?: AuditSeverity | null;
  user_id?: string | null;
  session_id?: string | null;
  from_timestamp?: string | null;
  to_timestamp?: string | null;
  limit?: number | null;
  offset?: number | null;
}

const LABELS: Record<string, string> = {
  agent_session_created: 'Session Created',
  agent_message_sent: 'Message Sent',
  tool_call_executed: 'Tool Executed',
  file_accessed: 'File Accessed',
  mcp_server_started: 'MCP Started',
  model_loaded: 'Model Loaded',
};

const TYPE_COLORS: Record<string, string> = {
  agent_session_created: 'bg-blue-900/20 text-blue-400 border-blue-800/30',
  agent_message_sent: 'bg-emerald-900/20 text-emerald-400 border-emerald-800/30',
  tool_call_executed: 'bg-purple-900/20 text-purple-400 border-purple-800/30',
  file_accessed: 'bg-amber-900/20 text-amber-400 border-amber-800/30',
};

const SEVERITY_COLORS: Record<AuditSeverity, string> = {
  info: 'bg-blue-900/20 text-blue-400 border-blue-800/30',
  warning: 'bg-amber-900/20 text-amber-400 border-amber-800/30',
  critical: 'bg-red-900/20 text-red-400 border-red-800/30',
};

function formatDetails(details: string): string {
  try {
    const parsed = JSON.parse(details);
    return JSON.stringify(parsed, null, 2);
  } catch {
    return details;
  }
}

function formatTimestamp(timestamp: string): string {
  try {
    return new Date(timestamp).toLocaleString();
  } catch {
    return timestamp;
  }
}

async function verifyIntegrity(event: AuditEvent): Promise<boolean | null> {
  if (!event.integrity_hash) return null;
  if (typeof crypto === 'undefined' || !crypto.subtle?.digest) return null;

  const encoder = new TextEncoder();
  const parts = [
    event.event_type,
    event.severity,
    event.user_id ?? '',
    event.session_id ?? '',
    event.conversation_id ?? '',
    event.details,
    event.ip_address ?? '',
    event.timestamp,
  ];

  let totalLength = 0;
  const encoded = parts.map((part) => {
    const bytes = encoder.encode(part);
    totalLength += bytes.length;
    return bytes;
  });

  const buffer = new Uint8Array(totalLength);
  let offset = 0;
  encoded.forEach((bytes) => {
    buffer.set(bytes, offset);
    offset += bytes.length;
  });

  const digest = await crypto.subtle.digest('SHA-256', buffer);
  const computed = Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');

  return computed === event.integrity_hash;
}

export function TeamAuditLog() {
  const licenseTier = useAppStore((s) => s.licenseTier);
  const isTeamOrAbove = licenseTier === 'team' || licenseTier === 'enterprise';

  const [events, setEvents] = useState<AuditEvent[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filters, setFilters] = useState<{
    event_type: string;
    severity: '' | AuditSeverity;
    user_id: string;
    session_id: string;
    from_timestamp: string;
    to_timestamp: string;
  }>({
    event_type: '',
    severity: '',
    user_id: '',
    session_id: '',
    from_timestamp: '',
    to_timestamp: '',
  });
  const [pagination, setPagination] = useState<{ limit: number; offset: number }>({
    limit: 25,
    offset: 0,
  });
  const [verification, setVerification] = useState<Record<number, boolean | null>>({});
  const [exportLoading, setExportLoading] = useState<'json' | 'csv' | null>(null);

  const buildFilter = useCallback((): AuditFilter => {
    return {
      event_type: filters.event_type || null,
      severity: filters.severity || null,
      user_id: filters.user_id || null,
      session_id: filters.session_id || null,
      from_timestamp: filters.from_timestamp ? new Date(filters.from_timestamp).toISOString() : null,
      to_timestamp: filters.to_timestamp ? new Date(filters.to_timestamp).toISOString() : null,
      limit: pagination.limit,
      offset: pagination.offset,
    };
  }, [filters, pagination]);

  const fetchEvents = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await invoke<AuditEvent[]>('query_audit_events', {
        filter: buildFilter(),
      });
      setEvents(data ?? []);
    } catch (err) {
      setEvents([]);
      setError(err instanceof Error ? err.message : 'Failed to load audit events');
    } finally {
      setLoading(false);
    }
  }, [buildFilter]);

  useEffect(() => {
    if (!isTeamOrAbove) return;
    fetchEvents();
  }, [fetchEvents, isTeamOrAbove]);

  const handleFilterChange = useCallback(
    (key: keyof typeof filters, value: string) => {
      setFilters((prev) => ({ ...prev, [key]: value } as typeof prev));
      setPagination((prev) => ({ ...prev, offset: 0 }));
    },
    []
  );

  const handleVerify = useCallback(async (event: AuditEvent) => {
    const result = await verifyIntegrity(event);
    setVerification((prev) => ({ ...prev, [event.id]: result }));
  }, []);

  const handleExport = useCallback(
    async (format: 'json' | 'csv') => {
      setExportLoading(format);
      setError(null);
      try {
        const exportFilter: AuditFilter = {
          ...buildFilter(),
          limit: null,
          offset: null,
        };
        const payload = await invoke<string>('export_audit_events', {
          filter: exportFilter,
          format,
        });
        const blob = new Blob([payload], {
          type: format === 'json' ? 'application/json' : 'text/csv',
        });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        const now = new Date();
        const ts = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}-${String(now.getHours()).padStart(2, '0')}${String(now.getMinutes()).padStart(2, '0')}${String(now.getSeconds()).padStart(2, '0')}`;
        a.href = url;
        a.download = `audit-export-${ts}.${format}`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
      } catch (err) {
        setError(err instanceof Error ? err.message : `Failed to export ${format.toUpperCase()}`);
      } finally {
        setExportLoading(null);
      }
    },
    [buildFilter]
  );

  const eventTypes = useMemo(
    () => [...new Set(events.map((e) => e.event_type))],
    [events]
  );

  if (!isTeamOrAbove) {
    return (
      <div className="flex flex-col items-center justify-center py-16 text-center">
        <div className="w-16 h-16 mb-4 rounded-2xl bg-[#1c2733] border border-[rgba(214,228,243,0.07)] flex items-center justify-center">
          <svg
            className="w-8 h-8 text-[#627181]"
            fill="none"
            stroke="currentColor"
            viewBox="0 0 24 24"
            strokeWidth={1.6}
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z"
            />
          </svg>
        </div>
        <h2 className="font-display text-xl tracking-display text-[#d6dfe9] mb-2">
          Audit Log
        </h2>
        <p className="text-sm text-[#627181] max-w-md mb-6">
          Audit logging is available on{' '}
          <span className="text-[#f7a41d] font-medium">Team</span> and{' '}
          <span className="text-[#f7a41d] font-medium">Enterprise</span> plans.
          Upgrade to track immutable records of every agent action across your team.
        </p>
        <button className="px-4 py-2.5 bg-[#f7a41d] hover:bg-[#e0920f] text-[#1b1203] rounded-lg text-xs font-medium transition-colors">
          Upgrade to Team
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div>
        <h2 className="font-display text-2xl tracking-display text-[#d6dfe9]">Audit Log</h2>
        <p className="text-sm text-[#8d9cac] mt-1">
          Immutable record of all agent actions across the team.
        </p>
      </div>

      <div className="flex flex-wrap gap-3 p-4 bg-[#151e27] rounded-xl border border-[rgba(214,228,243,0.07)]">
        <div className="flex-1 min-w-[12rem]">
          <label className="block text-[10px] uppercase tracking-wider text-[#627181] mb-1.5">
            Event Type
          </label>
          <select
            value={filters.event_type}
            onChange={(e) => handleFilterChange('event_type', e.target.value)}
            className="w-full px-3 py-2 bg-[#101820] border border-[rgba(214,228,243,0.07)] rounded-lg text-sm text-[#d6dfe9] focus:outline-none focus:border-[#f7a41d] transition-colors appearance-none cursor-pointer"
          >
            <option value="">All Types</option>
            {eventTypes.map((t) => (
              <option key={t} value={t}>
                {LABELS[t] ?? t}
              </option>
            ))}
          </select>
        </div>

        <div className="flex-1 min-w-[12rem]">
          <label className="block text-[10px] uppercase tracking-wider text-[#627181] mb-1.5">
            Severity
          </label>
          <select
            value={filters.severity}
            onChange={(e) => handleFilterChange('severity', e.target.value)}
            className="w-full px-3 py-2 bg-[#101820] border border-[rgba(214,228,243,0.07)] rounded-lg text-sm text-[#d6dfe9] focus:outline-none focus:border-[#f7a41d] transition-colors appearance-none cursor-pointer"
          >
            <option value="">All Severities</option>
            <option value="info">Info</option>
            <option value="warning">Warning</option>
            <option value="critical">Critical</option>
          </select>
        </div>

        <div className="flex-1 min-w-[12rem]">
          <label className="block text-[10px] uppercase tracking-wider text-[#627181] mb-1.5">
            User ID
          </label>
          <input
            type="text"
            value={filters.user_id}
            onChange={(e) => handleFilterChange('user_id', e.target.value)}
            placeholder="Filter by user..."
            className="w-full px-3 py-2 bg-[#101820] border border-[rgba(214,228,243,0.07)] rounded-lg text-sm text-[#d6dfe9] placeholder-[#627181] focus:outline-none focus:border-[#f7a41d] transition-colors"
          />
        </div>

        <div className="flex-1 min-w-[12rem]">
          <label className="block text-[10px] uppercase tracking-wider text-[#627181] mb-1.5">
            Session ID
          </label>
          <input
            type="text"
            value={filters.session_id}
            onChange={(e) => handleFilterChange('session_id', e.target.value)}
            placeholder="Filter by session..."
            className="w-full px-3 py-2 bg-[#101820] border border-[rgba(214,228,243,0.07)] rounded-lg text-sm text-[#d6dfe9] placeholder-[#627181] focus:outline-none focus:border-[#f7a41d] transition-colors"
          />
        </div>

        <div className="flex-1 min-w-[12rem]">
          <label className="block text-[10px] uppercase tracking-wider text-[#627181] mb-1.5">
            From
          </label>
          <input
            type="datetime-local"
            value={filters.from_timestamp}
            onChange={(e) => handleFilterChange('from_timestamp', e.target.value)}
            className="w-full px-3 py-2 bg-[#101820] border border-[rgba(214,228,243,0.07)] rounded-lg text-sm text-[#d6dfe9] placeholder-[#627181] focus:outline-none focus:border-[#f7a41d] transition-colors"
          />
        </div>

        <div className="flex-1 min-w-[12rem]">
          <label className="block text-[10px] uppercase tracking-wider text-[#627181] mb-1.5">
            To
          </label>
          <input
            type="datetime-local"
            value={filters.to_timestamp}
            onChange={(e) => handleFilterChange('to_timestamp', e.target.value)}
            className="w-full px-3 py-2 bg-[#101820] border border-[rgba(214,228,243,0.07)] rounded-lg text-sm text-[#d6dfe9] placeholder-[#627181] focus:outline-none focus:border-[#f7a41d] transition-colors"
          />
        </div>

        <div className="flex items-end gap-2">
          <button
            onClick={() => handleExport('json')}
            disabled={exportLoading !== null}
            className="px-4 py-2.5 bg-[#1c2733] hover:bg-[#263242] disabled:opacity-50 border border-[rgba(214,228,243,0.07)] text-[#d6dfe9] rounded-lg text-xs font-medium transition-colors flex items-center gap-2"
          >
            <svg
              className="w-3.5 h-3.5"
              fill="none"
              stroke="currentColor"
              viewBox="0 0 24 24"
              strokeWidth={2}
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4"
              />
            </svg>
            {exportLoading === 'json' ? 'Exporting...' : 'Export JSON'}
          </button>
          <button
            onClick={() => handleExport('csv')}
            disabled={exportLoading !== null}
            className="px-4 py-2.5 bg-[#1c2733] hover:bg-[#263242] disabled:opacity-50 border border-[rgba(214,228,243,0.07)] text-[#d6dfe9] rounded-lg text-xs font-medium transition-colors flex items-center gap-2"
          >
            <svg
              className="w-3.5 h-3.5"
              fill="none"
              stroke="currentColor"
              viewBox="0 0 24 24"
              strokeWidth={2}
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4"
              />
            </svg>
            {exportLoading === 'csv' ? 'Exporting...' : 'Export CSV'}
          </button>
          <button
            onClick={fetchEvents}
            disabled={loading}
            className="px-4 py-2.5 bg-[#1c2733] hover:bg-[#263242] disabled:opacity-50 border border-[rgba(214,228,243,0.07)] text-[#d6dfe9] rounded-lg text-xs font-medium transition-colors flex items-center gap-2"
          >
            <svg
              className="w-3.5 h-3.5"
              fill="none"
              stroke="currentColor"
              viewBox="0 0 24 24"
              strokeWidth={2}
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"
              />
            </svg>
            Refresh
          </button>
        </div>
      </div>

      {error && (
        <div className="p-4 rounded-lg bg-red-900/20 border border-red-800/30 text-sm text-red-400">
          {error}
        </div>
      )}

      <div className="bg-[#151e27] rounded-xl border border-[rgba(214,228,243,0.07)] overflow-hidden">
        {loading ? (
          <div className="p-8 text-center">
            <p className="text-sm text-[#627181]">Loading audit events...</p>
          </div>
        ) : events.length === 0 ? (
          <div className="p-8 text-center">
            <p className="text-sm text-[#627181]">No audit events found.</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-[rgba(214,228,243,0.07)]">
                  <th className="px-4 py-3 text-[11px] font-medium text-[#627181] uppercase tracking-wider">
                    Timestamp
                  </th>
                  <th className="px-4 py-3 text-[11px] font-medium text-[#627181] uppercase tracking-wider">
                    Severity
                  </th>
                  <th className="px-4 py-3 text-[11px] font-medium text-[#627181] uppercase tracking-wider">
                    Event Type
                  </th>
                  <th className="px-4 py-3 text-[11px] font-medium text-[#627181] uppercase tracking-wider">
                    User
                  </th>
                  <th className="px-4 py-3 text-[11px] font-medium text-[#627181] uppercase tracking-wider">
                    Session
                  </th>
                  <th className="px-4 py-3 text-[11px] font-medium text-[#627181] uppercase tracking-wider">
                    Details
                  </th>
                  <th className="px-4 py-3 text-[11px] font-medium text-[#627181] uppercase tracking-wider">
                    Integrity
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[rgba(214,228,243,0.05)]">
                {events.map((event) => {
                  const severityColor = SEVERITY_COLORS[event.severity] ?? SEVERITY_COLORS.info;
                  const typeColor = TYPE_COLORS[event.event_type] ?? 'bg-gray-800/30 text-gray-400 border-gray-700/30';
                  const label = LABELS[event.event_type] ?? event.event_type.replace(/_/g, ' ');
                  const details = formatDetails(event.details);
                  const verifyState = verification[event.id];

                  return (
                    <tr
                      key={event.id}
                      className="hover:bg-[rgba(214,228,243,0.03)] transition-colors"
                    >
                      <td className="px-4 py-3 text-[11px] text-[#8d9cac] font-mono whitespace-nowrap">
                        {formatTimestamp(event.timestamp)}
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={`inline-flex items-center text-[10px] px-2 py-0.5 rounded-full font-medium border ${severityColor}`}
                        >
                          {event.severity}
                        </span>
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={`inline-flex items-center text-[10px] px-2 py-0.5 rounded-full font-medium border ${typeColor}`}
                        >
                          {label}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-[11px] text-[#8d9cac]">
                        {event.user_id ?? '—'}
                      </td>
                      <td className="px-4 py-3 text-[11px] text-[#627181] font-mono max-w-[12rem] truncate">
                        {event.session_id ?? '—'}
                      </td>
                      <td className="px-4 py-3">
                        <pre className="text-[11px] text-[#8d9cac] font-mono whitespace-pre-wrap break-words max-w-md">
                          {details}
                        </pre>
                      </td>
                      <td className="px-4 py-3">
                        {event.integrity_hash ? (
                          <button
                            onClick={() => handleVerify(event)}
                            title={event.integrity_hash}
                            className="inline-flex items-center gap-1.5 text-[11px] text-[#8d9cac] hover:text-[#d6dfe9] transition-colors"
                          >
                            {verifyState === true ? (
                              <>
                                <svg
                                  className="w-4 h-4 text-emerald-400"
                                  fill="none"
                                  stroke="currentColor"
                                  viewBox="0 0 24 24"
                                  strokeWidth={2}
                                >
                                  <path
                                    strokeLinecap="round"
                                    strokeLinejoin="round"
                                    d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z"
                                  />
                                </svg>
                                <span className="text-emerald-400">Verified</span>
                              </>
                            ) : verifyState === false ? (
                              <>
                                <svg
                                  className="w-4 h-4 text-red-400"
                                  fill="none"
                                  stroke="currentColor"
                                  viewBox="0 0 24 24"
                                  strokeWidth={2}
                                >
                                  <path
                                    strokeLinecap="round"
                                    strokeLinejoin="round"
                                    d="M12 8v4m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z"
                                  />
                                </svg>
                                <span className="text-red-400">Mismatch</span>
                              </>
                            ) : (
                              <>
                                <svg
                                  className="w-4 h-4 text-[#627181]"
                                  fill="none"
                                  stroke="currentColor"
                                  viewBox="0 0 24 24"
                                  strokeWidth={2}
                                >
                                  <path
                                    strokeLinecap="round"
                                    strokeLinejoin="round"
                                    d="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z"
                                  />
                                </svg>
                                <span>Verify</span>
                              </>
                            )}
                          </button>
                        ) : (
                          <span className="text-[11px] text-[#627181]">—</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="flex items-center justify-between">
        <div className="text-[11px] text-[#627181]">
          <p>This log is immutable and append-only.</p>
          <p className="mt-1">
            Exports include a per-event integrity hash and an export-level integrity hash for compliance verification.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={() => setPagination((p) => ({ ...p, offset: Math.max(0, p.offset - p.limit) }))}
            disabled={pagination.offset === 0 || loading}
            className="px-3 py-1.5 bg-[#1c2733] hover:bg-[#263242] disabled:opacity-50 border border-[rgba(214,228,243,0.07)] text-[#d6dfe9] rounded-lg text-[11px] font-medium transition-colors"
          >
            Previous
          </button>
          <span className="text-[11px] text-[#627181]">
            Offset {pagination.offset}
          </span>
          <button
            onClick={() => setPagination((p) => ({ ...p, offset: p.offset + p.limit }))}
            disabled={events.length < pagination.limit || loading}
            className="px-3 py-1.5 bg-[#1c2733] hover:bg-[#263242] disabled:opacity-50 border border-[rgba(214,228,243,0.07)] text-[#d6dfe9] rounded-lg text-[11px] font-medium transition-colors"
          >
            Next
          </button>
        </div>
      </div>
    </div>
  );
}
