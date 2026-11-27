/** Compliance / GRC: evidence coverage, passport templates, scheduled exports. */
import {
  fromWire,
  evidenceScheduledList,
  listEvidenceTemplates,
  selectedEvidenceTemplate,
  verifyChain,
  type ChainVerificationView,
  type EvidenceExportScheduleView,
  type EvidenceRetentionPolicyView,
  type EvidenceTemplateView,
} from '../../lib/enterpriseIpc';
import { SETTINGS_ADOPT_HANDOFF_KEY, SETTINGS_TAB_HANDOFF_KEY } from '../../lib/licenseState';
import { invoke } from '../../lib/tauriInvoke';
import { Button, errorMessage } from '../settings/SettingsKit';
import {
  DataList,
  EmptyRecords,
  LoadError,
  LoadingLine,
  NotMeasured,
  SimpleTable,
  Subhead,
  ViewHeading,
} from './PersonaBits';
import { formatCount, formatDate } from './personaModel';
import { usePersonaResource } from './usePersonaResource';

/** Land on the local ADOPT tool that owns evidence templates. */
function openEvidenceTemplates(): void {
  try {
    sessionStorage.setItem(SETTINGS_TAB_HANDOFF_KEY, 'team');
    sessionStorage.setItem(SETTINGS_ADOPT_HANDOFF_KEY, 'evidence-templates');
  } catch {
    // Storage can be unavailable; Settings then opens on its defaults.
  }
  window.dispatchEvent(new CustomEvent('navigate-to-settings'));
}

interface GrcData {
  templates: EvidenceTemplateView[] | null;
  templatesError: string | null;
  selectedName: string | null;
  scheduleError: string | null;
  schedules: EvidenceExportScheduleView[] | null;
  retention: EvidenceRetentionPolicyView | null;
  retentionError: string | null;
  chain: ChainVerificationView | null;
  chainError: string | null;
}

/**
 * The backend now exposes a real read command. Call it directly (rather than
 * the old stub in enterpriseIpc) so the value shown is the stored policy, not
 * a hard-coded six-month default. Failures are reported, never guessed.
 */
async function readRetention(): Promise<EvidenceRetentionPolicyView | null> {
  const raw = await invoke<unknown>('evidence_retention_get');
  if (!raw || typeof raw !== 'object') return null;
  const value = fromWire<Partial<EvidenceRetentionPolicyView>>(raw);
  if (typeof value.months !== 'number' || !Number.isFinite(value.months)) return null;
  return {
    months: value.months,
    legalHold: Boolean(value.legalHold),
    updatedAt: value.updatedAt ?? '',
    updatedBy: value.updatedBy ?? '',
  };
}

const loadGrc = async (): Promise<GrcData> => {
  const [templatesResult, selectedResult, scheduleResult, retentionResult, chainResult] = await Promise.allSettled([
    listEvidenceTemplates(),
    selectedEvidenceTemplate(),
    evidenceScheduledList(),
    readRetention(),
    verifyChain(),
  ]);
  return {
    templates: templatesResult.status === 'fulfilled' ? templatesResult.value : null,
    templatesError: templatesResult.status === 'rejected' ? errorMessage(templatesResult.reason) : null,
    selectedName: selectedResult.status === 'fulfilled' ? selectedResult.value?.name ?? null : null,
    schedules: scheduleResult.status === 'fulfilled' ? scheduleResult.value : null,
    scheduleError: scheduleResult.status === 'rejected' ? errorMessage(scheduleResult.reason) : null,
    retention: retentionResult.status === 'fulfilled' ? retentionResult.value : null,
    retentionError: retentionResult.status === 'rejected' ? errorMessage(retentionResult.reason) : null,
    chain: chainResult.status === 'fulfilled' ? chainResult.value : null,
    chainError: chainResult.status === 'rejected' ? errorMessage(chainResult.reason) : null,
  };
};

function sectionCount(template: EvidenceTemplateView): number {
  try {
    const parsed: unknown = JSON.parse(template.sectionsJson);
    return Array.isArray(parsed) ? parsed.length : 0;
  } catch {
    return 0;
  }
}

