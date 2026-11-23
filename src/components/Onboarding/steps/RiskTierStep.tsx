import {
  Button,
  LoadingRows,
  Notice,
  StatusPill,
} from '../../settings/SettingsKit';
import {
  TIER_POLICY,
  previewTier,
  reviewRequired,
  slaForTier,
  tierOf,
  type IntakeDraft,
  type SetupArtifact,
} from '../privateAiHelpers';

interface Props {
  intake: IntakeDraft;
  artifact: SetupArtifact | null;
  status: 'idle' | 'loading' | 'ready' | 'error';
  error: string | null;
  onRun: () => void;
}

/** Step 3 — create the intake, apply policy, and make the decision legible. */
export function RiskTierStep({ intake, artifact, status, error, onRun }: Props) {
  if (status === 'loading') {
    return (
      <div>
        <p className="mb-4 text-[13px] text-[#a09d96]">
          Creating the intake record and applying the standing policy…
        </p>
        <LoadingRows rows={3} label="Triaging intake" />
      </div>
    );
  }

  if (status === 'error' || !artifact) {
    return (
      <Notice
        tone="danger"
        title="The policy check did not finish"
        action={<Button variant="primary" onClick={onRun} data-testid="pas-triage-retry">Try again</Button>}
      >
        {error ?? 'No intake was created yet.'} Your answers are still here; retrying will not duplicate them.
      </Notice>
    );
  }

  const record = artifact.intake;
  const tier = tierOf(record);
  const policy = TIER_POLICY[tier];
  const needsReview = reviewRequired(record);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2.5" data-testid="pas-triage-tier">
        <StatusPill tone={needsReview ? 'warn' : 'ok'} dot={false}>
          {policy.label}
        </StatusPill>
        <span className="text-[13px] text-[#e8e4dc]">{slaForTier(record.tier)} review target</span>
        <span className="text-[12.5px] text-[#a09d96]">{policy.lane}</span>
      </div>

      <dl className="grid gap-2 sm:grid-cols-3">
        <Fact label="Intake" value={record.id} mono />
        <Fact label="Status" value={record.status} />
        <Fact label="SLA due" value={record.sla_due_at ? record.sla_due_at.slice(0, 10) : '—'} />
      </dl>

      <div className="rounded-2xl border border-[rgba(250,249,245,0.07)] bg-[rgba(14,14,13,0.4)] p-4">
        <h2 className="text-[14px] font-semibold text-[#faf9f5]">Policy decision artifact</h2>
        <p className="mt-1 text-[13px] leading-relaxed text-[#a09d96]">
          {record.decision_reason ??
            'Triaged and queued for a named reviewer. The tier and SLA are recorded on this intake.'}
        </p>
        <p className="mt-2 text-[12.5px] leading-relaxed text-[#8a877f]">
          Stored with intake {record.id}. Tier preview from your answers was {TIER_POLICY[previewTier(intake)].label}.
        </p>
        {record.review_json && (
          <details className="mt-3">
            <summary className="cursor-pointer text-[12.5px] text-[#d47a5a] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#C15F3C]">
              View recorded decision
            </summary>
            <pre className="mt-2 max-h-32 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-[rgba(0,0,0,0.3)] p-3 font-mono text-[12px] text-[#a09d96]">
              {record.review_json}
            </pre>
          </details>
        )}
      </div>

      {needsReview ? (
        <Notice tone="warn" title="Review lane">
          This tier needs a named reviewer within {slaForTier(record.tier)}. The sandbox key can still be created while review is pending.
        </Notice>
      ) : (
        <Notice tone="ok" title="Standing approval applied">
          The decision, its reason and the SLA are attached to this intake. No reviewer is needed.
        </Notice>
      )}
    </div>
  );
}

function Fact({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="rounded-xl border border-[rgba(250,249,245,0.06)] bg-[rgba(250,249,245,0.03)] px-3.5 py-2.5">
      <dt className="text-[12px] text-[#a09d96]">{label}</dt>
      <dd className={`mt-1 truncate text-[13px] text-[#faf9f5] ${mono ? 'font-mono text-[12px]' : ''}`}>
        {value || '—'}
      </dd>
    </div>
  );
}
