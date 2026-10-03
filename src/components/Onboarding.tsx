import { useState } from 'react';
import { invokeUnpinned } from '../lib/tauriInvoke';
import { useAppStore } from '../store/appStore';

/**
 * First-run onboarding — full-screen walkthrough in the VS Code / Cursor
 * style: left rail with the step list, large content panel, keyboard
 * navigation. Shows once (localStorage flag) until finished or skipped.
 * Same theme: dark warm surfaces, mono labels, #f7a41d accent.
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

interface OnboardingProps {
  onFinished: () => void;
  hasProviderKey: boolean;
  dbReady?: boolean;
}

const RECOMMENDED_MODELS = [
  {
    id: 'deepseek/deepseek-v4-flash-0731',
    name: 'DeepSeek V4 Flash',
    blurb: 'Best price/performance. Certified by our 13-task gauntlet.',
    tag: 'recommended',
  },
  {
    id: 'anthropic/claude-sonnet-4.5',
    name: 'Claude Sonnet 4.5',
    blurb: 'Frontier quality for hard, long-horizon tasks.',
    tag: 'premium',
  },
  {
    id: 'openai/gpt-5.1-codex',
    name: 'GPT-5.1 Codex',
    blurb: 'Strong agentic coding from OpenAI.',
    tag: 'premium',
  },
];

type StepId = 0 | 1 | 2 | 3;

const STEPS: Array<{ id: StepId; label: string; hint: string }> = [
  { id: 0, label: 'Welcome', hint: 'What OpenLLM Studio is' },
  { id: 1, label: 'Connect models', hint: 'OpenRouter key — encrypted, local' },
  { id: 2, label: 'Pick a model', hint: 'Recommended starting point' },
  { id: 3, label: 'Ready', hint: 'Open the Agent tab and build' },
];

export function Onboarding({ onFinished, hasProviderKey, dbReady = true }: OnboardingProps) {
  const setOpenRouterApiKey = useAppStore((s) => s.setOpenRouterApiKey);
  const setClaudeApiKey = useAppStore((s) => s.setClaudeApiKey);
  const setOpenAiApiKey = useAppStore((s) => s.setOpenAiApiKey);
  const [chosenProvider, setChosenProvider] = useState<'openrouter' | 'claude' | 'openai' | null>(null);
  const [providerKey, setProviderKey] = useState('');
  const [savedProviders, setSavedProviders] = useState<Set<string>>(
    () => new Set(hasProviderKey ? ['openrouter'] : []),
  );

  const PROVIDERS = [
    {
      id: 'openrouter' as const,
      name: 'OpenRouter',
      blurb: '400+ models behind one key — including our certified DeepSeek pick.',
      keyLabel: 'OpenRouter API key',
      placeholder: 'sk-or-v1-...',
    },
    {
      id: 'claude' as const,
      name: 'Anthropic',
      blurb: 'Claude Sonnet and Opus — frontier quality on hard tasks.',
      keyLabel: 'Anthropic API key',
      placeholder: 'sk-ant-...',
    },
    {
      id: 'openai' as const,
      name: 'OpenAI',
      blurb: 'GPT-5 family — strong agentic coding.',
      keyLabel: 'OpenAI API key',
      placeholder: 'sk-...',
    },
  ];

  const saveProviderKey = async () => {
    const trimmed = providerKey.trim();
    if (!trimmed || !chosenProvider) {
      setError('Paste the API key for the selected provider first.');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await invokeUnpinned('set_app_secret', { name: chosenProvider, value: trimmed });
      if (chosenProvider === 'openrouter') {
        setOpenRouterApiKey(trimmed);
        setWizardProvider('openrouter');
        setOpenRouterModel('deepseek/deepseek-v4-flash-0731');
      } else if (chosenProvider === 'claude') {
        setClaudeApiKey(trimmed);
        setWizardProvider('claude');
      } else {
        setOpenAiApiKey(trimmed);
        setWizardProvider('openai');
      }
      setSavedProviders((prev) => new Set(prev).add(chosenProvider));
      setProviderKey('');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const setWizardProvider = useAppStore((s) => s.setWizardProvider);
  const setOpenRouterModel = useAppStore((s) => s.setOpenRouterModel);

  const [step, setStep] = useState<StepId>(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pickedModel, setPickedModel] = useState<string | null>(null);

  const finish = () => {
    markOnboardingDone();
    onFinished();
  };

  const next = () => setStep((s) => Math.min(3, s + 1) as StepId);
  const back = () => setStep((s) => Math.max(0, s - 1) as StepId);



  const pickModel = (id: string) => {
    setPickedModel(id);
    setWizardProvider('openrouter');
    setOpenRouterModel(id);
  };

  const railButton = (target: StepId) => {
    if (target <= step) setStep(target);
  };

  return (
    // The overlay must never cover the window chrome: top-10 keeps the
    // title bar draggable, and the 8px inset on the other sides leaves the
    // undecorated-window resize borders reachable.
    <div className="fixed top-10 left-2 right-2 bottom-2 z-[100] flex rounded-xl overflow-hidden bg-[#0b1118] text-[#d6dfe9]">
      {/* ── Left rail ─────────────────────────────────────────────── */}
      <aside className="flex w-[300px] shrink-0 flex-col border-r border-[rgba(214,228,243,0.06)] bg-[#090e14]">
        <div className="flex items-center gap-3 px-6 pt-7 pb-5">
          <img src="/animation-logo.gif" alt="" className="h-9 w-9 rounded-lg object-contain" />
          <div>
            <div className="font-display text-[15px] tracking-display">OpenLLM Studio</div>
            <div className="text-[10px] uppercase tracking-[0.14em] text-[#627181]">setup</div>
          </div>
        </div>

        <nav className="mt-2 flex-1 px-3">
          {STEPS.map((s) => {
            const active = s.id === step;
            const complete = s.id < step;
            return (
              <button
                key={s.id}
                type="button"
                onClick={() => railButton(s.id)}
                className={`flex w-full items-start gap-3 rounded-xl px-3 py-3 text-left transition-colors ${
                  active ? 'bg-[rgba(247,164,29,0.1)]' : 'hover:bg-[rgba(214,228,243,0.04)]'
                }`}
              >
                <span
                  className={`mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full border text-[11px] font-mono ${
                    complete
                      ? 'border-[#f7a41d] bg-[#f7a41d] text-[#1b1203]'
                      : active
                        ? 'border-[#f7a41d] text-[#f7a41d]'
                        : 'border-[rgba(214,228,243,0.18)] text-[#627181]'
                  }`}
                >
                  {complete ? '✓' : s.id + 1}
                </span>
                <span>
                  <span className={`block text-[13px] ${active ? 'text-[#eef3f8]' : 'text-[#8d9cac]'}`}>{s.label}</span>
                  <span className="mt-0.5 block text-[11px] leading-snug text-[#627181]">{s.hint}</span>
                </span>
              </button>
            );
          })}
        </nav>

        <div className="border-t border-[rgba(214,228,243,0.06)] px-6 py-4">
          <div className="flex items-center gap-2 font-mono text-[11px]">
            <span className={`h-1.5 w-1.5 rounded-full ${dbReady ? 'bg-[#5fd3b3]' : 'bg-[#E07070]'}`} />
            <span className="text-[#627181]">{dbReady ? 'local database ready' : 'checking database…'}</span>
          </div>
          <button
            type="button"
            onClick={finish}
            className="mt-3 text-[11px] text-[#627181] hover:text-[#d6dfe9] transition-colors"
          >
            Skip setup — explore first
          </button>
        </div>
      </aside>

      {/* ── Content panel ─────────────────────────────────────────── */}
      <main className="relative flex min-w-0 flex-1 flex-col overflow-y-auto">
        <button
          type="button"
          onClick={finish}
          className="absolute right-6 top-6 rounded-lg px-3 py-1.5 text-[12px] text-[#627181] hover:bg-[rgba(214,228,243,0.05)] hover:text-[#d6dfe9] transition-colors"
        >
          Skip
        </button>

        <div className="mx-auto flex w-full max-w-[640px] flex-1 flex-col justify-center px-12 py-12">
          {step === 0 && (
            <div className="animate-fade-in-soft">
              <div className="text-[11px] font-mono uppercase tracking-[0.2em] text-[#f7a41d]">onboarding</div>
              <h1 className="mt-3 font-display text-[40px] leading-tight tracking-display">
                Your AI workspace,
                <br />
                <span className="text-[#8d9cac]">entirely on your machine.</span>
              </h1>
              <p className="mt-5 max-w-[520px] text-[14px] leading-relaxed text-[#8d9cac]">
                A terminal-native coding agent, model management, and a full local runtime —
                with your files, your keys, and nothing leaving this computer unless you connect a provider.
              </p>
              <div className="mt-8 grid grid-cols-3 gap-3">
                {[
                  ['Agent', 'Multi-step coding with tools, approvals, and verification'],
                  ['Models', 'Local runtimes or any provider through one key'],
                  ['Privacy', 'Local-first by default — cloud only when you choose'],
                ].map(([title, blurb]) => (
                  <div key={title} className="rounded-xl border border-[rgba(214,228,243,0.06)] bg-[#101820] p-4">
                    <div className="text-[12px] text-[#d6dfe9]">{title}</div>
                    <div className="mt-1.5 text-[11px] leading-snug text-[#627181]">{blurb}</div>
                  </div>
                ))}
              </div>
              <div className="mt-10 flex items-center gap-3">
                <button
                  type="button"
                  onClick={next}
                  className="rounded-xl bg-[#f7a41d] px-6 py-2.5 text-[13px] font-medium text-[#1b1203] hover:bg-[#e0920f] transition-colors"
                >
                  Get started →
                </button>
                <span className="font-mono text-[11px] text-[#627181]">takes under a minute</span>
              </div>
            </div>
          )}

          {step === 1 && (
            <div className="animate-fade-in-soft">
              <div className="text-[11px] font-mono uppercase tracking-[0.2em] text-[#f7a41d]">step 2</div>
              <h1 className="mt-3 font-display text-[32px] tracking-display">Connect your models</h1>
              <p className="mt-3 max-w-[520px] text-[14px] leading-relaxed text-[#8d9cac]">
                Optional — connect any provider you like, or skip entirely and use a local
                runtime. Keys are stored in the encrypted vault on this machine.
              </p>
              <div className="mt-6 grid grid-cols-2 gap-3">
                {PROVIDERS.map((p) => {
                  const active = chosenProvider === p.id;
                  const connected = savedProviders.has(p.id);
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => { setChosenProvider(p.id); setProviderKey(''); setError(null); }}
                      className={"rounded-xl border px-4 py-3 text-left transition-colors " +
                        (active
                          ? 'border-[#f7a41d] bg-[#f7a41d]/10'
                          : connected
                            ? 'border-[#5fd3b3]/40 bg-[#101820]'
                            : 'border-[rgba(214,228,243,0.08)] bg-[#101820] hover:border-[rgba(214,228,243,0.2)]')}
                    >
                      <span className="flex items-center justify-between text-[13px] text-[#d6dfe9]">
                        {p.name}
                        {connected && <span className="text-[10px] font-mono text-[#5fd3b3]">connected</span>}
                      </span>
                      <span className="mt-1 block text-[11px] text-[#627181]">{p.blurb}</span>
                    </button>
                  );
                })}
              </div>

              {chosenProvider && (
                <div className="mt-5 max-w-[520px]">
                  <label className="text-[11px] font-mono uppercase tracking-[0.14em] text-[#627181]">
                    {PROVIDERS.find((p) => p.id === chosenProvider)?.keyLabel}
                  </label>
                  <input
                    type="password"
                    value={providerKey}
                    onChange={(e) => setProviderKey(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter') void saveProviderKey(); }}
                    placeholder={PROVIDERS.find((p) => p.id === chosenProvider)?.placeholder}
                    autoFocus
                    className="mt-2 w-full rounded-xl border border-[rgba(214,228,243,0.1)] bg-[#090e14] px-4 py-3 font-mono text-[13px] text-[#d6dfe9] placeholder-[#3e4a59] outline-none focus:border-[#f7a41d]/60"
                  />
                  {error && <p className="mt-2 text-[12px] text-[#E07070]">{error}</p>}
                </div>
              )}

              <div className="mt-6 flex items-center gap-3">
                {chosenProvider && !savedProviders.has(chosenProvider) && (
                  <button
                    type="button"
                    onClick={() => void saveProviderKey()}
                    disabled={saving}
                    className="rounded-xl bg-[#f7a41d] px-6 py-2.5 text-[13px] font-medium text-[#1b1203] hover:bg-[#e0920f] transition-colors disabled:opacity-50"
                  >
                    {saving ? 'Saving…' : 'Connect'}
                  </button>
                )}
                <button
                  type="button"
                  onClick={next}
                  className="rounded-xl border border-[rgba(214,228,243,0.12)] px-6 py-2.5 text-[13px] text-[#d6dfe9] hover:bg-[rgba(214,228,243,0.05)] transition-colors"
                >
                  Continue →
                </button>
                <span className="font-mono text-[11px] text-[#627181]">optional — skip anytime</span>
              </div>
              <p className="mt-5 max-w-[520px] font-mono text-[11px] leading-relaxed text-[#627181]">
                prefer fully local? install a llama.cpp runtime from Models → binaries,
                and every token stays on this machine.
              </p>
            </div>
          )}

          {step === 2 && (
            <div className="animate-fade-in-soft">
              <div className="text-[11px] font-mono uppercase tracking-[0.2em] text-[#f7a41d]">step 3</div>
              <h1 className="mt-3 font-display text-[32px] tracking-display">Pick a starting model</h1>
              <p className="mt-3 max-w-[520px] text-[14px] leading-relaxed text-[#8d9cac]">
                You can switch any time from the model picker. {savedProviders.size > 0 ? 'These use your connected provider key(s).' : 'Connect a provider key first to use cloud models — or skip and pick later.'}
              </p>
              <div className="mt-6 space-y-3">
                {RECOMMENDED_MODELS.map((m) => {
                  const selected = pickedModel === m.id;
                  return (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => pickModel(m.id)}
                      disabled={savedProviders.size === 0}
                      className={`flex w-full items-center justify-between rounded-xl border px-5 py-4 text-left transition-colors disabled:opacity-40 ${
                        selected
                          ? 'border-[#f7a41d] bg-[#f7a41d]/10'
                          : 'border-[rgba(214,228,243,0.08)] bg-[#101820] hover:border-[rgba(214,228,243,0.2)]'
                      }`}
                    >
                      <span>
                        <span className="flex items-center gap-2 text-[14px] text-[#d6dfe9]">
                          {m.name}
                          <span className="rounded-full border border-[rgba(247,164,29,0.4)] px-2 py-0.5 text-[10px] font-mono uppercase tracking-wide text-[#f7a41d]">
                            {m.tag}
                          </span>
                        </span>
                        <span className="mt-1 block text-[12px] text-[#627181]">{m.blurb}</span>
                      </span>
                      {selected && (
                        <svg className="h-5 w-5 shrink-0 text-[#f7a41d]" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4">
                          <path d="M5 13l4 4L19 7" strokeLinecap="round" strokeLinejoin="round" />
                        </svg>
                      )}
                    </button>
                  );
                })}
              </div>
              <div className="mt-8 flex items-center gap-3">
                <button
                  type="button"
                  onClick={next}
                  className="rounded-xl bg-[#f7a41d] px-6 py-2.5 text-[13px] font-medium text-[#1b1203] hover:bg-[#e0920f] transition-colors"
                >
                  {pickedModel ? 'Continue →' : 'Skip — I’ll pick later →'}
                </button>
                <button
                  type="button"
                  onClick={back}
                  className="rounded-xl px-4 py-2.5 text-[12px] text-[#627181] hover:text-[#d6dfe9] transition-colors"
                >
                  ← Back
                </button>
              </div>
            </div>
          )}

          {step === 3 && (
            <div className="animate-fade-in-soft">
              <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-2xl bg-[#f7a41d]/15">
                <svg className="h-8 w-8 text-[#f7a41d]" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                  <path d="M5 13l4 4L19 7" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </div>
              <h1 className="mt-5 font-display text-[36px] tracking-display">Ready to build.</h1>
              <p className="mt-4 max-w-[520px] text-[14px] leading-relaxed text-[#8d9cac]">
                Open the <span className="text-[#d6dfe9]">Agent</span> tab, point it at a project folder,
                and describe what you want. It reads, edits, runs, and verifies — every change reviewable.
              </p>
              <div className="mt-8 space-y-2 font-mono text-[12px] text-[#627181]">
                <div><span className="text-[#8d9cac]">model</span> — {pickedModel ?? 'choose one in the picker'}</div>
                <div><span className="text-[#8d9cac]">key</span> — {savedProviders.size > 0 ? 'saved to encrypted vault' : 'not set (local runtime still works)'}</div>
                <div><span className="text-[#8d9cac]">database</span> — {dbReady ? 'ready' : 'checking…'}</div>
              </div>
              <button
                type="button"
                onClick={finish}
                className="mt-10 rounded-xl bg-[#f7a41d] px-8 py-3 text-[14px] font-medium text-[#1b1203] hover:bg-[#e0920f] transition-colors"
              >
                Open Studio →
              </button>
            </div>
          )}
        </div>

        {/* footer nav */}
        {step > 0 && (
          <div className="absolute bottom-6 left-12">
            <button
              type="button"
              onClick={back}
              className="rounded-lg px-3 py-1.5 text-[12px] text-[#627181] hover:bg-[rgba(214,228,243,0.05)] hover:text-[#d6dfe9] transition-colors"
            >
              ← Back
            </button>
          </div>
        )}
      </main>
    </div>
  );
}
