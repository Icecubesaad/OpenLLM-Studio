/** Business user: use-case intake and starter kits. */
import { useState, type FormEvent } from 'react';
import {
  intakeCreate,
  intakeList,
  starterKitList,
  type IntakeRecordView,
  type StarterKitView,
} from '../../lib/enterpriseIpc';
import { Button, rowInputClass, errorMessage } from '../settings/SettingsKit';
import {
  EmptyRecords,
  LoadError,
  LoadingLine,
  SimpleTable,
  Subhead,
  ViewHeading,
} from './PersonaBits';
import { formatDate } from './personaModel';
import { usePersonaResource } from './usePersonaResource';

interface BusinessData {
  intakes: IntakeRecordView[] | null;
  intakesError: string | null;
  kits: StarterKitView[] | null;
  kitsError: string | null;
}

const loadBusiness = async (): Promise<BusinessData> => {
  const [intakes, kits] = await Promise.allSettled([intakeList(), starterKitList()]);
  return {
    intakes: intakes.status === 'fulfilled' ? intakes.value : null,
    intakesError: intakes.status === 'rejected' ? errorMessage(intakes.reason) : null,
    kits: kits.status === 'fulfilled' ? kits.value : null,
    kitsError: kits.status === 'rejected' ? errorMessage(kits.reason) : null,
  };
};

const EMPTY_FORM = { owner: '', useCase: '', dataClass: 'internal', traffic: 'low', modelPreference: 'local' };

export function BusinessView() {
  const { data, loading, error, reload } = usePersonaResource(loadBusiness);
  const [form, setForm] = useState(EMPTY_FORM);
  const [submitting, setSubmitting] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const setField = (key: keyof typeof EMPTY_FORM, value: string) =>
    setForm((current) => ({ ...current, [key]: value }));

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSubmitting(true);
    setActionError(null);
    setNotice(null);
    try {
      await intakeCreate({
        owner: form.owner.trim(),
        useCase: form.useCase.trim(),
        dataClass: form.dataClass,
        traffic: form.traffic,
        modelPreference: form.modelPreference,
        baselineJson: '{}',
      });
      setForm(EMPTY_FORM);
      setNotice('Intake submitted. It will appear in the queue below.');
      reload();
    } catch (e) {
      setActionError(errorMessage(e));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <section aria-labelledby="persona-business-title">
      <ViewHeading
        id="persona-business-title"
        title="Business workspace"
        description="Submit a use case for review and start from a pre-built kit. Every submission records a named owner and a baseline."
      />

      {loading && <LoadingLine label="Loading workspace" />}
      {!loading && error && <LoadError label="business workspace" message={error} onRetry={reload} />}

      {data && (
        <>
          <Subhead hint="Tier 1 / 2 / 3 requests carry 5 / 15 / 30 business-day SLA clocks.">
            Submit a use case
          </Subhead>
          {notice && <p role="status" className="mb-3 rounded-xl border border-canvas-hairline bg-canvas-inset px-4 py-3 text-[13px] text-ink-soft">{notice}</p>}
          {actionError && <div className="mb-3"><LoadError label="intake submission" message={actionError} onRetry={() => setActionError(null)} /></div>}
          <form onSubmit={(event) => void submit(event)} className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="intake-owner" className="mb-1.5 block text-[12px] text-ink-muted">Owner</label>
              <input id="intake-owner" required className={`${rowInputClass} min-h-11`} value={form.owner} onChange={(e) => setField('owner', e.target.value)} />
            </div>
            <div>
              <label htmlFor="intake-usecase" className="mb-1.5 block text-[12px] text-ink-muted">Use case</label>
              <input id="intake-usecase" required className={`${rowInputClass} min-h-11`} value={form.useCase} onChange={(e) => setField('useCase', e.target.value)} />
            </div>
            <div>
              <label htmlFor="intake-data" className="mb-1.5 block text-[12px] text-ink-muted">Data class</label>
              <select id="intake-data" className={`${rowInputClass} min-h-11`} value={form.dataClass} onChange={(e) => setField('dataClass', e.target.value)}>
                <option value="public">Public</option>
                <option value="internal">Internal</option>
                <option value="confidential">Confidential</option>
              </select>
            </div>
            <div>
              <label htmlFor="intake-traffic" className="mb-1.5 block text-[12px] text-ink-muted">Expected traffic</label>
              <select id="intake-traffic" className={`${rowInputClass} min-h-11`} value={form.traffic} onChange={(e) => setField('traffic', e.target.value)}>
                <option value="low">Low</option>
                <option value="medium">Medium</option>
                <option value="high">High</option>
              </select>
            </div>
            <div>
              <label htmlFor="intake-model" className="mb-1.5 block text-[12px] text-ink-muted">Model preference</label>
              <select id="intake-model" className={`${rowInputClass} min-h-11`} value={form.modelPreference} onChange={(e) => setField('modelPreference', e.target.value)}>
                <option value="local">Local first</option>
                <option value="on-prem">On-premises</option>
                <option value="cloud">Cloud with approval</option>
              </select>
            </div>
            <div className="flex items-end">
              <Button type="submit" loading={submitting} className="min-h-11">Submit intake</Button>
            </div>
          </form>

          <Subhead>Submitted use cases</Subhead>
          {data.intakesError && <LoadError label="use-case queue" message={data.intakesError} onRetry={reload} />}
          {data.intakes && (
            <SimpleTable
              caption="Submitted use cases"
              columns={[
                { key: 'useCase', header: 'Use case', render: (row) => row.useCase },
                { key: 'owner', header: 'Owner', render: (row) => row.owner },
                { key: 'tier', header: 'Tier', render: (row) => row.tier ?? 'Pending triage' },
                { key: 'status', header: 'Status', render: (row) => row.status },
                { key: 'due', header: 'SLA due', render: (row) => formatDate(row.slaDueAt) },
                { key: 'created', header: 'Submitted', render: (row) => formatDate(row.createdAt) },
              ]}
              rows={data.intakes}
              rowKey={(row) => row.id}
              empty={<EmptyRecords title="No use cases yet" description="Submit your first use case above to start the intake state machine." />}
            />
          )}

          <Subhead>Starter kits</Subhead>
          {data.kitsError && <LoadError label="starter kits" message={data.kitsError} onRetry={reload} />}
          {data.kits && (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {data.kits.map((kit) => (
                <div key={kit.id} className="min-w-0 border-b border-canvas-hairline pb-4">
                  <p className="text-[14px] font-medium text-ink">{kit.name}</p>
                  <p className="mt-1 text-[12px] text-ink-muted">{kit.vertical}</p>
                  <p className="mt-2 text-[12.5px] leading-relaxed text-ink-soft">{kit.description}</p>
                  <p className="mt-2 text-[12px] text-ink-muted">{kit.models.length} models, {kit.complianceControls.length} controls</p>
                </div>
              ))}
              {data.kits.length === 0 && (
                <EmptyRecords title="No starter kits available" description="Starter kits are bundled with the app and appear here when present." />
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
}
