import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { invokeUnpinned } from '../lib/tauriInvoke';
import { useAppStore } from '../store/appStore';
import { formatGb, fitRungs, largestFit, memoryBudget } from '../lib/machineFit';
import type { HardwareInfo } from '../lib/types';

/**
 * First-run setup: welcome, connect a provider key or choose local models,
 * ready. Shows once (localStorage flag) until finished or skipped.
 *
 * A single blocking dialog: one flat card over a scrim, a pinned header and
 * footer, and a scrollable body. Focus is moved in and trapped, the background
 * is inert, Escape is guarded while input is unsaved or a check is in flight,
 * and focus returns to the trigger on close.
 */

const ONBOARDING_KEY = 'openllm-onboarding-v1';

export function onboardingDone(): boolean {
  try {
    return localStorage.getItem(ONBOARDING_KEY) === 'done';
  } catch {
    return false;
  }
}

export function markOnboardingDone(): void {
  try {
    localStorage.setItem(ONBOARDING_KEY, 'done');
  } catch {
    // localStorage unavailable — onboarding simply shows again next launch.
  }
}

/** Lets the Models page open its guided setup after onboarding hands off. */
export const OPEN_WIZARD_FLAG = 'openllm:open-wizard';

export type OnboardingProviderId = 'openrouter' | 'claude' | 'openai';

interface OnboardingProps {
  onFinished: () => void;
  /** Provider ids that already have a saved key in secure storage. */
  savedProviderKeys: ReadonlyArray<OnboardingProviderId>;
}

type ProviderId = OnboardingProviderId;
type Path = 'provider' | 'local';
type Step = 0 | 1 | 2;

const PROVIDERS: Array<{ id: ProviderId; name: string; placeholder: string; prefix: string }> = [
  { id: 'openrouter', name: 'OpenRouter', placeholder: 'sk-or-v1-…', prefix: 'sk-or-' },
  { id: 'claude', name: 'Anthropic', placeholder: 'sk-ant-…', prefix: 'sk-ant-' },
  { id: 'openai', name: 'OpenAI', placeholder: 'sk-…', prefix: 'sk-' },
];

type KeyCheck = 'valid' | 'invalid' | 'unreachable';

/** Asks the provider whether the key is accepted. Network trouble is not "invalid". */
async function checkProviderKey(provider: ProviderId, key: string): Promise<KeyCheck> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 8000);
  try {
    const request: [string, Record<string, string>] =
      provider === 'openrouter'
        ? ['https://openrouter.ai/api/v1/auth/key', { Authorization: `Bearer ${key}` }]
        : provider === 'openai'
          ? ['https://api.openai.com/v1/models', { Authorization: `Bearer ${key}` }]
          : [
              'https://api.anthropic.com/v1/models',
              {
                'x-api-key': key,
                'anthropic-version': '2023-06-01',
                'anthropic-dangerous-direct-browser-access': 'true',
              },
            ];
    const res = await fetch(request[0], { headers: request[1], signal: controller.signal });
    if (res.ok) return 'valid';
    if (res.status === 401 || res.status === 403) return 'invalid';
    return 'unreachable';
  } catch {
    return 'unreachable';
  } finally {
    window.clearTimeout(timer);
  }
}

const PRIMARY_BTN =
  'btn-primary px-5 disabled:cursor-not-allowed focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-coral';
const QUIET_BTN =
  'btn-ghost min-h-11 px-3.5 text-[13.5px] focus-visible:outline focus-visible:outline-2 focus-visible:outline-coral';
