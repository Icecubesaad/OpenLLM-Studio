import { useEffect, useState } from 'react';
import { useHardwareInfo } from '../../hooks/useHardwareInfo';
import { listModels, type Model } from '../../lib/tauri';
import {
  Button,
  Field,
  Notice,
  Section,
  StatStrip,
  StatusPill,
  TableShell,
  TextInput,
  tdClass,
  thClass,
} from '../settings/SettingsKit';
import { estimateRoi, formatBytes, hardwareFit, usd } from './enterpriseUtils';

interface Props {
  /** Pass the already-detected hardware to avoid a second detection. */
  hardwareInfo?: HardwareInfoOrNull;
  models?: Model[];
}

type HardwareInfoOrNull = ReturnType<typeof useHardwareInfo>['hardwareInfo'];

const PRINT_STYLES = `
@media print {
  body { background: #ffffff !important; color: #111111 !important; }
  .readiness-print, .readiness-print * { color: #111111 !important; }
  .readiness-print { position: absolute !important; left: 0 !important; top: 0 !important; width: 100% !important; }
  .readiness-no-print { display: none !important; }
  .readiness-panel { border: 0 !important; box-shadow: none !important; background: transparent !important; }
  .readiness-section { break-inside: avoid; page-break-inside: avoid; }
  .readiness-muted { color: #555555 !important; }
}
`;

