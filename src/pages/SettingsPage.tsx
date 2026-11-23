import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { CustomTitleBar } from '../components/CustomTitleBar';
import { HardwareInfoSection } from '../components/HardwareInfoSection';
import { OptimizationSettingsSection } from '../components/OptimizationSettingsSection';
import { EnvironmentVariablesSection } from '../components/EnvironmentVariablesSection';
import { RuntimeSection } from '../components/RuntimeSection';
import { ModelStorageSection } from '../components/ModelStorageSection';
import { ExternalModelsSection } from '../components/ExternalModelsSection';
import { ModelManagementSection } from '../components/ModelManagementSection';
import { ModelMetricsPanel } from '../components/AgentTab/ModelMetricsPanel';
import { GeneralTab } from '../components/settings/GeneralTab';
import { ConnectionsTab } from '../components/settings/ConnectionsTab';
import { TeamEnterpriseTab } from '../components/settings/TeamEnterpriseTab';
import {
  BusinessSetupWizard,
  ClassificationPanel,
  CompliancePassportPanel,
  ConnectPanel,
  EvidenceTemplatesPanel,
  FleetConsole,
  GpuPoolPanel,
  HealthDashboard,
  ReadinessReport,
  ReceiptsPanel,
} from '../components/Enterprise';
// These two were added by the O3/A5 work and are imported directly so the
// shared barrel can stay untouched.
import { MetricsDashboard } from '../components/Enterprise/MetricsDashboard';
import { NoLicenseTaxCalculator } from '../components/Enterprise/NoLicenseTaxCalculator';
import { StarterKitsPanel } from '../components/Enterprise/StarterKitsPanel';
import { PersonaSwitcher } from '../components/Personas/PersonaSwitcher';
import { AboutTab } from '../components/settings/AboutTab';
import { Button, LoadingRows, Notice, PageHeader, UnsavedBar, cx, useSaveState } from '../components/settings/SettingsKit';
import { reopenPrivateAiSetup } from '../components/Onboarding/PrivateAiSetup';
import { useHardwareInfo } from '../hooks/useHardwareInfo';
import { useOptimizationSettings } from '../hooks/useOptimizationSettings';
import { useHfToken } from '../hooks/useHfToken';
import { loadEnforcement, type Enforcement } from '../lib/enterpriseIpc';
import { SETTINGS_TAB_HANDOFF_KEY } from '../lib/licenseState';
import { APP_VERSION } from '../lib/release';
import { useAppStore } from '../store/appStore';
import type { OptimizationSettings } from '../lib/types';

type SettingsTab = 'general' | 'models' | 'connections' | 'usage' | 'performance' | 'team' | 'about';

const TABS: { id: SettingsTab; label: string; icon: string }[] = [
  {
    id: 'general',
    label: 'General',
    icon: 'M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z M15 12a3 3 0 11-6 0 3 3 0 016 0z',
  },
  { id: 'models', label: 'Models', icon: 'M20 7l-8-4-8 4m16 0l-8 4m8-4v10l-8 4m0-10L4 7m8 4v10M4 7v10l8 4' },
  {
    id: 'connections',
    label: 'Connections',
    icon: 'M11 4a2 2 0 114 0v1a1 1 0 001 1h3a1 1 0 011 1v3a1 1 0 01-1 1h-1a2 2 0 100 4h1a1 1 0 011 1v3a1 1 0 01-1 1h-3a1 1 0 01-1-1v-1a2 2 0 10-4 0v1a1 1 0 01-1 1H7a1 1 0 01-1-1v-3a1 1 0 00-1-1H4a2 2 0 110-4h1a1 1 0 001-1V7a1 1 0 011-1h3a1 1 0 001-1V4z',
  },
  {
    id: 'usage',
    label: 'Usage',
    icon: 'M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z',
  },
  { id: 'performance', label: 'Performance', icon: 'M13 10V3L4 14h7v7l9-11h-7z' },
  {
    id: 'team',
    label: 'Team & Enterprise',
    icon: 'M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0zm6 3a2 2 0 11-4 0 2 2 0 014 0zM7 10a2 2 0 11-4 0 2 2 0 014 0z',
  },
  { id: 'about', label: 'About', icon: 'M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z' },
];

