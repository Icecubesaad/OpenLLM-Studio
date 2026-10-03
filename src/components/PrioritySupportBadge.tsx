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
      className="inline-flex h-6 items-center gap-1.5 rounded-md bg-[rgba(214,228,243,0.06)] px-2 text-[12px] font-medium text-[#d6dfe9] transition-colors hover:bg-[rgba(214,228,243,0.1)] focus-visible:rounded-md"
    >
      Priority support
    </button>
  );
}
