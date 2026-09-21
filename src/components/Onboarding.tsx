import { useState } from 'react';
import { invokeUnpinned } from '../lib/tauriInvoke';
import { useAppStore } from '../store/appStore';

/**
 * First-run onboarding. Shows once (localStorage flag) until a model provider
 * is connected or the user skips. Same theme as the app: dark warm surfaces,
 * mono labels, #C15F3C accent.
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
}

export function Onboarding({ onFinished, hasProviderKey }: OnboardingProps) {
  const [step, setStep] = useState(0);
  const [key, setKey] = useState('');
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(hasProviderKey);
  const [error, setError] = useState<string | null>(null);
  const setOpenRouterApiKey = useAppStore((s) => s.setOpenRouterApiKey);

  const finish = () => {
    markOnboardingDone();
    onFinished();
  };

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
      setSaved(true);
      setStep(2);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/70 backdrop-blur-sm">
      <div className="w-[520px] max-w-[92vw] rounded-2xl border border-[rgba(250,249,245,0.08)] bg-[#1a1917] shadow-2xl animate-fade-in-soft">
        {/* progress dots */}
        <div className="flex items-center justify-center gap-2 pt-6">
          {[0, 1, 2].map((s) => (
            <div
              key={s}
              className={`h-1.5 rounded-full transition-all duration-300 ${
                s === step ? 'w-8 bg-[#C15F3C]' : s < step ? 'w-3 bg-[#C15F3C]/60' : 'w-3 bg-[rgba(250,249,245,0.12)]'
              }`}
            />
          ))}
        </div>

        <div className="px-10 pb-8 pt-6 text-center">
          {step === 0 && (
            <>
              <img src="/animation-logo.gif" alt="" className="mx-auto w-16 h-16 rounded-xl object-contain" />
              <h1 className="mt-4 font-display text-2xl text-[#e8e4dc] tracking-display">Welcome to OpenLLM Studio</h1>
              <p className="mx-auto mt-3 max-w-[380px] text-[13px] leading-relaxed text-[#a09d96]">
                Your AI workspace that runs entirely on your machine. Connect a model provider now, or add one later in Settings.
              </p>
              <button
                type="button"
                onClick={() => setStep(1)}
                className="mt-6 w-full rounded-xl bg-[#C15F3C] px-4 py-2.5 text-[13px] font-medium text-white hover:bg-[#A84E2F] transition-colors"
              >
                Get started
              </button>
              <button
                type="button"
                onClick={finish}
                className="mt-2 w-full rounded-xl px-4 py-2 text-[12px] text-[#6c6a64] hover:text-[#e8e4dc] transition-colors"
              >
                Skip — explore first
              </button>
            </>
          )}

          {step === 1 && (
            <>
              <h1 className="font-display text-xl text-[#e8e4dc] tracking-display">Connect your models</h1>
              <p className="mx-auto mt-3 max-w-[400px] text-[13px] leading-relaxed text-[#a09d96]">
                Paste an OpenRouter API key to unlock cloud models. Your key is stored encrypted on this machine only.
              </p>
              <input
                type="password"
                value={key}
                onChange={(e) => setKey(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') void saveKey(); }}
                placeholder="sk-or-v1-..."
                autoFocus
                className="mt-5 w-full rounded-xl border border-[rgba(250,249,245,0.1)] bg-[#141413] px-4 py-2.5 font-mono text-[12px] text-[#e8e4dc] placeholder-[#4a4843] outline-none focus:border-[#C15F3C]/60"
              />
              {error && <p className="mt-2 text-left text-[11px] text-[#E07070]">{error}</p>}
              {saved && (
                <p className="mt-2 text-left text-[11px] text-[#7bbf7b]">Key saved — cloud models are live.</p>
              )}
              <button
                type="button"
                onClick={() => void saveKey()}
                disabled={saving}
                className="mt-4 w-full rounded-xl bg-[#C15F3C] px-4 py-2.5 text-[13px] font-medium text-white hover:bg-[#A84E2F] transition-colors disabled:opacity-50"
              >
                {saving ? 'Saving…' : 'Save key'}
              </button>
              <button
                type="button"
                onClick={() => { if (saved) { setStep(2); } else { finish(); } }}
                className="mt-2 w-full rounded-xl px-4 py-2 text-[12px] text-[#6c6a64] hover:text-[#e8e4dc] transition-colors"
              >
                {saved ? 'Continue' : 'Skip for now — use local runtime'}
              </button>
            </>
          )}

          {step === 2 && (
            <>
              <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-[#C15F3C]/15">
                <svg className="h-7 w-7 text-[#C15F3C]" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                  <path d="M5 13l4 4L19 7" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </div>
              <h1 className="mt-4 font-display text-xl text-[#e8e4dc] tracking-display">You're set</h1>
              <p className="mx-auto mt-3 max-w-[380px] text-[13px] leading-relaxed text-[#a09d96]">
                Open the <span className="text-[#e8e4dc]">Agent</span> tab to start working. Everything runs locally — your files, your keys, your machine.
              </p>
              <button
                type="button"
                onClick={finish}
                className="mt-6 w-full rounded-xl bg-[#C15F3C] px-4 py-2.5 text-[13px] font-medium text-white hover:bg-[#A84E2F] transition-colors"
              >
                Start building
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
