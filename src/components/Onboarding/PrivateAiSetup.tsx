import { useCallback, useEffect, useRef, useState } from 'react';
import { createGatewayKey, type GatewayKeyCreatedView } from '../../lib/enterpriseIpc';
import { downloadFile, fileDateStamp } from '../../lib/downloadFile';
import { SETTINGS_ADOPT_HANDOFF_KEY, SETTINGS_TAB_HANDOFF_KEY } from '../../lib/licenseState';
import {
  checkOllamaHealth,
  deployBundleGenerate,
  discoveryScan,
  exportSignedReceipts,
  generateCompliancePassport,
  getUserProfile,
  intakeCreate,
  intakeTriage,
  providerChat,
  setClipboardText,
  verifyPassportJson,
  type DeployBundle,
} from '../../lib/tauri';
import { useAppStore } from '../../store/appStore';
import { BrandMark } from '../brand/BrandMark';
import { Button, TouchTargetProvider, errorMessage } from '../settings/SettingsKit';
import { EnvironmentStep, type ScanState } from './steps/EnvironmentStep';
import { EvidenceStep, type ExportState, type ReceiptState } from './steps/EvidenceStep';
import { IntegrateStep } from './steps/IntegrateStep';
import { PromoteStep } from './steps/PromoteStep';
import { RiskTierStep } from './steps/RiskTierStep';
import { SandboxStep } from './steps/SandboxStep';
import { UseCaseStep } from './steps/UseCaseStep';
import {
  DEFAULT_INTAKE,
  SETUP_FLAG,
  STEP_DESCRIPTIONS,
  STEP_TITLES,
  buildBaselineJson,
  normalizeDiscovery,
  normalizeIntake,
  previewTier,
  slaForTier,
  tamperPassport,
  validateIntake,
  type EnvironmentKind,
  type IntakeDraft,
  type SetupArtifact,
} from './privateAiHelpers';
import './onboarding.css';

const SKIPPED = 'skipped';
const EVIDENCE_DESCRIPTION = 'Generate a Compliance Passport and see how tampering is detected.';

export function privateAiSetupDone(): boolean {
  try {
    return localStorage.getItem(SETUP_FLAG) === 'done' || localStorage.getItem(SETUP_FLAG) === SKIPPED;
  } catch {
    return false;
  }
}

function writeSetupFlag(value: 'done' | 'skipped'): void {
  try {
    localStorage.setItem(SETUP_FLAG, value);
  } catch {
    // Storage unavailable — the wizard simply shows again next launch.
  }
}

function clearSetupFlag(): void {
  try {
    localStorage.removeItem(SETUP_FLAG);
  } catch {
    // Storage unavailable — nothing to clear.
  }
}

/** Reversible skip: clears the flag so the first-run wizard can be shown again. */
export function reopenPrivateAiSetup(): void {
  clearSetupFlag();
}

/** Serialize the tier decision, SLA and review captured by RiskTierStep so a
 *  production key can never be issued without its approval artifact. */
function buildApprovalJson(artifact: SetupArtifact | null): string | null {
  const intake = artifact?.intake;
  if (!intake?.id) return null;
  return JSON.stringify({
    intake_id: intake.id,
    tier: intake.tier,
    status: intake.status,
    decision_reason: intake.decision_reason,
    review_json: intake.review_json,
    sla_due_at: intake.sla_due_at,
    review_target: slaForTier(intake.tier),
  });
}

type AsyncStatus = 'idle' | 'loading' | 'ready' | 'error';
type WorkStatus = 'idle' | 'loading' | 'error';
type TamperStatus = 'idle' | 'loading' | 'done';
interface ProbeState {
  status: AsyncStatus;
  detail: string | null;
}

interface Props {
  onFinished: () => void;
}

/**
 * First-run "Set up Private AI" golden path. Seven stages, each skippable; no
 * blocking modal semantics, no timers, no invented status. Every async action
 * names the problem and a recovery when it fails.
 */
