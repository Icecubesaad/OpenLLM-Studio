import { useState, type ReactNode } from 'react';
import { getWhopCheckoutUrl } from '../lib/tauri';
import { openExternalUrl } from '../lib/coding/tauri';
import { useAppStore } from '../store/appStore';
import { PLAN_INCLUDES, PLAN_LABEL, checkoutTierFor, parseTier, type PlanTier } from '../lib/licenseState';
import { Button, CheckIcon, IconTile, Notice, errorMessage } from './settings/SettingsKit';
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
    <div className="panel-warm w-full max-w-[520px] p-6 text-left sm:p-7">
      <IconTile name="lock" size="lg" />
      <h2 className="mt-5 font-display text-[30px] leading-[1.1] tracking-display text-[#faf9f5]">
        {feature} is part of the {PLAN_LABEL[plan]} plan
      </h2>
      <p className="mt-3 text-[14px] leading-relaxed text-[#a09d96]">
        You’re on the {PLAN_LABEL[parseTier(licenseTier)]} plan. {PLAN_LABEL[plan]} adds:
      </p>
      <ul className="mt-4 space-y-2">
        {PLAN_INCLUDES[plan].map((line) => (
          <li key={line} className="flex items-start gap-2.5 text-[13.5px] text-[#e8e4dc]">
            <span className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-[rgba(122,192,144,0.15)]">
              <CheckIcon className="h-3 w-3 text-[#7ac090]" />
            </span>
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
