import { useCallback, useEffect, useState } from 'react';
import { MetalBadge } from 'metal-fx';
import { ThinkingOrb } from 'thinking-orbs';
import { activateLicense, getWhopCheckoutUrl, listTeamMembers, validateLicensePeriodic } from '../lib/tauri';
import { openExternalUrl } from '../lib/coding/tauri';
import { useAppStore } from '../store/appStore';
import { useLicenseSnapshot } from '../hooks/useLicenseSnapshot';
import {
  PLAN_INCLUDES,
  PLAN_LABEL,
  checkoutTierFor,
  formatLicenseDate,
  formatSeats,
  normalizeLicense,
  tierAtLeast,
  UNLIMITED_SEATS,
  type PlanTier,
} from '../lib/licenseState';
import {
  Button,
  Field,
  Notice,
  Panel,
  StatusPill,
  TextInput,
  errorMessage,
  useDelayedFlag,
} from './settings/SettingsKit';

export const SUPPORT_EMAIL = 'hello@openllm.studio';

/** Rust returns plain strings; say what to do about each one. */
export function explainActivationError(raw: string): string {
  if (/expected format|invalid license key/i.test(raw)) {
    return 'That key isn’t recognized. License keys start with PRO-, TEAM- or ENT-. Copy it again from your purchase email and check for extra spaces.';
  }
  const inactive = raw.match(/not active \(status:\s*([^)]+)\)/i);
  if (inactive) {
    return `Your license is ${inactive[1].trim()}, so it can’t be activated. Renew it in your Whop account, then try again.`;
  }
  if (/parse|response/i.test(raw)) {
    return 'The license server sent something unexpected. Try again in a minute, or email support if it keeps happening.';
  }
  return `${raw}. Try again, or email ${SUPPORT_EMAIL} if it keeps happening.`;
}

function planSummary(tier: PlanTier): string {
  return PLAN_INCLUDES[tier].slice(0, 3).join(', ');
}

function DetailRow({ label, children, hint }: { label: string; children: React.ReactNode; hint?: string }) {
  return (
    <div className="grid grid-cols-[132px_minmax(0,1fr)] gap-x-4 gap-y-0.5 py-2">
      <dt className="text-[12px] text-[#8d9cac]">{label}</dt>
      <dd className="min-w-0 text-[13px] text-[#d6dfe9]">
        {children}
        {hint && <p className="mt-0.5 text-[12px] text-[#627181]">{hint}</p>}
      </dd>
    </div>
  );
}

