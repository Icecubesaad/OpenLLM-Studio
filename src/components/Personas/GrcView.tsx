/** Compliance / GRC: evidence coverage, passport templates, scheduled exports. */
import {
  evidenceRetentionPolicy,
  evidenceScheduledList,
  listEvidenceTemplates,
  selectedEvidenceTemplate,
  verifyChain,
  type ChainVerificationView,
  type EvidenceExportScheduleView,
  type EvidenceRetentionPolicyView,
  type EvidenceTemplateView,
} from '../../lib/enterpriseIpc';
import { errorMessage } from '../settings/SettingsKit';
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

interface GrcData {
  templates: EvidenceTemplateView[] | null;
  templatesError: string | null;
  selectedName: string | null;
  scheduleError: string | null;
  schedules: EvidenceExportScheduleView[] | null;
  retention: EvidenceRetentionPolicyView | null;
  chain: ChainVerificationView | null;
  chainError: string | null;
}

const loadGrc = async (): Promise<GrcData> => {
  const [templatesResult, selectedResult, scheduleResult, retentionResult, chainResult] = await Promise.allSettled([
    listEvidenceTemplates(),
    selectedEvidenceTemplate(),
    evidenceScheduledList(),
    evidenceRetentionPolicy(),
    verifyChain(),
  ]);
  return {
    templates: templatesResult.status === 'fulfilled' ? templatesResult.value : null,
    templatesError: templatesResult.status === 'rejected' ? errorMessage(templatesResult.reason) : null,
    selectedName: selectedResult.status === 'fulfilled' ? selectedResult.value?.name ?? null : null,
    schedules: scheduleResult.status === 'fulfilled' ? scheduleResult.value : null,
    scheduleError: scheduleResult.status === 'rejected' ? errorMessage(scheduleResult.reason) : null,
    retention: retentionResult.status === 'fulfilled' ? retentionResult.value : null,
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
        description="Evidence coverage, passport templates and the local export schedule. Exports record intent only — this app never delivers evidence over the network."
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

          <Subhead hint="Schedules are local intent, not a background delivery service.">Scheduled exports</Subhead>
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
              empty={<EmptyRecords title="No exports scheduled" description="Schedule an export under Settings → Team & Enterprise → Evidence templates." />}
            />
          )}
          {data.retention ? (
            <div className="mt-4">
              <DataList items={[
                { label: 'Audit retention', value: `${data.retention.months} months` },
                { label: 'Legal hold', value: data.retention.legalHold ? 'Active' : 'Not active' },
                { label: 'Last updated', value: formatDate(data.retention.updatedAt) },
              ]} />
            </div>
          ) : (
            <div className="mt-4">
              <NotMeasured
                label="Retention policy value not measured yet"
                why="The backend exposes evidence_retention_policy as a setter only; there is no command to read the current policy. The 6-month floor is a rule, not a reading from this installation."
              />
            </div>
          )}
        </>
      )}
    </section>
  );
}
