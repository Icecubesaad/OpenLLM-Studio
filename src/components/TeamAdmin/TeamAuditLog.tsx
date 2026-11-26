import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { useAppStore } from '../../store/appStore';
import { downloadFile } from '../../lib/downloadFile';
import {
  Button,
  Field,
  Notice,
  PageHeader,
  Select,
  StatusPill,
  TableShell,
  TextInput,
  errorMessage,
  tdClass,
  thClass,
} from '../settings/SettingsKit';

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

const SEVERITY_TONE: Record<AuditSeverity, 'neutral' | 'warn' | 'danger'> = {
  info: 'neutral',
  warning: 'warn',
  critical: 'danger',
};

function formatDetails(details: string): string {
  try {
    return JSON.stringify(JSON.parse(details), null, 2);
  } catch {
    return details;
  }
}

function formatTimestamp(timestamp: string): string {
  const d = new Date(timestamp);
  return Number.isNaN(d.getTime()) ? timestamp : d.toLocaleString();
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

function stamp(): string {
  const now = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}`;
}

export function TeamAuditLog() {
  const licenseTier = useAppStore((s) => s.licenseTier);
  const setUpgradeBanner = useAppStore((s) => s.setUpgradeBanner);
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
  }>({ event_type: '', severity: '', user_id: '', session_id: '', from_timestamp: '', to_timestamp: '' });
  const [pagination, setPagination] = useState<{ limit: number; offset: number }>({ limit: 25, offset: 0 });
  const [verification, setVerification] = useState<Record<number, boolean | null>>({});
  const [exportLoading, setExportLoading] = useState<'json' | 'csv' | null>(null);
  const [exported, setExported] = useState<string | null>(null);
  // Keep every type seen so far, so choosing one doesn't remove the others from the list.
  const knownTypes = useRef<Set<string>>(new Set(Object.keys(LABELS)));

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
      const data = await invoke<AuditEvent[]>('query_audit_events', { filter: buildFilter() });
      (data ?? []).forEach((e) => knownTypes.current.add(e.event_type));
      setEvents(data ?? []);
    } catch (err) {
      setEvents([]);
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [buildFilter]);

  useEffect(() => {
    if (!isTeamOrAbove) return;
    void fetchEvents();
  }, [fetchEvents, isTeamOrAbove]);

  const handleFilterChange = useCallback((key: keyof typeof filters, value: string) => {
    setFilters((prev) => ({ ...prev, [key]: value }) as typeof prev);
    setPagination((prev) => ({ ...prev, offset: 0 }));
  }, []);

  const handleVerify = useCallback(async (event: AuditEvent) => {
    const result = await verifyIntegrity(event);
    setVerification((prev) => ({ ...prev, [event.id]: result }));
  }, []);

  const handleExport = useCallback(
    async (format: 'json' | 'csv') => {
      setExportLoading(format);
      setError(null);
      setExported(null);
      try {
        const exportFilter: AuditFilter = { ...buildFilter(), limit: null, offset: null };
        const payload = await invoke<string>('export_audit_events', { filter: exportFilter, format });
        const name = `audit-export-${stamp()}.${format}`;
        downloadFile(name, payload, format === 'json' ? 'application/json' : 'text/csv');
        setExported(`Saved ${name} to your downloads. It includes every event that matches the filters, not just this page.`);
      } catch (err) {
        setError(`Couldn’t export ${format.toUpperCase()}: ${errorMessage(err)}`);
      } finally {
        setExportLoading(null);
      }
    },
    [buildFilter],
  );

  const eventTypes = useMemo(() => [...knownTypes.current].sort(), [events]); // eslint-disable-line react-hooks/exhaustive-deps
  const filtered = Object.values(filters).some(Boolean);

  if (!isTeamOrAbove) {
    return (
      <div className="max-w-[480px] text-left">
        <h1 className="font-display text-[28px] leading-[1.1] tracking-display text-ink">Audit log</h1>
        <p className="mt-3 text-[13px] leading-relaxed text-ink-muted">
          A tamper-evident record of every agent action across your team, included with the Team and Enterprise plans.
        </p>
        <div className="mt-5">
          <Button variant="primary" onClick={() => setUpgradeBanner('team_dashboard')}>
            Upgrade to Team
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div>
      <PageHeader
        title="Audit log"
        description="Every agent action on this team, with an integrity hash on each event so edits can be detected."
        action={
          <>
            <Button onClick={() => void handleExport('json')} loading={exportLoading === 'json'} disabled={exportLoading !== null}>
              {exportLoading === 'json' ? 'Exporting…' : 'Export JSON'}
            </Button>
            <Button onClick={() => void handleExport('csv')} loading={exportLoading === 'csv'} disabled={exportLoading !== null}>
              {exportLoading === 'csv' ? 'Exporting…' : 'Export CSV'}
            </Button>
          </>
        }
      />

      <div className="mb-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <Field label="Event type" htmlFor="audit-type">
          <Select id="audit-type" value={filters.event_type} onChange={(e) => handleFilterChange('event_type', e.target.value)} className="w-full">
            <option value="">All events</option>
            {eventTypes.map((t) => (
              <option key={t} value={t}>
                {LABELS[t] ?? t.replace(/_/g, ' ')}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Severity" htmlFor="audit-severity">
          <Select id="audit-severity" value={filters.severity} onChange={(e) => handleFilterChange('severity', e.target.value)} className="w-full">
            <option value="">Any severity</option>
            <option value="info">Routine</option>
            <option value="warning">Warning</option>
            <option value="critical">Critical</option>
          </Select>
        </Field>
        <Field label="User" htmlFor="audit-user">
          <TextInput id="audit-user" value={filters.user_id} onChange={(e) => handleFilterChange('user_id', e.target.value)} placeholder="Filter by user..." />
        </Field>
        <Field label="Session" htmlFor="audit-session">
          <TextInput id="audit-session" value={filters.session_id} onChange={(e) => handleFilterChange('session_id', e.target.value)} placeholder="Filter by session..." />
        </Field>
        <Field label="From" htmlFor="audit-from">
          <TextInput id="audit-from" type="datetime-local" value={filters.from_timestamp} onChange={(e) => handleFilterChange('from_timestamp', e.target.value)} />
        </Field>
        <Field label="To" htmlFor="audit-to">
          <TextInput id="audit-to" type="datetime-local" value={filters.to_timestamp} onChange={(e) => handleFilterChange('to_timestamp', e.target.value)} />
        </Field>
      </div>

      <div className="mb-4 flex flex-wrap items-center gap-3">
        <Button onClick={() => void fetchEvents()} loading={loading}>
          Refresh
        </Button>
        {filtered && (
          <Button
            variant="ghost"
            onClick={() => {
              setFilters({ event_type: '', severity: '', user_id: '', session_id: '', from_timestamp: '', to_timestamp: '' });
              setPagination((p) => ({ ...p, offset: 0 }));
            }}
          >
            Clear filters
          </Button>
        )}
      </div>

      {error && (
        <div className="mb-4">
          <Notice tone="danger" title="Something went wrong">
            {error}
          </Notice>
        </div>
      )}
      {exported && (
        <div className="mb-4" role="status">
          <Notice tone="ok">{exported}</Notice>
        </div>
      )}

      {loading && events.length === 0 ? (
        <p className="border-y border-canvas-hairline py-6 text-[13px] text-ink-muted" role="status">
          Loading audit events…
        </p>
      ) : events.length === 0 ? (
        <p className="border-y border-canvas-hairline py-6 text-[13px] text-ink-muted">
          {error ? 'No events could be loaded.' : filtered ? 'No events match these filters.' : 'No audit events yet. They appear as people use the agent.'}
        </p>
      ) : (
        <TableShell caption="Audit events">
          <thead>
            <tr className="border-b border-canvas-hairline">
              <th className={thClass}>Time</th>
              <th className={thClass}>Severity</th>
              <th className={thClass}>Event</th>
              <th className={thClass}>User</th>
              <th className={thClass}>Session</th>
              <th className={thClass}>Details</th>
              <th className={thClass}>Integrity</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-canvas-hairline">
            {events.map((event) => {
              const label = LABELS[event.event_type] ?? event.event_type.replace(/_/g, ' ');
              const details = formatDetails(event.details);
              const verifyState = verification[event.id];
              return (
                <tr key={event.id} className="align-top">
                  <td className={`${tdClass} whitespace-nowrap tabular-nums text-[12px] text-ink-muted`}>{formatTimestamp(event.timestamp)}</td>
                  <td className={tdClass}>
                    <StatusPill
                      tone={SEVERITY_TONE[event.severity] ?? 'neutral'}
                      className={event.severity === 'critical' ? 'border-canvas-hairline-strong font-semibold' : undefined}
                    >
                      {event.severity}
                    </StatusPill>
                  </td>
                  <td className={tdClass}>{label}</td>
                  <td className={`${tdClass} text-[12px]`}>{event.user_id ?? 'No user'}</td>
                  <td className={`${tdClass} max-w-[140px] truncate font-mono text-[11px] text-ink-muted`} title={event.session_id ?? undefined}>
                    {event.session_id ?? 'No session'}
                  </td>
                  <td className={`${tdClass} max-w-[280px]`}>
                    <details>
                      <summary className="cursor-pointer text-[12px] text-ink-muted hover:text-ink-soft">View details</summary>
                      <pre className="mt-1.5 max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-md bg-canvas-inset p-2 font-mono text-[11px] text-ink-muted">{details}</pre>
                    </details>
                  </td>
                  <td className={tdClass}>
                    {event.integrity_hash ? (
                      <button
                        type="button"
                        onClick={() => void handleVerify(event)}
                        title={event.integrity_hash}
                        className={
                          verifyState === true
                            ? 'inline-flex items-center gap-1.5 rounded-md px-1.5 py-0.5 text-[12px] font-medium text-signal focus-visible:rounded-md'
                            : verifyState === false
                              ? 'inline-flex items-center gap-1.5 rounded-md px-1.5 py-0.5 text-[12px] font-medium text-coral focus-visible:rounded-md'
                              : 'inline-flex items-center gap-1.5 rounded-md px-1.5 py-0.5 text-[12px] font-medium text-ink-muted hover:text-ink focus-visible:rounded-md'
                        }
                      >
                        {verifyState === true ? 'Verified' : verifyState === false ? 'Mismatch' : 'Verify'}
                      </button>
                    ) : (
                      <span className="text-ink-faint">No hash</span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </TableShell>
      )}

      <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
        <p className="text-[12px] text-ink-muted">Exports include a hash for each event and one for the whole file, so auditors can check them.</p>
        <div className="flex items-center gap-2">
          <Button size="sm" onClick={() => setPagination((p) => ({ ...p, offset: Math.max(0, p.offset - p.limit) }))} disabled={pagination.offset === 0 || loading}>
            Previous
          </Button>
          <span className="text-[12px] tabular-nums text-ink-muted">Page {pagination.offset / pagination.limit + 1}</span>
          <Button size="sm" onClick={() => setPagination((p) => ({ ...p, offset: p.offset + p.limit }))} disabled={events.length < pagination.limit || loading}>
            Next
          </Button>
        </div>
      </div>
    </div>
  );
}
