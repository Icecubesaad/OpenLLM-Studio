import { useState } from 'react';
import { invoke } from '../../lib/tauriInvoke';
import { generateSoc2EvidencePackage } from '../../lib/tauri';
import { downloadFile } from '../../lib/downloadFile';
import { Button, Field, Notice, PageHeader, SettingsGroup, SettingsRow, TextInput, errorMessage } from '../settings/SettingsKit';

type ReportId = 'gdpr' | 'hipaa' | 'residency' | 'soc2';

const REPORTS: Array<{ id: ReportId; title: string; desc: string; fit: string }> = [
  { id: 'gdpr', title: 'GDPR data export', desc: 'Everything held about users, for data-portability requests (Article 20).', fit: 'EU data protection' },
  { id: 'hipaa', title: 'HIPAA audit report', desc: 'The audit trail of user actions and data access (45 CFR §164.312).', fit: 'Healthcare' },
  { id: 'residency', title: 'Data residency report', desc: 'Where data is stored and which external calls were made.', fit: 'Data sovereignty' },
  { id: 'soc2', title: 'SOC 2 evidence package', desc: 'Audit logs, access controls, data residency and team policy snapshots, with a checksum so tampering is detectable.', fit: 'SOC 2 Type II' },
];

const COMMANDS: Record<Exclude<ReportId, 'soc2'>, string> = {
  gdpr: 'generate_gdpr_report',
  hipaa: 'generate_hipaa_report',
  residency: 'generate_data_residency_report',
};

function isoDay(d: Date): string {
  return d.toISOString().slice(0, 10);
}

export function TeamCompliance() {
  const now = new Date();
  const [periodStart, setPeriodStart] = useState(() => isoDay(new Date(now.getFullYear(), now.getMonth() - 1, 1)));
  const [periodEnd, setPeriodEnd] = useState(() => isoDay(new Date(now.getFullYear(), now.getMonth(), 0)));
  const [busy, setBusy] = useState<ReportId | null>(null);
  const [result, setResult] = useState<{ tone: 'ok' | 'danger'; text: string } | null>(null);
  const periodInvalid = !periodStart || !periodEnd || periodStart > periodEnd;

  const handleExport = async (id: ReportId) => {
    setBusy(id);
    setResult(null);
    try {
      if (id === 'soc2') {
        const pkg = await generateSoc2EvidencePackage(periodStart, periodEnd);
        const name = `soc2-evidence-${periodStart}-to-${periodEnd}.json`;
        downloadFile(name, JSON.stringify(pkg, null, 2), 'application/json');
        setResult({ tone: 'ok', text: `Saved ${name} to your downloads: ${pkg.artifacts.length} artifacts, SHA-256 ${pkg.sha256.slice(0, 16)}…` });
      } else {
        const data = await invoke<number[]>(COMMANDS[id]);
        const name = `${id}-report-${isoDay(new Date())}.json`;
        downloadFile(name, new Uint8Array(data), 'application/json');
        setResult({ tone: 'ok', text: `Saved ${name} to your downloads.` });
      }
    } catch (e) {
      setResult({ tone: 'danger', text: `Couldn’t generate that report: ${errorMessage(e)}` });
    } finally {
      setBusy(null);
    }
  };

  return (
    <div>
      <PageHeader title="Compliance" description="Generate reports for auditors and regulators. Each one is built from data on this computer and saved to your downloads." />
      {result && (
        <div className="mb-4" role="status">
          <Notice tone={result.tone}>{result.text}</Notice>
        </div>
      )}
      <SettingsGroup>
        {REPORTS.map((r) => (
          <SettingsRow key={r.id} title={r.title} description={`${r.desc} Fits: ${r.fit}.`} stack={r.id === 'soc2'}>
            {r.id === 'soc2' ? (
              <div className="flex flex-wrap items-end gap-3">
                <Field label="From" htmlFor="soc2-from">
                  <TextInput id="soc2-from" type="date" value={periodStart} onChange={(e) => setPeriodStart(e.target.value)} className="w-[160px]" />
                </Field>
                <Field label="To" htmlFor="soc2-to" error={periodStart && periodEnd && periodStart > periodEnd ? 'The end date is before the start.' : null}>
                  <TextInput id="soc2-to" type="date" value={periodEnd} onChange={(e) => setPeriodEnd(e.target.value)} className="w-[160px]" />
                </Field>
                <Button variant="primary" onClick={() => void handleExport(r.id)} loading={busy === r.id} disabled={periodInvalid}>
                  {busy === r.id ? 'Generating…' : 'Download package'}
                </Button>
              </div>
            ) : (
              <Button onClick={() => void handleExport(r.id)} loading={busy === r.id} disabled={busy !== null && busy !== r.id}>
                {busy === r.id ? 'Generating…' : 'Download report'}
              </Button>
            )}
          </SettingsRow>
        ))}
      </SettingsGroup>
    </div>
  );
}
