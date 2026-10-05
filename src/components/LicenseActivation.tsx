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
  CheckIcon,
  Field,
  IconTile,
  Meter,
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

const DAY = 86400;

function daysUntil(at: number, nowSec: number): number {
  return Math.max(0, Math.ceil((at - nowSec) / DAY));
}

function daysLeftText(days: number): string {
  return days === 0 ? 'ends today' : `${days} ${days === 1 ? 'day' : 'days'} left`;
}

/** One friendly fact about the plan: label, value, optional meter and footnote. */
function PlanFact({ label, children, meter, hint }: { label: string; children: React.ReactNode; meter?: React.ReactNode; hint?: string }) {
  return (
    <div className="min-w-0 rounded-xl border border-[rgba(250,249,245,0.06)] bg-[rgba(14,14,13,0.4)] px-4 py-3.5">
      <dt className="text-[13px] text-[#a09d96]">{label}</dt>
      <dd className="mt-1 text-[15px] font-medium text-[#faf9f5]">{children}</dd>
      {meter && <div className="mt-3">{meter}</div>}
      {hint && <p className="mt-2.5 text-[12.5px] leading-relaxed text-[#8a877f]">{hint}</p>}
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

  const nowSec = Math.floor(Date.now() / 1000);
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

      <Panel tone="accent" className="!p-5 sm:!p-6">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
          <div className="flex min-w-0 items-center gap-4">
            {isPaid ? <MetalBadge>{PLAN_LABEL[tier]}</MetalBadge> : <IconTile name="star" size="lg" />}
            <div className="min-w-0">
              <p className="font-display text-[28px] leading-none tracking-display text-[#faf9f5]">{isPaid ? 'Your plan' : 'Free plan'}</p>
              <p className="mt-2 max-w-[56ch] text-[13.5px] leading-relaxed text-[#a09d96]">{planSummary(tier)}</p>
            </div>
          </div>
          {loading && !snapshot ? <span className="text-[13px] text-[#a09d96]">Checking…</span> : statusPill}
        </div>

        {(isPaid || status.kind === 'lapsed') && snapshot && (
          <dl className="mt-5 grid gap-3 sm:grid-cols-2">
            {isPaid && (
              <PlanFact
                label="Seats"
                hint={tier === 'team' || tier === 'enterprise' ? 'Active members and pending invites count toward your seats.' : undefined}
                meter={
                  seatsUsed !== null && snapshot.seatLimit < UNLIMITED_SEATS ? (
                    <Meter
                      value={seatsUsed}
                      max={snapshot.seatLimit}
                      label="Seats in use"
                      tone={seatsUsed >= snapshot.seatLimit ? 'danger' : seatsUsed / snapshot.seatLimit >= 0.8 ? 'warn' : 'accent'}
                    />
                  ) : undefined
                }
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
              </PlanFact>
            )}
            {snapshot.expiresAt !== null && (
              <PlanFact
                label={status.kind === 'lapsed' && status.reason === 'expired' ? 'Subscription ended' : 'Subscription ends'}
                meter={
                  status.kind !== 'lapsed' ? (
                    <Meter
                      value={snapshot.expiresAt - nowSec}
                      max={Math.max(DAY, snapshot.expiresAt - (snapshot.activatedAt ?? snapshot.expiresAt - 365 * DAY))}
                      label="Subscription time left"
                      tone={status.kind === 'renewal-due' ? 'warn' : 'ok'}
                    />
                  ) : undefined
                }
              >
                <span className="tabular-nums">{formatLicenseDate(snapshot.expiresAt)}</span>
                {status.kind !== 'lapsed' && <span className="ml-2 text-[13px] font-normal text-[#a09d96]">{daysLeftText(daysUntil(snapshot.expiresAt, nowSec))}</span>}
              </PlanFact>
            )}
            {snapshot.offlineUntil !== null && (
              <PlanFact
                label={status.kind === 'lapsed' && status.reason === 'offline' ? 'Lapsed on' : 'Valid until'}
                hint="Studio keeps your plan for up to 14 days without reaching the license server. Re-enter your key to renew before this date."
              >
                <span className="tabular-nums">{formatLicenseDate(snapshot.offlineUntil)}</span>
                {!(status.kind === 'lapsed' && status.reason === 'offline') && (
                  <span className="ml-2 text-[13px] font-normal text-[#a09d96]">{daysLeftText(daysUntil(snapshot.offlineUntil, nowSec))}</span>
                )}
              </PlanFact>
            )}
            {snapshot.email && <PlanFact label="Licensed to"><span className="break-all">{snapshot.email}</span></PlanFact>}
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
        <Panel>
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
                className="max-w-[420px] flex-1 font-mono text-[12.5px]"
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
            <div className="mt-3 flex items-center gap-2 text-[13px] text-[#a09d96]" role="status">
              <ThinkingOrb state="connecting" size={20} />
              Checking your key with the license server. This can take up to 10 seconds.
            </div>
          )}
        </Panel>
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
          <p className="mb-3 text-[15px] font-semibold text-[#faf9f5]">{isPaid ? 'Move up a plan' : 'Compare plans'}</p>
          <div className="space-y-3">
            {upgradeOptions.map((plan) => (
              <div
                key={plan}
                className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 rounded-2xl border border-[rgba(250,249,245,0.07)] bg-[rgba(250,249,245,0.03)] p-4 sm:p-5"
              >
                <div className="min-w-0 flex-1 basis-[280px]">
                  <p className="text-[15px] font-semibold text-[#faf9f5]">{PLAN_LABEL[plan]}</p>
                  <ul className="mt-2 grid gap-x-5 gap-y-1.5 sm:grid-cols-2">
                    {PLAN_INCLUDES[plan].slice(0, 6).map((line) => (
                      <li key={line} className="flex items-start gap-2 text-[13px] leading-snug text-[#c0bdb6]">
                        <CheckIcon className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#D47A5A]" />
                        {line}
                      </li>
                    ))}
                  </ul>
                </div>
                <Button size="sm" variant={plan === upgradeOptions[0] ? 'primary' : 'secondary'} onClick={() => void handleCheckout(plan)} loading={checkoutBusy === plan}>
                  {plan === 'enterprise' ? 'Contact sales' : `Buy ${PLAN_LABEL[plan]}`}
                </Button>
              </div>
            ))}
          </div>
          {checkoutError && (
            <div className="mt-4">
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
