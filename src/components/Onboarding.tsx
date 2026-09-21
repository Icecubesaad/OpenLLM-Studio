import { useState } from 'react';
import { invokeUnpinned } from '../lib/tauriInvoke';
import { useAppStore } from '../store/appStore';

/**
 * First-run onboarding — full-screen walkthrough in the VS Code / Cursor
 * style: left rail with the step list, large content panel, keyboard
 * navigation. Shows once (localStorage flag) until finished or skipped.
 * Same theme: dark warm surfaces, mono labels, #C15F3C accent.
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
  const setWizardProvider = useAppStore((s) => s.setWizardProvider);
  const setOpenRouterModel = useAppStore((s) => s.setOpenRouterModel);

  const [step, setStep] = useState<StepId>(0);
  const [key, setKey] = useState('');
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(hasProviderKey);
  const [error, setError] = useState<string | null>(null);
  const [pickedModel, setPickedModel] = useState<string | null>(null);

  const finish = () => {
    markOnboardingDone();
    onFinished();
  };

  const next = () => setStep((s) => Math.min(3, s + 1) as StepId);
  const back = () => setStep((s) => Math.max(0, s - 1) as StepId);

  const saveKey = async () => {
    const trimmed = key.trim();
    if (!trimmed) {
      setError('Paste your OpenRouter key first (it starts with sk-or-).');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await invokeUnpinned('set_app_secret', { name: 'openrouter', value: trimmed });
      // Seed the store so the model picker lights up without waiting for the
      // next vault hydration pass.
      setOpenRouterApiKey(trimmed);
      setWizardProvider('openrouter');
      setSaved(true);
 next();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const pickModel = (id: string) => {
    setPickedModel(id);
    setWizardProvider('openrouter');
    setOpenRouterModel(id);
  };

  const railButton = (target: StepId) => {
    if (target <= step) setStep(target);
  };

  return (
    <div className="fixed inset-0 z-[100] flex bg-[#141413] text-[#e8e4dc]">
      {/* ── Left rail ─────────────────────────────────────────────── */}
      <aside className="flex w-[300px] shrink-0 flex-col border-r border-[rgba(250,249,245,0.06)] bg-[#111110]">
        <div className="flex items-center gap-3 px-6 pt-7 pb-5">
          <img src="/animation-logo.gif" alt="" className="h-9 w-9 rounded-lg object-contain" />
          <div>
            <div className="font-display text-[15px] tracking-display">OpenLLM Studio</div>
            <div className="text-[10px] uppercase tracking-[0.14em] text-[#6c6a64]">setup</div>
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
                  active ? 'bg-[rgba(193,95,60,0.1)]' : 'hover:bg-[rgba(250,249,245,0.04)]'
                }`}
              >
                <span
                  className={`mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full border text-[11px] font-mono ${
                    complete
                      ? 'border-[#C15F3C] bg-[#C15F3C] text-white'
                      : active
                        ? 'border-[#C15F3C] text-[#C15F3C]'
                        : 'border-[rgba(250,249,245,0.18)] text-[#6c6a64]'
                  }`}
                >
                  {complete ? '✓' : s.id + 1}
                </span>
                <span>
                  <span className={`block text-[13px] ${active ? 'text-[#faf9f5]' : 'text-[#a09d96]'}`}>{s.label}</span>
                  <span className="mt-0.5 block text-[11px] leading-snug text-[#6c6a64]">{s.hint}</span>
                </span>
              </button>
            );
          })}
        </nav>

        <div className="border-t border-[rgba(250,249,245,0.06)] px-6 py-4">
          <div className="flex items-center gap-2 font-mono text-[11px]">
            <span className={`h-1.5 w-1.5 rounded-full ${dbReady ? 'bg-[#7bbf7b]' : 'bg-[#E07070]'}`} />
            <span className="text-[#6c6a64]">{dbReady ? 'local database ready' : 'checking database…'}</span>
          </div>
          <button
            type="button"
            onClick={finish}
            className="mt-3 text-[11px] text-[#6c6a64] hover:text-[#e8e4dc] transition-colors"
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
          className="absolute right-6 top-6 rounded-lg px-3 py-1.5 text-[12px] text-[#6c6a64] hover:bg-[rgba(250,249,245,0.05)] hover:text-[#e8e4dc] transition-colors"
        >
          Skip
        </button>

        <div className="mx-auto flex w-full max-w-[640px] flex-1 flex-col justify-center px-12 py-12">
          {step === 0 && (
            <div className="animate-fade-in-soft">
              <div className="text-[11px] font-mono uppercase tracking-[0.2em] text-[#C15F3C]">onboarding</div>
              <h1 className="mt-3 font-display text-[40px] leading-tight tracking-display">
                Your AI workspace,
                <br />
                <span className="text-[#a09d96]">entirely on your machine.</span>
              </h1>
              <p className="mt-5 max-w-[520px] text-[14px] leading-relaxed text-[#a09d96]">
                A terminal-native coding agent, model management, and a full local runtime —
                with your files, your keys, and nothing leaving this computer unless you connect a provider.
              </p>
              <div className="mt-8 grid grid-cols-3 gap-3">
                {[
                  ['Agent', 'Multi-step coding with tools, approvals, and verification'],
                  ['Models', 'Local runtimes or any provider through one key'],
                  ['Privacy', 'Local-first by default — cloud only when you choose'],
                ].map(([title, blurb]) => (
                  <div key={title} className="rounded-xl border border-[rgba(250,249,245,0.06)] bg-[#1a1917] p-4">
                    <div className="text-[12px] text-[#e8e4dc]">{title}</div>
                    <div className="mt-1.5 text-[11px] leading-snug text-[#6c6a64]">{blurb}</div>
                  </div>
                ))}
              </div>
              <div className="mt-10 flex items-center gap-3">
                <button
                  type="button"
                  onClick={next}
                  className="rounded-xl bg-[#C15F3C] px-6 py-2.5 text-[13px] font-medium text-white hover:bg-[#A84E2F] transition-colors"
                >
                  Get started →
                </button>
                <span className="font-mono text-[11px] text-[#6c6a64]">takes under a minute</span>
              </div>
            </div>
          )}

          {step === 1 && (
            <div className="animate-fade-in-soft">
              <div className="text-[11px] font-mono uppercase tracking-[0.2em] text-[#C15F3C]">step 2</div>
              <h1 className="mt-3 font-display text-[32px] tracking-display">Connect your models</h1>
              <p className="mt-3 max-w-[520px] text-[14px] leading-relaxed text-[#a09d96]">
                One OpenRouter key unlocks every cloud model. It is stored in the encrypted
                vault on this machine — never in the repo, never in plaintext.
              </p>
              <input
                type="password"
                value={key}
                onChange={(e) => setKey(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') void saveKey(); }}
                placeholder="sk-or-v1-..."
                autoFocus
                className="mt-6 w-full max-w-[520px] rounded-xl border border-[rgba(250,249,245,0.1)] bg-[#111110] px-4 py-3 font-mono text-[13px] text-[#e8e4dc] placeholder-[#4a4843] outline-none focus:border-[#C15F3C]/60"
              />
              {error && <p className="mt-2 text-[12px] text-[#E07070]">{error}</p>}
              {saved && <p className="mt-2 text-[12px] text-[#7bbf7b]">✓ Key saved to the encrypted vault — cloud models are live.</p>}
              <div className="mt-6 flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => void saveKey()}
                  disabled={saving}
                  className="rounded-xl bg-[#C15F3C] px-6 py-2.5 text-[13px] font-medium text-white hover:bg-[#A84E2F] transition-colors disabled:opacity-50"
                >
                  {saving ? 'Saving…' : saved ? 'Key saved ✓' : 'Save key'}
                </button>
                <button
                  type="button"
                  onClick={next}
                  className="rounded-xl border border-[rgba(250,249,245,0.12)] px-6 py-2.5 text-[13px] text-[#e8e4dc] hover:bg-[rgba(250,249,245,0.05)] transition-colors"
                >
                  {saved ? 'Choose a model →' : 'Skip — decide later'}
                </button>
              </div>
              <p className="mt-5 max-w-[520px] font-mono text-[11px] leading-relaxed text-[#6c6a64]">
                prefer fully local? install a llama.cpp runtime from Models → binaries,
                and every token stays on this machine.
              </p>
            </div>
          )}

          {step === 2 && (
            <div className="animate-fade-in-soft">
              <div className="text-[11px] font-mono uppercase tracking-[0.2em] text-[#C15F3C]">step 3</div>
              <h1 className="mt-3 font-display text-[32px] tracking-display">Pick a starting model</h1>
              <p className="mt-3 max-w-[520px] text-[14px] leading-relaxed text-[#a09d96]">
                You can switch any time from the model picker. {saved ? 'These use your OpenRouter key.' : 'Connect a key first to use cloud models.'}
              </p>
              <div className="mt-6 space-y-3">
                {RECOMMENDED_MODELS.map((m) => {
                  const selected = pickedModel === m.id;
                  return (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => pickModel(m.id)}
                      disabled={!saved}
                      className={`flex w-full items-center justify-between rounded-xl border px-5 py-4 text-left transition-colors disabled:opacity-40 ${
                        selected
                          ? 'border-[#C15F3C] bg-[#C15F3C]/10'
                          : 'border-[rgba(250,249,245,0.08)] bg-[#1a1917] hover:border-[rgba(250,249,245,0.2)]'
                      }`}
                    >
                      <span>
                        <span className="flex items-center gap-2 text-[14px] text-[#e8e4dc]">
                          {m.name}
                          <span className="rounded-full border border-[rgba(193,95,60,0.4)] px-2 py-0.5 text-[10px] font-mono uppercase tracking-wide text-[#C15F3C]">
                            {m.tag}
                          </span>
                        </span>
                        <span className="mt-1 block text-[12px] text-[#6c6a64]">{m.blurb}</span>
                      </span>
                      {selected && (
                        <svg className="h-5 w-5 shrink-0 text-[#C15F3C]" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4">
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
                  className="rounded-xl bg-[#C15F3C] px-6 py-2.5 text-[13px] font-medium text-white hover:bg-[#A84E2F] transition-colors"
                >
                  {pickedModel ? 'Continue →' : 'Skip — I’ll pick later →'}
                </button>
                <button
                  type="button"
                  onClick={back}
                  className="rounded-xl px-4 py-2.5 text-[12px] text-[#6c6a64] hover:text-[#e8e4dc] transition-colors"
                >
                  ← Back
                </button>
              </div>
            </div>
          )}

          {step === 3 && (
            <div className="animate-fade-in-soft">
              <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-2xl bg-[#C15F3C]/15">
                <svg className="h-8 w-8 text-[#C15F3C]" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                  <path d="M5 13l4 4L19 7" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </div>
              <h1 className="mt-5 font-display text-[36px] tracking-display">Ready to build.</h1>
              <p className="mt-4 max-w-[520px] text-[14px] leading-relaxed text-[#a09d96]">
                Open the <span className="text-[#e8e4dc]">Agent</span> tab, point it at a project folder,
                and describe what you want. It reads, edits, runs, and verifies — every change reviewable.
              </p>
              <div className="mt-8 space-y-2 font-mono text-[12px] text-[#6c6a64]">
                <div><span className="text-[#a09d96]">model</span> — {pickedModel ?? 'choose one in the picker'}</div>
                <div><span className="text-[#a09d96]">key</span> — {saved ? 'saved to encrypted vault' : 'not set (local runtime still works)'}</div>
                <div><span className="text-[#a09d96]">database</span> — {dbReady ? 'ready' : 'checking…'}</div>
              </div>
              <button
                type="button"
                onClick={finish}
                className="mt-10 rounded-xl bg-[#C15F3C] px-8 py-3 text-[14px] font-medium text-white hover:bg-[#A84E2F] transition-colors"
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
              className="rounded-lg px-3 py-1.5 text-[12px] text-[#6c6a64] hover:bg-[rgba(250,249,245,0.05)] hover:text-[#e8e4dc] transition-colors"
            >
              ← Back
            </button>
          </div>
        )}
      </main>
    </div>
  );
}
