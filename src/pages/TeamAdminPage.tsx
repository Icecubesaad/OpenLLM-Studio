import { useState, useEffect } from 'react';
import { useAppStore } from '../store/appStore';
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
import { WhopPaywall } from '../components/WhopPaywall';
import { ClusterModePanel } from '../components/ClusterMode';

type AdminTab = 'dashboard' | 'members' | 'models' | 'sessions' | 'saved' | 'prompts' | 'audit' | 'compliance' | 'usage' | 'cluster' | 'settings';

const tabs: { id: AdminTab; label: string; icon: string }[] = [
  { id: 'dashboard', label: 'Dashboard', icon: 'M3 12l2-2m0 0l7-7 7 7M5 10v10a1 1 0 001 1h3m10-11l2 2m-2-2v10a1 1 0 01-1 1h-3m-6 0a1 1 0 001-1v-4a1 1 0 011-1h2a1 1 0 011 1v4a1 1 0 001 1m-6 0h6' },
  { id: 'members', label: 'Members', icon: 'M12 4.354a4 4 0 110 5.292M15 21H3v-1a6 6 0 0112 0v1zm0 0h6v-1a6 6 0 00-9-5.197m13.5-9a2.5 2.5 0 11-5 0 2.5 2.5 0 015 0z' },
  { id: 'models', label: 'Model Registry', icon: 'M19 11H5m14 0a2 2 0 012 2v6a2 2 0 01-2 2H5a2 2 0 01-2-2v-6a2 2 0 012-2m14 0V9a2 2 0 00-2-2M5 11V9a2 2 0 012-2m0 0V5a2 2 0 012-2h6a2 2 0 012 2v2M7 7h10' },
  { id: 'sessions', label: 'Shared Sessions', icon: 'M8 12h.01M12 12h.01M16 12h.01M21 12c0 4.418-4.03 8-9 8a9.863 9.863 0 01-4.255-.949L3 20l1.395-3.72C3.512 15.042 3 13.574 3 12c0-4.418 4.03-8 9-8s9 3.582 9 8z' },
  { id: 'saved', label: 'Saved Checkpoints', icon: 'M12 10v4m0 0v4m0-4h4m-4 0H8m13 0a9 9 0 11-18 0 9 9 0 0118 0z' },
  { id: 'prompts', label: 'Prompt Library', icon: 'M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z' },
  { id: 'audit', label: 'Audit Log', icon: 'M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2m-3 7h3m-3 4h3m-6-4h.01M9 16h.01' },
  { id: 'compliance', label: 'Compliance', icon: 'M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z' },
  { id: 'usage', label: 'Usage & Analytics', icon: 'M13 7h8m0 0v8m0-8l-8 8-4-4-6 6' },
  { id: 'cluster', label: 'GPU Cluster', icon: 'M4.26 10.147a60.436 60.436 0 00-.491 6.347A48.627 48.627 0 0112 20.904a48.627 48.627 0 017.231-6.41 60.46 60.46 0 00-.491-6.347m-15.482 0a50.57 50.57 0 00-2.658-.813A59.905 59.905 0 0112 3.493a59.902 59.902 0 0110.399 5.84c-.896.248-1.783.52-2.658.814m-15.482 0A50.697 50.697 0 0112 13.489a50.702 50.702 0 017.74-3.342M6.75 15a.75.75 0 100-1.5.75.75 0 000 1.5zm0 0v-3.675A55.378 55.378 0 0112 8.443m-7.007 6.67L12 12.5m0 0l3.75 1.5M12 12.5v8.404' },
  { id: 'settings', label: 'Host & Enforcement', icon: 'M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.066 2.573c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.573 1.066c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.066-2.573c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z M15 12a3 3 0 11-6 0 3 3 0 016 0z' },
];