export function LicenseActivation() {
  const { snapshot, status, loading, error: loadError, refresh } = useLicenseSnapshot();
  const addToast = useAppStore((s) => s.addToast);
  const [key, setKey] = useState('');
  const [activating, setActivating] = useState(false);
  const [activationError, setActivationError] = useState<string | null>(null);
  const [activatedTier, setActivatedTier] = useState<PlanTier | null>(null);
  const [showKeyForm, setShowKeyForm] = useState(false);
  const [checkoutBusy, setCheckoutBusy] = useState<PlanTier | null>(null);
  const [checkoutError, setCheckoutError] = useState<string | null>(null);
  const [seatsUsed, setSeatsUsed] = useState<number | null>(null);
  const showOrb = useDelayedFlag(activating, 1500);

  const tier: PlanTier = snapshot?.tier ?? 'free';
  const isPaid = tier !== 'free';
  const needsKey = !isPaid || status.kind === 'renewal-due';
  const formOpen = needsKey || showKeyForm;

  // One quiet re-check on open; the result only matters if it changes the tier.
  useEffect(() => {
    let cancelled = false;
    validateLicensePeriodic()
      .then(() => (cancelled ? undefined : refresh()))
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (tier !== 'team' && tier !== 'enterprise') {
      setSeatsUsed(null);
      return;
    }
    let cancelled = false;
    listTeamMembers()
      .then((m) => !cancelled && setSeatsUsed(m.filter((x) => x.status === 'active' || x.status === 'invited').length))
      .catch(() => !cancelled && setSeatsUsed(null));
    return () => {
      cancelled = true;
    };
  }, [tier]);

  const handleActivate = useCallback(async () => {
    const trimmed = key.trim();
    if (!trimmed || activating) return;
    setActivating(true);
    setActivationError(null);
    setActivatedTier(null);
    try {
      const info = normalizeLicense(await activateLicense(trimmed));
      setKey('');
      setShowKeyForm(false);
      setActivatedTier(info?.tier ?? null);
      addToast(`${PLAN_LABEL[info?.tier ?? 'free']} plan activated`, 'success');
      await refresh();
    } catch (e) {
      setActivationError(explainActivationError(errorMessage(e)));
    } finally {
      setActivating(false);
    }
  }, [key, activating, addToast, refresh]);

  const handleCheckout = async (plan: PlanTier) => {
    setCheckoutBusy(plan);
    setCheckoutError(null);
    try {
      const url = await getWhopCheckoutUrl(checkoutTierFor(plan));
      if (!url) throw new Error('No checkout link is configured');
      openExternalUrl(url);
    } catch (e) {
      setCheckoutError(`Couldn’t open checkout: ${errorMessage(e)}. Email ${SUPPORT_EMAIL} and we’ll send you a link.`);
    } finally {
      setCheckoutBusy(null);
    }
  };

  const upgradeOptions = (['pro', 'team', 'enterprise'] as PlanTier[]).filter((p) => !tierAtLeast(tier, p));

  const statusPill =
    status.kind === 'active' ? (
      <StatusPill tone="ok">Active</StatusPill>
    ) : status.kind === 'renewal-due' ? (
      <StatusPill tone="warn">{status.daysLeft === 0 ? 'Renew today' : `Renew within ${status.daysLeft} ${status.daysLeft === 1 ? 'day' : 'days'}`}</StatusPill>
    ) : status.kind === 'lapsed' ? (
      <StatusPill tone="danger">{status.reason === 'expired' ? 'Subscription ended' : 'Needs re-activation'}</StatusPill>
    ) : null;

  return (
    <div className="space-y-6">
      {loadError && (
        <Notice
          tone="warn"
          title="Couldn’t read your license"
          action={
            <Button size="sm" onClick={() => void refresh()}>
              Try again
            </Button>
          }
        >
          {loadError}. Your plan is unchanged; this only affects what’s shown here.
        </Notice>
      )}

      <Panel>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-3">
            {isPaid && <MetalBadge>{PLAN_LABEL[tier]}</MetalBadge>}
            <div className="min-w-0">
              <p className="text-[16px] font-semibold text-[#eef3f8]">{isPaid ? 'Your plan' : 'Free plan'}</p>
              <p className="text-[12px] text-[#8d9cac]">{planSummary(tier)}</p>
            </div>
          </div>
          {loading && !snapshot ? <span className="text-[12px] text-[#8d9cac]">Checking…</span> : statusPill}
        </div>

        {(isPaid || status.kind === 'lapsed') && snapshot && (
          <dl className="mt-4 divide-y divide-[rgba(214,228,243,0.07)] border-t border-[rgba(214,228,243,0.07)]">
            {snapshot.email && <DetailRow label="Licensed to">{snapshot.email}</DetailRow>}
            {isPaid && (
              <DetailRow
                label="Seats"
                hint={tier === 'team' || tier === 'enterprise' ? 'Active members and pending invites count toward your seats.' : undefined}
              >
                {seatsUsed !== null && snapshot.seatLimit < UNLIMITED_SEATS ? (
                  <span className="tabular-nums">
                    {seatsUsed} of {snapshot.seatLimit} in use
                  </span>
                ) : seatsUsed !== null ? (
                  <span className="tabular-nums">{seatsUsed} in use · unlimited</span>
                ) : (
                  formatSeats(snapshot.seatLimit)
                )}
              </DetailRow>
            )}
            {snapshot.expiresAt !== null && (
              <DetailRow label={status.kind === 'lapsed' && status.reason === 'expired' ? 'Subscription ended' : 'Subscription ends'}>
                <span className="tabular-nums">{formatLicenseDate(snapshot.expiresAt)}</span>
              </DetailRow>
            )}
            {snapshot.offlineUntil !== null && (
              <DetailRow
                label={status.kind === 'lapsed' && status.reason === 'offline' ? 'Lapsed on' : 'Valid until'}
                hint="Studio keeps your plan for up to 14 days without reaching the license server. Re-enter your key to renew before this date."
              >
                <span className="tabular-nums">{formatLicenseDate(snapshot.offlineUntil)}</span>
              </DetailRow>
            )}
          </dl>
        )}
      </Panel>

      {status.kind === 'renewal-due' && (
        <Notice tone="warn" title={status.daysLeft === 0 ? 'Your license needs renewing today' : `Your license needs renewing in ${status.daysLeft} ${status.daysLeft === 1 ? 'day' : 'days'}`}>
          {status.reason === 'expires'
            ? `Your subscription ends on ${formatLicenseDate(status.by)}. Renew it, then paste your key below so Studio picks up the new end date.`
            : `Studio last verified your key for use until ${formatLicenseDate(status.by)}. Paste your key below while you’re online to renew it.`}
        </Notice>
      )}

      {status.kind === 'lapsed' && (
        <Notice
          tone="danger"
          title="Your paid plan has lapsed and Studio moved you to Free"
        >
          {status.reason === 'expired'
            ? `The subscription ended on ${formatLicenseDate(status.at)}. Renew it, then paste your key below to restore your plan.`
            : `Studio couldn’t re-check your license before ${formatLicenseDate(status.at)}. Connect to the internet and paste your key below to restore your plan.`}
        </Notice>
      )}

      {activatedTier && (
        <Notice tone="ok" title={`${PLAN_LABEL[activatedTier]} plan activated`}>
          {activatedTier === 'free'
            ? 'The license server reported no paid plan for this key.'
            : 'Your features are unlocked now — no restart needed.'}
        </Notice>
      )}

      {formOpen ? (
        <div>
          <Field
            label="License key"
            htmlFor="license-key"
            hint="Starts with PRO-, TEAM- or ENT-. It’s in your purchase email and your Whop account."
            error={activationError}
          >
            <div className="flex flex-wrap gap-2">
              <TextInput
                id="license-key"
                value={key}
                onChange={(e) => setKey(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && void handleActivate()}
                placeholder="Paste your license key"
                autoComplete="off"
                spellCheck={false}
                aria-invalid={activationError ? true : undefined}
                className="max-w-[420px] flex-1 font-mono text-[12px]"
              />
              <Button variant="primary" onClick={() => void handleActivate()} disabled={!key.trim() || activating}>
                {activating ? 'Checking key…' : isPaid ? 'Renew license' : 'Activate'}
              </Button>
              {showKeyForm && isPaid && !needsKey && (
                <Button variant="ghost" onClick={() => setShowKeyForm(false)} disabled={activating}>
                  Cancel
                </Button>
              )}
            </div>
          </Field>
          {activating && showOrb && (
            <div className="mt-3 flex items-center gap-2 text-[12px] text-[#8d9cac]" role="status">
              <ThinkingOrb state="connecting" size={20} />
              Checking your key with the license server. This can take up to 10 seconds.
            </div>
          )}
        </div>
      ) : (
        isPaid && (
          <div className="flex flex-wrap items-center gap-2">
            <Button onClick={() => setShowKeyForm(true)}>Renew or change key</Button>
            <Button variant="ghost" onClick={() => openExternalUrl(`mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent(`${PLAN_LABEL[tier]} license: transfer or cancel`)}`)}>
              Transfer or cancel
            </Button>
          </div>
        )
      )}

      {upgradeOptions.length > 0 && (
        <div>
          <p className="mb-1 text-[13px] font-semibold text-[#eef3f8]">{isPaid ? 'Move up a plan' : 'Compare plans'}</p>
          <div className="border-y border-[rgba(214,228,243,0.07)]">
            {upgradeOptions.map((plan) => (
              <div
                key={plan}
                className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 border-t border-[rgba(214,228,243,0.07)] py-3.5 first:border-t-0"
              >
                <div className="min-w-0 flex-1 basis-[260px]">
                  <p className="text-[13px] font-medium text-[#d6dfe9]">{PLAN_LABEL[plan]}</p>
                  <p className="mt-0.5 text-[12px] leading-relaxed text-[#8d9cac]">{PLAN_INCLUDES[plan].join(' · ')}</p>
                </div>
                <Button size="sm" onClick={() => void handleCheckout(plan)} loading={checkoutBusy === plan}>
                  {plan === 'enterprise' ? 'Contact sales' : `Buy ${PLAN_LABEL[plan]}`}
                </Button>
              </div>
            ))}
          </div>
          {checkoutError && (
            <div className="mt-3">
              <Notice tone="danger" title="Checkout didn’t open">
                {checkoutError}
              </Notice>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
