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
import { Button, CheckIcon, IconTile, Notice, errorMessage, usePrefersReducedMotion } from './settings/SettingsKit';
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
      className="fixed bottom-2 left-2 right-2 top-10 z-50 flex items-center justify-center overflow-y-auto rounded-[18px] bg-black/65 p-4 backdrop-blur-sm"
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
        className="panel-warm relative my-auto w-full max-w-[480px] !rounded-[24px] p-6 shadow-2xl sm:p-7"
      >
        <div className="flex items-center gap-3">
          <IconTile name="sparkle" size="lg" />
          <span className="chip chip-coral">{PLAN_LABEL[needed]} plan</span>
        </div>
        <h2 id="upgrade-title" className="mt-5 font-display text-[28px] leading-[1.1] tracking-display text-[#faf9f5]">
          {feature?.title ?? `This feature needs the ${PLAN_LABEL[needed]} plan`}
        </h2>
        <p id="upgrade-desc" className="mt-2.5 text-[14px] leading-relaxed text-[#a09d96]">
          {feature?.desc ?? 'Your current plan doesn’t include it. Upgrade, or enter a license key if you already have one.'}
        </p>

        <div className="mt-5 rounded-2xl border border-[rgba(250,249,245,0.07)] bg-[rgba(14,14,13,0.4)] p-4">
          <p className="text-[13px] font-medium text-[#e8e4dc]">
            {PLAN_LABEL[needed]} includes <span className="font-normal text-[#a09d96]">· you’re on {PLAN_LABEL[current]}</span>
          </p>
          <ul className="mt-3 space-y-2">
            {PLAN_INCLUDES[needed].slice(0, 5).map((line) => (
              <li key={line} className="flex items-start gap-2.5 text-[13.5px] text-[#e8e4dc]">
                <span className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-[rgba(122,192,144,0.15)]">
                  <CheckIcon className="h-3 w-3 text-[#7ac090]" />
                </span>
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
              className="inline-flex h-11 items-center justify-center rounded-full border border-[rgba(193,95,60,0.55)] bg-[#252320] px-6 text-[13.5px] font-semibold text-[#faf9f5] disabled:cursor-wait disabled:opacity-70"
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
