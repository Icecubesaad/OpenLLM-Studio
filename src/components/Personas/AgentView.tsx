/** Agent / NHI: registered agents with a named owner and a hard expiry. */
import { useState, type FormEvent } from 'react';
import { nhiList, nhiRegister, nhiRevoke, type NhiAssetView } from '../../lib/enterpriseIpc';
import { Button, rowInputClass, errorMessage } from '../settings/SettingsKit';
import {
  DataList,
  EmptyRecords,
  LoadError,
  LoadingLine,
  SimpleTable,
  Subhead,
  ViewHeading,
} from './PersonaBits';
import { daysUntil, formatCount, formatDate } from './personaModel';
import { usePersonaResource } from './usePersonaResource';

const loadAgents = () => nhiList();

const EMPTY_FORM = { name: '', owner: '', purpose: '', expiresAt: '' };

export function AgentView() {
  const { data, loading, error, reload } = usePersonaResource(loadAgents);
  const [form, setForm] = useState(EMPTY_FORM);
  const [submitting, setSubmitting] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirmId, setConfirmId] = useState<string | null>(null);

  const setField = (key: keyof typeof EMPTY_FORM, value: string) =>
    setForm((current) => ({ ...current, [key]: value }));

  const register = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSubmitting(true);
    setActionError(null);
    setNotice(null);
    try {
      await nhiRegister({
        name: form.name.trim(),
        owner: form.owner.trim(),
        purpose: form.purpose.trim(),
        expiresAt: form.expiresAt,
      });
      setForm(EMPTY_FORM);
      setNotice('Agent registered with a named owner and expiry.');
      reload();
    } catch (e) {
      setActionError(errorMessage(e));
    } finally {
      setSubmitting(false);
    }
  };

  const revoke = async (id: string) => {
    setActionError(null);
    setNotice(null);
    try {
      await nhiRevoke(id);
      setNotice('Agent revoked.');
      setConfirmId(null);
      reload();
    } catch (e) {
      setActionError(errorMessage(e));
    }
  };

  return (
    <section aria-labelledby="persona-agent-title">
      <ViewHeading
        id="persona-agent-title"
        title="Agent & non-human identities"
        description="Every agent has a named owner and a hard expiry. This inventory is the authoritative answer to which machine identities exist."
      />

      {loading && <LoadingLine label="Loading agent inventory" />}
      {!loading && error && <LoadError label="agent inventory" message={error} onRetry={reload} />}

      {data && (
        <>
          <DataList items={[
            { label: 'Registered agents', value: formatCount(data.length) },
            { label: 'Active', value: formatCount(data.filter((agent) => agent.status === 'active').length) },
            { label: 'Expired or revoked', value: formatCount(data.filter((agent) => agent.status !== 'active').length) },
          ]} />

          <Subhead hint="Date-only expiries are interpreted as end of day UTC.">Register an agent</Subhead>
          {notice && <p role="status" className="mb-3 rounded-xl border border-canvas-hairline bg-canvas-inset px-4 py-3 text-[13px] text-ink-soft">{notice}</p>}
          {actionError && <div className="mb-3"><LoadError label="agent action" message={actionError} onRetry={() => setActionError(null)} /></div>}
          <form onSubmit={(event) => void register(event)} className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="nhi-name" className="mb-1.5 block text-[12px] text-ink-muted">Agent name</label>
              <input id="nhi-name" required className={`${rowInputClass} min-h-11`} value={form.name} onChange={(e) => setField('name', e.target.value)} />
            </div>
            <div>
              <label htmlFor="nhi-owner" className="mb-1.5 block text-[12px] text-ink-muted">Named owner</label>
              <input id="nhi-owner" required className={`${rowInputClass} min-h-11`} value={form.owner} onChange={(e) => setField('owner', e.target.value)} />
            </div>
            <div>
              <label htmlFor="nhi-purpose" className="mb-1.5 block text-[12px] text-ink-muted">Purpose</label>
              <input id="nhi-purpose" required className={`${rowInputClass} min-h-11`} value={form.purpose} onChange={(e) => setField('purpose', e.target.value)} />
            </div>
            <div>
              <label htmlFor="nhi-expiry" className="mb-1.5 block text-[12px] text-ink-muted">Expiry</label>
              <input id="nhi-expiry" type="date" required className={`${rowInputClass} min-h-11`} value={form.expiresAt} onChange={(e) => setField('expiresAt', e.target.value)} />
            </div>
            <div className="flex items-end">
              <Button type="submit" loading={submitting} className="min-h-11">Register agent</Button>
            </div>
          </form>

          <Subhead>Registry</Subhead>
          <SimpleTable
            caption="Registered non-human identities"
            columns={[
              { key: 'name', header: 'Agent', render: (row) => row.name },
              { key: 'owner', header: 'Owner', render: (row) => row.owner },
              { key: 'purpose', header: 'Purpose', render: (row) => row.purpose },
              { key: 'status', header: 'Status', render: (row) => row.status },
              {
                key: 'expiry',
                header: 'Expiry',
                render: (row: NhiAssetView) => {
                  const days = daysUntil(row.expiresAt, Date.now());
                  return days === null ? formatDate(row.expiresAt) : `${formatDate(row.expiresAt)} (${days} d)`;
                },
              },
              {
                key: 'action',
                header: 'Action',
                render: (row) => confirmId === row.id ? (
                  <span className="flex flex-wrap gap-2">
                    <Button size="sm" className="min-h-11" onClick={() => void revoke(row.id)}>Confirm revoke</Button>
                    <Button size="sm" className="min-h-11" onClick={() => setConfirmId(null)}>Cancel</Button>
                  </span>
                ) : row.status === 'revoked' ? '—' : (
                  <Button size="sm" className="min-h-11" onClick={() => setConfirmId(row.id)}>Revoke</Button>
                ),
              },
            ]}
            rows={data}
            rowKey={(row) => row.id}
            empty={<EmptyRecords title="No agents registered" description="Register an agent above to give it a named owner and an expiry." />}
          />
        </>
      )}
    </section>
  );
}
