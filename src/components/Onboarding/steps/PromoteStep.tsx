import type { GatewayKeyCreatedView } from '../../../lib/enterpriseIpc';
import type { DeployBundle } from '../../../lib/tauri';
import { shortHash } from '../../Enterprise/enterpriseUtils';
import { Button, Notice } from '../../settings/SettingsKit';
import { slaForTier, type SetupArtifact } from '../privateAiHelpers';

interface Props {
  artifact: SetupArtifact | null;
  bundle: DeployBundle | null;
  bundleStatus: 'idle' | 'loading' | 'error';
  bundleError: string | null;
  onGenerateBundle: () => void;
  prodKey: GatewayKeyCreatedView | null;
  prodStatus: 'idle' | 'loading' | 'error';
  prodError: string | null;
  onCreateProdKey: () => void;
  onCopy: (key: string) => void;
}

/** Step 6 — make the decision portable, then issue a separate production key. */
export function PromoteStep({
  artifact,
  bundle,
  bundleStatus,
  bundleError,
  onGenerateBundle,
  prodKey,
  prodStatus,
  prodError,
  onCreateProdKey,
  onCopy,
}: Props) {
  return (
    <div className="space-y-4">
      {artifact ? (
        <dl className="grid gap-2 sm:grid-cols-3" data-testid="pas-artifact-summary">
          <Row label="Use case" value={artifact.intake.use_case} />
          <Row label="Data class" value={artifact.intake.data_class} />
          <Row label="Review target" value={slaForTier(artifact.intake.tier)} />
        </dl>
      ) : (
        <Notice tone="warn" title="No decision artifact">
          Go back to step 3 and create the intake before promoting it.
        </Notice>
      )}

      <div className="rounded-2xl border border-canvas-hairline bg-canvas-inset p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-[14px] font-semibold text-ink">Deploy bundle</h2>
            <p className="mt-0.5 text-[12.5px] text-ink-muted">A portable copy of the decision and its policy.</p>
          </div>
          <Button
            size="sm"
            onClick={onGenerateBundle}
            loading={bundleStatus === 'loading'}
            disabled={!artifact}
            data-testid="pas-generate-bundle"
          >
            {bundle ? 'Regenerate bundle' : 'Generate bundle'}
          </Button>
        </div>
        {bundle && (
          <p className="mt-3 break-all font-mono text-[12px] text-ink-muted" data-testid="pas-bundle-path">
            {bundle.manifest_path}, sha256 {shortHash(bundle.files[0]?.sha256, 12, 6)}
          </p>
        )}
        {bundleStatus === 'error' && (
          <div className="mt-3">
            <Notice tone="danger" title="Bundle not generated" action={<Button size="sm" onClick={onGenerateBundle}>Try again</Button>}>
              {bundleError ?? 'Bundle generation failed.'} No files were changed.
            </Notice>
          </div>
        )}
      </div>

      <div className="rounded-2xl border border-canvas-hairline bg-canvas-inset p-4">
        <div className="grid gap-2 sm:grid-cols-2">
          <Limit label="Namespace" value={`private-prod/${artifact?.intake.owner || 'owner'}`} />
          <Limit label="Quota" value="2M tokens, 300 req/min" />
        </div>
        {!prodKey ? (
          <div className="mt-3">
            <p className="mb-3 text-[12.5px] leading-relaxed text-ink-muted">
              Production uses its own key and namespace. The sandbox key cannot be reused here.
            </p>
            <Button variant="primary" onClick={onCreateProdKey} loading={prodStatus === 'loading'} data-testid="pas-create-prod-key">
              Create production key
            </Button>
            {prodStatus === 'error' && (
              <div className="mt-3">
                <Notice
                  tone="danger"
                  title={prodError?.includes('approval record missing')
                    ? 'Production key not issued — approval record missing'
                    : 'Production key not issued'}
                  action={<Button size="sm" onClick={onCreateProdKey}>Try again</Button>}
                >
                  {prodError ?? 'Key creation failed.'} The sandbox key is unaffected.
                </Notice>
              </div>
            )}
          </div>
        ) : (
          <div className="mt-3 rounded-xl border border-hairline-strong bg-canvas-elevated p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-[13.5px] font-medium text-ink">Production key created</p>
              <Button size="sm" onClick={() => onCopy(prodKey.key)} data-testid="pas-copy-prod-key">Copy key</Button>
            </div>
            <p className="mt-1 text-[12px] text-ink-muted">Shown once only. Copy it before you leave this step.</p>
            <code className="mt-3 block break-all rounded-lg bg-[rgba(0,0,0,0.3)] px-3 py-2 font-mono text-[12.5px] text-coral-soft" data-testid="pas-prod-key">
              {prodKey.key}
            </code>
            <dl className="mt-3 grid gap-2 sm:grid-cols-2" data-testid="pas-prod-receipt">
              <Row label="Correlation ID" value={prodKey.id} mono />
              <Row label="Issued at" value={prodKey.createdAt} mono />
              <Row label="Namespace" value={`private-prod/${artifact?.intake.owner || 'owner'}`} mono />
              <Row label="Approval intake" value={artifact?.intake.id ?? ''} mono />
              <Row label="Retention" value="90 days" />
            </dl>
            <p className="mt-2 text-[12px] leading-relaxed text-ink-faint">
              Receipt above ties this key to the approval record. Keep the correlation ID for audit.
            </p>
          </div>
        )}
      </div>
    </div>
  );
}

function Row({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="rounded-xl border border-canvas-hairline bg-canvas-hairline px-3.5 py-2.5">
      <dt className="text-[12px] text-ink-muted">{label}</dt>
      <dd className={`mt-1 truncate text-[13px] text-ink ${mono ? 'font-mono text-[12px]' : ''}`}>
        {value || '—'}
      </dd>
    </div>
  );
}

function Limit({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl border border-canvas-hairline bg-canvas-hairline px-3.5 py-2.5">
      <p className="text-[12px] text-ink-muted">{label}</p>
      <p className="mt-1 truncate font-mono text-[12.5px] text-ink">{value}</p>
    </div>
  );
}
