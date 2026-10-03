import { useState, type ReactNode } from 'react';
import { getWhopCheckoutUrl } from '../lib/tauri';
import { openExternalUrl } from '../lib/coding/tauri';
import { useAppStore } from '../store/appStore';
import { PLAN_INCLUDES, PLAN_LABEL, checkoutTierFor, parseTier, type PlanTier } from '../lib/licenseState';
import { Button, CheckIcon, Notice, errorMessage } from './settings/SettingsKit';
import { SUPPORT_EMAIL } from './LicenseActivation';
import { openSettingsTab } from './UpgradeModal';

export interface WhopPaywallProps {
  /** `pro_plus` is kept for older callers; the backend has no separate Pro+ plan, so it maps to Pro. */
  tier: 'pro' | 'pro_plus' | 'team' | 'enterprise';
  feature: string;
  children?: ReactNode;
}

/** Full-surface gate shown where a whole screen needs a higher plan. */
export function WhopPaywall({ tier, feature, children }: WhopPaywallProps) {
  const plan: PlanTier = tier === 'pro_plus' ? 'pro' : tier;
  const licenseTier = useAppStore((s) => s.licenseTier);
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handlePurchase = async () => {
    setOpening(true);
    setError(null);
    try {
      const url = await getWhopCheckoutUrl(checkoutTierFor(plan));
      if (!url) throw new Error('No checkout link is configured');
      openExternalUrl(url);
    } catch (e) {
      setError(`Couldn’t open checkout: ${errorMessage(e)}. Email ${SUPPORT_EMAIL} and we’ll send you a link.`);
    } finally {
      setOpening(false);
    }
  };

  return (
    <div className="w-full max-w-[480px] text-left">
      <h2 className="font-display text-[28px] leading-[1.1] tracking-display text-[#eef3f8]">
        {feature} is part of the {PLAN_LABEL[plan]} plan
      </h2>
      <p className="mt-3 text-[13px] leading-relaxed text-[#8d9cac]">
        You’re on the {PLAN_LABEL[parseTier(licenseTier)]} plan. {PLAN_LABEL[plan]} adds:
      </p>
      <ul className="mt-3 space-y-1.5">
        {PLAN_INCLUDES[plan].map((line) => (
          <li key={line} className="flex items-start gap-2 text-[13px] text-[#d6dfe9]">
            <CheckIcon className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#5fd3b3]" />
            {line}
          </li>
        ))}
      </ul>
      {children}
      {error && (
        <div className="mt-4">
          <Notice tone="danger" title="Checkout didn’t open">
            {error}
          </Notice>
        </div>
      )}
      <div className="mt-6 flex flex-wrap items-center gap-3">
        <Button variant="primary" onClick={() => void handlePurchase()} loading={opening}>
          {opening ? 'Opening checkout…' : plan === 'enterprise' ? 'Contact sales' : `Upgrade to ${PLAN_LABEL[plan]}`}
        </Button>
        <Button variant="secondary" onClick={() => openSettingsTab('team')}>
          I have a license key
        </Button>
      </div>
    </div>
  );
}
