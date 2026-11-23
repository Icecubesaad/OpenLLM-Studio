import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { useAppStore } from '../store/appStore';
import { useLicenseSnapshot } from '../hooks/useLicenseSnapshot';
import { PLAN_LABEL, formatLicenseDate, parseTier } from '../lib/licenseState';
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
import { Notice, StatusText, cx } from '../components/settings/SettingsKit';

/** The ADOPT tabs are local to this page; adminTabs.ts is shared and untouched. */
type AdminTabWithAdopt = AdminTab | 'receipts' | 'passport' | 'fleet' | 'gpu-pool' | 'scim' | 'evidence-templates' | 'metrics' | 'personas';

const TABS: { id: AdminTabWithAdopt; label: string; icon: string; gapBefore?: boolean }[] = [
  { id: 'dashboard', label: 'Dashboard', icon: 'M3 12l2-2m0 0l7-7 7 7M5 10v10a1 1 0 001 1h3m10-11l2 2m-2-2v10a1 1 0 01-1 1h-3m-6 0a1 1 0 001-1v-4a1 1 0 011-1h2a1 1 0 011 1v4a1 1 0 001 1m-6 0h6' },
  { id: 'members', label: 'Members', icon: 'M12 4.354a4 4 0 110 5.292M15 21H3v-1a6 6 0 0112 0v1zm0 0h6v-1a6 6 0 00-9-5.197m13.5-9a2.5 2.5 0 11-5 0 2.5 2.5 0 015 0z', gapBefore: true },
  { id: 'scim', label: 'SCIM', icon: 'M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z' },
  { id: 'models', label: 'Model registry', icon: 'M19 11H5m14 0a2 2 0 012 2v6a2 2 0 01-2 2H5a2 2 0 01-2-2v-6a2 2 0 012-2m14 0V9a2 2 0 00-2-2M5 11V9a2 2 0 012-2m0 0V5a2 2 0 012-2h6a2 2 0 012 2v2M7 7h10' },
  { id: 'sessions', label: 'Shared sessions', icon: 'M8 12h.01M12 12h.01M16 12h.01M21 12c0 4.418-4.03 8-9 8a9.863 9.863 0 01-4.255-.949L3 20l1.395-3.72C3.512 15.042 3 13.574 3 12c0-4.418 4.03-8 9-8s9 3.582 9 8z' },
  { id: 'saved', label: 'Saved checkpoints', icon: 'M5 5a2 2 0 012-2h10a2 2 0 012 2v16l-7-3.5L5 21V5z' },
  { id: 'prompts', label: 'Prompt library', icon: 'M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z' },
  { id: 'usage', label: 'Usage', icon: 'M13 7h8m0 0v8m0-8l-8 8-4-4-6 6', gapBefore: true },
  { id: 'audit', label: 'Audit log', icon: 'M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2m-3 7h3m-3 4h3m-6-4h.01M9 16h.01' },
  { id: 'compliance', label: 'Compliance', icon: 'M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z' },
  { id: 'metrics', label: 'Metrics', icon: 'M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z', gapBefore: true },
  { id: 'personas', label: 'Personas', icon: 'M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0z' },
  { id: 'receipts', label: 'Receipts', icon: 'M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2m-6 9l2 2 4-4', gapBefore: true },
  { id: 'passport', label: 'Passport', icon: 'M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z' },
  { id: 'evidence-templates', label: 'Evidence templates', icon: 'M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2m-6 9l2 2 4-4' },
  { id: 'fleet', label: 'Fleet', icon: 'M5 12h14M5 12a2 2 0 01-2-2V6a2 2 0 012-2h14a2 2 0 012 2v4a2 2 0 01-2 2M5 12a2 2 0 00-2 2v4a2 2 0 002 2h14a2 2 0 002-2v-4a2 2 0 00-2-2m-2-4h.01M17 16h.01' },
  { id: 'gpu-pool', label: 'GPU pool', icon: 'M5 12h14M5 12a2 2 0 01-2-2V6a2 2 0 012-2h14a2 2 0 012 2v4a2 2 0 01-2 2M5 12a2 2 0 00-2 2v4a2 2 0 002 2h14a2 2 0 002-2v-4a2 2 0 00-2-2m-2-4h.01M17 16h.01' },
  { id: 'cluster', label: 'GPU cluster', icon: 'M5 12h14M5 12a2 2 0 01-2-2V6a2 2 0 012-2h14a2 2 0 012 2v4a2 2 0 01-2 2M5 12a2 2 0 00-2 2v4a2 2 0 002 2h14a2 2 0 002-2v-4a2 2 0 00-2-2m-2-4h.01M17 16h.01', gapBefore: true },
  { id: 'host', label: 'Host and policy', icon: 'M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.066 2.573c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.573 1.066c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.066-2.573c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z M15 12a3 3 0 11-6 0 3 3 0 016 0z' },
];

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

  if (!isTeamOrAbove) {
    return (
      <div className="flex h-full flex-col bg-[#141413]">
        <CustomTitleBar />
        <div className="flex flex-1 items-center overflow-y-auto px-8 py-10 min-[1100px]:px-[12%]">
          <div className="w-full max-w-[520px]">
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
            <WhopPaywall tier="team" feature="Team admin" />
          </div>
        </div>
      </div>
    );
  }

  const plan = PLAN_LABEL[parseTier(licenseTier)];

  return (
    <div className="flex h-full min-h-0 flex-col bg-[#141413]">
      <CustomTitleBar />
      <div className="flex min-h-0 flex-1 flex-col min-[1100px]:flex-row">
        <aside className="shrink-0 border-b border-[rgba(250,249,245,0.07)] bg-[#1a1a18] min-[1100px]:w-[232px] min-[1100px]:overflow-y-auto min-[1100px]:border-b-0 min-[1100px]:border-r">
          <div className="hidden px-5 pb-3 pt-5 min-[1100px]:block">
            <h2 className="font-display text-[20px] leading-tight tracking-display text-[#faf9f5]">Team admin</h2>
            <p className="mt-1.5 flex items-center gap-2 text-[12px] text-[#a09d96]">
              <span>{plan} plan</span>
              {hostStatusKnown && <StatusText tone={teamHostStatus.running ? 'ok' : 'neutral'}>{teamHostStatus.running ? 'Host running' : 'Host stopped'}</StatusText>}
            </p>
          </div>
          <div role="tablist" aria-label="Team admin sections" className="flex gap-1 overflow-x-auto px-3 py-2 min-[1100px]:flex-col min-[1100px]:overflow-visible min-[1100px]:pb-4 min-[1100px]:pt-0">
            {TABS.map((tab, i) => {
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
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
                    'relative flex shrink-0 items-center gap-2.5 whitespace-nowrap rounded-[10px] px-3 py-2 text-[13px] transition-colors focus-visible:rounded-[10px] motion-reduce:transition-none min-[1100px]:w-full',
                    tab.gapBefore && 'min-[1100px]:mt-3',
                    active ? 'bg-[#252320] font-medium text-[#faf9f5]' : 'text-[#a09d96] hover:bg-[rgba(250,249,245,0.05)] hover:text-[#faf9f5]',
                  )}
                >
                  {active && <span aria-hidden="true" className="absolute left-0 top-2 hidden h-[calc(100%-16px)] w-[2px] rounded-full bg-[#C15F3C] min-[1100px]:block" />}
                  <svg className={cx('h-4 w-4 shrink-0', active ? 'text-[#C15F3C]' : 'text-[#6c6a64]')} fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.8} aria-hidden="true">
                    <path strokeLinecap="round" strokeLinejoin="round" d={tab.icon} />
                  </svg>
                  {tab.label}
                </button>
              );
            })}
          </div>
        </aside>

        <main ref={contentRef} id="admin-panel" role="tabpanel" aria-labelledby={`admin-tab-${activeTab}`} className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto w-full max-w-[920px] px-6 pb-12 pt-8 min-[1100px]:px-10 min-[1100px]:pt-10">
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
          </div>
        </main>
      </div>
    </div>
  );
}
