import { Fragment, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { useAppStore } from '../store/appStore';
import { useLicenseSnapshot } from '../hooks/useLicenseSnapshot';
import { PLAN_LABEL, SETTINGS_TAB_HANDOFF_KEY, formatLicenseDate, parseTier } from '../lib/licenseState';
import { CustomTitleBar } from '../components/CustomTitleBar';
import { TeamDashboard } from '../components/TeamAdmin/TeamDashboard';
import { TeamMembers } from '../components/TeamAdmin/TeamMembers';
import { TeamModels } from '../components/TeamAdmin/TeamModels';
import { TeamSessions } from '../components/TeamAdmin/TeamSessions';
import { TeamPrompts } from '../components/TeamAdmin/TeamPrompts';
import { TeamAuditLog } from '../components/TeamAdmin/TeamAuditLog';
import { TeamCompliance } from '../components/TeamAdmin/TeamCompliance';
import { TeamHostControl } from '../components/TeamAdmin/TeamHostControl';
import { TeamUsage } from '../components/TeamAdmin/TeamUsage';
import { SavedSessions } from '../components/TeamAdmin/SavedSessions';
import type { AdminTab } from '../components/TeamAdmin/adminTabs';
import { CompliancePassportPanel, EvidenceTemplatesPanel, FleetConsole, GpuPoolPanel, ReceiptsPanel, ScimPanel } from '../components/Enterprise';
import { MetricsDashboard } from '../components/Enterprise/MetricsDashboard';
import { PersonaSwitcher } from '../components/Personas/PersonaSwitcher';
import { WhopPaywall } from '../components/WhopPaywall';
import { ClusterModePanel } from '../components/ClusterMode';
import { Breadcrumb, Button, Notice, StatusText, cx } from '../components/settings/SettingsKit';

/** Mirrored from SettingsPage.tsx — the ADOPT sub-section to open after landing. */
const SETTINGS_ADOPT_HANDOFF_KEY = 'openllm-settings-adopt-section';

/** The ADOPT tabs are local to this page; adminTabs.ts is shared and untouched. */
type AdminTabWithAdopt = AdminTab | 'receipts' | 'passport' | 'fleet' | 'gpu-pool' | 'scim' | 'evidence-templates' | 'metrics' | 'personas';

type AdminGroupLabel = 'Overview' | 'People' | 'Workspace' | 'Insights' | 'Operations' | 'Infrastructure';

const TABS: { id: AdminTabWithAdopt; label: string; group: AdminGroupLabel }[] = [
  { id: 'dashboard', label: 'Dashboard', group: 'Overview' },
  { id: 'members', label: 'Members', group: 'People' },
  { id: 'scim', label: 'SCIM', group: 'People' },
  { id: 'models', label: 'Model registry', group: 'Workspace' },
  { id: 'sessions', label: 'Shared sessions', group: 'Workspace' },
  { id: 'saved', label: 'Saved checkpoints', group: 'Workspace' },
  { id: 'prompts', label: 'Prompt library', group: 'Workspace' },
  { id: 'usage', label: 'Usage', group: 'Insights' },
  { id: 'audit', label: 'Audit log', group: 'Insights' },
  { id: 'compliance', label: 'Compliance', group: 'Insights' },
  { id: 'metrics', label: 'Metrics', group: 'Insights' },
  { id: 'personas', label: 'Personas', group: 'Insights' },
  { id: 'receipts', label: 'Receipts', group: 'Operations' },
  { id: 'passport', label: 'Passport', group: 'Operations' },
  { id: 'evidence-templates', label: 'Evidence templates', group: 'Operations' },
  { id: 'fleet', label: 'Fleet', group: 'Operations' },
  { id: 'gpu-pool', label: 'GPU pool', group: 'Operations' },
  { id: 'cluster', label: 'GPU cluster', group: 'Infrastructure' },
  { id: 'host', label: 'Host and policy', group: 'Infrastructure' },
];

/** These Team admin destinations are local ADOPT tools: every plan can use them
 *  under Settings → Team & Enterprise → ADOPT tools. */
const FREE_ADOPT_TABS: Partial<Record<AdminTabWithAdopt, string>> = {
  receipts: 'receipts',
  passport: 'passport',
  'evidence-templates': 'evidence-templates',
  fleet: 'fleet',
  'gpu-pool': 'gpu-pool',
  metrics: 'metrics',
  personas: 'persona',
};

function openFreeTabInSettings(adoptSection: string): void {
  try {
    sessionStorage.setItem(SETTINGS_TAB_HANDOFF_KEY, 'team');
    sessionStorage.setItem(SETTINGS_ADOPT_HANDOFF_KEY, adoptSection);
  } catch {
    // Storage can be unavailable; Settings then opens on its defaults.
  }
  window.dispatchEvent(new CustomEvent('navigate-to-settings'));
}

interface HostStatus {
  running: boolean;
  addr: string | null;
  port: number;
}

export function TeamAdminPage() {
  const licenseTier = useAppStore((s) => s.licenseTier);
  const checkLicense = useAppStore((s) => s.checkLicense);
  const workspaceRoot = useAppStore((s) => s.workspaceRoot);
  const license = useLicenseSnapshot();
  const [activeTab, setActiveTab] = useState<AdminTabWithAdopt>('dashboard');
  const [teamHostStatus, setTeamHostStatus] = useState<HostStatus>({ running: false, addr: null, port: 9876 });
  const [hostStatusKnown, setHostStatusKnown] = useState(false);
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const contentRef = useRef<HTMLElement>(null);

  const isTeamOrAbove = licenseTier === 'team' || licenseTier === 'enterprise';

  useEffect(() => {
    void checkLicense();
  }, [checkLicense]);

  useEffect(() => {
    if (!isTeamOrAbove) return;
    let cancelled = false;
    const poll = async () => {
      if (document.hidden) return;
      try {
        const status = await invoke<HostStatus>('get_team_host_status');
        if (!cancelled) {
          setTeamHostStatus(status);
          setHostStatusKnown(true);
        }
      } catch {
        if (!cancelled) setHostStatusKnown(false);
      }
    };
    void poll();
    const id = setInterval(poll, 5000);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [isTeamOrAbove]);

  useEffect(() => {
    contentRef.current?.scrollTo({ top: 0 });
  }, [activeTab]);

  const onTabKeyDown = (e: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const last = TABS.length - 1;
    let next = -1;
    if (e.key === 'ArrowDown' || e.key === 'ArrowRight') next = index === last ? 0 : index + 1;
    else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') next = index === 0 ? last : index - 1;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = last;
    if (next < 0) return;
    e.preventDefault();
    setActiveTab(TABS[next].id);
    tabRefs.current[next]?.focus();
  };

  const plan = PLAN_LABEL[parseTier(licenseTier)];
  const gated = !isTeamOrAbove;
  const currentLabel = gated && activeTab === 'dashboard'
    ? 'Plan comparison'
    : TABS.find((t) => t.id === activeTab)?.label ?? 'Dashboard';
  const freeAdoptSection = gated ? FREE_ADOPT_TABS[activeTab] ?? null : null;

  return (
    <div className="flex h-full min-h-0 flex-col bg-canvas">
      <CustomTitleBar />
      <div className="flex min-h-0 flex-1 flex-col min-[1100px]:flex-row">
        <aside className="flex min-h-0 shrink-0 flex-col overflow-y-auto border-b border-canvas-hairline bg-canvas-raised min-[1100px]:w-[232px] min-[1100px]:border-b-0 min-[1100px]:border-r">
          <div className="hidden px-6 pb-5 pt-6 min-[1100px]:block">
            <h2 className="font-display text-[20px] leading-tight tracking-display text-ink">Team admin</h2>
            <p className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] text-ink-muted">
              <span>{plan} plan</span>
              {hostStatusKnown && <StatusText tone={teamHostStatus.running ? 'ok' : 'neutral'}>{teamHostStatus.running ? 'Host running' : 'Host stopped'}</StatusText>}
            </p>
          </div>
          <div role="tablist" aria-label="Team admin sections" className="flex gap-0.5 overflow-x-auto px-3 pb-2 min-[1100px]:min-h-0 min-[1100px]:flex-1 min-[1100px]:flex-col min-[1100px]:overflow-y-auto min-[1100px]:pb-4">
            {TABS.map((tab, i) => {
              const active = activeTab === tab.id;
              const firstInGroup = i === 0 || TABS[i - 1].group !== tab.group;
              return (
                <Fragment key={tab.id}>
                  {firstInGroup && (
                    <div role="presentation" className="hidden border-t border-canvas-hairline px-6 pb-1.5 pt-4 text-[12px] leading-tight text-ink-muted first:border-t-0 first:pt-0 min-[1100px]:block">
                      {tab.group}
                    </div>
                  )}
                  <button
                    ref={(el) => {
                      tabRefs.current[i] = el;
                    }}
                    type="button"
                    role="tab"
                    id={`admin-tab-${tab.id}`}
                    aria-selected={active}
                    aria-controls="admin-panel"
                    tabIndex={active ? 0 : -1}
                    data-testid={`admin-tab-${tab.id}`}
                    onClick={() => setActiveTab(tab.id)}
                    onKeyDown={(e) => onTabKeyDown(e, i)}
                    className={cx(
                      'flex shrink-0 items-center px-3 py-2.5 text-[13px] transition-colors motion-reduce:transition-none min-[1100px]:w-full',
                      active ? 'font-medium text-ink' : 'text-ink-muted hover:text-ink',
                    )}
                  >
                    <span className={cx('min-w-0 truncate', active && 'border-b border-coral pb-0.5')}>
                      {gated && tab.id === 'dashboard' ? 'Plan comparison' : tab.label}
                    </span>
                  </button>
                </Fragment>
              );
            })}
          </div>
        </aside>

        <main ref={contentRef} id="admin-panel" role="tabpanel" aria-labelledby={`admin-tab-${activeTab}`} className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto w-full max-w-[920px] px-6 pb-12 pt-8 min-[1100px]:px-8 min-[1100px]:pt-10">
            <Breadcrumb
              items={
                gated
                  ? [{ label: 'Workspace' }, { label: 'Team admin' }, { label: currentLabel }]
                  : [
                      { label: 'Workspace' },
                      { label: 'Team admin', onClick: () => setActiveTab('dashboard') },
                      { label: currentLabel },
                    ]
              }
            />
            {gated ? (
              <>
                {license.status.kind === 'lapsed' && (
                  <div className="mb-6">
                    <Notice tone="danger" title="Your paid plan has lapsed">
                      {license.status.reason === 'expired'
                        ? `The subscription ended on ${formatLicenseDate(license.status.at)}.`
                        : `Studio couldn’t re-check your license before ${formatLicenseDate(license.status.at)}.`}{' '}
                      Renew, then paste your key under Settings → Team &amp; Enterprise to restore Team admin.
                    </Notice>
                  </div>
                )}
                {freeAdoptSection ? (
                  <div className="border border-canvas-hairline bg-canvas p-5">
                    <h2 className="font-display text-[20px] leading-tight tracking-display text-ink">
                      {currentLabel} is free on every plan
                    </h2>
                    <p className="mt-2 max-w-[62ch] text-[13px] leading-relaxed text-ink-muted">
                      This tool runs locally from Settings → Team &amp; Enterprise → ADOPT tools. No Team plan is needed.
                    </p>
                    <Button
                      variant="primary"
                      className="mt-4"
                      onClick={() => openFreeTabInSettings(freeAdoptSection)}
                    >
                      Open free {currentLabel} in Settings
                    </Button>
                  </div>
                ) : (
                  <div className="[&>div]:!max-w-none">
                    <WhopPaywall tier="team" feature="Team admin" />
                  </div>
                )}
              </>
            ) : (
              <>
                {license.status.kind === 'renewal-due' && (
                  <div className="mb-6">
                    <Notice tone="warn" title="Your license needs renewing">
                      Renew by {formatLicenseDate(license.status.by)} to keep Team admin. Paste your key again under Settings → Team &amp; Enterprise.
                    </Notice>
                  </div>
                )}
                {activeTab === 'dashboard' && <TeamDashboard teamHostStatus={teamHostStatus} onNavigate={setActiveTab} />}
                {activeTab === 'members' && <TeamMembers />}
                {activeTab === 'scim' && <ScimPanel />}
                {activeTab === 'models' && <TeamModels />}
                {activeTab === 'sessions' && <TeamSessions />}
                {activeTab === 'saved' && <SavedSessions workspaceRoot={workspaceRoot || ''} />}
                {activeTab === 'prompts' && <TeamPrompts />}
                {activeTab === 'usage' && <TeamUsage />}
                {activeTab === 'audit' && <TeamAuditLog />}
                {activeTab === 'compliance' && <TeamCompliance />}
                {activeTab === 'metrics' && <MetricsDashboard />}
                {activeTab === 'personas' && <PersonaSwitcher />}
                {activeTab === 'receipts' && <ReceiptsPanel />}
                {activeTab === 'passport' && <CompliancePassportPanel />}
                {activeTab === 'evidence-templates' && <EvidenceTemplatesPanel />}
                {activeTab === 'fleet' && <FleetConsole />}
                {activeTab === 'gpu-pool' && <GpuPoolPanel />}
                {activeTab === 'cluster' && <ClusterModePanel />}
                {activeTab === 'host' && <TeamHostControl teamHostStatus={teamHostStatus} onStatusChange={setTeamHostStatus} />}
              </>
            )}
          </div>
        </main>
      </div>
    </div>
  );
}
