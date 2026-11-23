/** CISO: read-only security posture, audit-chain verification, command gating. */
import { loadEnforcement, verifyChain, type ChainVerificationView, type Enforcement } from '../../lib/enterpriseIpc';
import { DataList, LoadError, LoadingLine, NotMeasured, Subhead, ViewHeading } from './PersonaBits';
import { formatCount } from './personaModel';
import { usePersonaResource } from './usePersonaResource';

interface CisoData {
  chain: ChainVerificationView;
  enforcement: Enforcement;
}

const loadCiso = async (): Promise<CisoData> => {
  const [chain, enforcement] = await Promise.all([verifyChain(), loadEnforcement()]);
  return { chain, enforcement };
};

/**
 * Static source audit, counted from command_gating_tests.rs on 2026-11-23.
 * It is a gated-command inventory, not a runtime measurement, and is labelled
 * as such in the UI. There is no backend command reporting ungated calls.
 */
const STATIC_GATED_COMMAND_COUNT = 66;

export function CisoView() {
  const { data, loading, error, reload } = usePersonaResource(loadCiso);

  return (
    <section aria-labelledby="persona-ciso-title">
      <ViewHeading
        id="persona-ciso-title"
        title="Security posture"
        description="Read-only posture from the local audit chain and enforced restrictions. This view does not change policy."
        action={<span className="rounded-full border border-canvas-hairline px-3 py-1.5 text-[12px] text-ink-muted">Read only</span>}
      />

      {loading && <LoadingLine label="Verifying posture" />}
      {!loading && error && <LoadError label="security posture" message={error} onRetry={reload} />}

      {data && (
        <>
          <DataList items={[
            {
              label: 'Audit chain',
              value: data.chain.valid ? 'Verified' : 'Verification failed',
              hint: `${formatCount(data.chain.checked)} receipts checked`,
            },
            {
              label: 'Chain signature',
              value: data.chain.signatureValid ? 'Valid' : data.chain.rootHash ? 'Invalid' : 'Not available',
              hint: data.chain.rootHash ? `Root ${data.chain.rootHash.slice(0, 12)}` : 'No signed root recorded yet',
            },
            {
              label: 'Failed chain indexes',
              value: data.chain.failedIndexes.length === 0
                ? 'None'
                : data.chain.failedIndexes.map((index) => `#${index}`).join(', '),
            },
            {
              label: 'Local-only enforcement',
              value: data.enforcement.forceLocalOnly ? 'Enforced' : 'Not enforced',
              hint: data.enforcement.modelHost ? `Model host: ${data.enforcement.modelHost}` : 'No fixed model host',
            },
            {
              label: 'Disabled features',
              value: formatCount(data.enforcement.disabledFeatures.length),
              hint: data.enforcement.disabledFeatures.join(', ') || 'No features disabled by policy',
            },
            {
              label: 'Enforced SSO',
              value: 'See Team & Enterprise',
              hint: 'SSO enforcement is managed under Team & Enterprise → Identity.',
            },
          ]} />

          <Subhead hint="The licence-gating matrix is compiled into the desktop binary; no command reports which endpoints actually ran ungated.">
            Command gating
          </Subhead>
          <NotMeasured
            label="Ungated command count not measured yet"
            why={`No runtime source records whether a command ran with or without a licence gate. The only verifiable figure is a static source audit: ${STATIC_GATED_COMMAND_COUNT} licence-gated command checks (command_gating_tests.rs, 2026-11-23). That is a code inventory, not your live value.`}
          />
        </>
      )}
    </section>
  );
}
