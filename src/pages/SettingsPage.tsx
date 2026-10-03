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
import { AboutTab } from '../components/settings/AboutTab';
import { Button, LoadingRows, Notice, PageHeader, UnsavedBar, cx, useSaveState } from '../components/settings/SettingsKit';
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
  const save = useSaveState(4000);
  const contentRef = useRef<HTMLElement>(null);
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);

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

  const showSaveBar = activeTab === 'performance' || activeTab === 'connections';

  return (
    <div className="relative flex h-full min-h-0 flex-col bg-[#0b1118] min-[1100px]:flex-row">
      <CustomTitleBar overlay />

      <aside className="shrink-0 border-b border-[rgba(214,228,243,0.07)] bg-[#101820] pt-10 min-[1100px]:w-[232px] min-[1100px]:border-b-0 min-[1100px]:border-r">
        <div className="hidden px-5 pb-4 pt-5 min-[1100px]:block">
          <h2 className="font-display text-[20px] leading-tight tracking-display text-[#eef3f8]">Settings</h2>
        </div>
        <div
          role="tablist"
          aria-label="Settings sections"
          className="flex gap-1 overflow-x-auto px-3 py-2 min-[1100px]:flex-col min-[1100px]:overflow-visible min-[1100px]:py-0"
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
                onClick={() => setActiveTab(tab.id)}
                onKeyDown={(e) => handleTabKeyDown(e, i)}
                className={cx(
                  'relative flex shrink-0 items-center gap-2.5 whitespace-nowrap rounded-[10px] px-3 py-2 text-[13px] transition-colors focus-visible:rounded-[10px] motion-reduce:transition-none min-[1100px]:w-full',
                  active ? 'bg-[#1c2733] font-medium text-[#eef3f8]' : 'text-[#8d9cac] hover:bg-[rgba(214,228,243,0.05)] hover:text-[#eef3f8]',
                )}
              >
                {active && <span aria-hidden="true" className="absolute left-0 top-2 hidden h-[calc(100%-16px)] w-[2px] rounded-full bg-[#f7a41d] min-[1100px]:block" />}
                <svg className={cx('h-4 w-4 shrink-0', active ? 'text-[#f7a41d]' : 'text-[#627181]')} fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.8} aria-hidden="true">
                  <path strokeLinecap="round" strokeLinejoin="round" d={tab.icon} />
                </svg>
                {tab.label}
              </button>
            );
          })}
        </div>
        <p className="hidden px-5 py-4 font-mono text-[11px] tabular-nums text-[#627181] min-[1100px]:block">v{APP_VERSION}</p>
      </aside>

      <main ref={contentRef} id="settings-panel" role="tabpanel" aria-labelledby={`settings-tab-${activeTab}`} className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-[840px] px-6 pb-10 pt-8 min-[1100px]:px-10 min-[1100px]:pt-14">
          {activeTab === 'general' && <GeneralTab />}

          {activeTab === 'models' && (
            <div>
              <PageHeader title="Models" description="Where models are saved, extra folders to scan, and the models you can delete." />
              {dbPath ? (
                <div className="space-y-10">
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
              <div className="mt-10">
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
              <div className="mt-10">
                <RuntimeSection />
              </div>
              <div className="mt-10">
                <EnvironmentVariablesSection />
              </div>
            </div>
          )}

          {activeTab === 'team' && <TeamEnterpriseTab enforcement={enforcement} onEnforcementChange={setEnforcement} />}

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
