import { useEffect, useState } from 'react';
import { connectTeamHost, disconnectTeamHost, isUsingRemoteHost } from '../../lib/tauri';
import { downloadFile, fileDateStamp } from '../../lib/downloadFile';
import {
  buildAccessReport,
  eraseLocalUserData,
  exportUserDataJson,
  isValidHttpUrl,
  syncEnforcement,
  userProfile,
  type Enforcement,
} from '../../lib/enterpriseIpc';
import { useAppStore } from '../../store/appStore';
import { LicenseActivation } from '../LicenseActivation';
import { PlanGate } from '../PlanGate';
import { AirGapSection, IdentityAccessReviewSection, ItAdminSection, SsoSection } from './EnterpriseAdminSections';
import {
  Button,
  ConfirmDialog,
  DangerZone,
  Field,
  Notice,
  PageHeader,
  SaveStatus,
  Section,
  SecretInput,
  SettingsGroup,
  SettingsRow,
  StatusPill,
  TextInput,
  errorMessage,
  useSaveState,
} from './SettingsKit';

/** Ruled jump links; every id below is rendered by a Section on this tab. */
const SECTION_JUMPS: Array<[string, string]> = [
  ['plan', 'Plan'],
  ['team-connection', 'Team host'],
  ['team-policy', 'Team policy'],
  ['air-gap', 'Air-gap'],
  ['sso', 'SSO'],
  ['identity', 'Identity'],
  ['it-admin', 'IT admin'],
  ['data-compliance', 'Data & compliance'],
];

const FEATURE_NAMES: Record<string, string> = {
  cloud_providers: 'Cloud providers',
  compliance_export: 'Compliance exports',
  semantic_search: 'Semantic search',
  mcp_servers: 'MCP servers',
  agent_sessions: 'Agent sessions',
};

function explainConnectError(raw: string): string {
  if (/401|403|unauthor|token/i.test(raw)) return `${raw}. The token was rejected; ask your admin for a fresh one.`;
  if (/refused|unreachable|timed? ?out|network|dns|resolve/i.test(raw)) {
    return `${raw}. Check the address and port, that the host is running, and that you’re on the same network or VPN.`;
  }
  return `${raw}. Check the address and token with your admin.`;
}

// ─── Team connection ────────────────────────────────────────────────────────

function TeamConnectionSection() {
  const teamConnection = useAppStore((s) => s.teamConnection);
  const setTeamConnection = useAppStore((s) => s.setTeamConnection);
  const addToast = useAppStore((s) => s.addToast);
  const [host, setHost] = useState(teamConnection?.host ?? '');
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState<'connect' | 'disconnect' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const connected = Boolean(teamConnection);
  const hostError = host.trim() && !isValidHttpUrl(host.trim()) ? 'Include the scheme and port, for example http://192.168.1.20:9876.' : null;

  useEffect(() => {
    isUsingRemoteHost()
      .then((using) => {
        if (!using) setTeamConnection(null);
      })
      .catch(() => undefined);
  }, [setTeamConnection]);

  const handleConnect = async () => {
    setBusy('connect');
    setError(null);
    try {
      await connectTeamHost(host.trim(), token.trim());
      setTeamConnection({ host: host.trim(), token: token.trim() });
      setToken('');
      addToast('Connected to your team host', 'success');
    } catch (e) {
      setError(explainConnectError(errorMessage(e)));
    } finally {
      setBusy(null);
    }
  };

  const handleDisconnect = async () => {
    setBusy('disconnect');
    setError(null);
    try {
      await disconnectTeamHost();
      setTeamConnection(null);
      setHost('');
      setToken('');
      addToast('Disconnected. Studio is using this computer’s models again.', 'info');
    } catch (e) {
      setError(`Couldn’t disconnect: ${errorMessage(e)}`);
    } finally {
      setBusy(null);
    }
  };

  return (
    <Section
      id="team-connection"
      icon="server"
      title="Team host"
      description="Connect to a shared host to use your team’s GPU and shared models. Chats and agent runs then go through that machine."
      action={connected ? <StatusPill tone="ok">Connected</StatusPill> : <StatusPill>Not connected</StatusPill>}
    >
      {connected ? (
        <SettingsGroup>
          <SettingsRow title="Connected to" description="Disconnect to go back to models on this computer.">
            <span
              className="max-w-[320px] truncate rounded-lg bg-canvas-hairline px-2.5 py-1.5 font-mono text-[12px] text-ink-soft"
              title={teamConnection?.host}
            >
              {teamConnection?.host}
            </span>
            <Button onClick={() => void handleDisconnect()} loading={busy === 'disconnect'}>
              Disconnect
            </Button>
          </SettingsRow>
        </SettingsGroup>
      ) : (
        <div>
          <div className="grid gap-4 md:grid-cols-2">
            <Field label="Host address" htmlFor="team-host" error={hostError} hint="From your admin, for example http://192.168.1.20:9876.">
              <TextInput
                id="team-host"
                value={host}
                onChange={(e) => setHost(e.target.value)}
                placeholder="http://192.168.1.20:9876"
                spellCheck={false}
                aria-invalid={hostError ? true : undefined}
              />
            </Field>
            <Field label="Access token" htmlFor="team-token" hint="Shown to the admin when they start the host.">
              <SecretInput
                id="team-token"
                value={token}
                onChange={(e) => setToken(e.target.value)}
                placeholder="Paste your team token"
                revealLabel="Show token"
                className="w-full"
              />
            </Field>
          </div>
          <div className="mt-4 flex flex-wrap items-center gap-3">
            <Button
              variant="primary"
              onClick={() => void handleConnect()}
              disabled={!host.trim() || !token.trim() || Boolean(hostError)}
              loading={busy === 'connect'}
            >
              {busy === 'connect' ? 'Connecting…' : 'Connect'}
            </Button>
            {busy === 'connect' && (
              <span className="text-[13px] text-ink-muted" role="status">
                Reaching the host…
              </span>
            )}
          </div>
        </div>
      )}
      {error && (
        <div className="mt-4">
          <Notice tone="danger" title={connected ? 'Disconnect failed' : 'Couldn’t connect to the host'}>
            {error}
          </Notice>
        </div>
      )}
    </Section>
  );
}

