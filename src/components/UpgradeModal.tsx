import { useEffect, useRef, useState } from 'react';
import { MetalFx } from 'metal-fx';
import { useAppStore } from '../store/appStore';
import { getWhopCheckoutUrl } from '../lib/tauri';
import { openExternalUrl } from '../lib/coding/tauri';
import {
  FEATURE_COPY,
  PLAN_INCLUDES,
  PLAN_LABEL,
  SETTINGS_TAB_HANDOFF_KEY,
  checkoutTierFor,
  parseTier,
  planNeededFor,
} from '../lib/licenseState';
import { Button, CheckIcon, Notice, errorMessage, usePrefersReducedMotion } from './settings/SettingsKit';
import { SUPPORT_EMAIL } from './LicenseActivation';

export function openSettingsTab(tab: string): void {
  try {
    sessionStorage.setItem(SETTINGS_TAB_HANDOFF_KEY, tab);
  } catch {
    // Storage can be unavailable; Settings then opens on General.
  }
  window.dispatchEvent(new CustomEvent('navigate-to-settings'));
}

export function UpgradeModal() {
  const showUpgradeBanner = useAppStore((s) => s.showUpgradeBanner);
  const upgradeBannerFeature = useAppStore((s) => s.upgradeBannerFeature);
  const dismissUpgradeBanner = useAppStore((s) => s.dismissUpgradeBanner);
  const licenseTier = useAppStore((s) => s.licenseTier);
  const reduceMotion = usePrefersReducedMotion();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);

  const feature = upgradeBannerFeature ? FEATURE_COPY[upgradeBannerFeature] : undefined;
  const needed = planNeededFor(upgradeBannerFeature);
  const current = parseTier(licenseTier);

  useEffect(() => {
    if (!showUpgradeBanner) return;
    setError(null);
    setBusy(false);
    const root = dialogRef.current;
    const focusables = () =>
      Array.from(root?.querySelectorAll<HTMLElement>('button:not([disabled]), a[href]') ?? []);
    focusables()[0]?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        dismissUpgradeBanner();
        return;
      }
      if (e.key !== 'Tab') return;
      const items = focusables();
      if (items.length === 0) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [showUpgradeBanner, dismissUpgradeBanner]);

  if (!showUpgradeBanner) return null;

  const handleUpgrade = async () => {
    setBusy(true);
    setError(null);
    try {
      const url = await getWhopCheckoutUrl(checkoutTierFor(needed));
      if (!url) throw new Error('No checkout link is configured');
      openExternalUrl(url);
    } catch (e) {
      setError(`Couldn’t open checkout: ${errorMessage(e)}. Email ${SUPPORT_EMAIL} and we’ll send you a link.`);
    } finally {
      setBusy(false);
    }
  };

  const handleEnterKey = () => {
    dismissUpgradeBanner();
    openSettingsTab('team');
  };

  const ctaLabel = busy ? 'Opening checkout…' : needed === 'enterprise' ? 'Contact sales' : `Upgrade to ${PLAN_LABEL[needed]}`;

  return (
    <div
      className="fixed bottom-2 left-2 right-2 top-10 z-50 flex items-center justify-center rounded-[14px] bg-black/60 p-4 backdrop-blur-sm"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) dismissUpgradeBanner();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="upgrade-title"
        aria-describedby="upgrade-desc"
        className="w-full max-w-[460px] rounded-[14px] border border-[rgba(214,228,243,0.12)] bg-[#151e27] p-6 shadow-2xl"
      >
        <h2 id="upgrade-title" className="font-display text-[20px] leading-tight tracking-display text-[#eef3f8]">
          {feature?.title ?? `This feature needs the ${PLAN_LABEL[needed]} plan`}
        </h2>
        <p id="upgrade-desc" className="mt-2 text-[13px] leading-relaxed text-[#8d9cac]">
          {feature?.desc ?? 'Your current plan doesn’t include it. Upgrade, or enter a license key if you already have one.'}
        </p>

        <div className="mt-5">
          <p className="text-[12px] font-medium text-[#d6dfe9]">
            {PLAN_LABEL[needed]} includes <span className="font-normal text-[#627181]">· you’re on {PLAN_LABEL[current]}</span>
          </p>
          <ul className="mt-2 space-y-1.5">
            {PLAN_INCLUDES[needed].slice(0, 5).map((line) => (
              <li key={line} className="flex items-start gap-2 text-[13px] text-[#d6dfe9]">
                <CheckIcon className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#5fd3b3]" />
                {line}
              </li>
            ))}
          </ul>
        </div>

        {error && (
          <div className="mt-4">
            <Notice tone="danger" title="Checkout didn’t open">
              {error}
            </Notice>
          </div>
        )}

        <div className="mt-6 flex flex-wrap items-center gap-3">
          <MetalFx preset="chromatic" strength={0.9} paused={reduceMotion} disableGlow={reduceMotion}>
            <button
              type="button"
              onClick={() => void handleUpgrade()}
              disabled={busy}
              className="inline-flex h-10 items-center justify-center rounded-full border border-[rgba(247,164,29,0.55)] bg-[#1c2733] px-6 text-[13px] font-semibold text-[#eef3f8] disabled:cursor-wait disabled:opacity-70"
            >
              {ctaLabel}
            </button>
          </MetalFx>
          <Button variant="secondary" onClick={handleEnterKey}>
            I have a license key
          </Button>
          <Button variant="ghost" onClick={dismissUpgradeBanner}>
            Not now
          </Button>
        </div>
      </div>
    </div>
  );
}
