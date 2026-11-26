import { Fragment, useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react';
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
import { Breadcrumb, Button, LoadingRows, Notice, PageHeader, UnsavedBar, cx, useSaveState } from '../components/settings/SettingsKit';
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

type SettingsGroupLabel = 'Workspace' | 'Local runtime' | 'Organization';

const TABS: { id: SettingsTab; label: string; group: SettingsGroupLabel }[] = [
  { id: 'general', label: 'General', group: 'Workspace' },
  { id: 'models', label: 'Models', group: 'Workspace' },
  { id: 'connections', label: 'Connections', group: 'Workspace' },
  { id: 'usage', label: 'Usage', group: 'Local runtime' },
  { id: 'performance', label: 'Performance', group: 'Local runtime' },
  { id: 'team', label: 'Team & Enterprise', group: 'Organization' },
  { id: 'about', label: 'About', group: 'Organization' },
];

const TAB_IDS = new Set<string>(TABS.map((t) => t.id));

/** Sub-sections added to the existing Team & Enterprise tab. None are plan-gated:
 *  these are local tools and every user can inspect their own receipts. */
type AdoptSection = 'health' | 'receipts' | 'passport' | 'setup' | 'readiness' | 'fleet' | 'gpu-pool' | 'tax' | 'kits' | 'connect' | 'classification' | 'evidence-templates' | 'metrics' | 'persona';

/** One-shot handoff for the ADOPT sub-section, set beside SETTINGS_TAB_HANDOFF_KEY.
 *  Mirrored by the pages/commands that link into a specific section. */
export const SETTINGS_ADOPT_HANDOFF_KEY = 'openllm-settings-adopt-section';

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

/** Read (and consume) a one-shot request to open a specific ADOPT section. */
function takeRequestedAdoptSection(): AdoptSection | null {
  try {
    const section = sessionStorage.getItem(SETTINGS_ADOPT_HANDOFF_KEY);
    if (section) sessionStorage.removeItem(SETTINGS_ADOPT_HANDOFF_KEY);
    return section && ADOPT_SECTIONS.some((s) => s.id === section) ? (section as AdoptSection) : null;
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
  const [requestedAdoptSection] = useState<AdoptSection | null>(takeRequestedAdoptSection);
  const [adoptSection, setAdoptSection] = useState<AdoptSection>(requestedAdoptSection ?? 'health');
  // The nested breadcrumb only appears once the user (or a handoff) has chosen
  // a section; the default landing on ADOPT is not a navigation.
  const [adoptSectionPicked, setAdoptSectionPicked] = useState(requestedAdoptSection !== null);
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
      const adopt = takeRequestedAdoptSection();
      if (t) setActiveTab(t);
      if (adopt) {
        setAdoptSection(adopt);
        setAdoptSectionPicked(true);
      }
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
    setAdoptSectionPicked(true);
    adoptTabRefs.current[next]?.focus();
  };

  const showSaveBar = activeTab === 'performance' || activeTab === 'connections';
  const currentTabLabel = TABS.find((t) => t.id === activeTab)?.label ?? 'General';
  const breadcrumbs = [
    { label: 'Settings', onClick: () => setActiveTab('general' as SettingsTab) },
    { label: currentTabLabel },
  ];
  const adoptSectionLabel = ADOPT_SECTIONS.find((s) => s.id === adoptSection)?.label ?? '';

  return (
    <div className="relative flex h-full min-h-0 flex-col bg-canvas min-[1100px]:flex-row">
      <CustomTitleBar overlay />

      <aside className="flex shrink-0 flex-col border-b border-canvas-hairline bg-canvas-raised pt-10 min-[1100px]:w-[240px] min-[1100px]:border-b-0 min-[1100px]:border-r">
        <div className="hidden px-6 pb-6 pt-7 min-[1100px]:block">
          <h2 className="font-display text-[20px] leading-tight tracking-display text-ink">Settings</h2>
          <p className="mt-1 text-[12.5px] leading-snug text-ink-muted">Preferences for this computer</p>
        </div>
        <div
          role="tablist"
          aria-label="Settings sections"
          className="flex gap-0.5 overflow-x-auto px-3 pb-2 min-[1100px]:flex-col min-[1100px]:overflow-visible min-[1100px]:pb-4"
        >
          {TABS.map((tab, i) => {
            const active = activeTab === tab.id;
            const firstInGroup = i === 0 || TABS[i - 1].group !== tab.group;
            return (
              <Fragment key={tab.id}>
                {firstInGroup && (
                  <div role="presentation" className="shrink-0 px-3 py-1.5 text-[12px] font-medium text-ink-faint min-[1100px]:w-full min-[1100px]:px-6 min-[1100px]:pb-1.5 min-[1100px]:pt-4 min-[1100px]:first:pt-0">
                    {tab.group}
                  </div>
                )}
                <button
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
                    'flex shrink-0 items-center px-3 py-2.5 text-[13px] transition-colors motion-reduce:transition-none min-[1100px]:w-full',
                    active ? 'font-medium text-ink' : 'text-ink-muted hover:text-ink',
                  )}
                >
                  <span className={cx('min-w-0 truncate', active && 'border-b border-coral pb-0.5')}>{tab.label}</span>
                </button>
              </Fragment>
            );
          })}
        </div>
        <div className="mt-auto hidden px-6 py-5 min-[1100px]:block">
          <span className="chip font-mono tabular-nums">v{APP_VERSION}</span>
        </div>
      </aside>

      <main ref={contentRef} id="settings-panel" role="tabpanel" aria-labelledby={`settings-tab-${activeTab}`} className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-[920px] px-6 pb-16 pt-8 min-[1100px]:px-8 min-[1100px]:pt-10">
          <Breadcrumb items={breadcrumbs} />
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
              <PageHeader title="Performance" description="How fast models run and how much memory they use. Defaults suit most machines." />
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
              <div className="mt-8 flex flex-wrap items-center justify-between gap-3 border-y border-canvas-hairline py-4">
                <div>
                  <h3 className="text-[13px] font-medium text-ink-soft">Private AI setup</h3>
                  <p className="mt-0.5 max-w-[64ch] text-[12.5px] text-ink-muted">
                    Reopen the wizard that issues your sandbox and production keys.
                  </p>
                </div>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={handleReopenPrivateAiSetup}
                  data-testid="settings-reopen-private-ai-setup"
                  className="min-h-11 focus-visible:outline focus-visible:outline-2 focus-visible:outline-coral"
                >
                  Reopen private AI setup
                </Button>
              </div>
              <section className="mt-10 border-t border-canvas-hairline pt-8" aria-label="ADOPT tools">
                <div className="mb-4">
                  {adoptSectionPicked && (
                    <Breadcrumb items={[{ label: 'ADOPT tools' }, { label: adoptSectionLabel }]} />
                  )}
                  <h2 className="font-display text-[24px] leading-tight tracking-display text-ink">ADOPT tools</h2>
                  <p className="mt-1 max-w-[64ch] text-[13px] leading-snug text-ink-muted">
                    Local receipts, evidence, readiness and fleet tools. Available on every plan.
                  </p>
                </div>
                <div role="tablist" aria-label="ADOPT tool sections" className="flex flex-wrap gap-x-6 border-b border-canvas-hairline">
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
                        onClick={() => {
                          setAdoptSection(section.id);
                          setAdoptSectionPicked(true);
                        }}
                        onKeyDown={(e) => handleAdoptTabKeyDown(e, i)}
                        className={cx(
                          '-mb-px border-b-2 px-0 py-2.5 text-[12.5px] transition-colors motion-reduce:transition-none',
                          active ? 'border-coral font-medium text-ink' : 'border-transparent text-ink-muted hover:text-ink',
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
      </main>
    </div>
  );
}
