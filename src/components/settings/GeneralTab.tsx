import { useEffect, useMemo, useState } from 'react';
import { getUserProfile, setUserProfile } from '../../lib/tauri';
import { isLikelyEmail, isValidHttpUrl, loadProxySettings, saveProxySettings, type ProxyForm } from '../../lib/enterpriseIpc';
import { BackupSection } from '../BackupSection';
import {
  Button,
  Field,
  GroupHeader,
  Kbd,
  Notice,
  PageHeader,
  SaveStatus,
  Section,
  SettingsGroup,
  SettingsRow,
  TextInput,
  errorMessage,
  useSaveState,
} from './SettingsKit';

const EMPTY_PROXY: ProxyForm = { httpProxy: '', httpsProxy: '', noProxy: '' };

export function GeneralTab() {
  const [profile, setProfile] = useState({ name: '', email: '' });
  const [profileBase, setProfileBase] = useState({ name: '', email: '' });
  const [profileLoadError, setProfileLoadError] = useState<string | null>(null);
  const [proxy, setProxy] = useState<ProxyForm>(EMPTY_PROXY);
  const [proxyBase, setProxyBase] = useState<ProxyForm>(EMPTY_PROXY);
  const [proxyLoadError, setProxyLoadError] = useState<string | null>(null);
  const profileSave = useSaveState();
  const proxySave = useSaveState();

  useEffect(() => {
    let cancelled = false;
    getUserProfile()
      .then((p) => {
        if (cancelled) return;
        const next = { name: p?.name ?? '', email: p?.email ?? '' };
        setProfile(next);
        setProfileBase(next);
      })
      .catch((e) => !cancelled && setProfileLoadError(errorMessage(e)));
    loadProxySettings()
      .then((p) => {
        if (cancelled) return;
        setProxy(p);
        setProxyBase(p);
      })
      .catch((e) => !cancelled && setProxyLoadError(errorMessage(e)));
    return () => {
      cancelled = true;
    };
  }, []);

  const profileDirty = profile.name !== profileBase.name || profile.email !== profileBase.email;
  const emailError = profile.email.trim() && !isLikelyEmail(profile.email.trim()) ? 'Enter an email like you@company.com.' : null;

  const proxyDirty = useMemo(
    () => proxy.httpProxy !== proxyBase.httpProxy || proxy.httpsProxy !== proxyBase.httpsProxy || proxy.noProxy !== proxyBase.noProxy,
    [proxy, proxyBase],
  );
  const proxyErrors = {
    httpProxy: proxy.httpProxy.trim() && !isValidHttpUrl(proxy.httpProxy.trim()) ? 'Start with http:// or https://, for example http://proxy:8080.' : null,
    httpsProxy: proxy.httpsProxy.trim() && !isValidHttpUrl(proxy.httpsProxy.trim()) ? 'Start with http:// or https://, for example https://proxy:8443.' : null,
  };
  const proxyInvalid = Boolean(proxyErrors.httpProxy || proxyErrors.httpsProxy);

  const saveProfile = async () => {
    const next = { name: profile.name.trim(), email: profile.email.trim() };
    const result = await profileSave.run(() => setUserProfile(next.name, next.email));
    if (result.ok) {
      setProfile(next);
      setProfileBase(next);
    }
  };

  const saveProxy = async () => {
    const next: ProxyForm = {
      httpProxy: proxy.httpProxy.trim(),
      httpsProxy: proxy.httpsProxy.trim(),
      noProxy: proxy.noProxy.trim(),
    };
    const result = await proxySave.run(() => saveProxySettings(next));
    if (result.ok) {
      setProxy(next);
      setProxyBase(next);
    }
  };

  const clearProxy = async () => {
    const result = await proxySave.run(() => saveProxySettings(EMPTY_PROXY));
    if (result.ok) {
      setProxy(EMPTY_PROXY);
      setProxyBase(EMPTY_PROXY);
    }
  };

  const retryProxy = async () => {
    try {
      const next = await loadProxySettings();
      setProxy(next);
      setProxyBase(next);
      setProxyLoadError(null);
    } catch (e) {
      setProxyLoadError(errorMessage(e));
    }
  };

  const proxyConfigured = Boolean(proxyBase.httpProxy || proxyBase.httpsProxy || proxyBase.noProxy);

  return (
    <div>
      <PageHeader title="General" description="Your profile, how Studio reaches the internet, and backups of your data." />

      <Section
        id="profile"
        title="Profile"
        description="Shown in the app and attached to exports from this computer."
        className="!mt-0 !border-t-0 !pt-0"
      >
        {profileLoadError && (
          <div className="mb-4">
            <Notice tone="warn" title="Couldn’t load your saved profile">
              {profileLoadError} You can still enter it again below.
            </Notice>
          </div>
        )}
        <SettingsGroup>
          <SettingsRow title="Name" labelFor="profile-name" description="How you appear in Studio.">
            <TextInput
              id="profile-name"
              value={profile.name}
              onChange={(e) => setProfile((p) => ({ ...p, name: e.target.value }))}
              placeholder="Your name"
              autoComplete="name"
              className="w-[280px]"
            />
          </SettingsRow>
          <SettingsRow title="Email" labelFor="profile-email" description="Used for support and license messages.">
            <div className="w-[280px] max-w-full">
              <TextInput
                id="profile-email"
                type="email"
                value={profile.email}
                onChange={(e) => setProfile((p) => ({ ...p, email: e.target.value }))}
                placeholder="you@company.com"
                autoComplete="email"
                aria-invalid={emailError ? true : undefined}
                aria-describedby={emailError ? 'profile-email-error' : undefined}
              />
              {emailError && (
                <p id="profile-email-error" role="alert" className="mt-1.5 text-[12.5px] text-ink">
                  {emailError}
                </p>
              )}
            </div>
          </SettingsRow>
        </SettingsGroup>
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <Button variant="primary" onClick={() => void saveProfile()} disabled={!profileDirty || Boolean(emailError)} loading={profileSave.saving}>
            Save profile
          </Button>
          <SaveStatus state={profileSave.state} error={profileSave.error} savedText="Profile saved" fix="Try again." />
          {!profileDirty && !emailError && (
            <span className="text-[12.5px] text-ink-muted">Edit your name or email to save a change.</span>
          )}
        </div>
      </Section>

      <Section
        id="proxy"
        title="Network proxy"
        description="Only needed on company or school networks that route web traffic through a proxy. Leave blank otherwise."
      >
        {proxyLoadError && (
          <div className="mb-4">
            <Notice
              tone="warn"
              title="Couldn’t load saved proxy settings"
              action={<Button size="sm" onClick={() => void retryProxy()}>Retry</Button>}
            >
              You can still enter them again below.
            </Notice>
          </div>
        )}
        <div className="grid gap-4 md:grid-cols-2">
          <Field label="HTTP proxy" htmlFor="proxy-http" error={proxyErrors.httpProxy}>
            <TextInput id="proxy-http" value={proxy.httpProxy} onChange={(e) => setProxy((p) => ({ ...p, httpProxy: e.target.value }))} placeholder="http://proxy:8080" spellCheck={false} aria-invalid={proxyErrors.httpProxy ? true : undefined} />
          </Field>
          <Field label="HTTPS proxy" htmlFor="proxy-https" error={proxyErrors.httpsProxy}>
            <TextInput id="proxy-https" value={proxy.httpsProxy} onChange={(e) => setProxy((p) => ({ ...p, httpsProxy: e.target.value }))} placeholder="https://proxy:8443" spellCheck={false} aria-invalid={proxyErrors.httpsProxy ? true : undefined} />
          </Field>
          <Field label="Skip the proxy for" htmlFor="proxy-skip" hint="Comma-separated hosts, like internal tools." className="md:col-span-2">
            <TextInput id="proxy-skip" value={proxy.noProxy} onChange={(e) => setProxy((p) => ({ ...p, noProxy: e.target.value }))} placeholder="localhost,127.0.0.1" spellCheck={false} />
          </Field>
        </div>
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <Button variant="primary" onClick={() => void saveProxy()} disabled={!proxyDirty || proxyInvalid} loading={proxySave.saving}>
            Save proxy
          </Button>
          <Button variant="ghost" onClick={() => void clearProxy()} disabled={proxySave.saving || (!proxyConfigured && !proxyDirty)}>
            Clear proxy
          </Button>
          {!proxyDirty && !proxyInvalid && (
            <span className="text-[12px] text-ink-muted">No proxy changes to save.</span>
          )}
          {proxyInvalid && (
            <span className="text-[12px] text-ink-muted">Fix the highlighted addresses to save.</span>
          )}
          <SaveStatus state={proxySave.state} error={proxySave.error} savedText="Proxy settings saved" fix="Check the addresses and try again." />
        </div>
      </Section>

      <div className="mt-8">
        <GroupHeader title="Keyboard shortcuts" hint="⌘K works anywhere. Ctrl+N works in the agent workspace." />
        <SettingsGroup>
          <SettingsRow title="Search" description="Open the command palette or focus session search.">
            <span className="flex items-center gap-1">
              <Kbd>⌘K</Kbd>
              <span aria-hidden="true" className="text-ink-faint">/</span>
              <Kbd>Ctrl K</Kbd>
            </span>
          </SettingsRow>
          <SettingsRow title="New chat session" description="Start a new session in the agent workspace.">
            <Kbd>Ctrl N</Kbd>
          </SettingsRow>
        </SettingsGroup>
      </div>

      <div className="mt-6">
        <BackupSection />
      </div>
    </div>
  );
}
