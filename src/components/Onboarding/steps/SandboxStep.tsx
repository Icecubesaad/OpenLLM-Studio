import type { GatewayKeyCreatedView } from '../../../lib/enterpriseIpc';
import { Button, Notice } from '../../settings/SettingsKit';

interface Props {
  createdKey: GatewayKeyCreatedView | null;
  status: 'idle' | 'loading' | 'error';
  error: string | null;
  onCreate: () => void;
  onCopy: (key: string) => void;
}

/** Step 4 — a low-quota key for one script, with the limits stated up front. */
export function SandboxStep({ createdKey, status, error, onCreate, onCopy }: Props) {
  return (
    <div className="space-y-4">
      <div className="grid gap-2 sm:grid-cols-3">
        <Limit label="Rate limit" value="20 requests / min" />
        <Limit label="Namespace" value="shared-sandbox" />
        <Limit label="Retention" value="7 days" />
      </div>

      {!createdKey && (
        <div>
          <p className="mb-3 max-w-[64ch] text-[13px] leading-relaxed text-[#a09d96]">
            The sandbox key has a small token budget and cannot reach production data. The raw value is returned once and is never listed again.
          </p>
          <Button variant="primary" onClick={onCreate} loading={status === 'loading'} data-testid="pas-create-sandbox-key">
            Create sandbox key
          </Button>
          {status === 'error' && (
            <div className="mt-3">
              <Notice
                tone="danger"
                title="The sandbox key was not created"
                action={<Button size="sm" onClick={onCreate}>Try again</Button>}
              >
                {error ?? 'Key creation failed.'} Check permissions, then retry. No key was stored.
              </Notice>
            </div>
          )}
        </div>
      )}

      {createdKey && (
        <div className="rounded-2xl border border-[rgba(122,192,144,0.24)] bg-[rgba(122,192,144,0.06)] p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-[14px] font-medium text-[#faf9f5]">Sandbox key created</p>
            <Button size="sm" onClick={() => onCopy(createdKey.key)} data-testid="pas-copy-sandbox-key">
              Copy key
            </Button>
          </div>
          <p className="mt-1 text-[12.5px] text-[#a09d96]">
            Shown once only. Copy it before you leave this step.
          </p>
          <code
            className="mt-3 block break-all rounded-lg bg-[rgba(0,0,0,0.3)] px-3 py-2 font-mono text-[12.5px] text-[#f0c1b0]"
            data-testid="pas-sandbox-key"
          >
            {createdKey.key}
          </code>
          <p className="mt-2 text-[12px] leading-relaxed text-[#a09d96]">
            Scopes: {createdKey.scopes.join(', ') || 'none'}. Budget {createdKey.tokenBudget ?? 'unlimited'} tokens. Rate {createdKey.rateLimitPerMin ?? 20} per minute.
          </p>
        </div>
      )}
    </div>
  );
}

function Limit({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl border border-[rgba(250,249,245,0.06)] bg-[rgba(250,249,245,0.03)] px-3.5 py-2.5">
      <p className="text-[12px] text-[#a09d96]">{label}</p>
      <p className="mt-1 text-[13px] text-[#faf9f5]">{value}</p>
    </div>
  );
}
