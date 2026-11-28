import { useCallback, useEffect, useRef, useState } from 'react';
import { openExternalUrl } from '../../lib/coding/tauri';
import { downloadFile, fileDateStamp } from '../../lib/downloadFile';
import { useAppStore } from '../../store/appStore';
import { PLAN_LABEL, parseTier } from '../../lib/licenseState';
import {
  accessReviewAutoRevoke,
  accessReviewCreate,
  accessReviewList,
  accessReviewVote,
  applyDeployment,
  buildItReport,
  exportGpo,
  finishOidc,
  isValidHttpUrl,
  loadAirGap,
  loadAutoUpdate,
  loadDeployment,
  loadItProxy,
  loadSsoConfig,
  loadSsoEnabled,
  loadSsoEnforcement,
  loadSsoSession,
  parseDomainList,
  saveAirGap,
  saveAutoUpdate,
  saveSsoConfig,
  setEnforceSso,
  signOutSso,
  startOidc,
  urlAllowed,
  type AccessReviewView,
  type AutoUpdateView,
  type ItUsageReportView,
  type ProxyView,
  type SsoConfigView,
  type SsoEnforcementView,
  type SsoSessionView,
} from '../../lib/enterpriseIpc';
import { PlanGate } from '../PlanGate';
import {
  Button,
  CodeWindow,
  Field,
  LoadingRows,
  Notice,
  Panel,
  SaveStatus,
  Section,
  SecretInput,
  SettingsGroup,
  SettingsRow,
  Select,
  StatusPill,
  TextArea,
  TextInput,
  Toggle,
  errorMessage,
  useDelayedFlag,
  useSaveState,
} from './SettingsKit';

// ─── Air-gap ────────────────────────────────────────────────────────────────

