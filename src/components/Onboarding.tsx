import { useEffect, useRef, useState, type ReactNode } from 'react';
import { invokeUnpinned } from '../lib/tauriInvoke';
import { useAppStore } from '../store/appStore';
import { formatGb, fitRungs, largestFit, memoryBudget } from '../lib/machineFit';
import type { HardwareInfo } from '../lib/types';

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
  'rounded-[10px] bg-[#f7a41d] px-5 py-2.5 text-[13px] font-medium text-[#1b1203] transition-colors hover:bg-[#e0920f] disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#ffc15e]';
const QUIET_BTN =
  'rounded-[10px] px-3 py-2.5 text-[13px] text-[#8d9cac] transition-colors hover:text-[#eef3f8] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#f7a41d]';
const H1_BASE = 'font-display text-[#eef3f8] outline-none focus-visible:shadow-none';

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
      // Keep clear of the window chrome: top-10 leaves the title bar draggable,
      // the 8px inset leaves the undecorated-window resize borders reachable.
      className="fixed top-10 left-2 right-2 bottom-2 z-[100] flex flex-col overflow-hidden rounded-xl bg-[#0b1118] text-[#d6dfe9]"
    >
      <header className="flex items-center justify-end px-8 py-4">
        <button type="button" onClick={() => finish()} className={QUIET_BTN}>
          Skip setup
        </button>
      </header>

      <main className="flex min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-[560px] flex-col justify-center px-8 pb-16">
          <StepMarker step={step} />

          {step === 0 && (
            <div>
              <h1 id="onboarding-heading" ref={headingRef} tabIndex={-1} className={`${H1_BASE} text-[40px] leading-[1.08]`}>
                Run open models on your own computer.
              </h1>
              <p className="mt-4 text-[15px] leading-relaxed text-[#8d9cac]">
                Download open-source models and run them locally, then hand coding tasks to an agent that works inside your project folders. Nothing leaves this computer unless you connect a provider.
              </p>
              {machineLine && (
                <p className="mt-6 border-l-2 border-[#f7a41d] pl-4 text-[13px] leading-relaxed text-[#d6dfe9]">
                  <span className="text-[#8d9cac]">This computer: </span>
                  {machineLine}
                </p>
              )}
              <div className="mt-10 flex items-center gap-3">
                <button type="button" onClick={() => setStep(1)} className={PRIMARY_BTN}>
                  Get started
                </button>
                <span className="text-[13px] text-[#627181]">Takes about a minute.</span>
              </div>
            </div>
          )}

          {step === 1 && (
            <div>
              <h1 id="onboarding-heading" ref={headingRef} tabIndex={-1} className={`${H1_BASE} text-[32px] leading-[1.1]`}>
                How do you want to run models?
              </h1>
              <p className="mt-3 text-[14px] leading-relaxed text-[#8d9cac]">You can change this any time in Settings.</p>

              <div role="radiogroup" aria-label="Where models run" className="mt-6 border-y border-[rgba(214,228,243,0.07)]">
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
                  last
                />
              </div>

              {path === 'provider' && (
                <div className="mt-6">
                  <div role="radiogroup" aria-label="Provider" className="flex flex-wrap gap-2">
                    {PROVIDERS.map((p) => {
                      const active = provider === p.id;
                      return (
                        <button
                          key={p.id}
                          type="button"
                          role="radio"
                          aria-checked={active}
                          onClick={() => { setProvider(p.id); setProviderKey(''); setError(null); setNotice(null); }}
                          className={`rounded-md border px-3 py-1.5 text-[13px] transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#f7a41d] ${
                            active ? 'border-[#f7a41d] bg-[#f7a41d]/10 text-[#eef3f8]' : 'border-[rgba(214,228,243,0.12)] text-[#8d9cac] hover:text-[#eef3f8]'
                          }`}
                        >
                          {p.name}
                          {saved[p.id] && <span className="ml-2 text-[11px] text-[#5fd3b3]">connected</span>}
                        </button>
                      );
                    })}
                  </div>
                  <label htmlFor="onboarding-key" className="mt-5 block text-[13px] font-medium text-[#d6dfe9]">
                    {currentProvider.name} API key
                  </label>
                  <div className="mt-2 flex gap-2">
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
                      className="min-w-0 flex-1 rounded-md border border-[rgba(214,228,243,0.12)] bg-[#070b10] px-3.5 py-2.5 font-mono text-[13px] text-[#eef3f8] placeholder-[#3e4a59] focus:border-[#f7a41d]/70 focus:outline-none"
                    />
                    <button type="button" onClick={() => void saveKey()} disabled={checking || !providerKey.trim()} className={PRIMARY_BTN}>
                      {checking ? 'Checking…' : 'Save key'}
                    </button>
                  </div>
                  {error && <p id="onboarding-key-error" role="alert" className="mt-2 text-[13px] leading-relaxed text-[#e07070]">{error}</p>}
                  {notice && <p role="status" className="mt-2 text-[13px] leading-relaxed text-[#e6d25a]">{notice}</p>}
                  {!error && !notice && saved[provider] === 'verified' && (
                    <p role="status" className="mt-2 text-[13px] text-[#5fd3b3]">{currentProvider.name} key verified and saved.</p>
                  )}
                </div>
              )}

              {path === 'local' && (
                <p className="mt-6 text-[13px] leading-relaxed text-[#8d9cac]">
                  {machineLine ?? 'You will pick a model next.'} We will suggest files that fit.
                </p>
              )}

              <div className="mt-10 flex items-center gap-3">
                <button type="button" onClick={() => setStep(2)} disabled={!canContinue} className={PRIMARY_BTN}>
                  Continue
                </button>
                <button type="button" onClick={() => setStep(0)} className={QUIET_BTN}>
                  Back
                </button>
                {!canContinue && <span className="text-[13px] text-[#627181]">Choose an option, or skip setup.</span>}
              </div>
            </div>
          )}

          {step === 2 && (
            <div>
              <h1 id="onboarding-heading" ref={headingRef} tabIndex={-1} className={`${H1_BASE} text-[32px] leading-[1.1]`}>
                {savedCount > 0 ? 'You’re ready.' : 'One more step: add a model.'}
              </h1>
              <dl className="mt-6 text-[13px]">
                <SummaryRow label="Provider keys" value={savedCount > 0 ? PROVIDERS.filter((p) => saved[p.id]).map((p) => p.name).join(', ') : 'None connected'} />
                <SummaryRow label="Local models" value={savedCount > 0 && path !== 'local' ? 'Add one any time from Models' : 'Not downloaded yet'} />
                <SummaryRow label="Key storage" value="Encrypted on this computer" last />
              </dl>
              <p className="mt-6 text-[14px] leading-relaxed text-[#8d9cac]">
                {savedCount > 0
                  ? 'Open a project folder to hand the agent a task, or start a chat.'
                  : 'The agent and chat need a model on this computer. We will suggest ones that fit.'}
              </p>
              <div className="mt-10 flex items-center gap-3">
                {savedCount > 0 ? (
                  <button type="button" onClick={() => finish()} className={PRIMARY_BTN}>
                    Open Studio
                  </button>
                ) : (
                  <>
                    <button type="button" onClick={() => finish({ openWizard: true })} className={PRIMARY_BTN}>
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
      </main>
    </div>
  );
}

function StepMarker({ step }: { step: Step }) {
  return (
    <div className="mb-8 flex items-center gap-3">
      <div className="flex gap-1.5" aria-hidden="true">
        {[0, 1, 2].map((i) => (
          <span key={i} className={`h-1 w-8 rounded-full ${i <= step ? 'bg-[#f7a41d]' : 'bg-[#243040]'}`} />
        ))}
      </div>
      <span className="text-[12px] text-[#627181]">Step {step + 1} of 3</span>
    </div>
  );
}

function ChoiceRow({ checked, onSelect, title, detail, last }: { checked: boolean; onSelect: () => void; title: string; detail: string; last?: boolean }): ReactNode {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={checked}
      onClick={onSelect}
      className={`flex w-full items-start gap-3.5 px-1 py-4 text-left transition-colors hover:bg-[rgba(214,228,243,0.03)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#f7a41d] ${last ? '' : 'border-b border-[rgba(214,228,243,0.07)]'}`}
    >
      <span className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${checked ? 'border-[#f7a41d]' : 'border-[rgba(214,228,243,0.25)]'}`} aria-hidden="true">
        {checked && <span className="h-2 w-2 rounded-full bg-[#f7a41d]" />}
      </span>
      <span>
        <span className="block text-[14px] font-medium text-[#eef3f8]">{title}</span>
        <span className="mt-0.5 block text-[13px] leading-relaxed text-[#8d9cac]">{detail}</span>
      </span>
    </button>
  );
}

function SummaryRow({ label, value, last }: { label: string; value: string; last?: boolean }) {
  return (
    <div className={`flex items-baseline justify-between gap-6 border-t border-[rgba(214,228,243,0.07)] py-2.5 ${last ? 'border-b' : ''}`}>
      <dt className="text-[#8d9cac]">{label}</dt>
      <dd className="text-right text-[#d6dfe9]">{value}</dd>
    </div>
  );
}
