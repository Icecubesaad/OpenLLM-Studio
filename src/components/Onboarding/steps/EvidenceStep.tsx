import { shortHash } from '../../Enterprise/enterpriseUtils';
import { isTauri } from '../../../lib/tauriInvoke';
import { Button, LoadingRows, Notice } from '../../settings/SettingsKit';

/** The verifier lives in the repository. The ledger file is filled from the
 *  export we just saved; the passport path and pinned key stay user-supplied. */
function verifierCommand(ledgerFile: string | null): string {
  return `cargo run --bin verify -- --passport <file> --anchor <64-hex> --ledger ${ledgerFile ?? '<file>'} --json`;
}

export interface ReceiptState {
  raw: string;
  signature: string | null;
  verification: string;
  generatedAt: string;
  signingPublicKey: string | null;
  signatureTrust: string | null;
}

export interface ExportState {
  status: 'idle' | 'loading' | 'ready' | 'error';
  detail: string | null;
  /** Filename of the signed ledger wrapper actually downloaded, if any. */
  filename: string | null;
}

interface Props {
  status: 'idle' | 'loading' | 'ready' | 'error';
  error: string | null;
  exportState: ExportState;
  receipt: ReceiptState | null;
  tamper: { status: 'idle' | 'loading' | 'done'; message: string | null } | null;
  onGenerate: () => void;
  onTamperTest: () => void;
  onDownload: () => void;
  onRetryExport: () => void;
  onCopyVerifier: (command: string) => void;
  onOpenActionReceipts: () => void;
}

function exportLabel(state: ExportState): string {
  switch (state.status) {
    case 'loading': return 'Exporting the action-receipt ledger…';
    case 'ready': return `Action-receipt ledger exported${state.detail ? ` — ${state.detail}` : ''}.`;
    case 'error': return 'Action-receipt ledger export failed.';
    default: return 'Action-receipt ledger export has not started.';
  }
}