const TAB_IDS = new Set<string>(TABS.map((t) => t.id));

/** Sub-sections added to the existing Team & Enterprise tab. None are plan-gated:
 *  these are local tools and every user can inspect their own receipts. */
type AdoptSection = 'health' | 'receipts' | 'passport' | 'setup' | 'readiness' | 'fleet' | 'gpu-pool' | 'tax' | 'kits' | 'connect' | 'classification' | 'evidence-templates' | 'metrics' | 'persona';

const ADOPT_SECTIONS: { id: AdoptSection; label: string }[] = [
  { id: 'health', label: 'Health' },
  { id: 'receipts', label: 'Receipts' },
  { id: 'passport', label: 'Passport' },
  { id: 'setup', label: 'Business setup' },
  { id: 'readiness', label: 'Readiness & ROI' },
  { id: 'fleet', label: 'Fleet' },
  { id: 'gpu-pool', label: 'GPU pool' },
  { id: 'tax', label: 'No-license tax' },
  { id: 'kits', label: 'Starter kits' },
  { id: 'connect', label: 'Connect' },
  { id: 'classification', label: 'Classification' },
  { id: 'evidence-templates', label: 'Evidence templates' },
  { id: 'metrics', label: 'Metrics' },
  { id: 'persona', label: 'Persona' },
];

/** Read (and consume) a one-shot request to open a specific tab, e.g. from the upgrade dialog. */
function takeRequestedTab(): SettingsTab | null {
  try {
    const t = sessionStorage.getItem(SETTINGS_TAB_HANDOFF_KEY);
    if (t) sessionStorage.removeItem(SETTINGS_TAB_HANDOFF_KEY);
    return t && TAB_IDS.has(t) ? (t as SettingsTab) : null;
  } catch {
    return null;
  }
}

function sameSettings(a: OptimizationSettings, b: OptimizationSettings): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]) as Set<keyof OptimizationSettings>;
  for (const k of keys) {
    if ((a[k] ?? null) !== (b[k] ?? null)) return false;
  }
  return true;
}

