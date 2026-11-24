import { useEffect, useRef, useState, type ReactNode } from 'react';
import { invokeUnpinned } from '../lib/tauriInvoke';
import { useAppStore } from '../store/appStore';
import { formatGb, fitRungs, largestFit, memoryBudget } from '../lib/machineFit';
import type { HardwareInfo } from '../lib/types';
import { BrandMark } from './brand/BrandMark';

/**
 * First-run setup: welcome, connect a provider key or choose local models,
 * ready. Shows once (localStorage flag) until finished or skipped.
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

interface OnboardingProps {
  onFinished: () => void;
  hasProviderKey: boolean;
}

type ProviderId = 'openrouter' | 'claude' | 'openai';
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
  'btn-ghost px-3.5 py-2.5 text-[13.5px] focus-visible:outline focus-visible:outline-2 focus-visible:outline-coral';
const H1_BASE = 'font-display text-ink outline-none focus-visible:shadow-none';

export function Onboarding({ onFinished, hasProviderKey }: OnboardingProps) {
  const setOpenRouterApiKey = useAppStore((s) => s.setOpenRouterApiKey);
  const setClaudeApiKey = useAppStore((s) => s.setClaudeApiKey);
  const setOpenAiApiKey = useAppStore((s) => s.setOpenAiApiKey);
  const setWizardProvider = useAppStore((s) => s.setWizardProvider);
  const setOpenRouterModel = useAppStore((s) => s.setOpenRouterModel);
  const storedHardware = useAppStore((s) => s.hardwareInfo);

  const [step, setStep] = useState<Step>(0);
  const [path, setPath] = useState<Path | null>(null);
  const [provider, setProvider] = useState<ProviderId>('openrouter');
  const [providerKey, setProviderKey] = useState('');
  const [saved, setSaved] = useState<Partial<Record<ProviderId, 'verified' | 'unverified'>>>(
    () => (hasProviderKey ? { openrouter: 'verified' } : {}),
  );
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [hardware, setHardware] = useState<HardwareInfo | null>(storedHardware);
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

  // Move focus to the new step's heading so keyboard and screen-reader users
  // land on the content that just changed.
  useEffect(() => {
    headingRef.current?.focus();
  }, [step]);

  const finish = (opts?: { openWizard?: boolean }) => {
    markOnboardingDone();
    if (opts?.openWizard) {
      try { sessionStorage.setItem(OPEN_WIZARD_FLAG, '1'); } catch { /* storage unavailable */ }
      window.dispatchEvent(new CustomEvent('navigate-to-library'));
    }
    onFinished();
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        markOnboardingDone();
        onFinished();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onFinished]);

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
      role="dialog"
      aria-modal="true"
      aria-labelledby="onboarding-heading"
      className="fixed inset-0 z-[100] overflow-y-auto bg-[var(--scrim)]"
    >
      <div className="flex min-h-full items-center justify-center p-4 sm:p-6">
        <div className="flex max-h-[calc(100vh-48px)] w-full max-w-[720px] flex-col overflow-hidden rounded-2xl border border-hairline-strong bg-canvas-surface text-ink-soft shadow-glow">
      <header className="relative z-10 flex items-center justify-between px-8 py-5">
        <div className="flex items-center gap-2.5">
          <BrandMark size={22} />
          <span className="text-[13px] font-medium text-ink-muted">OpenLLM Studio</span>
        </div>
        <button type="button" onClick={() => finish()} className="btn-ghost focus-visible:outline focus-visible:outline-2 focus-visible:outline-coral">
          Skip setup
        </button>
      </header>

      <main className="relative z-10 flex min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto my-auto w-full max-w-[640px] px-6 pb-12">
          <div className="panel p-8 sm:p-10">
            <StepMarker step={step} />

            {step === 0 && (
              <div>
                <h1 id="onboarding-heading" ref={headingRef} tabIndex={-1} className={`${H1_BASE} text-[42px] leading-[1.06]`}>
                  Run open models on your own computer.
                </h1>
                <p className="mt-4 text-[15.5px] leading-relaxed text-ink-muted">
                  Download open-source models and run them locally, then hand coding tasks to an agent that works inside your project folders. Nothing leaves this computer unless you connect a provider.
                </p>
                {machineLine && (
                  <div className="panel-warm mt-6 flex items-start gap-3.5 p-4">
                    <span className="icon-tile icon-tile-coral">
                      <svg className="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <rect x="7" y="7" width="10" height="10" rx="2" />
                        <path d="M9.5 3.5v3.5M14.5 3.5v3.5M9.5 17v3.5M14.5 17v3.5M3.5 9.5H7M3.5 14.5H7M17 9.5h3.5M17 14.5h3.5" />
                      </svg>
                    </span>
                    <p className="pt-0.5 text-[14px] leading-relaxed text-ink-soft">
                      <span className="text-ink-muted">This computer: </span>
                      {machineLine}
                    </p>
                  </div>
                )}
                <div className="mt-8 flex flex-wrap items-center gap-4">
                  <button type="button" onClick={() => setStep(1)} className={`${PRIMARY_BTN} h-12 px-7 text-[14.5px]`}>
                    Get started
                  </button>
                  <span className="text-[13px] text-ink-muted">Takes about a minute.</span>
                </div>
              </div>
            )}

            {step === 1 && (
              <div>
                <h1 id="onboarding-heading" ref={headingRef} tabIndex={-1} className={`${H1_BASE} text-[34px] leading-[1.1]`}>
                  How do you want to run models?
                </h1>
                <p className="mt-3 text-[14.5px] leading-relaxed text-ink-muted">You can change this any time in Settings.</p>

                <div role="radiogroup" aria-label="Where models run" className="mt-6 space-y-3">
                  <ChoiceRow
                    checked={path === 'provider'}
                    onSelect={() => { setPath('provider'); setError(null); }}
                    title="Use a provider key"
                    detail="Connect OpenRouter, Anthropic or OpenAI. Keys are stored encrypted on this computer."
                    icon={<path d="M15.5 8.5h.01M21 9a5 5 0 0 1-6.2 4.85L12 16.7H9.5V19H7v2.5H3.5v-3.4l6.6-6.6A5 5 0 1 1 21 9Z" />}
                  />
                  <ChoiceRow
                    checked={path === 'local'}
                    onSelect={() => { setPath('local'); setError(null); }}
                    title="Run a local model"
                    detail="Download an open model and run it with llama.cpp. Prompts and code stay on this computer."
                    icon={<><rect x="7" y="7" width="10" height="10" rx="2" /><path d="M9.5 3.5v3.5M14.5 3.5v3.5M9.5 17v3.5M14.5 17v3.5M3.5 9.5H7M3.5 14.5H7M17 9.5h3.5M17 14.5h3.5" /></>}
                  />
                </div>

                {path === 'provider' && (
                  <div className="panel-quiet mt-5 p-5">
                    <div role="radiogroup" aria-label="Provider" className="seg">
                      {PROVIDERS.map((p) => (
                        <button
                          key={p.id}
                          type="button"
                          role="radio"
                          aria-checked={provider === p.id}
                          onClick={() => { setProvider(p.id); setProviderKey(''); setError(null); setNotice(null); }}
                          className="seg-item focus-visible:outline focus-visible:outline-2 focus-visible:outline-coral"
                        >
                          {p.name}
                          {saved[p.id] && <span className="text-[12px] text-signal">connected</span>}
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
                  <p className="panel-quiet mt-5 px-5 py-4 text-[13.5px] leading-relaxed text-ink-muted">
                    {machineLine ?? 'You will pick a model next.'} We will suggest files that fit.
                  </p>
                )}

                <div className="mt-8 flex flex-wrap items-center gap-3">
                  <button type="button" onClick={() => setStep(2)} disabled={!canContinue} className={PRIMARY_BTN}>
                    Continue
                  </button>
                  <button type="button" onClick={() => setStep(0)} className={QUIET_BTN}>
                    Back
                  </button>
                  {!canContinue && <span className="text-[13px] text-ink-muted">Choose an option, or skip setup.</span>}
                </div>
              </div>
            )}

            {step === 2 && (
              <div>
                <h1 id="onboarding-heading" ref={headingRef} tabIndex={-1} className={`${H1_BASE} text-[34px] leading-[1.1]`}>
                  {savedCount > 0 ? 'You’re ready.' : 'One more step: add a model.'}
                </h1>
                <dl className="mt-6 space-y-2.5 text-[13.5px]">
                  <SummaryRow done={savedCount > 0} label="Provider keys" value={savedCount > 0 ? PROVIDERS.filter((p) => saved[p.id]).map((p) => p.name).join(', ') : 'None connected'} />
                  <SummaryRow done={false} label="Local models" value={savedCount > 0 && path !== 'local' ? 'Add one any time from Models' : 'Not downloaded yet'} />
                  <SummaryRow done label="Key storage" value="Encrypted on this computer" />
                </dl>
                <p className="mt-6 text-[14.5px] leading-relaxed text-ink-muted">
                  {savedCount > 0
                    ? 'Open a project folder to hand the agent a task, or start a chat.'
                    : 'The agent and chat need a model on this computer. We will suggest ones that fit.'}
                </p>
                <div className="mt-8 flex flex-wrap items-center gap-3">
                  {savedCount > 0 ? (
                    <button type="button" onClick={() => finish()} className={`${PRIMARY_BTN} h-12 px-7 text-[14.5px]`}>
                      Open Studio
                    </button>
                  ) : (
                    <>
                      <button type="button" onClick={() => finish({ openWizard: true })} className={`${PRIMARY_BTN} h-12 px-7 text-[14.5px]`}>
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
                </div>
              </div>
            )}
          </div>
        </div>
      </main>
        </div>
      </div>
    </div>
  );
}

function StepMarker({ step }: { step: Step }) {
  return (
    <div className="mb-7 flex items-center gap-3">
      <div className="flex gap-1.5" aria-hidden="true">
        {[0, 1, 2].map((i) => (
          <span key={i} className={`h-1.5 w-9 rounded-full transition-colors ${i <= step ? 'bg-coral shadow-[0_0_10px_coral-tint]' : 'bg-canvas-hairline'}`} />
        ))}
      </div>
      <span className="text-[13px] text-ink-muted">Step {step + 1} of 3</span>
    </div>
  );
}

function ChoiceRow({ checked, onSelect, title, detail, icon }: { checked: boolean; onSelect: () => void; title: string; detail: string; icon: ReactNode }): ReactNode {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={checked}
      onClick={onSelect}
      className={`flex w-full items-start gap-4 rounded-2xl border p-4 text-left transition-[background-color,border-color,box-shadow] duration-150 focus-visible:outline focus-visible:outline-2 focus-visible:outline-coral ${
        checked
          ? 'border-coral-tint bg-coral-tint shadow-[0_0_0_3px_coral-tint]'
          : 'border-canvas-hairline bg-canvas-hairline hover:border-canvas-hairline-strong hover:bg-canvas-hairline'
      }`}
    >
      <span className={`icon-tile ${checked ? 'icon-tile-coral' : ''}`}>
        <svg className="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          {icon}
        </svg>
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-[15px] font-medium text-ink">{title}</span>
        <span className="mt-1 block text-[13.5px] leading-relaxed text-ink-muted">{detail}</span>
      </span>
      <span className={`mt-1 flex h-5 w-5 shrink-0 items-center justify-center rounded-full border transition-colors ${checked ? 'border-coral bg-coral' : 'border-hairline-strong'}`} aria-hidden="true">
        {checked && (
          <svg className="h-3 w-3 text-white" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={3.2} strokeLinecap="round" strokeLinejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>
        )}
      </span>
    </button>
  );
}

function SummaryRow({ label, value, done }: { label: string; value: string; done: boolean }) {
  return (
    <div className="panel-quiet flex items-center gap-3.5 px-4 py-3">
      <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full ${done ? 'bg-canvas-elevated text-signal' : 'bg-canvas-hairline text-ink-muted'}`} aria-hidden="true">
        {done ? (
          <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.4} strokeLinecap="round" strokeLinejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>
        ) : (
          <span className="h-1.5 w-1.5 rounded-full bg-current" />
        )}
      </span>
      <dt className="text-ink-muted">{label}</dt>
      <dd className="ml-auto text-right text-ink">{value}</dd>
    </div>
  );
}
