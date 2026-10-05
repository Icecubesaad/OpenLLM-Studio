import { useEffect, type ReactNode } from 'react';
import { useAppStore } from '../store/appStore';
import type { FEATURE_COPY } from '../lib/licenseState';
import { PLAN_LABEL, parseTier, planNeededFor, tierAtLeast } from '../lib/licenseState';
import { Button, IconTile, Panel } from './settings/SettingsKit';

/**
 * Renders `children` when the current plan includes `feature`; otherwise a
 * short explanation and a path to upgrade. Mirrors the Rust `require_feature`
 * tiers so the UI never offers a control the backend will refuse.
 */
export function PlanGate({ feature, children }: { feature: keyof typeof FEATURE_COPY; children: ReactNode }) {
  const licenseTier = useAppStore((s) => s.licenseTier);
  const setUpgradeBanner = useAppStore((s) => s.setUpgradeBanner);
  const checkLicense = useAppStore((s) => s.checkLicense);
  useEffect(() => {
    void checkLicense();
  }, [checkLicense]);

  const needed = planNeededFor(feature);
  const current = parseTier(licenseTier);
  if (tierAtLeast(current, needed)) return <>{children}</>;

  return (
    <Panel tone="accent">
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
        <div className="flex min-w-0 flex-1 basis-[260px] items-center gap-3.5">
          <IconTile name="lock" />
          <div className="min-w-0">
            <p className="text-[14px] font-semibold text-[#faf9f5]">Included with the {PLAN_LABEL[needed]} plan</p>
            <p className="mt-0.5 max-w-[60ch] text-[13px] leading-relaxed text-[#a09d96]">You’re on the {PLAN_LABEL[current]} plan.</p>
          </div>
        </div>
        <Button onClick={() => setUpgradeBanner(feature)}>See what {PLAN_LABEL[needed]} includes</Button>
      </div>
    </Panel>
  );
}
