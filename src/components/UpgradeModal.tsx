import { useState } from 'react';
import { createPortal } from 'react-dom';
import { useAppStore } from '../store/appStore';
import { getWhopCheckoutUrl } from '../lib/tauri';
import { openExternalUrl } from '../lib/coding/tauri';
import {
  FEATURE_COPY,
  PLAN_INCLUDE_DETAILS,
  PLAN_INCLUDES,
  PLAN_LABEL,
  SETTINGS_TAB_HANDOFF_KEY,
  checkoutTierFor,
  parseTier,
  planNeededFor,
  planValueSummary,
} from '../lib/licenseState';
import { Button, CheckIcon, Notice, errorMessage, useModalShell } from './settings/SettingsKit';
import { SUPPORT_EMAIL } from './LicenseActivation';

export function openSettingsTab(tab: string): void {
  try {
    sessionStorage.setItem(SETTINGS_TAB_HANDOFF_KEY, tab);
  } catch {
    // Storage can be unavailable; Settings then opens on General.
  }
  window.dispatchEvent(new CustomEvent('navigate-to-settings'));
}

/**
 * A blocking decision: upgrade now, enter a key, or stay on the current plan.
 * One dialog, one job. Focus is moved in and trapped, Escape and backdrop
 * dismissal are blocked while checkout is opening, and focus returns on close.
 */
export function UpgradeModal() {
  const showUpgradeBanner = useAppStore((s) => s.showUpgradeBanner);
  const upgradeBannerFeature = useAppStore((s) => s.upgradeBannerFeature);
  const dismissUpgradeBanner = useAppStore((s) => s.dismissUpgradeBanner);
  const licenseTier = useAppStore((s) => s.licenseTier);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const feature = upgradeBannerFeature ? FEATURE_COPY[upgradeBannerFeature] : undefined;
  const needed = planNeededFor(upgradeBannerFeature);
  const current = parseTier(licenseTier);

  const { host, dialogRef } = useModalShell(showUpgradeBanner, dismissUpgradeBanner, busy);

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

  if (!showUpgradeBanner || !host) return null;
  return createPortal(
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/70 p-6"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !busy) dismissUpgradeBanner();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="upgrade-title"
        aria-describedby="upgrade-desc"
        className="flex max-h-[calc(100vh-3rem)] w-full max-w-[576px] flex-col border border-canvas-hairline bg-canvas-surface"
      >
        <div className="shrink-0 border-b border-canvas-hairline px-6 py-5">
          <p className="text-[12px] font-medium text-ink-muted">{PLAN_LABEL[needed]} plan</p>
          <h2 id="upgrade-title" className="mt-2 font-display text-[22px] leading-tight tracking-display text-ink">
            {feature?.title ?? `This feature needs the ${PLAN_LABEL[needed]} plan`}
          </h2>
          <p id="upgrade-desc" className="mt-2 text-[13px] leading-relaxed text-ink-muted">
            {feature?.desc ?? 'Your current plan doesn’t include it. Upgrade, or enter a license key if you already have one.'}
          </p>
        </div>

        <div className="min-h-0 overflow-y-auto px-6 py-5">
          <div className="border-t border-canvas-hairline pt-4">
            <p className="text-[13px] font-medium text-ink">What {PLAN_LABEL[needed]} adds</p>
            <p className="mt-1 text-[12.5px] leading-relaxed text-ink-muted">
              You’re on {PLAN_LABEL[current]}. {planValueSummary(needed)}
            </p>
            <ul className="mt-3">
              {PLAN_INCLUDES[needed].slice(0, 5).map((line, i) => (
                <li key={line} className={`border-t py-2.5 ${i === 0 ? 'border-canvas-hairline-strong' : 'border-canvas-hairline'}`}>
                  <div className="flex items-start gap-2.5">
                    {i === 0 ? (
                      <span aria-hidden="true" className="w-3.5 shrink-0" />
                    ) : (
                      <CheckIcon className="mt-0.5 h-3.5 w-3.5 shrink-0 text-ink" />
                    )}
                    <div className="min-w-0">
                      <span className={`text-[13px] leading-snug ${i === 0 ? 'font-medium text-ink' : 'text-ink-soft'}`}>{line}</span>
                      <span className="mt-0.5 block text-[12px] leading-snug text-ink-muted">{PLAN_INCLUDE_DETAILS[line]}</span>
                    </div>
                  </div>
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
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2 border-t border-canvas-hairline px-6 py-4">
          <Button variant="primary" onClick={() => void handleUpgrade()} disabled={busy}>
            {ctaLabel}
          </Button>
          <button
            type="button"
            onClick={handleEnterKey}
            className="text-[12.5px] text-ink-muted underline-offset-4 transition-colors hover:text-ink hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-coral motion-reduce:transition-none"
          >
            I have a license key
          </button>
          <Button variant="ghost" onClick={dismissUpgradeBanner} disabled={busy}>
            Not now
          </Button>
        </div>
      </div>
    </div>,
    host,
  );
}
