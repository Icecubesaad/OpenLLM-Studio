import { Button, Notice } from '../../settings/SettingsKit';

interface Props {
  intakeId: string;
  health: { status: 'idle' | 'loading' | 'ready' | 'error'; detail: string | null };
  test: { status: 'idle' | 'loading' | 'ready' | 'error'; detail: string | null };
  onCheckHealth: () => void;
  onTestCall: () => void;
}

/** Step 5 — prove the runtime answers, then send exactly one tagged request. */
export function IntegrateStep({ intakeId, health, test, onCheckHealth, onTestCall }: Props) {
  return (
    <div className="space-y-4">
      <div className="grid gap-2 sm:grid-cols-2">
        <div className="rounded-2xl border border-[rgba(250,249,245,0.07)] bg-[rgba(14,14,13,0.4)] p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-[14px] font-semibold text-[#faf9f5]">Runtime health</h2>
            <Button size="sm" onClick={onCheckHealth} loading={health.status === 'loading'} data-testid="pas-check-health">
              Check health
            </Button>
          </div>
          <p className="mt-2 text-[13px] text-[#a09d96]" role="status">
            {health.detail ??
              (health.status === 'loading'
                ? 'Asking the runtime for its version…'
                : 'Not checked yet.')}
          </p>
        </div>

        <div className="rounded-2xl border border-[rgba(250,249,245,0.07)] bg-[rgba(14,14,13,0.4)] p-4">
          <h2 className="text-[14px] font-semibold text-[#faf9f5]">Tagged request</h2>
          <p className="mt-2 text-[12.5px] leading-relaxed text-[#a09d96]">
            Send <code className="font-mono text-[#f0c1b0]">X-OpenLLM-Intake: {intakeId || 'pending'}</code> with each request so receipts link back to this intake.
          </p>
          <Button
            className="mt-3"
            variant="primary"
            onClick={onTestCall}
            loading={test.status === 'loading'}
            disabled={health.status !== 'ready'}
            data-testid="pas-test-call"
          >
            Run test call
          </Button>
        </div>
      </div>

      {health.status === 'error' && (
        <Notice
          tone="danger"
          title="The runtime did not answer"
          action={<Button size="sm" onClick={onCheckHealth}>Try again</Button>}
        >
          {health.detail ?? 'Health check failed.'} Start a local model or choose a provider, then retry. You can skip this step.
        </Notice>
      )}

      {test.status === 'ready' && (
        <div className="rounded-2xl border border-[rgba(122,192,144,0.24)] bg-[rgba(122,192,144,0.06)] p-4" role="status">
          <p className="text-[14px] font-medium text-[#faf9f5]">Test call succeeded</p>
          <p className="mt-1 text-[13px] leading-relaxed text-[#a09d96]">
            {test.detail ?? 'The runtime returned a response for the tagged request.'}
          </p>
        </div>
      )}

      {test.status === 'error' && (
        <Notice tone="danger" title="The test call failed" action={<Button size="sm" onClick={onTestCall}>Try again</Button>}>
          {test.detail ?? 'No response from the runtime.'} Check the key and endpoint, then retry.
        </Notice>
      )}

      <p className="text-[12.5px] leading-relaxed text-[#8a877f]">
        Want the pass criteria before you go live?{' '}
        <a
          className="text-[#d47a5a] underline decoration-[rgba(212,122,90,0.4)] underline-offset-2 hover:text-[#f0c1b0] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#C15F3C]"
          href="https://github.com/openllm-studio/openllm-studio/tree/main/evals"
          target="_blank"
          rel="noreferrer"
        >
          Review the eval rubric
        </a>
        .
      </p>
    </div>
  );
}
