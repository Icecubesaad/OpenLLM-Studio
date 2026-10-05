import { useAppStore } from '../store/appStore';
import { PLAN_LABEL, parseTier } from '../lib/licenseState';
import { openExternalUrl } from '../lib/coding/tauri';
import { SUPPORT_EMAIL } from './LicenseActivation';

/** Paid plans get a private support channel (email), not a public issue tracker. */
export function PrioritySupportBadge() {
  const licenseTier = useAppStore((s) => s.licenseTier);
  const tier = parseTier(licenseTier);
  if (tier === 'free') return null;

  const subject = encodeURIComponent(`[${PLAN_LABEL[tier]} support] `);
  return (
    <button
      type="button"
      onClick={() => openExternalUrl(`mailto:${SUPPORT_EMAIL}?subject=${subject}`)}
      className="chip cursor-pointer transition-colors hover:bg-[rgba(250,249,245,0.1)] hover:text-[#faf9f5] focus-visible:rounded-full"
    >
      Priority support
    </button>
  );
}