/** Printable Local-Readiness & ROI report built from real local data + stated assumptions. */
export function ReadinessReport({ hardwareInfo, models }: Props) {
  const fallback = useHardwareInfo();
  const hw = hardwareInfo !== undefined ? hardwareInfo : fallback.hardwareInfo;
  const [installed, setInstalled] = useState<Model[] | null>(models ?? null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [hardwareUpfront, setHardwareUpfront] = useState(2500);
  const [hoursPerMonth, setHoursPerMonth] = useState(40);
  const [powerKw, setPowerKw] = useState(0.25);
  const [electricityRate, setElectricityRate] = useState(0.15);
  const [cloudMonthly, setCloudMonthly] = useState(120);
  const [lifespanMonths, setLifespanMonths] = useState(36);

  useEffect(() => {
    if (models) return;
    let cancelled = false;
    listModels()
      .then((rows) => { if (!cancelled) setInstalled(rows); })
      .catch((e) => { if (!cancelled) setLoadError(e instanceof Error ? e.message : String(e)); });
    return () => { cancelled = true; };
  }, [models]);

  const fit = hardwareFit({
    vram_gb: hw?.vram_gb ?? 0,
    ram_gb: hw?.ram_gb ?? 0,
    gpu_backend: hw?.gpu_backend ?? 'cpu_only',
  });
  const roi = estimateRoi({
    hardwareUpfront,
    hoursPerMonth,
    powerKw,
    electricityRate,
    cloudMonthly,
    lifespanMonths,
  });
  const generatedAt = new Date().toLocaleString();

  return (
    <Section
      id="adopt-readiness"
      icon="chart"
      title="Local Readiness & ROI report"
      description="A printable summary of hardware fit, installed models, a rough cost comparison and regulatory relevance. Estimates are order-of-magnitude, not financial or legal advice."
      className="readiness-panel"
      action={
        <div className="readiness-no-print">
          <Button variant="primary" onClick={() => window.print()}>Print / save as PDF</Button>
        </div>
      }
    >
      <style>{PRINT_STYLES}</style>
      <div className="readiness-print">
        <header className="mb-6 border-b border-[rgba(250,249,245,0.1)] pb-4">
          <h3 className="font-display text-[24px] leading-tight tracking-display text-[#faf9f5]">Local Readiness &amp; ROI report</h3>
          <p className="readiness-muted mt-1 text-[12px] text-[#a09d96]">Generated {generatedAt} from this device. No data left the machine to produce this report.</p>
        </header>

        <div className="readiness-section mb-6">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h4 className="text-[15px] font-semibold text-[#faf9f5]">1. Hardware fit</h4>
            <StatusPill tone={fit.verdict === 'good' ? 'ok' : fit.verdict === 'okay' ? 'warn' : 'neutral'}>
              {fit.verdict === 'good' ? 'Strong fit' : fit.verdict === 'okay' ? 'Workable' : 'Light use only'}
            </StatusPill>
          </div>
          {hw ? (
            <TableShell caption="Hardware profile">
              <thead><tr className="border-b border-[rgba(250,249,245,0.07)]"><th className={thClass}>Item</th><th className={thClass}>Detected</th></tr></thead>
              <tbody>
                <tr className="border-t border-[rgba(250,249,245,0.05)]"><td className={tdClass}>Graphics</td><td className={tdClass}>{hw.gpu_name || 'Unknown'} ({hw.gpu_backend})</td></tr>
                <tr className="border-t border-[rgba(250,249,245,0.05)]"><td className={tdClass}>Video memory</td><td className={tdClass}>{hw.vram_gb} GB{hw.is_shared_memory ? ' (shared)' : ''}</td></tr>
                <tr className="border-t border-[rgba(250,249,245,0.05)]"><td className={tdClass}>System memory</td><td className={tdClass}>{hw.ram_gb} GB</td></tr>
                <tr className="border-t border-[rgba(250,249,245,0.05)]"><td className={tdClass}>CPU</td><td className={tdClass}>{hw.cpu_name || 'Unknown'}{hw.cpu_cores ? ` · ${hw.cpu_cores} cores` : ''}</td></tr>
                {typeof hw.disk_space_gb === 'number' && <tr className="border-t border-[rgba(250,249,245,0.05)]"><td className={tdClass}>Disk space</td><td className={tdClass}>{hw.disk_space_gb} GB</td></tr>}
              </tbody>
            </TableShell>
          ) : (
            <Notice tone="warn" title="Hardware not detected yet">Detection is still running, or it failed. The fit below uses conservative defaults.</Notice>
          )}
          <p className="mt-3 text-[13px] leading-relaxed text-[#e8e4dc]">{fit.summary}</p>
          {fit.notes.length > 0 && (
            <ul className="readiness-muted mt-2 list-disc pl-5 text-[12.5px] leading-relaxed text-[#a09d96]">
              {fit.notes.map((note, i) => <li key={i}>{note}</li>)}
            </ul>
          )}
        </div>

        <div className="readiness-section mb-6">
          <h4 className="mb-3 text-[15px] font-semibold text-[#faf9f5]">2. Installed models</h4>
          {installed && installed.length > 0 ? (
            <ul className="grid gap-1.5 sm:grid-cols-2">
              {installed.map((model) => (
                <li key={model.name} className="flex items-center justify-between gap-2 rounded-lg border border-[rgba(250,249,245,0.06)] bg-[rgba(14,14,13,0.3)] px-3 py-2 text-[13px]">
                  <span className="truncate text-[#e8e4dc]">{model.name}</span>
                  <span className="shrink-0 font-mono text-[12px] text-[#a09d96]">{formatBytes(model.size)}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="readiness-muted text-[13px] text-[#a09d96]">
              {loadError ? `Model list unavailable: ${loadError}` : 'No models are installed on this device yet.'}
            </p>
          )}
          <p className="readiness-muted mt-3 text-[12.5px] leading-relaxed text-[#a09d96]">
            Recommended next model for this hardware: <span className="font-medium text-[#faf9f5]">{fit.recommendedModel}</span>
          </p>
        </div>

        <div className="readiness-section mb-6">
          <h4 className="mb-3 text-[15px] font-semibold text-[#faf9f5]">3. Rough TCO vs cloud</h4>
          <p className="readiness-muted mb-4 max-w-[70ch] text-[12.5px] leading-relaxed text-[#a09d96]">
            Change the assumptions below to match your situation. Local monthly cost is electricity plus straight-line hardware amortisation.
          </p>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <Field label="Hardware upfront (USD)" htmlFor="roi-upfront"><TextInput id="roi-upfront" type="number" min={0} value={hardwareUpfront} onChange={(e) => setHardwareUpfront(Number(e.target.value))} /></Field>
            <Field label="Hours per month" htmlFor="roi-hours"><TextInput id="roi-hours" type="number" min={0} value={hoursPerMonth} onChange={(e) => setHoursPerMonth(Number(e.target.value))} /></Field>
            <Field label="Power draw (kW)" htmlFor="roi-power"><TextInput id="roi-power" type="number" min={0} step={0.05} value={powerKw} onChange={(e) => setPowerKw(Number(e.target.value))} /></Field>
            <Field label="Electricity (USD/kWh)" htmlFor="roi-rate"><TextInput id="roi-rate" type="number" min={0} step={0.01} value={electricityRate} onChange={(e) => setElectricityRate(Number(e.target.value))} /></Field>
            <Field label="Cloud spend (USD/month)" htmlFor="roi-cloud"><TextInput id="roi-cloud" type="number" min={0} value={cloudMonthly} onChange={(e) => setCloudMonthly(Number(e.target.value))} /></Field>
            <Field label="Amortise over (months)" htmlFor="roi-life"><TextInput id="roi-life" type="number" min={1} value={lifespanMonths} onChange={(e) => setLifespanMonths(Number(e.target.value))} /></Field>
          </div>
          <div className="mt-4">
            <StatStrip items={[
              { label: 'Local / month', value: usd(roi.localMonthly), hint: 'electricity + amortisation' },
              { label: 'Cloud / month', value: usd(cloudMonthly), hint: 'your assumption' },
              { label: 'Monthly difference', value: usd(roi.monthlySaving), hint: roi.monthlySaving >= 0 ? 'local is cheaper' : 'cloud is cheaper' },
              {
                label: 'Break-even',
                value: roi.breakEvenMonths === null ? '—' : `${roi.breakEvenMonths} mo`,
                hint: roi.breakEvenMonths === null ? 'no saving under these assumptions' : 'upfront ÷ monthly saving',
              },
            ]} />
          </div>
          <p className="readiness-muted mt-3 text-[12px] leading-relaxed text-[#8a877f]">
            Annual difference: {usd(roi.annualSaving)}. This excludes your time, maintenance, model licences and cloud egress. It is a rough planning number, not a financial projection.
          </p>
        </div>

        <div className="readiness-section">
          <h4 className="mb-3 text-[15px] font-semibold text-[#faf9f5]">4. Regulatory fit</h4>
          <ul className="space-y-2 text-[13px] leading-relaxed text-[#e8e4dc]">
            <li><span className="font-medium">Data residency:</span> inference and storage are local by default; no cloud dependency is required.</li>
            <li><span className="font-medium">Accountability:</span> signed, chained action receipts provide an audit trail for local actions.</li>
            <li><span className="font-medium">Access control:</span> RBAC and optional SSO enforcement govern who can administer the device.</li>
            <li><span className="font-medium">Egress:</span> an allow-list guard can restrict outbound requests from web features.</li>
          </ul>
          <p className="readiness-muted mt-3 text-[12.5px] leading-relaxed text-[#a09d96]">
            Fit depends on how you configure and operate the device. This report is evidence to support an assessment, not a certification or legal advice.
          </p>
        </div>
      </div>
    </Section>
  );
}