export function SettingsPage() {
  const { hardwareInfo, isDetecting, redetect } = useHardwareInfo();
  const { settings, saveSettings, reloadSettings, isLoading, error: optimizationError, dbPath } = useOptimizationSettings();
  const { token, username, isValidating, validateToken, clearToken } = useHfToken();
  const addToast = useAppStore((s) => s.addToast);

  const [activeTab, setActiveTab] = useState<SettingsTab>(() => takeRequestedTab() ?? 'general');
  const [draft, setDraft] = useState<OptimizationSettings | null>(null);
  const [enforcement, setEnforcement] = useState<Enforcement | null>(null);
  const [adoptSection, setAdoptSection] = useState<AdoptSection>('health');
  const save = useSaveState(4000);
  const contentRef = useRef<HTMLElement>(null);
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const adoptTabRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const current = draft ?? settings;
  const dirty = draft !== null && settings !== null && !sameSettings(draft, settings);
  const keysBlocked = enforcement?.forceLocalOnly === true;

  useEffect(() => {
    let cancelled = false;
    loadEnforcement()
      .then((e) => !cancelled && setEnforcement(e))
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const onNavigate = () => {
      const t = takeRequestedTab();
      if (t) setActiveTab(t);
    };
    window.addEventListener('navigate-to-settings', onNavigate);
    return () => window.removeEventListener('navigate-to-settings', onNavigate);
  }, []);

  useEffect(() => {
    contentRef.current?.scrollTo({ top: 0 });
  }, [activeTab]);

  const handleChange = useCallback((next: OptimizationSettings) => setDraft(next), []);

  const handleSave = async () => {
    if (!draft) return;
    const result = await save.run(() => saveSettings(draft));
    if (result.ok) setDraft(null);
  };

  const handleDiscard = () => {
    setDraft(null);
    save.reset();
  };

  /** Clear the one-time flag and ask the shell to mount the wizard again.
   *  Works from either terminal flag state (`skipped` or `done`). */
  const handleReopenPrivateAiSetup = useCallback(() => {
    reopenPrivateAiSetup();
    window.dispatchEvent(new Event('navigate-to-private-ai-setup'));
  }, []);

  const handleSelectGpu = async (gpuName: string | null) => {
    if (!settings) return;
    try {
      await saveSettings({ ...settings, selected_gpu_name: gpuName });
      setDraft((d) => (d ? { ...d, selected_gpu_name: gpuName } : null));
      await redetect();
      addToast(gpuName ? `Using ${gpuName}` : 'GPU set to automatic', 'success');
    } catch (e) {
      addToast(`Couldn’t save the GPU choice: ${e instanceof Error ? e.message : String(e)}`, 'error');
    }
  };

  const handleTabKeyDown = (e: KeyboardEvent<HTMLButtonElement>, index: number) => {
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

  /** Same roving-tabindex pattern as the main Settings tablist, scoped to ADOPT. */
  const handleAdoptTabKeyDown = (e: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const last = ADOPT_SECTIONS.length - 1;
    let next = -1;
    if (e.key === 'ArrowDown' || e.key === 'ArrowRight') next = index === last ? 0 : index + 1;
    else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') next = index === 0 ? last : index - 1;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = last;
    if (next < 0) return;
    e.preventDefault();
    setAdoptSection(ADOPT_SECTIONS[next].id);
    adoptTabRefs.current[next]?.focus();
  };

  const showSaveBar = activeTab === 'performance' || activeTab === 'connections';

  return (
    <div className="relative flex h-full min-h-0 flex-col bg-[#141413] min-[1100px]:flex-row">
      <CustomTitleBar overlay />

      <aside className="shrink-0 border-b border-[rgba(250,249,245,0.06)] bg-[linear-gradient(180deg,#1c1b19_0%,#181816_100%)] pt-10 min-[1100px]:flex min-[1100px]:w-[256px] min-[1100px]:flex-col min-[1100px]:border-b-0 min-[1100px]:border-r">
        <div className="hidden px-6 pb-5 pt-6 min-[1100px]:block">
          <h2 className="font-display text-[26px] leading-tight tracking-display text-[#faf9f5]">Settings</h2>
          <p className="mt-1 text-[13px] leading-snug text-[#a09d96]">Preferences for this computer</p>
        </div>
        <div
          role="tablist"
          aria-label="Settings sections"
          className="flex gap-1.5 overflow-x-auto px-3 py-2.5 min-[1100px]:flex-col min-[1100px]:overflow-visible min-[1100px]:px-3.5 min-[1100px]:py-0"
        >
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
                id={`settings-tab-${tab.id}`}
                aria-selected={active}
                aria-controls="settings-panel"
                tabIndex={active ? 0 : -1}
                data-testid={`settings-tab-${tab.id}`}
                data-active={active ? 'true' : undefined}
                onClick={() => setActiveTab(tab.id)}
                onKeyDown={(e) => handleTabKeyDown(e, i)}
                className={cx(
                  'row-soft flex shrink-0 items-center gap-3 whitespace-nowrap px-2.5 py-2 text-[14px] transition-colors focus-visible:rounded-xl motion-reduce:transition-none min-[1100px]:w-full',
                  active ? 'font-medium text-[#faf9f5] shadow-[inset_0_0_0_1px_rgba(193,95,60,0.22)]' : 'text-[#b3b0a8] hover:text-[#faf9f5]',
                )}
              >
                <span
                  className={cx(
                    'flex h-8 w-8 shrink-0 items-center justify-center rounded-[10px] transition-colors',
                    active ? 'bg-[rgba(193,95,60,0.2)] text-[#D47A5A]' : 'bg-[rgba(250,249,245,0.05)] text-[#a09d96]',
                  )}
                >
                  <svg className="h-[18px] w-[18px]" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.8} aria-hidden="true">
                    <path strokeLinecap="round" strokeLinejoin="round" d={tab.icon} />
                  </svg>
                </span>
                {tab.label}
              </button>
            );
          })}
        </div>
        <div className="mt-auto hidden px-6 py-5 min-[1100px]:block">
          <span className="chip font-mono tabular-nums">v{APP_VERSION}</span>
        </div>
      </aside>

      <main ref={contentRef} id="settings-panel" role="tabpanel" aria-labelledby={`settings-tab-${activeTab}`} className="min-h-0 flex-1 overflow-y-auto">
        <div className="glow-hero relative mx-auto w-full max-w-[880px] px-6 pb-14 pt-8 min-[1100px]:px-10 min-[1100px]:pt-12">
          <div className="relative z-[1]">
          {activeTab === 'general' && <GeneralTab />}

          {activeTab === 'models' && (
            <div>
              <PageHeader title="Models" description="Where models are saved, extra folders to scan, and the models you can delete." />
              {dbPath ? (
                <div className="space-y-6">
                  <ModelStorageSection dbPath={dbPath} />
                  <ExternalModelsSection dbPath={dbPath} />
                  <ModelManagementSection />
                </div>
              ) : optimizationError ? (
                <Notice
                  tone="danger"
                  title="Couldn’t open the settings database"
                  action={
                    <Button size="sm" onClick={() => window.location.reload()}>
                      Reload
                    </Button>
                  }
                >
                  {optimizationError}
                </Notice>
              ) : (
                <LoadingRows rows={4} label="Opening settings" />
              )}
            </div>
          )}

          {activeTab === 'connections' && (
            <ConnectionsTab
              hfToken={token}
              hfUsername={username}
              hfValidating={isValidating}
              onValidateHf={async (t) => {
                await validateToken(t);
              }}
              onClearHf={clearToken}
              keysBlocked={keysBlocked}
              searchSettings={current}
              onSearchSettingsChange={handleChange}
              searchSettingsLoading={isLoading}
              searchSettingsError={optimizationError}
              onRetrySearchSettings={() => void reloadSettings()}
            />
          )}

          {activeTab === 'usage' && (
            <div>
              <PageHeader title="Usage" description="How much each model has been used on this computer." />
              <ModelMetricsPanel variant="page" />
            </div>
          )}

          {activeTab === 'performance' && (
            <div>
              <PageHeader title="Performance" description="How fast models run and how much memory they use. The defaults suit most machines; tune only if you hit limits." />
              <HardwareInfoSection
                hardwareInfo={hardwareInfo}
                onRedetect={() => void redetect()}
                isDetecting={isDetecting}
                selectedGpuName={current?.selected_gpu_name ?? null}
                isSavingSelection={save.saving}
                onSelectGpu={handleSelectGpu}
              />
              <div className="mt-6">
                {isLoading && !current ? (
                  <LoadingRows rows={5} label="Loading tuning settings" />
                ) : current ? (
                  <OptimizationSettingsSection settings={current} hardwareInfo={hardwareInfo} onChange={handleChange} disabled={save.saving} />
                ) : (
                  <Notice
                    tone="danger"
                    title="Couldn’t load your tuning settings"
                    action={
                      <Button size="sm" onClick={() => void reloadSettings()}>
                        Try again
                      </Button>
                    }
                  >
                    {optimizationError || 'The settings database didn’t respond.'}
                  </Notice>
                )}
              </div>
              <div className="mt-6">
                <RuntimeSection />
              </div>
              <div className="mt-6">
                <EnvironmentVariablesSection />
              </div>
            </div>
          )}

          {activeTab === 'team' && (
            <div>
              <TeamEnterpriseTab enforcement={enforcement} onEnforcementChange={setEnforcement} />
              <div className="mt-6 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[rgba(250,249,245,0.07)] bg-[rgba(250,249,245,0.02)] px-4 py-3">
                <div>
                  <h3 className="text-[13px] font-medium text-[#e8e4dc]">Private AI setup</h3>
                  <p className="mt-0.5 max-w-[64ch] text-[12.5px] text-[#a09d96]">
                    Revisit the wizard that issues your sandbox and production keys. Reopening works whether setup was finished or skipped.
                  </p>
                </div>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={handleReopenPrivateAiSetup}
                  data-testid="settings-reopen-private-ai-setup"
                  className="min-h-11 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#C15F3C]"
                >
                  Reopen private AI setup
                </Button>
              </div>
              <section className="mt-10 border-t border-[rgba(250,249,245,0.08)] pt-8" aria-label="ADOPT tools">
                <div className="mb-4">
                  <h2 className="font-display text-[24px] leading-tight tracking-display text-[#faf9f5]">ADOPT tools</h2>
                  <p className="mt-1 max-w-[64ch] text-[13px] leading-relaxed text-[#a09d96]">
                    Local receipts, evidence, readiness and fleet workspaces. These tools inspect or export local data; they are available on every plan.
                  </p>
                </div>
                <div role="tablist" aria-label="ADOPT tool sections" className="flex flex-wrap gap-1.5">
                  {ADOPT_SECTIONS.map((section, i) => {
                    const active = adoptSection === section.id;
                    return (
                      <button
                        key={section.id}
                        ref={(el) => {
                          adoptTabRefs.current[i] = el;
                        }}
                        type="button"
                        role="tab"
                        id={`adopt-tab-${section.id}`}
                        aria-selected={active}
                        aria-controls="adopt-panel"
                        tabIndex={active ? 0 : -1}
                        data-testid={`adopt-tab-${section.id}`}
                        onClick={() => setAdoptSection(section.id)}
                        onKeyDown={(e) => handleAdoptTabKeyDown(e, i)}
                        className={cx(
                          'rounded-full border px-3.5 py-1.5 text-[12.5px] transition-colors focus-visible:rounded-full motion-reduce:transition-none',
                          active
                            ? 'border-[rgba(193,95,60,0.55)] bg-[rgba(193,95,60,0.16)] text-[#f0c1b0]'
                            : 'border-[rgba(250,249,245,0.08)] bg-[rgba(250,249,245,0.03)] text-[#a09d96] hover:text-[#faf9f5]',
                        )}
                      >
                        {section.label}
                      </button>
                    );
                  })}
                </div>
                <div
                  id="adopt-panel"
                  role="tabpanel"
                  aria-labelledby={`adopt-tab-${adoptSection}`}
                  aria-label={`${adoptSection} tools`}
                  className="mt-5"
                >
                  {adoptSection === 'health' && <HealthDashboard />}
                  {adoptSection === 'receipts' && <ReceiptsPanel />}
                  {adoptSection === 'passport' && <CompliancePassportPanel />}
                  {adoptSection === 'setup' && <BusinessSetupWizard />}
                  {adoptSection === 'readiness' && <ReadinessReport />}
                  {adoptSection === 'fleet' && <FleetConsole />}
                  {adoptSection === 'gpu-pool' && <GpuPoolPanel />}
                  {adoptSection === 'tax' && <NoLicenseTaxCalculator />}
                  {adoptSection === 'kits' && <StarterKitsPanel />}
                  {adoptSection === 'connect' && <ConnectPanel />}
                  {adoptSection === 'classification' && <ClassificationPanel />}
                  {adoptSection === 'evidence-templates' && <EvidenceTemplatesPanel />}
                  {adoptSection === 'metrics' && <MetricsDashboard />}
                  {adoptSection === 'persona' && <PersonaSwitcher />}
                </div>
              </section>
            </div>
          )}

          {activeTab === 'about' && <AboutTab onManagePlan={() => setActiveTab('team')} />}

          {showSaveBar && (
            <UnsavedBar
              dirty={dirty}
              state={save.state}
              error={save.error}
              onSave={() => void handleSave()}
              onDiscard={handleDiscard}
              message={activeTab === 'connections' ? 'You have unsaved web search changes' : 'You have unsaved tuning changes'}
              savedMessage="Changes saved. They apply the next time a model loads."
            />
          )}
          </div>
        </div>
      </main>
    </div>
  );
}