const H1_BASE = 'font-display text-ink outline-none';

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function Onboarding({ onFinished, savedProviderKeys }: OnboardingProps) {
  const setOpenRouterApiKey = useAppStore((s) => s.setOpenRouterApiKey);
  const setClaudeApiKey = useAppStore((s) => s.setClaudeApiKey);
  const setOpenAiApiKey = useAppStore((s) => s.setOpenAiApiKey);
  const setWizardProvider = useAppStore((s) => s.setWizardProvider);
  const setOpenRouterModel = useAppStore((s) => s.setOpenRouterModel);
  const storedHardware = useAppStore((s) => s.hardwareInfo);

  const [step, setStep] = useState<Step>(0);
  const [path, setPath] = useState<Path | null>(null);
  const [provider, setProvider] = useState<ProviderId>(savedProviderKeys[0] ?? 'openrouter');
  const [providerKey, setProviderKey] = useState('');
  // Seed from the actual keys in the vault: a saved Claude or OpenAI key must
  // be shown under that provider, never mislabelled as OpenRouter.
  const [saved, setSaved] = useState<Partial<Record<ProviderId, 'verified' | 'unverified'>>>(
    () => savedProviderKeys.reduce<Partial<Record<ProviderId, 'verified' | 'unverified'>>>(
      (acc, id) => { acc[id] = 'verified'; return acc; },
      {},
    ),
  );
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [hardware, setHardware] = useState<HardwareInfo | null>(storedHardware);
  const dialogRef = useRef<HTMLDivElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);

  const savedCount = Object.keys(saved).length;
  const currentProvider = PROVIDERS.find((p) => p.id === provider)!;

  useEffect(() => {
    if (hardware) return;
    let cancelled = false;
    invokeUnpinned<HardwareInfo>('detect_hardware')
      .then((hw) => { if (!cancelled) setHardware(hw); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [hardware]);

  // Capture what had focus before the dialog opened and give it back on close.
  useLayoutEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    return () => {
      if (previous && document.contains(previous)) previous.focus();
    };
  }, []);

  // Make the rest of the application unreachable while the dialog is open.
  useEffect(() => {
    const dialog = dialogRef.current;
    const parent = dialog?.parentElement;
    if (!dialog || !parent) return;
    const siblings = Array.from(parent.children).filter((node) => node !== dialog) as HTMLElement[];
    const hadInert = siblings.map((node) => node.hasAttribute('inert'));
    siblings.forEach((node) => node.setAttribute('inert', ''));
    return () => {
      siblings.forEach((node, index) => {
        if (!hadInert[index]) node.removeAttribute('inert');
      });
    };
  }, []);

  // Move focus to the new step's heading so keyboard and screen-reader users
  // land on the content that just changed.
  useEffect(() => {
    headingRef.current?.focus();
  }, [step]);

  // Keep Tab inside the dialog. The heading is tabIndex=-1, so wrap it too.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const dialog = dialogRef.current;
      if (!dialog || event.key !== 'Tab') return;
      const nodes = Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE));
      if (nodes.length === 0) {
        event.preventDefault();
        return;
      }
      const first = nodes[0];
      const last = nodes[nodes.length - 1];
      const index = nodes.indexOf(document.activeElement as HTMLElement);
      if (event.shiftKey) {
        if (index <= 0) {
          event.preventDefault();
          last.focus();
        }
      } else if (index === -1 || index === nodes.length - 1) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, []);

  const finish = (opts?: { openWizard?: boolean }) => {
    markOnboardingDone();
    if (opts?.openWizard) {
      try { sessionStorage.setItem(OPEN_WIZARD_FLAG, '1'); } catch { /* storage unavailable */ }
      window.dispatchEvent(new CustomEvent('navigate-to-library'));
    }
    onFinished();
  };

  // Escape closes only when there is no unsaved input and no in-flight check.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (checking || providerKey.trim()) return;
      event.preventDefault();
      event.stopPropagation();
      markOnboardingDone();
      onFinished();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onFinished, checking, providerKey]);

  const saveKey = async () => {
    const key = providerKey.trim();
    if (!key) {
      setError(`Paste your ${currentProvider.name} API key first.`);
      return;
    }
    if (!key.startsWith(currentProvider.prefix)) {
      setError(`${currentProvider.name} keys start with ${currentProvider.prefix}. Check the key, or pick the provider it came from.`);
      return;
    }
    setChecking(true);
    setError(null);
    setNotice(null);
    try {
      const result = await checkProviderKey(provider, key);
      if (result === 'invalid') {
        setError(`${currentProvider.name} rejected this key. Copy it again from your ${currentProvider.name} dashboard.`);
        return;
      }
      await invokeUnpinned('set_app_secret', { name: provider, value: key });
      if (provider === 'openrouter') {
        setOpenRouterApiKey(key);
        setWizardProvider('openrouter');
        setOpenRouterModel('deepseek/deepseek-v4-flash-0731');
      } else if (provider === 'claude') {
        setClaudeApiKey(key);
        setWizardProvider('claude');
      } else {
        setOpenAiApiKey(key);
        setWizardProvider('openai');
      }
      setSaved((prev) => ({ ...prev, [provider]: result === 'valid' ? 'verified' : 'unverified' }));
      setProviderKey('');
      if (result === 'unreachable') {
        setNotice(`Saved, but ${currentProvider.name} could not be reached to check the key. If requests fail, re-enter it in Settings.`);
      }
    } catch (err) {
      setError(`Could not save the key: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setChecking(false);
    }
  };

  const budget = hardware ? memoryBudget(hardware) : null;
  const top = budget ? largestFit(fitRungs(budget)) : null;
  const machineLine = hardware && budget
    ? `${hardware.selected_gpu_name || hardware.gpu_name}, ${formatGb(budget.gb)} for models. ${top ? `Comfortable up to ${top.sizeB}B parameters.` : 'Best with models under 3B parameters.'}`
    : null;

  const canContinue = path === 'local' || savedCount > 0;

  return (
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby="onboarding-heading"
      className="fixed inset-0 z-[100] flex items-center justify-center overflow-y-auto bg-[var(--scrim)] p-4 sm:p-6"
    >
      <div className="flex max-h-[calc(100vh-48px)] w-full max-w-[720px] flex-col overflow-hidden rounded-[10px] border border-hairline-strong bg-canvas-surface text-ink-soft">
        <header className="flex shrink-0 items-center justify-between border-b border-hairline px-8 py-4 sm:px-10">
          <span className="text-[12.5px] font-medium text-ink-muted">OpenLLM Studio</span>
          <button type="button" onClick={() => finish()} className={QUIET_BTN}>
            Skip setup
          </button>
        </header>

        <main className="min-h-0 flex-1 overflow-y-auto px-8 py-7 sm:px-10">
          <StepProgress step={step} />

          {step === 0 && (
            <div className="mx-auto w-full max-w-[60ch]">
              <h1 id="onboarding-heading" ref={headingRef} tabIndex={-1} className={`${H1_BASE} text-[30px] leading-[1.15]`}>
                Run open models on your own computer.
              </h1>
              <p className="mt-3 text-[14px] leading-relaxed text-ink-muted">
                Run open models on this computer and hand coding tasks to an agent that works inside your project folders.
              </p>
              {machineLine && (
                <p className="mt-5 border-t border-hairline pt-4 text-[13px] leading-relaxed text-ink-muted">
                  <span className="text-ink-soft">This computer: </span>
                  {machineLine}
                </p>
              )}
            </div>
          )}

          {step === 1 && (
            <div className="mx-auto w-full max-w-[60ch]">
              <h1 id="onboarding-heading" ref={headingRef} tabIndex={-1} className={`${H1_BASE} text-[27px] leading-[1.18]`}>
                How do you want to run models?
              </h1>
              <p className="mt-3 text-[14px] leading-relaxed text-ink-muted">You can change this any time in Settings.</p>

              <div role="radiogroup" aria-label="Where models run" className="mt-6 border-y border-hairline">
                <ChoiceRow
                  checked={path === 'provider'}
                  onSelect={() => { setPath('provider'); setError(null); }}
                  title="Use a provider key"
                  detail="Connect OpenRouter, Anthropic or OpenAI. Keys are stored encrypted on this computer."
                />
                <ChoiceRow
                  checked={path === 'local'}
                  onSelect={() => { setPath('local'); setError(null); }}
                  title="Run a local model"
                  detail="Download an open model and run it with llama.cpp. Prompts and code stay on this computer."
                />
              </div>

              {path === 'provider' && (
                <div className="mt-6">
                  <div role="radiogroup" aria-label="Provider" className="flex gap-4 border-b border-hairline">
                    {PROVIDERS.map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        role="radio"
                        aria-checked={provider === p.id}
                        onClick={() => { setProvider(p.id); setProviderKey(''); setError(null); setNotice(null); }}
                        className={`-mb-px border-b py-2 text-[13px] focus-visible:outline focus-visible:outline-2 focus-visible:outline-coral ${
                          provider === p.id
                            ? 'border-crail font-medium text-ink'
                            : 'border-transparent text-ink-muted hover:text-ink'
                        }`}
                      >
                        {p.name}
                        {saved[p.id] && <span className="ml-1.5 text-[12px] text-signal">connected</span>}
                      </button>
                    ))}
                  </div>
                  <label htmlFor="onboarding-key" className="mt-5 block text-[13.5px] font-medium text-ink-soft">
                    {currentProvider.name} API key
                  </label>
                  <div className="mt-2 flex gap-2.5">
                    <input
                      id="onboarding-key"
                      type="password"
                      value={providerKey}
                      onChange={(e) => { setProviderKey(e.target.value); setError(null); }}
                      onKeyDown={(e) => { if (e.key === 'Enter') void saveKey(); }}
                      placeholder={currentProvider.placeholder}
                      autoComplete="off"
                      spellCheck={false}
                      aria-invalid={error ? true : undefined}
                      aria-describedby={error ? 'onboarding-key-error' : undefined}
                      className="field min-w-0 flex-1 font-mono text-[13px]"
                    />
                    <button type="button" onClick={() => void saveKey()} disabled={checking || !providerKey.trim()} className={PRIMARY_BTN}>
                      {checking ? 'Checking…' : 'Save key'}
                    </button>
                  </div>
                  {error && <p id="onboarding-key-error" role="alert" className="mt-2.5 text-[13px] leading-relaxed text-coral">{error}</p>}
                  {notice && <p role="status" className="mt-2.5 text-[13px] leading-relaxed text-warning">{notice}</p>}
                  {!error && !notice && saved[provider] === 'verified' && (
                    <p role="status" className="mt-2.5 text-[13px] text-signal">{currentProvider.name} key verified and saved.</p>
                  )}
                </div>
              )}

              {path === 'local' && (
                <p className="mt-6 border-t border-hairline pt-4 text-[13.5px] leading-relaxed text-ink-muted">
                  {machineLine ?? 'You will pick a model next.'} We will suggest files that fit.
                </p>
              )}
            </div>
          )}

          {step === 2 && (
            <div className="mx-auto w-full max-w-[60ch]">
              <h1 id="onboarding-heading" ref={headingRef} tabIndex={-1} className={`${H1_BASE} text-[27px] leading-[1.18]`}>
                {savedCount > 0 ? 'You’re ready.' : 'One more step: add a model.'}
              </h1>
              <dl className="mt-6 border-t border-hairline">
                <SummaryRow done={savedCount > 0} label="Provider keys" value={savedCount > 0 ? PROVIDERS.filter((p) => saved[p.id]).map((p) => p.name).join(', ') : 'None connected'} />
                <SummaryRow done={false} label="Local models" value={savedCount > 0 && path !== 'local' ? 'Add one any time from Models' : 'Not downloaded yet'} />
                <SummaryRow done label="Key storage" value="Encrypted on this computer" />
              </dl>
              <p className="mt-6 text-[14px] leading-relaxed text-ink-muted">
                {savedCount > 0
                  ? 'Open a project folder to hand the agent a task, or start a chat.'
                  : 'The agent and chat need a model on this computer. We will suggest ones that fit.'}
              </p>
            </div>
          )}
        </main>

        <footer className="flex shrink-0 flex-wrap items-center gap-3 border-t border-hairline px-8 py-4 sm:px-10">
          {step === 0 && (
            <>
              <button type="button" onClick={() => setStep(1)} className={`${PRIMARY_BTN} h-11 px-6 text-[14px]`}>
                Get started
              </button>
            </>
          )}
          {step === 1 && (
            <>
              <button type="button" onClick={() => setStep(2)} disabled={!canContinue} className={PRIMARY_BTN}>
                Continue
              </button>
              <button type="button" onClick={() => setStep(0)} className={QUIET_BTN}>
                Back
              </button>
              {!canContinue && <span className="text-[12.5px] text-ink-muted">Choose an option, or skip setup.</span>}
            </>
          )}
          {step === 2 && (
            <>
              {savedCount > 0 ? (
                <button type="button" onClick={() => finish()} className={`${PRIMARY_BTN} h-11 px-6 text-[14px]`}>
                  Open Studio
                </button>
              ) : (
                <>
                  <button type="button" onClick={() => finish({ openWizard: true })} className={`${PRIMARY_BTN} h-11 px-6 text-[14px]`}>
                    Add a model
                  </button>
                  <button type="button" onClick={() => finish()} className={QUIET_BTN}>
                    Open Studio
                  </button>
                </>
              )}
              <button type="button" onClick={() => setStep(1)} className={QUIET_BTN}>
                Back
              </button>
            </>
          )}
        </footer>
      </div>
    </div>
  );
}

function StepProgress({ step }: { step: Step }) {
  return (
    <div className="mb-7" role="group" aria-label={`Step ${step + 1} of 3`}>
      <div className="flex items-center gap-3">
        <span className="shrink-0 text-[12px] font-medium tabular-nums text-ink-muted">Step {step + 1} of 3</span>
        <div className="flex flex-1 gap-1.5" aria-hidden="true">
          {[0, 1, 2].map((index) => (
            <span key={index} className={`h-px flex-1 ${index <= step ? 'bg-crail' : 'bg-hairline'}`} />
          ))}
        </div>
      </div>
    </div>
  );
}

function ChoiceRow({ checked, onSelect, title, detail }: { checked: boolean; onSelect: () => void; title: string; detail: string }): ReactNode {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={checked}
      onClick={onSelect}
      className={`flex w-full items-start gap-3.5 border-b border-hairline px-1 py-3.5 text-left transition-colors last:border-b-0 focus-visible:outline focus-visible:outline-2 focus-visible:outline-coral ${
        checked ? 'bg-canvas-elevated' : 'hover:bg-canvas-raised'
      }`}
    >
      <span className="min-w-0 flex-1">
        <span className="block text-[14.5px] font-medium text-ink">{title}</span>
        <span className="mt-1 block text-[13px] leading-relaxed text-ink-muted">{detail}</span>
      </span>
      <span
        className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${checked ? 'border-accent-crail bg-accent-crail' : 'border-hairline-strong'}`}
        aria-hidden="true"
      >
        {checked && (
          <svg className="h-2.5 w-2.5 text-accent-ink" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={3.2} strokeLinecap="round" strokeLinejoin="round">
            <path d="M5 12.5l4.5 4.5L19 7.5" />
          </svg>
        )}
      </span>
    </button>
  );
}

function SummaryRow({ label, value, done }: { label: string; value: string; done: boolean }): ReactNode {
  return (
    <div className="flex items-center gap-3 border-b border-hairline py-3 text-[13.5px]">
      <svg
        className={`h-4 w-4 shrink-0 ${done ? 'text-signal' : 'text-ink-faint'}`}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth={done ? 2.2 : 1.4}
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        {done ? <path d="M5 12.5l4.5 4.5L19 7.5" /> : <circle cx="12" cy="12" r="7.5" />}
      </svg>
      <dt className="text-ink-muted">{label}</dt>
      <dd className="ml-auto text-right text-ink">{value}</dd>
    </div>
  );
}