// ─── Team policy ────────────────────────────────────────────────────────────

function TeamPolicySection({ enforcement, onChange }: { enforcement: Enforcement | null; onChange: (e: Enforcement) => void }) {
  const sync = useSaveState();
  const handleSync = async () => {
    const result = await sync.run(async () => syncEnforcement());
    if (result.ok) onChange(result.value);
  };
  const disabled = enforcement?.disabledFeatures ?? [];

  return (
    <Section
      id="team-policy"
      icon="shield"
      title="Team policy"
      description="Rules your admin applies to every member’s app. Sync to pick up the latest."
      action={
        <div className="flex items-center gap-3">
          <SaveStatus state={sync.state} error={sync.error} savedText="Policy up to date" fix="Try again." />
          <Button onClick={() => void handleSync()} loading={sync.saving}>
            Sync policy
          </Button>
        </div>
      }
    >
      <SettingsGroup>
        <SettingsRow title="Cloud providers" description="Whether this app may use OpenRouter, OpenAI or Claude.">
          {enforcement === null ? (
            <StatusPill>Not loaded</StatusPill>
          ) : enforcement.forceLocalOnly ? (
            <StatusPill tone="warn">Blocked (local-only)</StatusPill>
          ) : (
            <StatusPill tone="ok">Allowed</StatusPill>
          )}
        </SettingsRow>
        <SettingsRow title="Shared model host" description="Where your team wants model requests to go.">
          {enforcement?.modelHost ? (
            <span
              className="max-w-[320px] truncate rounded-lg bg-canvas-hairline px-2.5 py-1.5 font-mono text-[12px] text-ink-soft"
              title={enforcement.modelHost}
            >
              {enforcement.modelHost}
            </span>
          ) : (
            <StatusPill>Not set</StatusPill>
          )}
        </SettingsRow>
        <SettingsRow title="Turned off by your admin" description="Features your admin disabled for everyone.">
          {disabled.length ? (
            <span className="flex max-w-[360px] flex-wrap justify-end gap-1.5">
              {disabled.map((f) => (
                <StatusPill key={f} tone="warn" dot={false}>
                  {FEATURE_NAMES[f] ?? f}
                </StatusPill>
              ))}
            </span>
          ) : (
            <StatusPill tone="ok">Nothing</StatusPill>
          )}
        </SettingsRow>
      </SettingsGroup>
    </Section>
  );
}

// ─── Data and compliance ────────────────────────────────────────────────────