export function AirGapSection() {
  const [enabled, setEnabled] = useState(false);
  const [blockExternal, setBlockExternal] = useState(false);
  const [domains, setDomains] = useState('');
  const [base, setBase] = useState('false|false|');
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [probe, setProbe] = useState('');
  const [probeResult, setProbeResult] = useState<{ url: string; allowed: boolean } | null>(null);
  const [probeError, setProbeError] = useState<string | null>(null);
  const save = useSaveState();

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const v = await loadAirGap();
      setEnabled(v.enabled);
      setBlockExternal(v.blockExternal);
      setDomains(v.domains.join(', '));
      setBase(`${v.enabled}|${v.blockExternal}|${v.domains.join(', ')}`);
    } catch (e) {
      setLoadError(errorMessage(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const dirty = `${enabled}|${blockExternal}|${domains}` !== base;

  const handleSave = async () => {
    const list = parseDomainList(domains);
    const result = await save.run(() => saveAirGap(enabled, list, blockExternal));
    if (result.ok) setBase(`${enabled}|${blockExternal}|${domains}`);
  };

  const handleProbe = async () => {
    const url = probe.trim();
    if (!url) return;
    setProbeError(null);
    try {
      setProbeResult({ url, allowed: await urlAllowed(url) });
    } catch (e) {
      setProbeResult(null);
      setProbeError(`Couldn’t check that address: ${errorMessage(e)}`);
    }
  };

  return (
    <Section
      id="air-gap"
      title="Air-gap and network rules"
      description="For regulated environments: keep Studio from reaching anything outside an approved list of domains."
    >
      <PlanGate feature="air_gap">
        {loading ? (
          <LoadingRows rows={3} label="Loading network rules" />
        ) : (
          <>
            {loadError && (
              <div className="mb-4">
                <Notice tone="warn" title="Couldn’t read the current rules" action={<Button size="sm" onClick={() => void load()}>Try again</Button>}>
                  {loadError}. The toggles below start from “off” until this loads.
                </Notice>
              </div>
            )}
            <SettingsGroup>
              <SettingsRow title="Air-gap mode" labelFor="airgap-enabled" description="Blocks all connections except the domains you allow below. Local models keep working.">
                <Toggle id="airgap-enabled" label="Air-gap mode" checked={enabled} onChange={setEnabled} />
              </SettingsRow>
              <SettingsRow title="Block external URLs" labelFor="airgap-block" description="Also stops web search and web fetch from the agent, even with air-gap mode off.">
                <Toggle id="airgap-block" label="Block external URLs" checked={blockExternal} onChange={setBlockExternal} />
              </SettingsRow>
              <SettingsRow title="Allowed domains" labelFor="airgap-domains" description="Comma-separated, for example your identity provider and internal tools." stack>
                <TextInput id="airgap-domains" value={domains} onChange={(e) => setDomains(e.target.value)} placeholder="okta.com, mycompany.com" spellCheck={false} />
              </SettingsRow>
            </SettingsGroup>
            <div className="mt-3 flex flex-wrap items-center gap-3">
              <Button variant="primary" onClick={() => void handleSave()} disabled={!dirty} loading={save.saving}>
                Save network rules
              </Button>
              <SaveStatus state={save.state} error={save.error} savedText="Network rules saved" fix="Try again." />
            </div>

            <div className="mt-6">
              <Field label="Test an address" htmlFor="airgap-probe" hint="Checks a URL against the saved rules, so you can confirm an allow-list entry works.">
                <div className="flex flex-wrap gap-2">
                  <TextInput
                    id="airgap-probe"
                    value={probe}
                    onChange={(e) => {
                      setProbe(e.target.value);
                      setProbeResult(null);
                    }}
                    onKeyDown={(e) => e.key === 'Enter' && void handleProbe()}
                    placeholder="https://example.com"
                    spellCheck={false}
                    className="max-w-[360px] flex-1"
                  />
                  <Button onClick={() => void handleProbe()} disabled={!probe.trim()}>
                    Check
                  </Button>
                  {probeResult && (
                    <span className="inline-flex items-center" role="status">
                      <StatusPill tone={probeResult.allowed ? 'ok' : 'danger'}>{probeResult.allowed ? 'Allowed' : 'Blocked'}</StatusPill>
                    </span>
                  )}
                </div>
              </Field>
              {probeError && <p role="alert" className="mt-2 text-[12.5px] text-ink">{probeError}</p>}
            </div>
          </>
        )}
      </PlanGate>
    </Section>
  );
}

// ─── Single sign-on ─────────────────────────────────────────────────────────

const EMPTY_SSO = {
  providerName: '',
  issuerUrl: '',
  clientId: '',
  clientSecret: '',
  redirectUri: '',
  scopes: 'openid, email, profile',
  groupMapping: '{}',
};

function newOidcState(): string {
  try {
    return crypto.randomUUID();
  } catch {
    return Math.random().toString(36).slice(2) + Date.now().toString(36);
  }
}

export function SsoSection() {
  const addToast = useAppStore((s) => s.addToast);
  const [form, setForm] = useState(EMPTY_SSO);
  const [loaded, setLoaded] = useState<SsoConfigView | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [session, setSession] = useState<SsoSessionView | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [mappingError, setMappingError] = useState<string | null>(null);
  const [awaitingCode, setAwaitingCode] = useState(false);
  const [code, setCode] = useState('');
  const [flowBusy, setFlowBusy] = useState<'start' | 'finish' | 'out' | null>(null);
  const [flowError, setFlowError] = useState<string | null>(null);
  const oidcState = useRef(newOidcState());
  const save = useSaveState();
  const showSlowNotice = useDelayedFlag(flowBusy === 'finish', 1500);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const [cfg, on, sess] = await Promise.all([loadSsoConfig(), loadSsoEnabled().catch(() => false), loadSsoSession().catch(() => null)]);
      setLoaded(cfg);
      setEnabled(on);
      setSession(sess);
      if (cfg) {
        setForm({
          providerName: cfg.providerName,
          issuerUrl: cfg.issuerUrl,
          clientId: cfg.clientId,
          clientSecret: '',
          redirectUri: cfg.redirectUri,
          scopes: cfg.scopes.join(', '),
          groupMapping: JSON.stringify(cfg.groupTierMapping ?? {}, null, 2),
        });
      }
    } catch (e) {
      setLoadError(errorMessage(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const set = (k: keyof typeof EMPTY_SSO) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));

  const issuerError = form.issuerUrl.trim() && !isValidHttpUrl(form.issuerUrl.trim()) ? 'Enter the full issuer URL, starting with https://.' : null;
  const redirectError = form.redirectUri.trim() && !isValidHttpUrl(form.redirectUri.trim()) ? 'Enter the full redirect URI, starting with http:// or https://.' : null;
  const complete = Boolean(form.providerName.trim() && form.issuerUrl.trim() && form.clientId.trim() && form.redirectUri.trim());

  const handleSave = async () => {
    let mapping: Record<string, string> = {};
    try {
      const parsed = JSON.parse(form.groupMapping || '{}');
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Use an object like {"engineering": "team"}');
      mapping = parsed as Record<string, string>;
      setMappingError(null);
    } catch (e) {
      setMappingError(`That isn’t valid JSON: ${errorMessage(e)}`);
      return;
    }
    const config: SsoConfigView = {
      providerType: 'oidc',
      providerName: form.providerName.trim(),
      issuerUrl: form.issuerUrl.trim(),
      clientId: form.clientId.trim(),
      // A blank secret keeps the saved one rather than wiping it.
      clientSecret: form.clientSecret.trim() || loaded?.clientSecret || null,
      redirectUri: form.redirectUri.trim(),
      scopes: form.scopes.split(/[,\s]+/).map((s) => s.trim()).filter(Boolean),
      groupTierMapping: mapping,
      enforceSso: loaded?.enforceSso ?? false,
    };
    const result = await save.run(() => saveSsoConfig(config));
    if (result.ok) {
      setLoaded(config);
      setEnabled(true);
      setForm((f) => ({ ...f, clientSecret: '' }));
    }
  };

  const handleStart = async () => {
    setFlowBusy('start');
    setFlowError(null);
    try {
      oidcState.current = newOidcState();
      const url = await startOidc(oidcState.current);
      openExternalUrl(url);
      setAwaitingCode(true);
    } catch (e) {
      setFlowError(`Couldn’t start sign-in: ${errorMessage(e)}. Save the provider settings first, then try again.`);
    } finally {
      setFlowBusy(null);
    }
  };

  const handleFinish = async () => {
    if (!code.trim()) return;
    setFlowBusy('finish');
    setFlowError(null);
    try {
      const s = await finishOidc(code.trim(), oidcState.current);
      setSession(s);
      setCode('');
      setAwaitingCode(false);
      addToast(`Signed in as ${s?.email || s?.userId || 'your account'}`, 'success');
    } catch (e) {
      setFlowError(`Sign-in didn’t complete: ${errorMessage(e)}. The code may have expired; start sign-in again.`);
    } finally {
      setFlowBusy(null);
    }
  };

  const handleSignOut = async () => {
    setFlowBusy('out');
    setFlowError(null);
    try {
      await signOutSso();
      setSession(null);
    } catch (e) {
      setFlowError(`Couldn’t sign out: ${errorMessage(e)}`);
    } finally {
      setFlowBusy(null);
    }
  };

  return (
    <Section
      id="sso"
      title="Single sign-on"
      description="Let people sign in with your company identity provider (OpenID Connect) instead of separate passwords."
      action={session ? <StatusPill tone="ok">Signed in</StatusPill> : enabled ? <StatusPill tone="accent">Configured</StatusPill> : <StatusPill>Not configured</StatusPill>}
    >
      <PlanGate feature="sso">
        {loading ? (
          <LoadingRows rows={4} label="Loading SSO settings" />
        ) : (
          <div className="space-y-5">
            {loadError && (
              <Notice tone="warn" title="Couldn’t read your SSO settings" action={<Button size="sm" onClick={() => void load()}>Try again</Button>}>
                {loadError}
              </Notice>
            )}

            <div className="grid gap-4 md:grid-cols-2">
              <Field label="Provider" htmlFor="sso-type" hint="OIDC covers Okta, Azure AD, Google Workspace and Auth0. SAML isn’t supported in this version.">
                <Select id="sso-type" value="oidc" onChange={() => undefined} className="w-full">
                  <option value="oidc">OpenID Connect (OIDC)</option>
                  <option value="saml" disabled>
                    SAML (not available yet)
                  </option>
                </Select>
              </Field>
              <Field label="Provider name" htmlFor="sso-name" hint="Shown on the sign-in screen.">
                <TextInput id="sso-name" value={form.providerName} onChange={set('providerName')} placeholder="Okta" />
              </Field>
              <Field label="Issuer URL" htmlFor="sso-issuer" error={issuerError} className="md:col-span-2">
                <TextInput id="sso-issuer" value={form.issuerUrl} onChange={set('issuerUrl')} placeholder="https://company.okta.com" spellCheck={false} aria-invalid={issuerError ? true : undefined} />
              </Field>
              <Field label="Client ID" htmlFor="sso-client-id">
                <TextInput id="sso-client-id" value={form.clientId} onChange={set('clientId')} spellCheck={false} autoComplete="off" />
              </Field>
              <Field label="Client secret" htmlFor="sso-client-secret" hint={loaded?.clientSecret ? 'A secret is saved. Leave blank to keep it.' : 'Leave blank for public clients.'}>
                <SecretInput id="sso-client-secret" value={form.clientSecret} onChange={set('clientSecret')} revealLabel="Show client secret" className="w-full" />
              </Field>
              <Field label="Redirect URI" htmlFor="sso-redirect" error={redirectError} hint="Must match the redirect URI registered with your provider.">
                <TextInput id="sso-redirect" value={form.redirectUri} onChange={set('redirectUri')} placeholder="http://localhost:1420" spellCheck={false} aria-invalid={redirectError ? true : undefined} />
              </Field>
              <Field label="Scopes" htmlFor="sso-scopes" hint="Comma-separated.">
                <TextInput id="sso-scopes" value={form.scopes} onChange={set('scopes')} spellCheck={false} />
              </Field>
              <Field
                label="Map groups to plans"
                htmlFor="sso-mapping"
                error={mappingError}
                hint="JSON that gives each identity-provider group a plan, for example {“engineering”: “team”}."
                className="md:col-span-2"
              >
                <TextArea id="sso-mapping" value={form.groupMapping} onChange={set('groupMapping')} rows={3} spellCheck={false} className="font-mono text-[12.5px]" aria-invalid={mappingError ? true : undefined} />
              </Field>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <Button variant="primary" onClick={() => void handleSave()} disabled={!complete || Boolean(issuerError || redirectError)} loading={save.saving}>
                Save SSO settings
              </Button>
              <SaveStatus state={save.state} error={save.error} savedText="SSO settings saved" fix="Check the values and try again." />
            </div>

            <Panel>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0 flex-1 basis-[240px]">
                  <p className="text-[14px] font-semibold text-ink">{session ? `Signed in as ${session.email || session.userId}` : 'Test the sign-in'}</p>
                  <p className="mt-0.5 text-[13px] leading-relaxed text-ink-muted">
                    {session
                      ? `${session.providerName || 'Your provider'} placed you on the ${PLAN_LABEL[parseTier(session.resolvedTier)]} plan${session.groups.length ? ` through ${session.groups.length === 1 ? 'the group' : 'the groups'} ${session.groups.join(', ')}` : ''}.`
                      : 'Opens your provider in the browser. Paste the code it returns to finish.'}
                  </p>
                </div>
                {session ? (
                  <Button onClick={() => void handleSignOut()} loading={flowBusy === 'out'}>
                    Sign out
                  </Button>
                ) : (
                  <Button onClick={() => void handleStart()} disabled={!enabled} loading={flowBusy === 'start'}>
                    {awaitingCode ? 'Start again' : 'Sign in with SSO'}
                  </Button>
                )}
              </div>
              {!session && !enabled && <p className="mt-2 text-[12.5px] text-ink-faint">Save your provider settings to turn sign-in on.</p>}
              {!session && awaitingCode && (
                <div className="mt-4 flex flex-wrap items-end gap-2">
                  <Field label="Authorization code" htmlFor="sso-code" className="min-w-[240px] flex-1">
                    <TextInput id="sso-code" value={code} onChange={(e) => setCode(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && void handleFinish()} placeholder="Paste the code from your provider" spellCheck={false} />
                  </Field>
                  <Button variant="primary" onClick={() => void handleFinish()} disabled={!code.trim()} loading={flowBusy === 'finish'}>
                    Finish sign-in
                  </Button>
                </div>
              )}
              {flowBusy === 'finish' && showSlowNotice && <p className="mt-2 text-[13px] text-ink-muted" role="status">Checking the code with your provider…</p>}
              {flowError && (
                <div className="mt-3">
                  <Notice tone="danger">{flowError}</Notice>
                </div>
              )}
            </Panel>
          </div>
        )}
      </PlanGate>
    </Section>
  );
}

// ─── Identity and access reviews ─────────────────────────────────────────────

/** The backend records one campaign name and a due horizon; scope is part of the name. */
const REVIEW_SCOPES = ['All seats', 'Admins', 'Service accounts'];

function dueDaysFrom(date: string): number | null {
  if (!date) return null;
  const target = Date.parse(`${date}T00:00:00`);
  if (!Number.isFinite(target)) return null;
  return Math.max(1, Math.ceil((target - Date.now()) / 86_400_000));
}

function shortDate(value: string): string {
  const time = Date.parse(value);
  return Number.isFinite(time) ? new Date(time).toLocaleDateString() : value || '—';
}

export function IdentityAccessReviewSection() {
  const [enforcement, setEnforcement] = useState<SsoEnforcementView | null>(null);
  const [ssoSession, setSsoSession] = useState<SsoSessionView | null>(null);
  const [enforcing, setEnforcing] = useState(false);
  const [enforcementError, setEnforcementError] = useState<string | null>(null);

  const [campaignName, setCampaignName] = useState('');
  const [scope, setScope] = useState(REVIEW_SCOPES[0]);
  const [dueDate, setDueDate] = useState('');
  const [creating, setCreating] = useState(false);

  const [campaigns, setCampaigns] = useState<AccessReviewView[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [revoking, setRevoking] = useState(false);

  const loadReviews = useCallback(async () => {
    try {
      setCampaigns(await accessReviewList());
      setLoadError(null);
    } catch (e) {
      setLoadError(errorMessage(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    void loadReviews();
    loadSsoEnforcement()
      .then((view) => { if (!cancelled) setEnforcement(view); })
      .catch((e) => { if (!cancelled) setEnforcementError(errorMessage(e)); });
    // Requiring SSO without a signed-in session would fail every governed
    // command closed, including this one — don't offer the switch until sign-in.
    loadSsoSession()
      .then((session) => { if (!cancelled) setSsoSession(session); })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, [loadReviews]);

  const dueDays = dueDaysFrom(dueDate);
  const dueInvalid = Boolean(dueDate) && (dueDays === null || Date.parse(`${dueDate}T00:00:00`) <= Date.now());

  const handleEnforce = async (next: boolean) => {
    setEnforcing(true);
    setEnforcementError(null);
    try {
      await setEnforceSso(next);
      setEnforcement(await loadSsoEnforcement());
    } catch (e) {
      setEnforcementError(errorMessage(e));
    } finally {
      setEnforcing(false);
    }
  };

  const handleCreate = async () => {
    const name = campaignName.trim();
    if (!name || dueInvalid) return;
    setCreating(true);
    setActionError(null);
    setNotice(null);
    try {
      const created = await accessReviewCreate(`${scope} — ${name}`, dueDays);
      setNotice(`Campaign “${created.campaignName}” created. Due ${shortDate(created.dueAt)}.`);
      setCampaignName('');
      setDueDate('');
      await loadReviews();
    } catch (e) {
      setActionError(errorMessage(e));
    } finally {
      setCreating(false);
    }
  };

  const handleVote = async (id: string, decision: 'approve' | 'reject') => {
    setBusyId(id);
    setActionError(null);
    setNotice(null);
    try {
      await accessReviewVote(id, decision);
      setNotice(decision === 'approve' ? 'Vote recorded: approved.' : 'Vote recorded: rejected.');
      await loadReviews();
    } catch (e) {
      setActionError(errorMessage(e));
    } finally {
      setBusyId(null);
    }
  };

  const handleAutoRevoke = async () => {
    setRevoking(true);
    setActionError(null);
    setNotice(null);
    try {
      const result = await accessReviewAutoRevoke();
      setNotice(`Closed ${result.campaignsClosed} overdue campaign${result.campaignsClosed === 1 ? '' : 's'}; revoked ${result.assetsRevoked} asset${result.assetsRevoked === 1 ? '' : 's'}.`);
      await loadReviews();
    } catch (e) {
      setActionError(errorMessage(e));
    } finally {
      setRevoking(false);
    }
  };

  const enforcementLabel = !enforcement
    ? 'Not loaded'
    : !enforcement.enforced
      ? 'Not enforced'
      : enforcement.satisfied
        ? 'Enforced · session valid'
        : 'Session needed';

  return (
    <Section
      id="identity"
      title="Identity and access reviews"
      description="Require a signed-in identity and run local review campaigns. Votes, closures and revocations are recorded in this app; nothing is sent over the network."
    >
      <PlanGate feature="sso">
        <SettingsGroup>
          <SettingsRow title="Require SSO" labelFor="identity-enforce-sso" description="Governed commands fail closed until a valid SSO session is present.">
            <Toggle
              id="identity-enforce-sso"
              label="Require SSO"
              checked={enforcement?.enforced ?? false}
              onChange={(v) => void handleEnforce(v)}
              disabled={enforcing || enforcement === null || (!enforcement.enforced && !ssoSession)}
            />
            <StatusPill tone={enforcement?.enforced ? (enforcement.satisfied ? 'ok' : 'warn') : undefined}>{enforcementLabel}</StatusPill>
          </SettingsRow>
        </SettingsGroup>
        {!enforcement?.enforced && !ssoSession && (
          <p className="mt-2 text-[12.5px] text-ink-muted">
            Sign in with SSO above before turning this on, so you don’t lock yourself out.
          </p>
        )}
      </PlanGate>
      {enforcement?.reason && (
        <Notice tone={enforcement.satisfied ? 'info' : 'warn'}>{enforcement.reason}</Notice>
      )}
      {enforcementError && (
        <div className="mt-3">
          <Notice tone="danger" title="Couldn’t change SSO enforcement">{enforcementError}</Notice>
        </div>
      )}

      <div className="mt-6">
        <h3 className="mb-3 text-[14px] font-semibold text-ink">New access review campaign</h3>
        <div className="grid gap-4 md:grid-cols-3">
          <Field label="Campaign name" htmlFor="review-name">
            <TextInput id="review-name" value={campaignName} onChange={(e) => setCampaignName(e.target.value)} placeholder="Q4 access review" />
          </Field>
          <Field label="Scope" htmlFor="review-scope" hint="Recorded in the campaign name; the backend stores a name and a due date.">
            <Select id="review-scope" value={scope} onChange={(e) => setScope(e.target.value)} className="w-full">
              {REVIEW_SCOPES.map((option) => (
                <option key={option} value={option}>{option}</option>
              ))}
            </Select>
          </Field>
          <Field label="Due date" htmlFor="review-due" error={dueInvalid ? 'Choose a date in the future.' : null} hint="Blank uses the backend default of 21 days.">
            <TextInput
              id="review-due"
              type="date"
              value={dueDate}
              onChange={(e) => setDueDate(e.target.value)}
              aria-invalid={dueInvalid ? true : undefined}
            />
          </Field>
        </div>
        <div className="mt-3">
          <Button variant="primary" onClick={() => void handleCreate()} disabled={!campaignName.trim() || dueInvalid} loading={creating}>
            Create campaign
          </Button>
        </div>
      </div>

      <div className="mt-6">
        <h3 className="mb-3 text-[14px] font-semibold text-ink">Access review campaigns</h3>
        {loading ? (
          <LoadingRows rows={2} label="Loading access reviews" />
        ) : (
          <SettingsGroup>
            {(campaigns ?? []).length === 0 ? (
              <SettingsRow title="No campaigns yet" description="Create one above, then record approve or reject votes here." />
            ) : (
              (campaigns ?? []).map((review) => (
                <SettingsRow
                  key={review.id}
                  title={`${review.campaignName}`}
                  description={`${shortDate(review.dueAt)} · ${review.createdBy || 'local'}`}
                  stack
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <StatusPill tone={review.status === 'closed' ? 'ok' : 'accent'}>{review.status}</StatusPill>
                    <Button size="sm" onClick={() => void handleVote(review.id, 'approve')} disabled={review.status !== 'open' || busyId !== null} loading={busyId === review.id}>
                      Approve
                    </Button>
                    <Button size="sm" onClick={() => void handleVote(review.id, 'reject')} disabled={review.status !== 'open' || busyId !== null} loading={busyId === review.id}>
                      Reject
                    </Button>
                  </div>
                </SettingsRow>
              ))
            )}
          </SettingsGroup>
        )}
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <Button onClick={() => void handleAutoRevoke()} loading={revoking}>Run auto-revoke</Button>
          <span className="text-[12.5px] text-ink-muted">Closes overdue campaigns and revokes their assets.</span>
        </div>
      </div>

      {notice && (
        <div className="mt-4">
          <Notice tone="ok">{notice}</Notice>
        </div>
      )}
      {loadError && (
        <div className="mt-4">
          <Notice tone="danger" title="Couldn’t load access reviews" action={<Button size="sm" onClick={() => void loadReviews()}>Try again</Button>}>
            {loadError}
          </Notice>
        </div>
      )}
      {actionError && (
        <div className="mt-3">
          <Notice tone="danger">{actionError}</Notice>
        </div>
      )}
    </Section>
  );
}

// ─── IT deployment ──────────────────────────────────────────────────────────

const CHANNELS = [
  { value: 'stable', label: 'Stable' },
  { value: 'beta', label: 'Beta' },
  { value: 'nightly', label: 'Nightly' },
];

export function ItAdminSection() {
  const licenseTier = useAppStore((s) => s.licenseTier);
  const [update, setUpdate] = useState<AutoUpdateView | null>(null);
  const [updateBase, setUpdateBase] = useState('');
  const [proxy, setProxy] = useState<ProxyView | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [deployJson, setDeployJson] = useState('');
  const [deployError, setDeployError] = useState<string | null>(null);
  const [report, setReport] = useState<ItUsageReportView | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const [exporting, setExporting] = useState<'gpo' | 'report' | null>(null);
  const [loadingDeploy, setLoadingDeploy] = useState(false);
  const updateSave = useSaveState();
  const deploySave = useSaveState();

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const [u, p] = await Promise.all([loadAutoUpdate(), loadItProxy().catch(() => null)]);
      setUpdate(u);
      setUpdateBase(JSON.stringify(u));
      setProxy(p);
    } catch (e) {
      setLoadError(errorMessage(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const updateDirty = update !== null && JSON.stringify(update) !== updateBase;
  const hoursInvalid = update !== null && (!Number.isInteger(update.checkIntervalHours) || update.checkIntervalHours < 1 || update.checkIntervalHours > 720);

  const handleSaveUpdate = async () => {
    if (!update) return;
    const result = await updateSave.run(() => saveAutoUpdate(update));
    if (result.ok) setUpdateBase(JSON.stringify(update));
  };

  const handleLoadDeploy = async () => {
    setLoadingDeploy(true);
    setDeployError(null);
    try {
      setDeployJson(JSON.stringify(await loadDeployment(), null, 2));
    } catch (e) {
      setDeployError(`Couldn’t load the current config: ${errorMessage(e)}`);
    } finally {
      setLoadingDeploy(false);
    }
  };

  const handleApplyDeploy = async () => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(deployJson);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('The config must be a JSON object');
      setDeployError(null);
    } catch (e) {
      setDeployError(`That isn’t valid JSON: ${errorMessage(e)}`);
      return;
    }
    await deploySave.run(() => applyDeployment(parsed));
  };

  const handleGpo = async () => {
    setExporting('gpo');
    setExportError(null);
    try {
      downloadFile('openllm-studio.admx', await exportGpo(), 'application/xml');
    } catch (e) {
      setExportError(`Couldn’t export the policy template: ${errorMessage(e)}`);
    } finally {
      setExporting(null);
    }
  };

  const handleReport = async () => {
    setExporting('report');
    setExportError(null);
    try {
      const r = await buildItReport(parseTier(licenseTier));
      setReport(r);
      downloadFile(`openllm-it-usage-${fileDateStamp()}.json`, JSON.stringify(r, null, 2), 'application/json');
    } catch (e) {
      setExportError(`Couldn’t build the usage report: ${errorMessage(e)}`);
    } finally {
      setExporting(null);
    }
  };

  return (
    <Section
      id="it-admin"
      title="IT deployment"
      description="For IT teams rolling Studio out to many machines: shared configuration, update policy, Windows policy templates and usage reports."
    >
      <PlanGate feature="it_admin">
        {loading ? (
          <LoadingRows rows={4} label="Loading IT settings" />
        ) : (
          <div className="space-y-8">
            {loadError && (
              <Notice tone="warn" title="Couldn’t read the update policy" action={<Button size="sm" onClick={() => void load()}>Try again</Button>}>
                {loadError}
              </Notice>
            )}

            {update && (
              <div>
                <h3 className="mb-3 text-[14px] font-semibold text-ink">Update policy</h3>
                <SettingsGroup>
                  <SettingsRow title="Check for updates automatically" labelFor="upd-enabled">
                    <Toggle id="upd-enabled" label="Check for updates automatically" checked={update.enabled} onChange={(v) => setUpdate({ ...update, enabled: v })} />
                  </SettingsRow>
                  <SettingsRow title="Release channel" labelFor="upd-channel" description="Stable gets tested releases only; beta and nightly get changes sooner.">
                    <Select id="upd-channel" value={update.updateChannel} onChange={(e) => setUpdate({ ...update, updateChannel: e.target.value })} className="w-[160px]">
                      {CHANNELS.map((c) => (
                        <option key={c.value} value={c.value}>
                          {c.label}
                        </option>
                      ))}
                    </Select>
                  </SettingsRow>
                  <SettingsRow title="Check every" labelFor="upd-hours" description="Between 1 hour and 30 days (720 hours).">
                    <TextInput
                      id="upd-hours"
                      type="number"
                      min={1}
                      max={720}
                      value={update.checkIntervalHours}
                      onChange={(e) => setUpdate({ ...update, checkIntervalHours: Math.trunc(Number(e.target.value)) || 0 })}
                      aria-invalid={hoursInvalid ? true : undefined}
                      className="w-24 text-right font-mono tabular-nums"
                    />
                    <span className="text-[13px] text-ink-muted">hours</span>
                  </SettingsRow>
                  <SettingsRow title="Require admin approval" labelFor="upd-approval" description="Updates download only after an admin approves them.">
                    <Toggle id="upd-approval" label="Require admin approval" checked={update.requireAdminApproval} onChange={(v) => setUpdate({ ...update, requireAdminApproval: v })} />
                  </SettingsRow>
                </SettingsGroup>
                <div className="mt-3 flex flex-wrap items-center gap-3">
                  <Button variant="primary" onClick={() => void handleSaveUpdate()} disabled={!updateDirty || hoursInvalid} loading={updateSave.saving}>
                    Save update policy
                  </Button>
                  <SaveStatus state={updateSave.state} error={updateSave.error} savedText="Update policy saved" fix="Try again." />
                </div>
              </div>
            )}

            <div>
              <h3 className="mb-1.5 text-[14px] font-semibold text-ink">Deployment config</h3>
              <p className="mb-3 max-w-[64ch] text-[13px] leading-relaxed text-ink-muted">
                One JSON file that sets the license key, model folders, disabled features, SSO, proxy and air-gap rules on a machine. Load the current config to start from, edit it, then apply.
              </p>
              <CodeWindow language="JSON" label="deployment config" value={deployJson}>
                <TextArea
                  aria-label="Deployment config JSON"
                  value={deployJson}
                  onChange={(e) => {
                    setDeployJson(e.target.value);
                    setDeployError(null);
                  }}
                  rows={8}
                  spellCheck={false}
                  placeholder='{ "organization_name": "Acme", "air_gap": false, … }'
                  className="min-h-[220px] !border-0 font-mono text-[12px] hover:!border-0 focus:!border-0"
                  aria-invalid={deployError ? true : undefined}
                />
              </CodeWindow>
              {deployError && <p role="alert" className="mt-1.5 text-[12.5px] text-ink">{deployError}</p>}
              <div className="mt-3 flex flex-wrap items-center gap-3">
                <Button onClick={() => void handleLoadDeploy()} loading={loadingDeploy}>
                  Load current config
                </Button>
                <Button variant="primary" onClick={() => void handleApplyDeploy()} disabled={!deployJson.trim()} loading={deploySave.saving}>
                  Apply config
                </Button>
                <SaveStatus state={deploySave.state} error={deploySave.error} savedText="Config applied" fix="Check the field names against the loaded config." />
              </div>
            </div>

            <div>
              <h3 className="mb-3 text-[14px] font-semibold text-ink">Proxy policy</h3>
              <SettingsGroup>
                {proxy && (proxy.httpProxy || proxy.httpsProxy || proxy.noProxy.length > 0) ? (
                  <>
                    <SettingsRow title="HTTP proxy"><span className="font-mono text-[12px] text-ink-soft">{proxy.httpProxy || 'None'}</span></SettingsRow>
                    <SettingsRow title="HTTPS proxy"><span className="font-mono text-[12px] text-ink-soft">{proxy.httpsProxy || 'None'}</span></SettingsRow>
                    <SettingsRow title="Skip the proxy for"><span className="font-mono text-[12px] text-ink-soft">{proxy.noProxy.join(', ') || 'None'}</span></SettingsRow>
                  </>
                ) : (
                  <SettingsRow title="No proxy policy" description="Set one with the deployment config above. Individual users can still set their own under General." />
                )}
              </SettingsGroup>
            </div>

            <div>
              <h3 className="mb-3 text-[14px] font-semibold text-ink">Exports</h3>
              <SettingsGroup>
                <SettingsRow title="Windows policy template" description="An ADMX file for Group Policy, so you can manage Studio settings from your domain.">
                  <Button onClick={() => void handleGpo()} loading={exporting === 'gpo'}>
                    Download .admx
                  </Button>
                </SettingsRow>
                <SettingsRow title="Usage report" description="Sessions, messages, models used and disk use on this machine, as JSON for your IT inventory.">
                  <Button onClick={() => void handleReport()} loading={exporting === 'report'}>
                    Download report
                  </Button>
                </SettingsRow>
              </SettingsGroup>
              {report && (
                <p className="mt-2 text-[13px] text-ink-muted" role="status">
                  Report saved to your downloads: <span className="tabular-nums text-ink-soft">{report.totalSessions}</span> sessions,{' '}
                  <span className="tabular-nums text-ink-soft">{report.totalMessages}</span> messages,{' '}
                  <span className="tabular-nums text-ink-soft">{Math.round(report.diskUsageMb).toLocaleString()} MB</span> on disk.
                </p>
              )}
              {exportError && (
                <div className="mt-3">
                  <Notice tone="danger">{exportError}</Notice>
                </div>
              )}
            </div>
          </div>
        )}
      </PlanGate>
    </Section>
  );
}