export function PrivateAiSetup({ onFinished }: Props) {
  const addToast = useAppStore((s) => s.addToast);
  const [step, setStep] = useState(0);
  const [paused, setPaused] = useState(false);
  const [skipped, setSkipped] = useState(false);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const resumeRef = useRef<HTMLButtonElement>(null);

  const [scan, setScan] = useState<ScanState>({ status: 'idle', data: null, error: null });
  const [environment, setEnvironment] = useState<EnvironmentKind>('machine');
  const [intake, setIntake] = useState<IntakeDraft>(DEFAULT_INTAKE);
  const [intakeErrors, setIntakeErrors] = useState<Record<string, string>>({});

  const [artifact, setArtifact] = useState<SetupArtifact | null>(null);
  const [triageStatus, setTriageStatus] = useState<AsyncStatus>('idle');
  const [triageError, setTriageError] = useState<string | null>(null);

  const [sandboxKey, setSandboxKey] = useState<GatewayKeyCreatedView | null>(null);
  const [sandboxStatus, setSandboxStatus] = useState<WorkStatus>('idle');
  const [sandboxError, setSandboxError] = useState<string | null>(null);

  const [health, setHealth] = useState<ProbeState>({ status: 'idle', detail: null });
  const [test, setTest] = useState<ProbeState>({ status: 'idle', detail: null });

  const [bundle, setBundle] = useState<DeployBundle | null>(null);
  const [bundleStatus, setBundleStatus] = useState<WorkStatus>('idle');
  const [bundleError, setBundleError] = useState<string | null>(null);
  const [prodKey, setProdKey] = useState<GatewayKeyCreatedView | null>(null);
  const [prodStatus, setProdStatus] = useState<WorkStatus>('idle');
  const [prodError, setProdError] = useState<string | null>(null);

  const [receipt, setReceipt] = useState<ReceiptState | null>(null);
  const [evidenceStatus, setEvidenceStatus] = useState<WorkStatus>('idle');
  const [evidenceError, setEvidenceError] = useState<string | null>(null);
  const [exportState, setExportState] = useState<ExportState>({ status: 'idle', detail: null, filename: null });
  const [tamper, setTamper] = useState<{ status: TamperStatus; message: string | null }>({
    status: 'idle',
    message: null,
  });

  const finish = useCallback(() => {
    writeSetupFlag('done');
    onFinished();
  }, [onFinished]);

  // Skipping is explicit and reversible: the wizard hides but leaves a
  // persistent "Reopen setup" entry point in the app instead of vanishing.
  const skip = useCallback(() => {
    writeSetupFlag(SKIPPED);
    setPaused(false);
    setSkipped(true);
  }, []);

  const reopen = useCallback(() => {
    clearSetupFlag();
    setSkipped(false);
    setPaused(false);
    setStep(0);
  }, []);

  useEffect(() => {
    headingRef.current?.focus();
  }, [step, skipped]);

  useEffect(() => {
    if (paused) resumeRef.current?.focus();
  }, [paused]);

  // Escape only pauses — it never writes a flag or removes the golden path.
  // A second Escape resumes; skipping stays a separate, labelled action.
  useEffect(() => {
    if (skipped) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      setPaused((wasPaused) => !wasPaused);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [skipped]);

  useEffect(() => {
    let cancelled = false;
    void getUserProfile()
      .then((profile) => {
        if (!cancelled && profile?.email) {
          setIntake((previous) => ({ ...previous, owner: previous.owner || profile.email }));
        }
      })
      .catch(() => { /* profile is optional */ });
    return () => { cancelled = true; };
  }, []);

  const runScan = useCallback(async () => {
    setScan({ status: 'loading', data: null, error: null });
    try {
      const result = await discoveryScan();
      setScan({ status: 'ready', data: normalizeDiscovery(result), error: null });
    } catch (error) {
      setScan({ status: 'error', data: null, error: errorMessage(error) });
    }
  }, []);

  useEffect(() => { void runScan(); }, [runScan]);

  const runTriage = useCallback(async () => {
    const errors = validateIntake(intake);
    if (Object.keys(errors).length > 0) {
      setIntakeErrors(errors);
      setStep(1);
      return;
    }
    setTriageStatus('loading');
    setTriageError(null);
    try {
      const created = normalizeIntake(await intakeCreate({
        owner: intake.owner.trim(),
        use_case: intake.use_case.trim(),
        data_class: intake.data_class,
        traffic: intake.traffic,
        model_preference: intake.model_preference,
        baseline_json: buildBaselineJson(intake.baseline),
      }));
      if (!created) throw new Error('The intake service returned no record.');
      // Rust applies the standing approval policy inside triage_intake: tier 1
      // with public/internal data comes back `approved`, everything else
      // `triaged`. No extra decide call is needed (and it would be rejected).
      const triaged = normalizeIntake(await intakeTriage(created.id, String(previewTier(intake))));
      if (!triaged) throw new Error('The policy service returned no decision.');
      setArtifact({ intake: triaged });
      setTriageStatus('ready');
    } catch (error) {
      setTriageError(errorMessage(error));
      setTriageStatus('error');
    }
  }, [intake]);

  useEffect(() => {
    if (step === 2 && !artifact && triageStatus === 'idle') void runTriage();
  }, [step, artifact, triageStatus, runTriage]);

  const createSandbox = async () => {
    setSandboxStatus('loading');
    setSandboxError(null);
    try {
      setSandboxKey(await createGatewayKey({
        name: 'private-setup-sandbox',
        scopes: ['sandbox:chat', 'models:read'],
        tokenBudget: 100_000,
        rateLimitPerMin: 20,
      }));
      setSandboxStatus('idle');
    } catch (error) {
      setSandboxError(errorMessage(error));
      setSandboxStatus('error');
    }
  };

  const checkHealth = async () => {
    setHealth({ status: 'loading', detail: null });
    try {
      const version = await checkOllamaHealth();
      setHealth({
        status: 'ready',
        detail: `Runtime reachable${version?.version ? `. Version ${version.version}` : ''}`,
      });
    } catch (error) {
      setHealth({ status: 'error', detail: errorMessage(error) });
    }
  };

  useEffect(() => {
    if (step === 4 && health.status === 'idle') void checkHealth();
    // Health is checked once on entry; the button above retries on demand.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step]);

  const runTestCall = async () => {
    setTest({ status: 'loading', detail: null });
    const started = performance.now();
    try {
      const response = await providerChat(
        null,
        {
          model: intake.model_preference === 'local' ? 'local' : 'auto',
          messages: [{ role: 'user', content: 'Reply with the word ready.' }],
          stream: false,
          intake_id: artifact?.intake.id ?? null,
        },
        intake.data_class,
      );
      const choices = response?.choices;
      const content = Array.isArray(choices)
        ? (choices[0] as { message?: { content?: string } } | undefined)?.message?.content
        : null;
      const elapsed = Math.round(performance.now() - started);
      setTest({
        status: 'ready',
        detail: `Response received in ${elapsed} ms${content ? `: “${content.slice(0, 80)}”` : '.'}`,
      });
    } catch (error) {
      setTest({ status: 'error', detail: errorMessage(error) });
    }
  };

  const generateBundle = async () => {
    if (!artifact) return;
    setBundleStatus('loading');
    setBundleError(null);
    try {
      setBundle(await deployBundleGenerate(artifact.intake.id, 'helm'));
      setBundleStatus('idle');
    } catch (error) {
      setBundleError(errorMessage(error));
      setBundleStatus('error');
    }
  };

  const createProdKey = async () => {
    const approvalJson = buildApprovalJson(artifact);
    if (!artifact?.intake?.id || !approvalJson) {
      setProdError('Production key not issued — approval record missing. Go back to step 3 and create the intake before promoting it.');
      setProdStatus('error');
      return;
    }
    const namespace = `private-prod/${intake.owner.trim() || artifact.intake.owner || 'owner'}`;
    setProdStatus('loading');
    setProdError(null);
    try {
      setProdKey(await createGatewayKey({
        name: namespace,
        scopes: ['inference:chat', 'models:read'],
        tokenBudget: 2_000_000,
        rateLimitPerMin: 300,
        intake_id: artifact.intake.id,
        approval_json: approvalJson,
        namespace,
        retention_days: 90,
      }));
      setProdStatus('idle');
    } catch (error) {
      const message = errorMessage(error);
      setProdError(
        /approval|intake|missing|required/i.test(message)
          ? `Production key not issued — approval record missing. ${message}`
          : message,
      );
      setProdStatus('error');
    }
  };

  /** The receipt ledger export is a separate milestone; failures stay visible. */
  const exportLedger = useCallback(async () => {
    setExportState({ status: 'loading', detail: null, filename: null });
    try {
      // The command returns the signed wrapper as text. Write those exact bytes
      // to a named file so the out-of-band verifier has a real ledger to read.
      const wrapper = await exportSignedReceipts('json');
      const filename = `openllm-signed-receipts-${fileDateStamp()}.json`;
      downloadFile(filename, wrapper, 'application/json');
      setExportState({
        status: 'ready',
        detail: `Saved locally as ${filename} in your downloads folder`,
        filename,
      });
    } catch (error) {
      setExportState({ status: 'error', detail: errorMessage(error), filename: null });
    }
  }, []);

  const generateReceipt = async () => {
    setEvidenceStatus('loading');
    setEvidenceError(null);
    try {
      const raw = await generateCompliancePassport();
      const parsed: unknown = JSON.parse(raw);
      const row = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
      const verification = await verifyPassportJson(raw);
      setReceipt({
        raw,
        signature: typeof row.signature === 'string' ? row.signature : null,
        verification: verification.valid ? 'Signature valid' : 'Signature not valid',
        generatedAt: typeof row.generated_at === 'string' ? row.generated_at : '',
        signingPublicKey: typeof row.signing_public_key === 'string' ? row.signing_public_key : null,
        signatureTrust: typeof row.signature_trust === 'string' ? row.signature_trust : null,
      });
      setEvidenceStatus('idle');
      void exportLedger();
    } catch (error) {
      setEvidenceError(errorMessage(error));
      setEvidenceStatus('error');
    }
  };

  useEffect(() => {
    if (step === 6 && !receipt && evidenceStatus === 'idle') void generateReceipt();
    // Generate once on entry; the button in the step is the recovery action.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step]);

  const runTamperTest = async () => {
    if (!receipt) return;
    setTamper({ status: 'loading', message: null });
    const changed = tamperPassport(receipt.raw);
    if (!changed) {
      setTamper({ status: 'idle', message: 'Couldn’t make a valid modified copy of the receipt.' });
      return;
    }
    try {
      const result = await verifyPassportJson(changed);
      // Report only what this environment actually returned. A mock/browser
      // build can report valid; never claim a native rejection that didn't happen.
      setTamper({
        status: 'done',
        message: result.valid
          ? 'Verification of the modified copy reported valid in this environment; the native build performs signature verification.'
          : 'Verification of the modified copy reported invalid — the edited bytes were detected.',
      });
    } catch (error) {
      setTamper({ status: 'done', message: `Verification could not finish: ${errorMessage(error)}` });
    }
  };

  const copy = async (text: string, label: string) => {
    try {
      await setClipboardText(text);
    } catch {
      try {
        await navigator.clipboard?.writeText(text);
      } catch {
        addToast(`Couldn’t copy ${label.toLowerCase()}`, 'error');
        return;
      }
    }
    addToast(`${label} copied`, 'success');
  };

  /** Close the wizard and land on the receipts panel where each signed
   *  action receipt is listed individually, not just inside the passport. */
  const openActionReceipts = useCallback(() => {
    try {
      sessionStorage.setItem(SETTINGS_TAB_HANDOFF_KEY, 'team');
      sessionStorage.setItem(SETTINGS_ADOPT_HANDOFF_KEY, 'receipts');
    } catch {
      // Storage can be unavailable; Settings then opens on its defaults.
    }
    onFinished();
    window.dispatchEvent(new CustomEvent('navigate-to-settings'));
  }, [onFinished]);

  const goNext = () => {
    if (step === 1) {
      const errors = validateIntake(intake);
      if (Object.keys(errors).length > 0) {
        setIntakeErrors(errors);
        return;
      }
      setIntakeErrors({});
    }
    // Raw keys are never carried past the step that issued them.
    if (step === 3) setSandboxKey(null);
    if (step === 5) setProdKey(null);
    setStep((current) => Math.min(STEP_TITLES.length - 1, current + 1));
  };

  const goBack = () => setStep((current) => Math.max(0, current - 1));

  const nextDisabled =
    (step === 2 && triageStatus !== 'ready') ||
    (step === 3 && !sandboxKey) ||
    (step === 4 && test.status !== 'ready') ||
    (step === 5 && (!bundle || !prodKey));

  const stepBody = () => {
    switch (step) {
      case 0:
        return <EnvironmentStep scan={scan} onScan={() => void runScan()} environment={environment} onEnvironment={setEnvironment} />;
      case 1:
        return <UseCaseStep value={intake} errors={intakeErrors} onChange={(next) => { setIntake(next); setIntakeErrors({}); }} />;
      case 2:
        return (
          <RiskTierStep
            intake={intake}
            artifact={artifact}
            status={triageStatus}
            error={triageError}
            onRun={() => void runTriage()}
          />
        );
      case 3:
        return (
          <SandboxStep
            createdKey={sandboxKey}
            status={sandboxStatus}
            error={sandboxError}
            onCreate={() => void createSandbox()}
            onCopy={(key) => void copy(key, 'Sandbox key')}
          />
        );
      case 4:
        return (
          <IntegrateStep
            intakeId={artifact?.intake.id ?? ''}
            health={health}
            test={test}
            onCheckHealth={() => void checkHealth()}
            onTestCall={() => void runTestCall()}
          />
        );
      case 5:
        return (
          <PromoteStep
            artifact={artifact}
            bundle={bundle}
            bundleStatus={bundleStatus}
            bundleError={bundleError}
            onGenerateBundle={() => void generateBundle()}
            prodKey={prodKey}
            prodStatus={prodStatus}
            prodError={prodError}
            onCreateProdKey={() => void createProdKey()}
            onCopy={(key) => void copy(key, 'Production key')}
          />
        );
      case 6:
        return (
          <EvidenceStep
            status={evidenceStatus}
            error={evidenceError}
            exportState={exportState}
            receipt={receipt}
            tamper={tamper}
            onGenerate={() => void generateReceipt()}
            onTamperTest={() => void runTamperTest()}
            onDownload={() => {
              if (!receipt) return;
              downloadFile(`openllm-compliance-passport-${fileDateStamp()}.json`, receipt.raw, 'application/json');
              addToast('Compliance Passport saved to your downloads folder', 'success');
            }}
            onRetryExport={() => void exportLedger()}
            onCopyVerifier={(command) => void copy(command, 'Verifier command')}
            onOpenActionReceipts={openActionReceipts}
          />
        );
      default:
        return null;
    }
  };

  return (
    <TouchTargetProvider>
      {skipped ? (
        <div
          role="status"
          data-testid="pas-reopen-bar"
          className="fixed bottom-4 right-4 z-[95] flex flex-wrap items-center gap-3 rounded-2xl border border-canvas-hairline bg-canvas-surface px-4 py-3 shadow-glow-sm"
        >
          <span className="text-[13px] text-ink-soft">Private AI setup was skipped.</span>
          <Button variant="secondary" size="sm" onClick={reopen} data-testid="pas-reopen">
            Reopen setup
          </Button>
        </div>
      ) : (
        <div
          role="region"
          aria-labelledby="pas-heading"
          data-testid="private-ai-setup"
          className="glow-hero fixed bottom-2 left-2 right-2 top-10 z-[95] flex flex-col overflow-hidden rounded-2xl border border-canvas-hairline bg-canvas text-ink-soft"
        >
          <header className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-canvas-hairline px-5 py-3.5 sm:px-8">
            <div className="flex items-center gap-2.5">
              <BrandMark size={22} />
              <span className="text-[13px] font-medium text-ink-soft">Set up Private AI</span>
            </div>
            <div
              role="progressbar"
              aria-label="Setup progress"
              aria-valuemin={1}
              aria-valuemax={STEP_TITLES.length}
              aria-valuenow={step + 1}
              className="flex items-center gap-3"
            >
              <div className="flex gap-1.5" aria-hidden="true">
                {STEP_TITLES.map((title, index) => (
                  <span
                    key={title}
                    className={`h-1.5 w-5 rounded-full ${index <= step ? 'bg-coral' : 'bg-canvas-hairline'}`}
                  />
                ))}
              </div>
              <span className="text-[12.5px] tabular-nums text-ink-muted">
                Step {step + 1} of {STEP_TITLES.length}
              </span>
            </div>
          </header>

          <main className="min-h-0 flex-1 overflow-y-auto">
            <div className="mx-auto w-full max-w-[760px] px-5 py-7 sm:px-8">
              <h1
                id="pas-heading"
                ref={headingRef}
                tabIndex={-1}
                className="font-display text-[32px] leading-[1.1] tracking-display text-ink outline-none"
              >
                {STEP_TITLES[step]}
              </h1>
              <p className="mt-2 max-w-[64ch] text-[14px] leading-relaxed text-ink-muted">
                {step === 6 ? EVIDENCE_DESCRIPTION : STEP_DESCRIPTIONS[step]}
              </p>
              <div key={step} className="openllm-step-settle mt-6">
                {stepBody()}
              </div>
            </div>
          </main>

          <footer className="pas-footer flex shrink-0 flex-wrap items-center justify-between gap-3 border-t border-canvas-hairline px-5 py-3.5 sm:px-8">
            <div className="flex items-center gap-2">
              <Button variant="ghost" onClick={goBack} disabled={step === 0} data-testid="pas-back">
                Back
              </Button>
              <Button variant="ghost" onClick={skip} data-testid="pas-skip">
                Skip for now
              </Button>
            </div>
            {step === STEP_TITLES.length - 1 ? (
              <Button variant="primary" onClick={finish} data-testid="pas-finish">
                Finish setup
              </Button>
            ) : (
              <Button variant="primary" onClick={goNext} disabled={nextDisabled} data-testid="pas-next">
                Continue
              </Button>
            )}
          </footer>

          {paused && (
            <div
              role="dialog"
              aria-modal="true"
              aria-labelledby="pas-paused-heading"
              className="absolute inset-0 z-10 flex items-center justify-center bg-canvas-inset px-6"
            >
              <div className="w-full max-w-[440px] rounded-2xl border border-canvas-hairline bg-canvas-surface p-6 text-center shadow-glow-sm">
                <h2 id="pas-paused-heading" className="font-display text-[24px] text-ink">
                  Setup paused
                </h2>
                <p className="mt-2 text-[13px] leading-relaxed text-ink-muted">
                  Nothing has been saved and no choice is final. Resume where you left off, or skip for now and reopen setup at any time.
                </p>
                <div className="mt-5 flex flex-wrap justify-center gap-2">
                  <Button
                    ref={resumeRef}
                    variant="primary"
                    onClick={() => setPaused(false)}
                    data-testid="pas-resume"
                  >
                    Resume setup
                  </Button>
                  <Button variant="ghost" onClick={skip} data-testid="pas-skip-paused">
                    Skip for now
                  </Button>
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </TouchTargetProvider>
  );
}