function DataComplianceSection() {
  const addToast = useAppStore((s) => s.addToast);
  const [userId, setUserId] = useState('');
  const [exporting, setExporting] = useState<'data' | 'access' | null>(null);
  const [message, setMessage] = useState<{ tone: 'ok' | 'danger'; text: string } | null>(null);
  const [confirmErase, setConfirmErase] = useState(false);
  const [erasing, setErasing] = useState(false);

  useEffect(() => {
    let cancelled = false;
    userProfile()
      .then((p) => !cancelled && p.email && setUserId((cur) => cur || p.email))
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  const handleExportData = async () => {
    const id = userId.trim();
    if (!id) return;
    setExporting('data');
    setMessage(null);
    try {
      const json = await exportUserDataJson(id);
      downloadFile(`openllm-user-data-${fileDateStamp()}.json`, json, 'application/json');
      setMessage({ tone: 'ok', text: 'Export saved to your downloads folder.' });
    } catch (e) {
      setMessage({ tone: 'danger', text: `Couldn’t export the data: ${errorMessage(e)}` });
    } finally {
      setExporting(null);
    }
  };

  const handleAccessReport = async () => {
    setExporting('access');
    setMessage(null);
    try {
      downloadFile(`openllm-access-report-${fileDateStamp()}.json`, await buildAccessReport(), 'application/json');
      setMessage({ tone: 'ok', text: 'Access report saved to your downloads folder.' });
    } catch (e) {
      setMessage({ tone: 'danger', text: `Couldn’t build the access report: ${errorMessage(e)}` });
    } finally {
      setExporting(null);
    }
  };

  const handleErase = async () => {
    setErasing(true);
    try {
      await eraseLocalUserData();
      setConfirmErase(false);
      addToast('Local data erased. Restart Studio to start fresh.', 'success');
    } catch (e) {
      setConfirmErase(false);
      setMessage({ tone: 'danger', text: `Couldn’t erase the data: ${errorMessage(e)}` });
    } finally {
      setErasing(false);
    }
  };

  return (
    <>
      <Section
        id="data-compliance"
        icon="clipboard"
        title="Data and compliance"
        description="Take your data with you, or hand an auditor a record of who can access what. Everything is generated from this computer."
      >
        {message && (
          <div className="mb-4">
            <Notice tone={message.tone}>{message.text}</Notice>
          </div>
        )}
        <SettingsGroup>
          <SettingsRow title="Export your data" description="Conversations, agent sessions, settings and audit events for one user, as JSON." stack>
            <div className="flex flex-wrap items-start gap-2">
              <Field label="User ID" htmlFor="export-user" hint="The email or ID this person appears under in the audit log." className="min-w-[240px] flex-1">
                <TextInput id="export-user" value={userId} onChange={(e) => setUserId(e.target.value)} placeholder="you@company.com" spellCheck={false} />
              </Field>
              <div className="mt-[26px]">
                <Button onClick={() => void handleExportData()} disabled={!userId.trim()} loading={exporting === 'data'}>
                  Download export
                </Button>
              </div>
            </div>
          </SettingsRow>
        </SettingsGroup>

        <div className="mt-4">
          <PlanGate feature="compliance_export">
            <SettingsGroup>
              <SettingsRow title="Access control report" description="Who has which role and what they can reach, as JSON for your auditors.">
                <Button onClick={() => void handleAccessReport()} loading={exporting === 'access'}>
                  Download report
                </Button>
              </SettingsRow>
            </SettingsGroup>
          </PlanGate>
        </div>
      </Section>

      <div className="mt-6">
        <DangerZone
          title="Erase local data"
          description="Permanently deletes conversations, agent sessions, projects, settings, prompts, team members and the audit log from this computer. Your license is kept. This can’t be undone, so export first."
        >
          <Button variant="danger" onClick={() => setConfirmErase(true)}>
            Erase local data…
          </Button>
        </DangerZone>
      </div>

      <ConfirmDialog
        open={confirmErase}
        title="Erase all local data?"
        description="Conversations, agent sessions, projects, settings, prompts, team members and the audit log are deleted for good. Models you’ve downloaded and your license stay."
        confirmLabel="Erase everything"
        requireText="erase"
        busy={erasing}
        onConfirm={() => void handleErase()}
        onCancel={() => !erasing && setConfirmErase(false)}
      />
    </>
  );
}

// ─── Tab ────────────────────────────────────────────────────────────────────

export function TeamEnterpriseTab({ enforcement, onEnforcementChange }: { enforcement: Enforcement | null; onEnforcementChange: (e: Enforcement) => void }) {
  return (
    <div>
      <PageHeader
        title="Team & Enterprise"
        description="Your plan and license, connecting to a team host, and the admin controls for regulated or managed deployments."
      />
      <nav
        aria-label="Team and enterprise sections"
        className="mb-6 flex flex-wrap gap-x-5 gap-y-2 border-y border-canvas-hairline py-2.5"
      >
        {SECTION_JUMPS.map(([id, label]) => (
          <a
            key={id}
            href={`#${id}`}
            className="text-[12px] text-ink-muted transition-colors hover:text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-coral motion-reduce:transition-none"
          >
            {label}
          </a>
        ))}
      </nav>
      <section id="plan" aria-label="Plan and license">
        <LicenseActivation />
      </section>
      <div className="mt-6">
        <TeamConnectionSection />
      </div>
      <div className="mt-6">
        <TeamPolicySection enforcement={enforcement} onChange={onEnforcementChange} />
      </div>
      <div className="mt-6">
        <AirGapSection />
      </div>
      <div className="mt-6">
        <SsoSection />
      </div>
      <div className="mt-6">
        <IdentityAccessReviewSection />
      </div>
      <div className="mt-6">
        <ItAdminSection />
      </div>
      <div className="mt-6">
        <DataComplianceSection />
      </div>
    </div>
  );
}
