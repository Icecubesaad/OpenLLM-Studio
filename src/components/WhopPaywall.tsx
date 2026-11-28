import { useState, type ReactNode } from 'react';
import { getWhopCheckoutUrl } from '../lib/tauri';
import { openExternalUrl } from '../lib/coding/tauri';
import { useAppStore } from '../store/appStore';
import {
  PLAN_INCLUDE_DETAILS,
  PLAN_INCLUDES,
  PLAN_LABEL,
  checkoutTierFor,
  parseTier,
  tierAtLeast,
  type PlanTier,
} from '../lib/licenseState';
import { Button, Notice, errorMessage } from './settings/SettingsKit';
import { SUPPORT_EMAIL } from './LicenseActivation';
import { openSettingsTab } from './UpgradeModal';

export interface WhopPaywallProps {
  /** `pro_plus` is kept for older callers; the backend has no separate Pro+ plan, so it maps to Pro. */
  tier: 'pro' | 'pro_plus' | 'team' | 'enterprise';
  feature: string;
  children?: ReactNode;
}

/** "Everything in Pro" is a tier statement, not a literal feature name. */
function planIncludesLine(tier: PlanTier, line: string): boolean {
  if (line === 'Everything in Pro') return tierAtLeast(tier, 'pro');
  if (line === 'Everything in Team') return tierAtLeast(tier, 'team');
  return PLAN_INCLUDES[tier].includes(line);
}

/** Full-surface gate rendered inside the page shell, not as a floating card. */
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

  const currentPlan = parseTier(licenseTier);
  const rows = PLAN_INCLUDES[plan];

  return (
    <div className="w-full max-w-[720px] text-left">
      <h2 className="font-display text-[26px] leading-tight tracking-display text-ink">
        {feature} is part of the {PLAN_LABEL[plan]} plan
      </h2>
      <p className="mt-1.5 text-[13px] leading-snug text-ink-muted">
        You’re on the {PLAN_LABEL[currentPlan]} plan. The table shows what changes.
      </p>

      <div className="mt-5">
        <table className="w-full border-collapse text-left">
          <caption className="sr-only">What {PLAN_LABEL[currentPlan]} and {PLAN_LABEL[plan]} include</caption>
          <thead>
            <tr className="border-b border-canvas-hairline-strong text-[12px] text-ink-muted">
              <th scope="col" className="py-2 pr-4 font-medium">Feature</th>
              <th scope="col" className="w-[136px] py-2 pr-4 font-medium">Included on {PLAN_LABEL[currentPlan]}</th>
              <th scope="col" className="w-[136px] py-2 font-medium">Included on {PLAN_LABEL[plan]}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((line) => {
              const onCurrent = planIncludesLine(currentPlan, line);
              return (
                <tr key={line} className="border-b border-canvas-hairline last:border-b-0">
                  <th scope="row" className="py-2.5 pr-4 text-[13px] font-normal leading-snug text-ink-soft">
                    {line}
                    <span className="mt-0.5 block text-[12px] leading-snug text-ink-muted">{PLAN_INCLUDE_DETAILS[line]}</span>
                  </th>
                  <td className="py-2.5 pr-4 text-[12.5px] leading-snug text-ink-muted">
                    {onCurrent ? 'Included' : 'Not on this plan'}
                  </td>
                  <td className="py-2.5 text-[12.5px] font-medium leading-snug text-ink-soft">Included</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {children}
      {error && (
        <div className="mt-4">
          <Notice tone="danger" title="Checkout didn’t open">
            {error}
          </Notice>
        </div>
      )}

      <div className="mt-5">
        <Button variant="primary" onClick={() => void handlePurchase()} disabled={opening}>
          {opening ? 'Opening checkout…' : plan === 'enterprise' ? 'Contact sales' : `Upgrade to ${PLAN_LABEL[plan]}`}
        </Button>
      </div>
      <div className="mt-3">
        <button
          type="button"
          onClick={() => openSettingsTab('team')}
          className="text-[12px] text-ink-muted underline-offset-4 transition-colors hover:text-ink-soft hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-coral motion-reduce:transition-none"
        >
          I have a license key
        </button>
      </div>
    </div>
  );
}
