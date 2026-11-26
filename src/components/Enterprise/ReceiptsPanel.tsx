import { useCallback, useEffect, useState } from 'react';
import { downloadFile, fileDateStamp } from '../../lib/downloadFile';
import {
  exportSignedReceipts,
  queryAuditEvents,
  verifyAuditChain,
  type AuditEvent,
  type AuditFilter,
  type AuditSeverity,
  type ChainVerification,
} from '../../lib/tauri';
import {
  Button,
  EmptyState,
  Field,
  LoadingRows,
  Notice,
  Section,
  Select,
  StatusPill,
  TableShell,
  TextInput,
  errorMessage,
  tdClass,
  thClass,
} from '../settings/SettingsKit';
import { formatTimestamp, shortHash } from './enterpriseUtils';

/** The audit event gains additive receipt fields in newer databases. */
type ReceiptEvent = AuditEvent & {
  receipt_sig?: string | null;
  chain_index?: number | null;
  actor_id?: string | null;
  correlation_id?: string | null;
  tool_name?: string | null;
};

interface ReceiptIdentity {
  modelId: string | null;
  promptHash: string | null;
  correlationId: string | null;
}

/**
 * Identity fields added by the routing gate live inside the signed `details`
 * JSON (except `correlation_id`, which is also a first-class receipt column).
 * Only real values are displayed; an unattributed receipt shows a dash rather
 * than a guessed actor or model.
 */
function receiptIdentity(event: ReceiptEvent): ReceiptIdentity {
  let parsed: unknown;
  try {
    parsed = JSON.parse(event.details);
  } catch {
    parsed = null;
  }
  const details = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  const text = (value: unknown): string | null =>
    typeof value === 'string' && value.trim() ? value.trim() : null;
  return {
    modelId: text(details.model_id) ?? text(details.modelId),
    promptHash: text(details.prompt_hash) ?? text(details.promptHash),
    correlationId:
      text(event.correlation_id) ?? text(details.correlation_id) ?? text(details.correlationId),
  };
}

interface AppliedFilter {
  type: string;
  severity: '' | AuditSeverity;
  limit: number;
}

const EMPTY_FILTER: AppliedFilter = { type: '', severity: '', limit: 100 };

/**
 * Backend gate/auth/licence failures are noisy ("feature not enabled",
 * "permission denied", "requires Team plan"). Show a plan-level explanation
 * instead and keep the raw diagnostic one click away in a collapsed section.
 */
