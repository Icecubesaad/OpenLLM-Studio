import { useState, type ReactNode } from 'react';
import { downloadFile, fileDateStamp } from '../../lib/downloadFile';
import {
  generateCompliancePassport,
  setClipboardText,
  verifyPassportJson,
  type PassportVerification,
} from '../../lib/tauri';
import {
  attestUsage,
  exportPassportPdf,
  exportSbom,
  exportTrace,
  verifyPassportPdf,
  type PdfVerificationView,
} from '../../lib/enterpriseIpc';
import { useAppStore } from '../../store/appStore';
import {
  Button,
  Notice,
  Section,
  StatusPill,
  errorMessage,
} from '../settings/SettingsKit';
import { RawErrorDetail, presentBackendError } from './ReceiptsPanel';
import { formatTimestamp, shortHash } from './enterpriseUtils';

/** Render unknown JSON without crashing when the backend adds new fields. */
function JsonNode({ value, depth = 0 }: { value: unknown; depth?: number }): ReactNode {
  if (value === null || value === undefined) return <span className="text-[#8a877f]">—</span>;
  if (typeof value === 'string') return <span className="break-words text-[#e8e4dc]">{value}</span>;
  if (typeof value === 'number' || typeof value === 'boolean') {
    return <span className="font-mono tabular-nums text-[#f0c1b0]">{String(value)}</span>;
  }
  if (depth > 4) return <span className="font-mono text-[12px] text-[#8a877f]">[nested value]</span>;
  if (Array.isArray(value)) {
    if (value.length === 0) return <span className="text-[#8a877f]">empty</span>;
    return (
      <ul className="ml-4 list-disc space-y-1">
        {value.slice(0, 100).map((item, i) => (
          <li key={i}><JsonNode value={item} depth={depth + 1} /></li>
        ))}
        {value.length > 100 && <li className="text-[#8a877f]">…and {value.length - 100} more</li>}
      </ul>
    );
  }
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>);
    if (entries.length === 0) return <span className="text-[#8a877f]">empty</span>;
    return (
      <dl className="ml-3 space-y-1 border-l border-[rgba(250,249,245,0.08)] pl-3">
        {entries.slice(0, 100).map(([key, val]) => (
          <div key={key} className="grid gap-1 sm:grid-cols-[minmax(120px,200px)_1fr] sm:gap-3">
            <dt className="font-mono text-[12px] text-[#a09d96]">{key}</dt>
            <dd className="min-w-0 text-[13px]"><JsonNode value={val} depth={depth + 1} /></dd>
          </div>
        ))}
        {entries.length > 100 && <dt className="text-[#8a877f]">…and {entries.length - 100} more fields</dt>}
      </dl>
    );
  }
  return <span className="text-[#8a877f]">{String(value)}</span>;
}

function Field({ label, children }: { label: string; children: unknown }) {
  return (
    <div className="rounded-2xl border border-[rgba(250,249,245,0.06)] bg-[rgba(14,14,13,0.35)] px-4 py-3">
      <h4 className="mb-2 text-[12px] font-semibold uppercase tracking-wide text-[#a09d96]">{label}</h4>
      <div className="text-[13px]"><JsonNode value={children} /></div>
    </div>
  );
}

const DISCLAIMER = 'This is device-generated evidence for an assessor, not a certification or legal advice. Fields are self-reported and signed by this device’s key.';

