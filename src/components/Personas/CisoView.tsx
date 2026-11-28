/** CISO: read-only security posture, audit-chain verification, command gating. */
import {
  fromWire,
  loadEnforcement,
  verifyChain,
  type ChainVerificationView,
  type Enforcement,
  type EvidenceRetentionPolicyView,
} from '../../lib/enterpriseIpc';
import { SETTINGS_TAB_HANDOFF_KEY } from '../../lib/licenseState';
import { invoke } from '../../lib/tauriInvoke';
import { Button, errorMessage } from '../settings/SettingsKit';
import { DataList, EmptyRecords, LoadError, LoadingLine, NotMeasured, Subhead, ViewHeading } from './PersonaBits';
import { formatCount } from './personaModel';
import { usePersonaResource } from './usePersonaResource';

/** Land on the Settings tab that owns SSO and local-only policy. */
function openPolicySettings(): void {
  try {
    sessionStorage.setItem(SETTINGS_TAB_HANDOFF_KEY, 'team');
  } catch {
    // Storage can be unavailable; Settings then opens on its defaults.
  }
  window.dispatchEvent(new CustomEvent('navigate-to-settings'));
}

interface PassportMetadataView {
  signatureTrust: string | null;
  sbomStatus: string | null;
  scheduledPackages: number | null;
}

interface DueEvidenceView {
  entries: number;
  nextRetryAt: string | null;
}

interface CisoData {
  chain: ChainVerificationView | null;
  chainError: string | null;
  enforcement: Enforcement | null;
  enforcementError: string | null;
  retention: EvidenceRetentionPolicyView | null;
  retentionError: string | null;
  passport: PassportMetadataView | null;
  passportError: string | null;
  due: DueEvidenceView | null;
  dueError: string | null;
  auditReadonly: boolean | null;
  auditReadonlyError: string | null;
}

function readRetention(raw: unknown): EvidenceRetentionPolicyView | null {
  const value = fromWire<Partial<EvidenceRetentionPolicyView>>(raw ?? {});
  if (typeof value.months !== 'number' || !Number.isFinite(value.months)) return null;
  return {
    months: value.months,
    legalHold: Boolean(value.legalHold),
    updatedAt: value.updatedAt ?? '',
    updatedBy: value.updatedBy ?? '',
  };
}

function readPassportMetadata(raw: unknown): PassportMetadataView | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = fromWire<Partial<{ signatureTrust: string; sbomStatus: string; scheduledPackages: unknown[] }>>(raw);
  if (typeof value.signatureTrust !== 'string' && typeof value.sbomStatus !== 'string') return null;
  return {
    signatureTrust: typeof value.signatureTrust === 'string' ? value.signatureTrust : null,
    sbomStatus: typeof value.sbomStatus === 'string' ? value.sbomStatus : null,
    scheduledPackages: Array.isArray(value.scheduledPackages) ? value.scheduledPackages.length : null,
  };
}

function readDue(raw: unknown): DueEvidenceView | null {
  if (!Array.isArray(raw)) return null;
  const retries = raw
    .map((row) => fromWire<{ nextRetryAt?: string }>(row).nextRetryAt)
    .filter((value): value is string => typeof value === 'string' && value.length > 0)
    .sort();
  return { entries: raw.length, nextRetryAt: retries[0] ?? null };
}

function readAuditReadonly(raw: unknown): boolean | null {
  if (typeof raw === 'boolean') return raw;
  if (raw && typeof raw === 'object') {
    const value = fromWire<{ enabled?: boolean }>(raw);
    if (typeof value.enabled === 'boolean') return value.enabled;
  }
  return null;
}

const settledError = (result: PromiseSettledResult<unknown>): string | null =>
  result.status === 'rejected' ? errorMessage(result.reason) : null;
const settledValue = <T,>(result: PromiseSettledResult<T>): T | null =>
  result.status === 'fulfilled' ? result.value : null;

/** Every figure below comes from a read command; a failed or missing read is
 *  reported, never replaced with a default or a static source audit. */
const loadCiso = async (): Promise<CisoData> => {
  const [chain, enforcement, retention, passport, due, readonly] = await Promise.allSettled([
    verifyChain(),
    loadEnforcement(),
    invoke<unknown>('evidence_retention_get'),
    invoke<unknown>('passport_metadata'),
    invoke<unknown>('evidence_due_list'),
    invoke<unknown>('audit_readonly_enabled'),
  ]);
  return {
    chain: settledValue(chain),
    chainError: settledError(chain),
    enforcement: settledValue(enforcement),
    enforcementError: settledError(enforcement),
    retention: readRetention(settledValue(retention)),
    retentionError: settledError(retention),
    passport: readPassportMetadata(settledValue(passport)),
    passportError: settledError(passport),
    due: readDue(settledValue(due)),
    dueError: settledError(due),
    auditReadonly: readAuditReadonly(settledValue(readonly)),
    auditReadonlyError: settledError(readonly),
  };
};

