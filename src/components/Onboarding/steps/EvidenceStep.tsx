import { shortHash } from '../../Enterprise/enterpriseUtils';
import { Button, LoadingRows, Notice } from '../../settings/SettingsKit';

export interface ReceiptState {
  raw: string;
  signature: string | null;
  verification: string;
  generatedAt: string;
}

interface Props {
  status: 'idle' | 'loading' | 'ready' | 'error';
  error: string | null;
  receipt: ReceiptState | null;
  tamper: { status: 'idle' | 'loading' | 'done'; message: string | null } | null;
  onGenerate: () => void;
  onTamperTest: () => void;
  onDownload: () => void;
}

/** Step 7 — a real signed artifact, plus a hands-on check of what it protects. */
export function EvidenceStep({
  status,
  error,
  receipt,
  tamper,
  onGenerate,
  onTamperTest,
  onDownload,
}: Props) {
  if (status === 'loading') {
    return (
      <div>
        <p className="mb-4 text-[13px] text-[#a09d96]">Generating and verifying the signed receipt…</p>
        <LoadingRows rows={2} label="Generating signed receipt" />
      </div>
    );
  }

  if (!receipt) {
    return (
      <Notice
        tone="danger"
        title="No receipt was generated"
        action={<Button variant="primary" onClick={onGenerate} data-testid="pas-generate-receipt">Generate receipt</Button>}
      >
        {error ?? 'Generate a signed receipt to finish setup.'} Nothing has been signed yet.
      </Notice>
    );
  }

  return (
    <div className="space-y-4">
      <div className="rounded-2xl border border-[rgba(122,192,144,0.24)] bg-[rgba(122,192,144,0.06)] p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-[14px] font-medium text-[#faf9f5]">Signed receipt</p>
          <Button size="sm" onClick={onDownload} data-testid="pas-download-receipt">Download JSON</Button>
        </div>
        <dl className="mt-3 grid gap-2 sm:grid-cols-2">
          <div>
            <dt className="text-[12px] text-[#a09d96]">Signature</dt>
            <dd className="mt-1 font-mono text-[12.5px] text-[#f0c1b0]" data-testid="pas-receipt-signature">
              {shortHash(receipt.signature, 12, 8)}
            </dd>
          </div>
          <div>
            <dt className="text-[12px] text-[#a09d96]">Verification</dt>
            <dd className="mt-1 text-[13px] text-[#7ac090]" role="status" data-testid="pas-receipt-verification">
              {receipt.verification}
            </dd>
          </div>
        </dl>
        <p className="mt-2 text-[12px] text-[#8a877f]">Generated {receipt.generatedAt || 'just now'} on this device.</p>
      </div>

      <div className="rounded-2xl border border-[rgba(250,249,245,0.07)] bg-[rgba(14,14,13,0.4)] p-4">
        <h2 className="text-[14px] font-semibold text-[#faf9f5]">Tamper test</h2>
        <p className="mt-1 max-w-[64ch] text-[13px] leading-relaxed text-[#a09d96]">
          The signature covers the exact bytes of this JSON. Change one field and see what verification reports — that is how an edited receipt is detected later.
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
          <p className="mt-2 text-[12.5px] text-[#d4a843]" role="status" data-testid="pas-tamper-result">
            {tamper.message}
          </p>
        )}
      </div>
    </div>
  );
}