/** Generate, inspect, verify and download the signed Compliance Passport. */
export function CompliancePassportPanel() {
  const addToast = useAppStore((s) => s.addToast);
  const [raw, setRaw] = useState<string | null>(null);
  const [parsed, setParsed] = useState<Record<string, unknown> | null>(null);
  const [verification, setVerification] = useState<PassportVerification | null>(null);
  const [busy, setBusy] = useState<'generate' | 'verify' | 'verify-pdf' | 'sbom' | 'pdf' | 'trace' | 'attest' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [exportNotice, setExportNotice] = useState<string | null>(null);
  const [acknowledged, setAcknowledged] = useState(false);
  const [pdfPath, setPdfPath] = useState<string | null>(null);
  const [pdfVerification, setPdfVerification] = useState<PdfVerificationView | null>(null);

  const handleGenerate = async () => {
    setBusy('generate');
    setError(null);
    setVerification(null);
    try {
      const json = await generateCompliancePassport();
      setRaw(json);
      try {
        const value: unknown = JSON.parse(json);
        setParsed(value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null);
      } catch {
        setParsed(null);
      }
      addToast('Compliance Passport generated', 'success');
    } catch (e) {
      setError(`Couldn’t generate the passport: ${errorMessage(e)}`);
    } finally {
      setBusy(null);
    }
  };

  const handleVerify = async () => {
    if (!raw) return;
    setBusy('verify');
    setError(null);
    try {
      setVerification(await verifyPassportJson(raw));
    } catch (e) {
      setError(`Couldn’t verify the passport: ${errorMessage(e)}`);
    } finally {
      setBusy(null);
    }
  };

  const handleDownload = () => {
    if (!raw) return;
    downloadFile(`openllm-compliance-passport-${fileDateStamp()}.json`, raw, 'application/json');
    addToast('Passport saved to your downloads folder', 'success');
  };

  const handleCopy = async () => {
    if (!raw || !acknowledged) return;
    try {
      await setClipboardText(raw);
      addToast('Passport JSON copied', 'success');
    } catch {
      try {
        await navigator.clipboard?.writeText(raw);
        addToast('Passport JSON copied', 'success');
      } catch {
        addToast('Couldn’t copy. Download the JSON instead.', 'error');
      }
    }
  };

  type ExportKind = 'sbom' | 'pdf' | 'verify-pdf' | 'trace' | 'attest';

  /** Shared busy / error / notice flow for every backend evidence export. */
  const runExport = async (kind: ExportKind, label: string, work: () => Promise<void>) => {
    setBusy(kind);
    setError(null);
    setExportNotice(null);
    try {
      await work();
    } catch (e) {
      setError(`Couldn’t export ${label}: ${errorMessage(e)}`);
    } finally {
      setBusy(null);
    }
  };

  const saveExport = (filename: string, content: string, label: string) => {
    downloadFile(filename, content, 'application/json');
    setExportNotice(`${label} saved to your downloads folder.`);
    addToast(`${label} exported`, 'success');
  };

  const errorView = error ? presentBackendError(error) : null;

  const controls = (
    <div className="flex flex-wrap items-center gap-2">
      <Button variant="primary" onClick={() => void handleGenerate()} loading={busy === 'generate'}>Generate passport</Button>
      <Button onClick={() => void handleVerify()} disabled={!raw || busy !== null} loading={busy === 'verify'}>Verify passport</Button>
      <Button onClick={handleDownload} disabled={!raw || !acknowledged}>Download JSON</Button>
      <Button variant="ghost" onClick={() => void handleCopy()} disabled={!raw || !acknowledged}>Copy JSON</Button>
    </div>
  );

  const evidenceControls = (
    <div className="mt-2 flex flex-wrap items-center gap-2" aria-label="Evidence exports">
      <Button
        data-testid="passport-export-sbom"
        onClick={() => void runExport('sbom', 'SBOM', async () => {
          const sbom = await exportSbom();
          saveExport(`openllm-sbom-${fileDateStamp()}.json`, sbom.bomJson, 'SBOM');
        })}
        loading={busy === 'sbom'}
        disabled={busy !== null}
      >
        Download SBOM
      </Button>
      <Button
        data-testid="passport-export-pdf"
        onClick={() => void runExport('pdf', 'Passport PDF', async () => {
          const path = await exportPassportPdf(`openllm-compliance-passport-${fileDateStamp()}.pdf`);
          setPdfPath(path);
          setPdfVerification(null);
          setExportNotice(`Passport PDF written to ${path}`);
          addToast('Passport PDF written', 'success');
        })}
        loading={busy === 'pdf'}
        disabled={!raw || busy !== null}
      >
        Download PDF passport
      </Button>
      <Button
        data-testid="passport-verify-pdf"
        onClick={() => void runExport('verify-pdf', 'PDF verification', async () => {
          if (!pdfPath) return;
          setPdfVerification(await verifyPassportPdf(pdfPath));
        })}
        loading={busy === 'verify-pdf'}
        disabled={!pdfPath || busy !== null}
      >
        Verify PDF signature
      </Button>
      <Button
        data-testid="passport-export-trace"
        onClick={() => void runExport('trace', 'TRACE bundle', async () => {
          const bundle = await exportTrace();
          saveExport(`openllm-trace-${fileDateStamp()}.json`, bundle, 'TRACE bundle');
        })}
        loading={busy === 'trace'}
        disabled={busy !== null}
      >
        Export TRACE
      </Button>
      <Button
        data-testid="passport-export-attestation"
        onClick={() => void runExport('attest', 'Usage attestation', async () => {
          const attestation = await attestUsage();
          saveExport(
            `openllm-usage-attestation-${fileDateStamp()}.json`,
            JSON.stringify(attestation.raw, null, 2),
            'Usage attestation',
          );
        })}
        loading={busy === 'attest'}
        disabled={busy !== null}
      >
        Attest usage
      </Button>
    </div>
  );

  return (
    <Section
      id="adopt-passport"
      icon="shield"
      title="Compliance Passport"
      description="A signed bundle of this device’s data inventory, control mappings and receipt-chain state. Generate it locally, verify it, then hand the JSON to an assessor."
      action={raw ? (
        verification ? (
          <StatusPill tone={verification.valid ? 'ok' : 'danger'}>
            {verification.valid ? 'Verified' : 'Verification failed'}
          </StatusPill>
        ) : <StatusPill>Not verified yet</StatusPill>
      ) : <StatusPill>Not generated</StatusPill>}
    >
      <Notice tone="info" title="What this is — and isn’t">{DISCLAIMER}</Notice>

      <div className="mt-4">{controls}</div>
      {evidenceControls}

      {exportNotice && (
        <div className="mt-4">
          <Notice tone="ok">{exportNotice}</Notice>
        </div>
      )}

      {pdfVerification && (
        <div className="mt-4">
          <Notice
            tone={pdfVerification.valid ? 'ok' : 'danger'}
            title={pdfVerification.valid ? 'PDF signature verified' : 'PDF signature verification failed'}
          >
            Trust: {pdfVerification.trust || 'unknown'}
            {pdfVerification.reason && <> · {pdfVerification.reason}</>}
          </Notice>
        </div>
      )}

      {error && (
        <div className="mt-4">
          <Notice tone="danger" title="Passport error">
            {errorView?.headline}
            {errorView?.gated && <RawErrorDetail raw={error} />}
          </Notice>
        </div>
      )}

      {verification && (
        <div className="mt-4">
          <Notice
            tone={verification.valid ? 'ok' : 'danger'}
            title={verification.valid ? 'Signature and chain check passed' : 'Passport did not pass verification'}
          >
            <span>Signature: {verification.signature_valid ? 'valid' : 'invalid'} · Audit chain: {verification.chain_valid ? 'valid' : 'invalid'}</span>
            {verification.reasons.length > 0 && (
              <ul className="mt-1 list-disc pl-4">
                {verification.reasons.map((reason, i) => <li key={i}>{reason}</li>)}
              </ul>
            )}
          </Notice>
        </div>
      )}

      {raw && (
        <div className="mt-5">
          <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px] text-[#8a877f]">
            <span>Generated {formatTimestamp(typeof parsed?.generated_at === 'string' ? parsed.generated_at : null)}</span>
            {typeof parsed?.signing_public_key === 'string' && (
              <span className="font-mono" title={parsed.signing_public_key}>key {shortHash(parsed.signing_public_key, 12, 8)}</span>
            )}
            <span>{raw.length.toLocaleString()} characters of signed JSON</span>
          </div>

          {parsed ? (
            <div className="grid gap-3 md:grid-cols-2">
              <Field label="Generated at">{parsed.generated_at}</Field>
              <Field label="Product">{parsed.product}</Field>
              <Field label="Data inventory">{parsed.data_inventory}</Field>
              <Field label="Posture">{parsed.posture}</Field>
              <Field label="Controls">{parsed.controls}</Field>
              <Field label="Audit chain">{parsed.audit_chain}</Field>
              <Field label="Approved models">{parsed.approved_models}</Field>
              <Field label="Classification policy">{parsed.classification_policy}</Field>
              <Field label="SBOM hash">{parsed.sbom_hash}</Field>
              <Field label="Signature">{parsed.signature ? shortHash(String(parsed.signature), 16, 12) : null}</Field>
            </div>
          ) : (
            <Notice tone="warn" title="Structured view unavailable">
              The passport was generated but could not be parsed for display. You can still verify or download the raw JSON.
            </Notice>
          )}

          <label className="mt-4 flex max-w-[64ch] items-start gap-2.5 text-[13px] leading-relaxed text-[#a09d96]">
            <input
              type="checkbox"
              checked={acknowledged}
              onChange={(e) => setAcknowledged(e.target.checked)}
              className="mt-0.5 h-4 w-4 shrink-0 accent-[#C15F3C]"
            />
            <span>I understand this passport is device-generated evidence and not a certification, and I may share it with an assessor.</span>
          </label>
          <p className="mt-2 text-[12px] text-[#8a877f]">Download and copy are enabled once acknowledged.</p>
        </div>
      )}
    </Section>
  );
}