export function GrcView() {
  const { data, loading, error, reload } = usePersonaResource(loadGrc);

  return (
    <section aria-labelledby="persona-grc-title">
      <ViewHeading
        id="persona-grc-title"
        title="Evidence & compliance"
        description="Evidence coverage, passport templates and the export schedule. Runs always write a local artifact; network delivery occurs only to an administrator-configured SIEM webhook under egress policy."
      />

      {loading && <LoadingLine label="Loading evidence posture" />}
      {!loading && error && <LoadError label="evidence posture" message={error} onRetry={reload} />}

      {data && (
        <>
          <Subhead hint="Coverage needs a workflow denominator that no shipped command provides. The receipt count below is real; the percentage is not.">
            Evidence coverage
          </Subhead>
          <NotMeasured
            label="Evidence coverage not measured yet"
            why="There is no mapping from workflows to receipts, so a percentage would be fabricated. Verified receipt count is shown instead."
          />
          {data.chainError && <div className="mt-3"><LoadError label="audit chain" message={data.chainError} onRetry={reload} /></div>}
          {data.chain && (
            <div className="mt-4">
              <DataList items={[
                { label: 'Verified receipts', value: formatCount(data.chain.checked) },
                { label: 'Chain status', value: data.chain.valid ? 'Valid' : 'Invalid' },
                { label: 'Signature status', value: data.chain.signatureValid ? 'Valid' : 'Invalid' },
              ]} />
            </div>
          )}

          <Subhead hint="Custom passport sections are rendered from live local snapshots before an export.">
            Passport & templates
          </Subhead>
          {data.templatesError && <LoadError label="evidence templates" message={data.templatesError} onRetry={reload} />}
          {data.templates && (
            <>
              <DataList items={[{ label: 'Selected template', value: data.selectedName ?? 'Default template' }]} />
              <div className="mt-4">
                <SimpleTable
                  caption="Configured passport evidence templates"
                  columns={[
                    { key: 'name', header: 'Template', render: (template) => template.name },
                    { key: 'sections', header: 'Sections', align: 'right', render: (template) => formatCount(sectionCount(template)) },
                    { key: 'createdBy', header: 'Created by', render: (template) => template.createdBy || '—' },
                  ]}
                  rows={data.templates}
                  rowKey={(template) => template.id}
                  empty={<EmptyRecords title="No custom templates yet" description="The default Compliance Passport template is always available." />}
                />
              </div>
            </>
          )}

          <Subhead hint="Every run writes a local artifact. A webhook recipient delivers to the configured SIEM destination under egress policy; each outcome is signed in the receipt ledger.">Scheduled exports</Subhead>
          {data.scheduleError && <LoadError label="export schedule" message={data.scheduleError} onRetry={reload} />}
          {data.schedules && (
            <SimpleTable
              caption="Scheduled evidence exports"
              columns={[
                { key: 'format', header: 'Format', render: (row) => row.format },
                { key: 'interval', header: 'Interval', align: 'right', render: (row) => `${row.intervalHours} h` },
                { key: 'recipient', header: 'Recipient', render: (row) => row.recipient },
                { key: 'enabled', header: 'State', render: (row) => (row.enabled ? 'Enabled' : 'Paused') },
                { key: 'createdAt', header: 'Created', render: (row) => formatDate(row.createdAt) },
              ]}
              rows={data.schedules}
              rowKey={(row) => row.id}
              empty={
                <EmptyRecords
                  title="No exports scheduled"
                  description="Schedule an export under Settings → Team & Enterprise → Evidence templates."
                  action={<Button size="sm" className="min-h-11" onClick={openEvidenceTemplates}>Open evidence templates</Button>}
                />
              }
            />
          )}
          {data.retention ? (
            <div className="mt-4">
              <DataList items={[
                { label: 'Audit retention', value: `${data.retention.months} months` },
                { label: 'Legal hold', value: data.retention.legalHold ? 'Active' : 'Not active' },
                { label: 'Last updated', value: data.retention.updatedAt ? formatDate(data.retention.updatedAt) : 'Never changed' },
                { label: 'Updated by', value: data.retention.updatedBy || 'No administrator has set a policy' },
              ]} />
            </div>
          ) : (
            <div className="mt-4">
              {data.retentionError ? (
                <NotMeasured
                  label="Retention policy is unavailable from this backend"
                  why={`The evidence_retention_get read command did not return a policy: ${data.retentionError}`}
                />
              ) : (
                <NotMeasured
                  label="Retention policy is unavailable from this backend"
                  why="The evidence_retention_get read command returned no policy for this installation. No default is displayed as if it were a measurement."
                />
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
}
