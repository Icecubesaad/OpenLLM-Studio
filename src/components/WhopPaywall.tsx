import { useState, type ReactNode } from 'react';
import { invoke } from '@tauri-apps/api/core';

export interface WhopPaywallProps {
  tier: 'pro' | 'pro_plus' | 'team' | 'enterprise';
  feature: string;
  children?: ReactNode;
}

const TIER_LABELS: Record<string, string> = {
  pro: 'Pro',
  pro_plus: 'Pro+',
  team: 'Team',
  enterprise: 'Enterprise',
};

const DEFAULT_CHECKOUT_URLS: Record<string, string> = {
  pro: 'https://whop.com/checkout/pro-plan',
  pro_plus: 'https://whop.com/checkout/pro-plus-plan',
  team: 'https://whop.com/checkout/team-plan',
  enterprise: 'https://whop.com/checkout/enterprise-contact',
};

export function WhopPaywall({ tier, feature, children }: WhopPaywallProps) {
  const [opening, setOpening] = useState(false);

  const handlePurchase = async () => {
    setOpening(true);
    try {
      const url = await invoke<string>('get_whop_checkout_url', { tier });
      if (url) {
        window.open(url, '_blank');
      }
    } catch (e) {
      console.error('Failed to open Whop checkout:', e);
      window.open(DEFAULT_CHECKOUT_URLS[tier], '_blank');
    } finally {
      setOpening(false);
    }
  };

  return (
    <div className="rounded-xl border border-[rgba(214,228,243,0.07)] bg-[#151e27] p-6 text-center">
      <div className="w-10 h-10 rounded-full bg-[#f7a41d]/10 flex items-center justify-center mx-auto mb-4">
        <svg className="w-5 h-5 text-[#f7a41d]" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.6}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z" />
        </svg>
      </div>
      <h3 className="text-sm font-medium text-[#d6dfe9] mb-2">
        {TIER_LABELS[tier]} plan required
      </h3>
      <p className="text-xs text-[#627181] mb-5">
        {feature} is available on the {TIER_LABELS[tier]} plan or higher. Upgrade via Whop to unlock it.
      </p>
      {children}
      <button
        onClick={handlePurchase}
        disabled={opening}
        className="px-4 py-2.5 bg-[#f7a41d] hover:bg-[#e0920f] text-[#1b1203] rounded-lg text-xs font-medium transition-colors disabled:opacity-50"
      >
        {opening ? 'Opening checkout…' : `Upgrade to ${TIER_LABELS[tier]}`}
      </button>
      <p className="text-[10px] text-[#627181] mt-3">
        Already purchased? Enter your license key in Settings → License.
      </p>
    </div>
  );
}