/** Step 7 — a Compliance Passport, plus an honest outside-the-app check. */
export function EvidenceStep({
  status,
  error,
  exportState,
  receipt,
  tamper,
  onGenerate,
  onTamperTest,
  onDownload,
  onRetryExport,
  onCopyVerifier,
  onOpenActionReceipts,
}: Props) {
  const verifyCommand = verifierCommand(exportState.filename);
  if (status === 'loading') {
    return (
      <div>
        <p className="mb-4 text-[13px] text-ink-muted">Generating and verifying the Compliance Passport…</p>
        <LoadingRows rows={2} label="Generating Compliance Passport" />
      </div>
    );
  }

  if (!receipt) {
    return (
      <Notice
        tone="danger"
        title="No Compliance Passport was generated"
        action={<Button variant="primary" onClick={onGenerate} data-testid="pas-generate-receipt">Generate passport</Button>}
      >
        {error ?? 'Generate a Compliance Passport to finish setup.'} Nothing has been signed yet.
      </Notice>
    );
  }

  return (
    <div className="space-y-4">
      <div className="rounded-2xl border border-hairline-strong bg-canvas-elevated p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-[14px] font-medium text-ink">Compliance Passport</p>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" onClick={onDownload} data-testid="pas-download-receipt">Download JSON</Button>
            <Button size="sm" variant="ghost" onClick={onOpenActionReceipts} data-testid="pas-open-action-receipts">
              Action receipts
            </Button>
          </div>
        </div>
        <p className="mt-1 max-w-[64ch] text-[12.5px] leading-relaxed text-ink-muted">
          One passport bundles the signed receipts collected on this device. Each individual signed-receipt milestone is listed in Action receipts.
        </p>
        <dl className="mt-3 grid gap-2 sm:grid-cols-2">
          <div>
            <dt className="text-[12px] text-ink-muted">Signature</dt>
            <dd className="mt-1 font-mono text-[12.5px] text-coral" data-testid="pas-receipt-signature">
              {shortHash(receipt.signature, 12, 8)}
            </dd>
          </div>
          <div>
            <dt className="text-[12px] text-ink-muted">Verification</dt>
            <dd className="mt-1 text-[13px] text-signal" role="status" data-testid="pas-receipt-verification">
              {receipt.verification}
            </dd>
          </div>
        </dl>
        <p className="mt-2 text-[12px] text-ink-faint">Generated {receipt.generatedAt || 'just now'} on this device.</p>
        <div className="mt-3 border-t border-canvas-hairline pt-3">
          <p className="text-[12px] text-ink-muted" role="status" data-testid="pas-receipt-export-status">
            {exportLabel(exportState)}
          </p>
          {exportState.status === 'error' && (
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <p className="max-w-[64ch] text-[12px] text-warning">{exportState.detail ?? 'The ledger export did not complete.'}</p>
              <Button size="sm" onClick={onRetryExport} data-testid="pas-retry-export">Retry export</Button>
            </div>
          )}
        </div>
      </div>

      <div className="rounded-2xl border border-canvas-hairline bg-canvas-inset p-4">
        <h2 className="text-[14px] font-semibold text-ink">Verify outside the app</h2>
        <p className="mt-1 max-w-[64ch] text-[13px] leading-relaxed text-ink-muted">
          Run the repository verifier on a machine you control. Replace the passport <code className="font-mono">&lt;file&gt;</code> with its exported path and <code className="font-mono">&lt;64-hex&gt;</code> with the out-of-band key you choose to pin. The ledger path is filled from the export saved above{exportState.filename ? ` (${exportState.filename})` : ' once the export succeeds'}.
        </p>
        <pre
          className="mt-3 overflow-x-auto rounded-xl border border-canvas-hairline bg-canvas-surface px-3 py-2 font-mono text-[12px] leading-relaxed text-ink-soft"
          data-testid="pas-verifier-command"
        >{verifyCommand}</pre>
        <Button className="mt-2" size="sm" onClick={() => onCopyVerifier(verifyCommand)} data-testid="pas-copy-verifier">
          Copy command
        </Button>
        <dl className="mt-3 grid gap-2 sm:grid-cols-2">
          <div>
            <dt className="text-[12px] text-ink-muted">Signing public key</dt>
            <dd
              className="mt-1 break-all font-mono text-[12px] text-ink-soft"
              data-testid="pas-signing-public-key"
              title={receipt.signingPublicKey ?? undefined}
            >
              {receipt.signingPublicKey ?? 'Not reported by this passport'}
            </dd>
          </div>
          <div>
            <dt className="text-[12px] text-ink-muted">Trust reported by passport</dt>
            <dd className="mt-1 text-[13px] text-ink-soft" data-testid="pas-signature-trust">
              {receipt.signatureTrust ?? 'Not reported'}
            </dd>
          </div>
        </dl>
        <p className="mt-2 max-w-[68ch] text-[12px] leading-relaxed text-ink-muted">
          Self-attested means the signing key travels with the passport: it proves the bytes were not edited, not who signed them. A pinned verdict requires that same 64-hex key supplied out of band as <code className="font-mono">--anchor</code> on a machine you trust.
        </p>
      </div>

      <div className="rounded-2xl border border-canvas-hairline bg-canvas-inset p-4">
        <h2 className="text-[14px] font-semibold text-ink">Tamper test</h2>
        <p className="mt-1 max-w-[64ch] text-[13px] leading-relaxed text-ink-muted">
          The signature covers the exact bytes of this JSON. Change one field and see what verification reports. That is how an edited passport is detected later.
        </p>
        <p className="mt-1 max-w-[68ch] text-[12px] leading-relaxed text-ink-muted" data-testid="pas-tamper-browser-note">
          {isTauri()
            ? 'Native build: this runs the real signature verification path.'
            : 'Illustration only in browser builds — the in-browser verifier is a mock and does not enforce signature rejection on its own. Native builds verify the signature.'}
        </p>
        <Button
          className="mt-3"
          size="sm"
          onClick={onTamperTest}
          loading={tamper?.status === 'loading'}
          data-testid="pas-tamper-test"
        >
          Run tamper test
        </Button>
        {tamper?.message && (
          <p className="mt-2 text-[12.5px] text-warning" role="status" data-testid="pas-tamper-result">
            {tamper.message}
          </p>
        )}
      </div>
    </div>
  );
}