export function TeamAdminPage() {
  const { licenseTier, checkLicense, workspaceRoot } = useAppStore();
  const [activeTab, setActiveTab] = useState<AdminTab>('dashboard');
  const [teamHostStatus, setTeamHostStatus] = useState<{ running: boolean; addr: string | null; port: number }>({
    running: false,
    addr: null,
    port: 9876,
  });

  const isTeamOrAbove = licenseTier === 'team' || licenseTier === 'enterprise';

  useEffect(() => {
    const poll = async () => {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        const status = await invoke<{ running: boolean; addr: string | null; port: number }>('get_team_host_status');
        setTeamHostStatus(status);
      } catch { /* ignore */ }
    };
    poll();
    const interval = setInterval(poll, 5000);
    return () => clearInterval(interval);
  }, []);

  useEffect(() => { checkLicense(); }, [checkLicense]);

  if (!isTeamOrAbove) {
    return (
      <div className="h-full flex flex-col bg-[#0b1118]">
        <CustomTitleBar />
        <div className="flex-1 flex items-center justify-center">
          <div className="text-center max-w-md p-8">
            <div className="w-16 h-16 mx-auto mb-4 rounded-2xl bg-[#1c2733] border border-[rgba(214,228,243,0.07)] flex items-center justify-center">
              <svg className="w-8 h-8 text-[#627181]" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.6}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z" />
              </svg>
            </div>
            <WhopPaywall tier="team" feature="Team Admin" />
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="h-full min-h-0 flex flex-col bg-[#0b1118]">
      <CustomTitleBar />
      <div className="flex flex-1 overflow-hidden">
        {/* Sidebar — matches SettingsPage exactly */}
        <div className="w-56 border-r border-[rgba(214,228,243,0.05)] flex flex-col bg-[#101820]">
          <div className="px-5 py-5 border-b border-[rgba(214,228,243,0.05)]">
            <h1 className="font-display text-xl tracking-display text-[#d6dfe9]">Team Admin</h1>
            <p className="text-[11px] text-[#627181] mt-0.5 font-mono">
              {licenseTier === 'team' ? 'Team' : 'Enterprise'} · {teamHostStatus.running ? 'Host Active' : 'Host Offline'}
            </p>
          </div>
          <nav className="flex-1 px-3 py-3 space-y-0.5 overflow-y-auto">
            {tabs.map((tab) => {
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  onClick={() => setActiveTab(tab.id)}
                  className={`w-full flex items-center gap-3 px-3 py-2 rounded-lg text-[13px] transition-all ${
                    active
                      ? 'bg-[#151e27] text-[#eef3f8]'
                      : 'text-[#627181] hover:text-[#8d9cac] hover:bg-[rgba(214,228,243,0.03)]'
                  }`}
                >
                  <svg className={`w-4 h-4 ${active ? 'text-[#f7a41d]' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.8}>
                    <path strokeLinecap="round" strokeLinejoin="round" d={tab.icon} />
                  </svg>
                  {tab.label}
                </button>
              );
            })}
          </nav>
        </div>

        {/* Content */}
        <div className="flex-1 overflow-y-auto">
          <div className="p-8 space-y-8">
            {activeTab === 'dashboard' && <TeamDashboard teamHostStatus={teamHostStatus} />}
            {activeTab === 'members' && <TeamMembers />}
            {activeTab === 'models' && <TeamModels />}
            {activeTab === 'sessions' && <TeamSessions />}
            {activeTab === 'saved' && <SavedSessions workspaceRoot={workspaceRoot || ''} />}
            {activeTab === 'prompts' && <TeamPrompts />}
            {activeTab === 'audit' && <TeamAuditLog />}
            {activeTab === 'compliance' && <TeamCompliance />}
            {activeTab === 'usage' && <TeamUsage />}
            {activeTab === 'cluster' && <ClusterModePanel />}
            {activeTab === 'settings' && <TeamHostControl teamHostStatus={teamHostStatus} onStatusChange={setTeamHostStatus} />}
          </div>
        </div>
      </div>
    </div>
  );
}