export function CisoView() {
  const { data, loading, error, reload } = usePersonaResource(loadCiso);

  return (
    <section aria-labelledby="persona-ciso-title">
      <ViewHeading
        id="persona-ciso-title"
        title="Security posture"
        description="Read-only posture from the local audit chain and enforced restrictions. This view does not change policy."
        action={<span className="rounded-full border border-canvas-hairline px-3 py-1.5 text-[12px] text-ink-muted">Read only</span>}
      />

      {loading && <LoadingLine label="Verifying posture" />}
      {!loading && error && <LoadError label="security posture" message={error} onRetry={reload} />}

      {data && (
        <>
          {data.chainError && <LoadError label="audit chain" message={data.chainError} onRetry={reload} />}
          {data.enforcementError && <LoadError label="enforced restrictions" message={data.enforcementError} onRetry={reload} />}
          {(data.chain || data.enforcement) && (
            <DataList items={[
              ...(data.chain ? [
                {
                  label: 'Audit chain',
                  value: data.chain.valid ? 'Verified' : 'Verification failed',
                  hint: `${formatCount(data.chain.checked)} receipts checked`,
                },
                {
                  label: 'Chain signature',
                  value: data.chain.signatureValid ? 'Valid' : data.chain.rootHash ? 'Invalid' : 'Not available',
                  hint: data.chain.rootHash ? `Root ${data.chain.rootHash.slice(0, 12)}` : 'No signed root recorded yet',
                },
                {
                  label: 'Failed chain indexes',
                  value: data.chain.failedIndexes.length === 0
                    ? 'None'
                    : data.chain.failedIndexes.map((index) => `#${index}`).join(', '),
                },
              ] : []),
              ...(data.enforcement ? [
                {
                  label: 'Local-only enforcement',
                  value: data.enforcement.forceLocalOnly ? 'Enforced' : 'Not enforced',
                  hint: data.enforcement.modelHost ? `Model host: ${data.enforcement.modelHost}` : 'No fixed model host',
                },
                {
                  label: 'Disabled features',
                  value: formatCount(data.enforcement.disabledFeatures.length),
                  hint: data.enforcement.disabledFeatures.join(', ') || 'No features disabled by policy',
                },
              ] : []),
            ]} />
          )}

          <Subhead hint="Read from local, read-only commands. A value that did not come back is labelled, not defaulted.">
            Evidence &amp; command posture
          </Subhead>
          {data.passportError && <LoadError label="passport metadata" message={data.passportError} onRetry={reload} />}
          {data.passport ? (
            <DataList items={[
              { label: 'Passport trust', value: data.passport.signatureTrust ?? 'Not reported' },
              { label: 'SBOM status', value: data.passport.sbomStatus ?? 'Not reported' },
              {
                label: 'Scheduled evidence packages',
                value: data.passport.scheduledPackages === null ? 'Not available' : formatCount(data.passport.scheduledPackages),
              },
            ]} />
          ) : (
            !data.passportError && <NotMeasured
              label="Passport posture not measured"
              why="passport_metadata returned no usable values. No trust or SBOM state is inferred from a generated passport."
            />
          )}

          {data.retentionError && <LoadError label="audit retention" message={data.retentionError} onRetry={reload} />}
          {data.retention ? (
            <div className="mt-3">
              <DataList items={[
                { label: 'Audit retention', value: `${data.retention.months} months`, hint: data.retention.legalHold ? 'Legal hold active' : 'No legal hold' },
              ]} />
            </div>
          ) : (
            !data.retentionError && <NotMeasured
              label="Audit retention not measured"
              why="evidence_retention_get returned no policy. No six-month default is displayed as if it were a measurement."
            />
          )}

          {data.dueError && <LoadError label="due evidence exports" message={data.dueError} onRetry={reload} />}
          {data.due ? (
            <div className="mt-3">
              <DataList items={[
                {
                  label: 'Evidence exports due',
                  value: formatCount(data.due.entries),
                  hint: data.due.nextRetryAt ? `Next retry ${data.due.nextRetryAt}` : 'No retry scheduled',
                },
              ]} />
            </div>
          ) : (
            !data.dueError && <NotMeasured
              label="Due evidence exports not measured"
              why="evidence_due_list returned no usable list. No due count is invented."
            />
          )}

          {data.auditReadonly !== null ? (
            <div className="mt-3">
              <DataList items={[{ label: 'Append-only receipt ledger', value: data.auditReadonly ? 'Enabled' : 'Not enabled' }]} />
            </div>
          ) : (
            <NotMeasured
              label="Append-only ledger state not measured"
              why={`audit_readonly_enabled returned no usable value${data.auditReadonlyError ? `: ${data.auditReadonlyError}` : ' from this backend'}. The write command is deliberately not used to infer state.`}
            />
          )}

          <Subhead>SSO &amp; policy</Subhead>
          <EmptyRecords
            title="Policy is managed by an administrator"
            description="SSO enforcement and local-only restrictions live under Settings → Team & Enterprise."
            action={<Button size="sm" className="min-h-11" onClick={openPolicySettings}>Open Team & Enterprise</Button>}
          />

          <Subhead hint="The licence-gating matrix is compiled into the desktop binary; no command reports which endpoints actually ran ungated.">
            Command gating
          </Subhead>
          <NotMeasured
            label="Ungated command count not measured yet"
            why="No runtime source records whether a command ran with or without a licence gate. A static source inventory is a code audit, not your live value, so no count is shown here."
          />
        </>
      )}
    </section>
  );
}