const GATE_ERROR = /permission denied|access denied|unauthori[sz]ed|forbidden|not (?:allowed|permitted|authori[sz]ed)|feature[ _-]?(?:not enabled|disabled|gated|unavailable|requires)|requires? (?:a |an )?(?:license|paid|team|enterprise|plan|entitlement)|(?:license|plan|tier|entitlement) (?:required|not active|does not|doesn't|insufficient)|insufficient (?:permission|privilege|entitlement)|admin (?:required|only)|upgrade (?:your|to) (?:plan|license)/i;

export const PLAN_DENIED_MESSAGE = 'Permission denied — this feature is not available for your plan.';

export function presentBackendError(raw: string): { headline: string; gated: boolean } {
  const gated = GATE_ERROR.test(raw);
  return { headline: gated ? PLAN_DENIED_MESSAGE : raw, gated };
}

/** Collapsed raw diagnostic for a mapped error. */
export function RawErrorDetail({ raw }: { raw: string }) {
  return (
    <details className="mt-2 text-[12px] text-ink-muted">
      <summary className="cursor-pointer select-none">Technical details</summary>
      <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap break-words font-mono text-[11.5px] text-ink-faint">{raw}</pre>
    </details>
  );
}

/** Tamper-evident action receipts: list, filter, verify and export. */
export function ReceiptsPanel() {
  const [draftType, setDraftType] = useState('');
  const [draftSeverity, setDraftSeverity] = useState<'' | AuditSeverity>('');
  const [draftLimit, setDraftLimit] = useState(100);
  const [applied, setApplied] = useState<AppliedFilter>(EMPTY_FILTER);

  const [events, setEvents] = useState<ReceiptEvent[] | null>(null);
  const [chain, setChain] = useState<ChainVerification | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [chainError, setChainError] = useState<string | null>(null);

  const [exporting, setExporting] = useState<'json' | 'csv' | null>(null);
  const [exportNotice, setExportNotice] = useState<{ tone: 'ok' | 'danger'; text: string; raw?: string | null } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    setChainError(null);
    const filter: AuditFilter = {
      event_type: applied.type.trim() || null,
      severity: applied.severity || null,
      limit: applied.limit,
      offset: 0,
    };
    // One failing command must not hide the other one's result.
    const [eventsResult, chainResult] = await Promise.allSettled([
      queryAuditEvents(filter),
      verifyAuditChain(),
    ]);
    if (eventsResult.status === 'fulfilled') {
      setEvents(eventsResult.value as ReceiptEvent[]);
    } else {
      setEvents(null);
      setLoadError(errorMessage(eventsResult.reason));
    }
    if (chainResult.status === 'fulfilled') {
      setChain(chainResult.value);
    } else {
      setChain(null);
      setChainError(errorMessage(chainResult.reason));
    }
    setLoading(false);
  }, [applied]);

  useEffect(() => {
    void load();
  }, [load]);

  const applyFilters = () => {
    setApplied({ type: draftType, severity: draftSeverity, limit: draftLimit });
  };

  const clearFilters = () => {
    setDraftType('');
    setDraftSeverity('');
    setDraftLimit(100);
    setApplied(EMPTY_FILTER);
  };

  const handleExport = async (format: 'json' | 'csv') => {
    setExporting(format);
    setExportNotice(null);
    try {
      const text = await exportSignedReceipts(format);
      const mime = format === 'json' ? 'application/json' : 'text/csv';
      downloadFile(`openllm-signed-receipts-${fileDateStamp()}.${format}`, text, mime);
      setExportNotice({ tone: 'ok', text: `Signed receipts exported as ${format.toUpperCase()} to your downloads folder.` });
    } catch (e) {
      const detail = errorMessage(e);
      const view = presentBackendError(detail);
      setExportNotice({
        tone: 'danger',
        text: `Couldn’t export receipts: ${view.headline}`,
        raw: view.gated ? detail : null,
      });
    } finally {
      setExporting(null);
    }
  };

  const badge = (() => {
    if (chainError) return <StatusPill tone="danger">Verification unavailable</StatusPill>;
    if (!chain) return <StatusPill>Not checked</StatusPill>;
    if (chain.valid && chain.signature_valid) {
      return <StatusPill tone="ok">Chain verified · {chain.checked} checked</StatusPill>;
    }
    return (
      <StatusPill tone="warn">
        {chain.failed_indexes.length ? `Issues at ${chain.failed_indexes.length} record(s)` : 'Chain check failed'}
      </StatusPill>
    );
  })();

  const hasActiveFilter = Boolean(applied.type || applied.severity || applied.limit !== 100);
  const loadErrorView = loadError ? presentBackendError(loadError) : null;
  const chainErrorView = chainError ? presentBackendError(chainError) : null;

  return (
    <Section
      id="adopt-receipts"
      icon="clipboard"
      title="Action receipts"
      description="Every significant local action is recorded in a tamper-evident, signed chain. Verify its integrity here and export the signed ledger for an assessor."
      action={
        <div className="flex flex-wrap items-center gap-2">
          {badge}
          <Button size="sm" onClick={() => void load()} loading={loading}>Refresh</Button>
        </div>
      }
    >
      {loadError && (
        <div className="mb-4">
          <Notice tone="danger" title="Couldn’t load receipts" action={<Button size="sm" onClick={() => void load()}>Try again</Button>}>
            {loadErrorView?.headline}
            {loadErrorView?.gated && <RawErrorDetail raw={loadError} />}
          </Notice>
        </div>
      )}
      {chainError && (
        <div className="mb-4">
          <Notice tone="warn" title="Chain verification unavailable">
            {chainErrorView?.headline} The receipt list is still shown below.
            {chainErrorView?.gated && <RawErrorDetail raw={chainError} />}
          </Notice>
        </div>
      )}
      {exportNotice && (
        <div className="mb-4">
          <Notice tone={exportNotice.tone}>{exportNotice.text}</Notice>
          {exportNotice.raw && <RawErrorDetail raw={exportNotice.raw} />}
        </div>
      )}

      <div className="grid gap-4 md:grid-cols-[1fr_160px_120px_auto] md:items-end">
        <Field label="Event type" htmlFor="receipt-event-type" hint="Partial match, for example 'chat' or 'model'.">
          <TextInput
            id="receipt-event-type"
            value={draftType}
            onChange={(e) => setDraftType(e.target.value)}
            placeholder="All event types"
            spellCheck={false}
            onKeyDown={(e) => { if (e.key === 'Enter') applyFilters(); }}
          />
        </Field>
        <Field label="Severity" htmlFor="receipt-severity">
          <Select id="receipt-severity" value={draftSeverity} onChange={(e) => setDraftSeverity(e.target.value as '' | AuditSeverity)}>
            <option value="">All</option>
            <option value="info">Info</option>
            <option value="warning">Warning</option>
            <option value="critical">Critical</option>
          </Select>
        </Field>
        <Field label="Rows" htmlFor="receipt-limit">
          <Select id="receipt-limit" value={draftLimit} onChange={(e) => setDraftLimit(Number(e.target.value))}>
            <option value={50}>50</option>
            <option value={100}>100</option>
            <option value={200}>200</option>
            <option value={500}>500</option>
          </Select>
        </Field>
        <div className="flex gap-2 pb-0.5">
          <Button variant="primary" onClick={applyFilters}>Apply</Button>
          <Button variant="ghost" onClick={clearFilters} disabled={!draftType && !draftSeverity && draftLimit === 100}>Clear</Button>
        </div>
      </div>

      {chain && (
        <p className="mt-3 font-mono text-[11.5px] text-ink-faint">
          root hash <span title={chain.root_hash}>{shortHash(chain.root_hash, 16, 10)}</span>
          {hasActiveFilter ? ' · filtered view (chain always covers the full ledger)' : ''}
        </p>
      )}

      <div className="mt-5">
        {loading && events === null ? (
          <LoadingRows rows={5} label="Loading receipts" />
        ) : events && events.length > 0 ? (
          <TableShell caption="Action receipts">
            <thead>
              <tr className="border-b border-canvas-hairline">
                <th className={thClass}>When</th>
                <th className={thClass}>Event</th>
                <th className={thClass}>Severity</th>
                <th className={thClass}>Actor</th>
                <th className={thClass}>Model</th>
                <th className={thClass}>Correlation</th>
                <th className={thClass}>Prompt hash</th>
                <th className={thClass}>Chain</th>
                <th className={thClass}>Integrity</th>
                <th className={thClass}>Signature</th>
              </tr>
            </thead>
            <tbody>
              {events.map((event) => {
                const identity = receiptIdentity(event);
                const actor = event.actor_id || event.user_id || null;
                return (
                <tr key={event.id} className="border-t border-canvas-hairline align-top">
                  <td className={`${tdClass} whitespace-nowrap`} title={event.timestamp}>{formatTimestamp(event.timestamp)}</td>
                  <td className={tdClass}>
                    <span className="font-medium text-ink">{event.event_type}</span>
                    <span className="mt-0.5 block max-w-[280px] truncate text-[12px] text-ink-faint" title={event.details}>
                      {event.details}
                    </span>
                  </td>
                  <td className={tdClass}>
                    <StatusPill tone={event.severity === 'critical' ? 'danger' : event.severity === 'warning' ? 'warn' : 'neutral'} dot={false}>
                      {event.severity}
                    </StatusPill>
                  </td>
                  <td className={`${tdClass} max-w-[180px] truncate`} title={[event.actor_id, event.user_id].filter(Boolean).join(' · ') || undefined}>
                    <span data-testid={`receipt-actor-${event.id}`}>{actor ?? '—'}</span>
                  </td>
                  <td className={`${tdClass} max-w-[180px] truncate`}>
                    <span data-testid={`receipt-model-id-${event.id}`} className="font-mono text-[12px]" title={identity.modelId ?? undefined}>
                      {identity.modelId ?? '—'}
                    </span>
                  </td>
                  <td className={`${tdClass} max-w-[180px] truncate`}>
                    <span data-testid={`receipt-correlation-id-${event.id}`} className="font-mono text-[12px]" title={identity.correlationId ?? undefined}>
                      {identity.correlationId ? shortHash(identity.correlationId, 8, 4) : '—'}
                    </span>
                  </td>
                  <td className={tdClass}>
                    {identity.promptHash ? (
                      <span data-testid={`receipt-prompt-hash-${event.id}`} className="font-mono text-[12px]" title={identity.promptHash}>
                        {shortHash(identity.promptHash, 8, 4)}
                      </span>
                    ) : (
                      <span data-testid={`receipt-prompt-hash-${event.id}`}>—</span>
                    )}
                  </td>
                  <td className={`${tdClass} tabular-nums`}>{event.chain_index ?? 'legacy'}</td>
                  <td className={tdClass}>
                    {event.integrity_hash ? <span className="font-mono text-[12px]" title={event.integrity_hash}>{shortHash(event.integrity_hash)}</span> : '—'}
                  </td>
                  <td className={tdClass}>
                    {event.receipt_sig ? (
                      <StatusPill tone={chain?.signature_valid ? 'ok' : 'neutral'} dot={false}>
                        <span className="font-mono" title={event.receipt_sig}>{shortHash(event.receipt_sig, 6, 4)}</span>
                      </StatusPill>
                    ) : (
                      <StatusPill dot={false}>Unsigned</StatusPill>
                    )}
                  </td>
                </tr>
                );
              })}
            </tbody>
          </TableShell>
        ) : (
          <EmptyState
            title="No receipts found"
            description={hasActiveFilter ? 'Try widening the filters or clearing them.' : 'Actions will appear here as you use Studio.'}
            icon="clipboard"
            compact
          />
        )}
      </div>

      <div className="mt-5 flex flex-wrap items-center gap-2 border-t border-canvas-hairline pt-4">
        <span className="mr-auto text-[13px] text-ink-muted">Export the complete signed ledger (ignores the filters above):</span>
        <Button onClick={() => void handleExport('json')} loading={exporting === 'json'} disabled={exporting !== null}>Export JSON</Button>
        <Button onClick={() => void handleExport('csv')} loading={exporting === 'csv'} disabled={exporting !== null}>Export CSV</Button>
      </div>
    </Section>
  );
}
