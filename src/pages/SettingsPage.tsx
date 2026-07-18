import { useState, useEffect, useMemo } from 'react';
import { CustomTitleBar } from '../components/CustomTitleBar';
import { HardwareInfoSection } from '../components/HardwareInfoSection';
import { OptimizationSettingsSection } from '../components/OptimizationSettingsSection';
import { HfTokenSection } from '../components/HfTokenSection';
import { EnvironmentVariablesSection } from '../components/EnvironmentVariablesSection';
import { WebSearchSettingsSection } from '../components/WebSearchSettingsSection';
import { RuntimeSection } from '../components/RuntimeSection';
import { ModelStorageSection } from '../components/ModelStorageSection';
import { ExternalModelsSection } from '../components/ExternalModelsSection';
import { ModelManagementSection } from '../components/ModelManagementSection';
import { useHardwareInfo } from '../hooks/useHardwareInfo';
import { useOptimizationSettings } from '../hooks/useOptimizationSettings';
import { useHfToken } from '../hooks/useHfToken';
import { APP_VERSION } from '../lib/release';
import { useAppStore } from '../store/appStore';
import type { OptimizationSettings } from '../lib/types';
import {
  connectTeamHost,
  disconnectTeamHost,
  isUsingRemoteHost,
  syncTeamEnforcement,
  checkFeatureAllowed,
  getEnforcedRestrictions,
  setAirGapMode,
  checkUrlAllowed,
  exportUserData,
  eraseUserData,
  generateAccessControlReport,
  configureSso,
  getSsoConfig,
  isSsoEnabled,
  beginOidcAuth,
  completeOidcAuth,
  getSsoSession,
  ssoSignOut,
  applyDeploymentConfig,
  loadDeploymentConfig,
  getAutoUpdateConfig,
  setAutoUpdateConfig,
  getProxyConfig,
  exportGpoTemplate,
  generateItUsageReport,
  getUserProfile,
  setUserProfile,
  getProxySettings,
  setProxySettings,
  type TeamEnforcement,
  type SsoConfig,
  type SsoSession,
  type DeploymentConfig,
  type AutoUpdateConfig,
  type ProxyConfig,
} from '../lib/tauri';

type SettingsTab = 'general' | 'integrations' | 'about';

interface OpenRouterModel {
  id: string;
  name: string;
  pricing: {
    prompt: string;
    completion: string;
  };
}

const tabs: { id: SettingsTab; label: string; icon: string }[] = [
  { id: 'general', label: 'General', icon: 'M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z M15 12a3 3 0 11-6 0 3 3 0 016 0z' },
  { id: 'integrations', label: 'Integrations', icon: 'M11 4a2 2 0 114 0v1a1 1 0 001 1h3a1 1 0 011 1v3a1 1 0 01-1 1h-1a2 2 0 100 4h1a1 1 0 011 1v3a1 1 0 01-1 1h-3a1 1 0 01-1-1v-1a2 2 0 10-4 0v1a1 1 0 01-1 1H7a1 1 0 01-1-1v-3a1 1 0 00-1-1H4a2 2 0 110-4h1a1 1 0 001-1V7a1 1 0 011-1h3a1 1 0 001-1V4z' },
  { id: 'about', label: 'About', icon: 'M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z' },
];

function SectionCard({ children }: { children: React.ReactNode }) {
  return (
    <div className="bg-[#1f1e1b] rounded-xl border border-[rgba(250,249,245,0.07)] p-6">
      {children}
    </div>
  );
}

function SectionTitle({ children, hint }: { children: React.ReactNode; hint?: string }) {
  return (
    <div className="mb-5">
      <h3 className="text-base font-medium text-[#faf9f5]">{children}</h3>
      {hint && <p className="text-xs text-[#6c6a64] mt-1">{hint}</p>}
    </div>
  );
}

function SettingsInput({
  label,
  type = 'text',
  value,
  onChange,
  placeholder,
  hint,
  disabled,
}: {
  label: string;
  type?: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  hint?: React.ReactNode;
  disabled?: boolean;
}) {
  return (
    <div>
      <label className="text-xs font-medium text-[#a09d96] block mb-2">{label}</label>
      <input
        type={type}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        disabled={disabled}
        className="w-full px-4 py-3 bg-[#1a1a18] border border-[rgba(250,249,245,0.07)] rounded-xl text-sm text-[#e8e4dc] placeholder-[#6c6a64] focus:outline-none focus:border-[#C15F3C] transition-colors disabled:opacity-50"
      />
      {hint && <p className="text-[11px] text-[#6c6a64] mt-2">{hint}</p>}
    </div>
  );
}

function SettingsSelect({
  label,
  value,
  onChange,
  options,
  hint,
  disabled,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  options: { value: string; label: string }[];
  hint?: string;
  disabled?: boolean;
}) {
  return (
    <div>
      <label className="text-xs font-medium text-[#a09d96] block mb-2">{label}</label>
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        disabled={disabled}
        className="w-full px-4 py-3 bg-[#1a1a18] border border-[rgba(250,249,245,0.07)] rounded-xl text-sm text-[#e8e4dc] focus:outline-none focus:border-[#C15F3C] transition-colors appearance-none cursor-pointer disabled:opacity-50"
      >
        {options.map((opt) => (
          <option key={opt.value} value={opt.value}>{opt.label}</option>
        ))}
      </select>
      {hint && <p className="text-[11px] text-[#6c6a64] mt-2">{hint}</p>}
    </div>
  );
}

function PrimaryButton({ onClick, disabled, children, loading }: { onClick: () => void; disabled?: boolean; children: React.ReactNode; loading?: boolean }) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      className="px-4 py-2.5 bg-[#C15F3C] hover:bg-[#A84E2F] text-white rounded-lg text-xs font-medium transition-colors disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-2"
    >
      {loading && (
        <svg className="w-3.5 h-3.5 animate-spin" fill="none" viewBox="0 0 24 24">
          <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
          <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
        </svg>
      )}
      {children}
    </button>
  );
}

function SecondaryButton({ onClick, disabled, children }: { onClick: () => void; disabled?: boolean; children: React.ReactNode }) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      className="px-4 py-2.5 bg-[#252320] hover:bg-[#2A2A30] border border-[rgba(250,249,245,0.07)] text-[#e8e4dc] rounded-lg text-xs font-medium transition-all disabled:opacity-50 disabled:cursor-not-allowed"
    >
      {children}
    </button>
  );
}

export function SettingsPage() {
  const { hardwareInfo, isDetecting, redetect } = useHardwareInfo();
  const { settings, isSaving, saveSettings, reloadSettings, isLoading, error: optimizationError, dbPath } = useOptimizationSettings();
  const { token, username, isValidating, validateToken, clearToken } = useHfToken();
  const {
    addToast,
    openRouterApiKey, setOpenRouterApiKey,
    claudeApiKey, setClaudeApiKey,
    openAiApiKey, setOpenAiApiKey,
    wizardProvider, setWizardProvider,
    openRouterModel, setOpenRouterModel,
    claudeModel, setClaudeModel,
    openAiModel, setOpenAiModel,
    teamConnection, setTeamConnection,
  } = useAppStore();

  const [activeTab, setActiveTab] = useState<SettingsTab>('general');
  const [pendingSettings, setPendingSettings] = useState<OptimizationSettings | null>(null);
  const [openRouterApiKeyInput, setOpenRouterApiKeyInput] = useState(openRouterApiKey || '');
  const [claudeApiKeyInput, setClaudeApiKeyInput] = useState(claudeApiKey || '');
  const [openAiApiKeyInput, setOpenAiApiKeyInput] = useState(openAiApiKey || '');
  const [openRouterModels, setOpenRouterModels] = useState<OpenRouterModel[]>([]);
  const [loadingModels, setLoadingModels] = useState(false);
  const [profileName, setProfileName] = useState('');
  const [profileEmail, setProfileEmail] = useState('');
  const [proxyHttp, setProxyHttp] = useState('');
  const [proxyHttps, setProxyHttps] = useState('');
  const [proxyNoProxy, setProxyNoProxy] = useState('');
  const [hostAddress, setHostAddress] = useState('');
  const [hostToken, setHostToken] = useState('');
  const [connecting, setConnecting] = useState(false);
  const [connectionStatus, setConnectionStatus] = useState<string | null>(null);
  const isConnected = !!teamConnection;

  // Enterprise state
  const [enforcement, setEnforcement] = useState<TeamEnforcement | null>(null);
  const [enforcementLoading, setEnforcementLoading] = useState(false);
  const [featureCheck, setFeatureCheck] = useState('');
  const [featureAllowed, setFeatureAllowed] = useState<boolean | null>(null);

  const [airGapEnabled, setAirGapEnabled] = useState(false);
  const [airGapDomains, setAirGapDomains] = useState('');
  const [airGapBlockExternal, setAirGapBlockExternal] = useState(false);
  const [urlCheck, setUrlCheck] = useState('');
  const [urlAllowed, setUrlAllowed] = useState<boolean | null>(null);
  const [exportUserId, setExportUserId] = useState('');

  const [, setSsoConfig] = useState<SsoConfig | null>(null);
  const [ssoEnabled, setSsoEnabled] = useState(false);
  const [ssoProviderType, setSsoProviderType] = useState('oidc');
  const [ssoProviderName, setSsoProviderName] = useState('');
  const [ssoIssuerUrl, setSsoIssuerUrl] = useState('');
  const [ssoClientId, setSsoClientId] = useState('');
  const [ssoClientSecret, setSsoClientSecret] = useState('');
  const [ssoRedirectUri, setSsoRedirectUri] = useState('');
  const [ssoScopes, setSsoScopes] = useState('openid,email,profile');
  const [ssoGroupMapping, setSsoGroupMapping] = useState('{}');
  const [ssoSession, setSsoSession] = useState<SsoSession | null>(null);
  const [oidcState] = useState(() => Math.random().toString(36).slice(2));
  const [oidcCode, setOidcCode] = useState('');

  const [deploymentJson, setDeploymentJson] = useState('');
  const [autoUpdate, setAutoUpdate] = useState<AutoUpdateConfig | null>(null);
  const [proxyConfig, setProxyConfig] = useState<ProxyConfig | null>(null);
  const [itLicenseTier, setItLicenseTier] = useState('team');

  // Load enterprise data on mount
  useEffect(() => {
    (async () => {
      try { setEnforcement(await getEnforcedRestrictions()); } catch {}
      try { setSsoConfig(await getSsoConfig()); } catch {}
      try { setSsoEnabled(await isSsoEnabled()); } catch {}
      try { setSsoSession(await getSsoSession()); } catch {}
      try { setAutoUpdate(await getAutoUpdateConfig()); } catch {}
      try { setProxyConfig(await getProxyConfig()); } catch {}
    })();
  }, []);

  const handleConnect = async () => {
    setConnecting(true);
    setConnectionStatus(null);
    try {
      await connectTeamHost(hostAddress.trim(), hostToken.trim());
      setTeamConnection({ host: hostAddress.trim(), token: hostToken.trim() });
      setConnectionStatus('Connected to team host');
    } catch (e) {
      setConnectionStatus(`Connection failed: ${e}`);
    } finally {
      setConnecting(false);
    }
  };

  const handleDisconnect = async () => {
    try {
      await disconnectTeamHost();
    } catch (e) {
      setConnectionStatus(`Disconnect failed: ${e}`);
      return;
    }
    setTeamConnection(null);
    setHostAddress('');
    setHostToken('');
    setConnectionStatus('Disconnected');
  };

  // Refresh remote-host state on mount
  useEffect(() => {
    isUsingRemoteHost().then((using) => {
      if (!using) setTeamConnection(null);
    }).catch(() => {});
  }, [setTeamConnection]);

  // Load user profile
  useEffect(() => {
    (async () => {
      try {
        const profile = await getUserProfile();
        setProfileName(profile.name);
        setProfileEmail(profile.email);
      } catch {}
    })();
  }, []);

  // Load proxy settings
  useEffect(() => {
    (async () => {
      try {
        const proxy = await getProxySettings();
        setProxyHttp(proxy.httpProxy);
        setProxyHttps(proxy.httpsProxy);
        setProxyNoProxy(proxy.noProxy);
      } catch {}
    })();
  }, []);

  const handleSaveProfile = async () => {
    try {
      await setUserProfile(profileName.trim(), profileEmail.trim());
      addToast('Profile saved', 'success');
    } catch (e) {
      addToast(`Failed to save profile: ${e}`, 'error');
    }
  };

  const handleSaveProxy = async () => {
    try {
      await setProxySettings({
        httpProxy: proxyHttp.trim(),
        httpsProxy: proxyHttps.trim(),
        noProxy: proxyNoProxy.trim(),
      });
      addToast('Proxy settings saved', 'success');
    } catch (e) {
      addToast(`Failed to save proxy: ${e}`, 'error');
    }
  };

  const handleClearProxy = async () => {
    setProxyHttp(''); setProxyHttps(''); setProxyNoProxy('');
    try {
      await setProxySettings({ httpProxy: '', httpsProxy: '', noProxy: '' });
      addToast('Proxy settings cleared', 'success');
    } catch (e) {
      addToast(`Failed to clear proxy: ${e}`, 'error');
    }
  };

  useEffect(() => { setOpenRouterApiKeyInput(openRouterApiKey || ''); }, [openRouterApiKey]);
  useEffect(() => { setClaudeApiKeyInput(claudeApiKey || ''); }, [claudeApiKey]);
  useEffect(() => { setOpenAiApiKeyInput(openAiApiKey || ''); }, [openAiApiKey]);

  useEffect(() => {
    if (activeTab === 'integrations') {
      setLoadingModels(true);
      fetch('https://openrouter.ai/api/v1/models')
        .then(r => r.json())
        .then(data => setOpenRouterModels(data.data || []))
        .catch(() => addToast('Failed to load OpenRouter models', 'error'))
        .finally(() => setLoadingModels(false));
    }
  }, [activeTab, addToast]);

  useEffect(() => {
    if (settings && !pendingSettings) setPendingSettings(settings);
  }, [settings]);

  const handleSettingsChange = (newSettings: OptimizationSettings) => setPendingSettings(newSettings);

  const handleSaveSettings = async () => {
    if (pendingSettings) {
      try {
        await saveSettings(pendingSettings);
        setPendingSettings(null);
        addToast('Settings saved', 'success');
      } catch {
        addToast('Failed to save settings', 'error');
      }
    }
  };

  const handleResetSettings = async () => {
    await redetect();
    await reloadSettings();
    setPendingSettings(null);
    addToast('Settings reset to defaults', 'info');
  };

  const handleValidateToken = async (tokenValue: string) => {
    await validateToken(tokenValue);
  };

  const handleSelectGpu = async (gpuName: string | null) => {
    if (!settings) return;
    const nextSettings = { ...settings, selected_gpu_name: gpuName };
    try {
      await saveSettings(nextSettings);
      setPendingSettings(null);
      await redetect();
      addToast(gpuName ? `Using ${gpuName}` : 'GPU set to Auto', 'success');
    } catch {
      addToast('Failed to save GPU selection', 'error');
    }
  };

  const currentSettings = pendingSettings || settings;
  const openRouterModelOptions = useMemo(() => {
    const freeModels = openRouterModels.filter(m => m.id.includes(':free'));
    const paidModels = openRouterModels.filter(m => !m.id.includes(':free')).slice(0, 20);
    return { freeModels, paidModels };
  }, [openRouterModels]);

  // --- Enterprise handlers ---
  const handleSyncEnforcement = async () => {
    setEnforcementLoading(true);
    try {
      setEnforcement(await syncTeamEnforcement());
      addToast('Team enforcement synced', 'success');
    } catch (e) {
      addToast(`Sync failed: ${e}`, 'error');
    } finally { setEnforcementLoading(false); }
  };

  const handleCheckFeature = async () => {
    if (!featureCheck.trim()) return;
    try {
      setFeatureAllowed(await checkFeatureAllowed(featureCheck.trim()));
    } catch (e) { console.error(e); }
  };

  const handleSaveAirGap = async () => {
    try {
      await setAirGapMode(
        airGapEnabled,
        airGapDomains.split(',').map(s => s.trim()).filter(Boolean),
        airGapBlockExternal
      );
      addToast('Air-gap settings saved', 'success');
    } catch (e) {
      addToast(`Failed to save air-gap settings: ${e}`, 'error');
    }
  };

  const handleCheckUrl = async () => {
    if (!urlCheck.trim()) return;
    try { setUrlAllowed(await checkUrlAllowed(urlCheck.trim())); }
    catch (e) { console.error(e); }
  };

  const handleExportUserData = async () => {
    if (!exportUserId.trim()) return;
    try {
      const data = await exportUserData(exportUserId.trim());
      addToast(`Exported data: ${data.slice(0, 40)}...`, 'info');
    } catch (e) {
      addToast(`Export failed: ${e}`, 'error');
    }
  };

  const handleEraseUserData = async () => {
    if (!confirm('Erase all local user data? This cannot be undone.')) return;
    try { await eraseUserData(); addToast('User data erased', 'success'); }
    catch (e) { addToast(`Erase failed: ${e}`, 'error'); }
  };

  const handleGenerateAccessReport = async () => {
    try {
      const report = await generateAccessControlReport();
      addToast(`Access report generated (${report.length} bytes)`, 'info');
    } catch (e) { addToast(`Report failed: ${e}`, 'error'); }
  };

  const handleSaveSso = async () => {
    try {
      let mapping: Record<string, string> = {};
      try { mapping = JSON.parse(ssoGroupMapping); } catch {}
      const config: SsoConfig = {
        providerType: ssoProviderType,
        providerName: ssoProviderName.trim(),
        issuerUrl: ssoIssuerUrl.trim(),
        clientId: ssoClientId.trim(),
        clientSecret: ssoClientSecret.trim() || null,
        redirectUri: ssoRedirectUri.trim(),
        scopes: ssoScopes.split(',').map(s => s.trim()).filter(Boolean),
        groupTierMapping: mapping,
        enforceSso: false,
      };
      await configureSso(config);
      setSsoConfig(config);
      setSsoEnabled(true);
      addToast('SSO configuration saved', 'success');
    } catch (e) { addToast(`SSO save failed: ${e}`, 'error'); }
  };

  const handleBeginOidc = async () => {
    try {
      const url = await beginOidcAuth(oidcState);
      window.open(url, '_blank');
    } catch (e) { addToast(`OIDC start failed: ${e}`, 'error'); }
  };

  const handleCompleteOidc = async () => {
    if (!oidcCode.trim()) return;
    try {
      const session = await completeOidcAuth(oidcCode.trim());
      setSsoSession(session);
      addToast(`Signed in as ${session.email || session.userId}`, 'success');
    } catch (e) { addToast(`OIDC complete failed: ${e}`, 'error'); }
  };

  const handleSsoSignOut = async () => {
    try { await ssoSignOut(); setSsoSession(null); addToast('Signed out', 'success'); }
    catch (e) { addToast(`Sign out failed: ${e}`, 'error'); }
  };

  const handleApplyDeployment = async () => {
    try {
      const config: DeploymentConfig = JSON.parse(deploymentJson);
      await applyDeploymentConfig(config);
      addToast('Deployment config applied', 'success');
    } catch (e) { addToast(`Apply failed: ${e}`, 'error'); }
  };

  const handleLoadDeployment = async () => {
    try {
      const config = await loadDeploymentConfig();
      setDeploymentJson(JSON.stringify(config, null, 2));
    } catch (e) { addToast(`Load failed: ${e}`, 'error'); }
  };

  const handleSaveAutoUpdate = async () => {
    if (!autoUpdate) return;
    try {
      await setAutoUpdateConfig(autoUpdate);
      addToast('Auto-update settings saved', 'success');
    } catch (e) { addToast(`Save failed: ${e}`, 'error'); }
  };

  const handleExportGpo = async () => {
    try {
      const template = await exportGpoTemplate();
      addToast(`GPO template exported (${template.length} chars)`, 'info');
    } catch (e) { addToast(`Export failed: ${e}`, 'error'); }
  };

  const handleGenerateItReport = async () => {
    try {
      const report = await generateItUsageReport(itLicenseTier.trim());
      addToast(`IT report generated for ${report.licenseTier}`, 'info');
    } catch (e) { addToast(`Report failed: ${e}`, 'error'); }
  };

  return (
    <div className="h-full min-h-0 flex flex-col bg-[#141413]">
      <CustomTitleBar />
      <div className="flex flex-1 overflow-hidden">
        {/* Sidebar */}
        <div className="w-56 border-r border-[rgba(250,249,245,0.05)] flex flex-col bg-[#1a1a18]">
          <div className="px-5 py-5 border-b border-[rgba(250,249,245,0.05)]">
            <h1 className="font-display text-xl tracking-display text-[#e8e4dc]">Settings</h1>
            <p className="text-[11px] text-[#6c6a64] mt-0.5 font-mono">Configure OpenLLM Studio</p>
          </div>

          <nav className="flex-1 px-3 py-3 space-y-0.5">
            {tabs.map((tab) => {
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  onClick={() => setActiveTab(tab.id)}
                  className={`w-full flex items-center gap-3 px-3 py-2 rounded-lg text-[13px] transition-all ${active ? 'bg-[#1f1e1b] text-[#faf9f5]' : 'text-[#6c6a64] hover:text-[#a09d96] hover:bg-[rgba(250,249,245,0.03)]'}`}
                >
                  <svg className={`w-4 h-4 ${active ? 'text-[#C15F3C]' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.8}>
                    <path strokeLinecap="round" strokeLinejoin="round" d={tab.icon} />
                  </svg>
                  {tab.label}
                </button>
              );
            })}
          </nav>

          <div className="px-4 py-3 border-t border-[rgba(250,249,245,0.05)]">
            <p className="text-[10px] text-[#4a4844] uppercase tracking-widest font-semibold">OpenLLM Studio</p>
            <p className="text-[11px] text-[#6c6a64] mt-0.5 font-mono">v{APP_VERSION}</p>
          </div>
        </div>

        {/* Content */}
        <div className="flex-1 overflow-y-auto">
          <div className="p-8 space-y-8">
            {activeTab === 'general' && (
              <>
                <div>
                  <h2 className="font-display text-2xl tracking-display text-[#e8e4dc]">General</h2>
                  <p className="text-sm text-[#a09d96] mt-1">Hardware, runtime, and performance settings</p>
                </div>
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                  <HardwareInfoSection
                    hardwareInfo={hardwareInfo}
                    onRedetect={() => { redetect(); addToast('Hardware re-detected', 'success'); }}
                    isDetecting={isDetecting}
                    selectedGpuName={currentSettings?.selected_gpu_name ?? null}
                    isSavingSelection={isSaving}
                    onSelectGpu={handleSelectGpu}
                  />
                  <RuntimeSection />
                </div>
                {dbPath && <ModelStorageSection dbPath={dbPath} />}
                {dbPath && <ExternalModelsSection dbPath={dbPath} />}
                <ModelManagementSection />
                {isLoading ? (
                  <SectionCard>
                    <div className="flex flex-col items-center justify-center py-6">
                      <img src="/animation-logo.gif" alt="Loading" className="w-12 h-12 rounded-lg object-contain mb-3" />
                      <p className="text-sm text-[#a09d96]">Loading optimization settings...</p>
                    </div>
                  </SectionCard>
                ) : currentSettings ? (
                  <OptimizationSettingsSection
                    settings={currentSettings}
                    hardwareInfo={hardwareInfo}
                    onChange={handleSettingsChange}
                    onSave={handleSaveSettings}
                    onReset={handleResetSettings}
                    isSaving={isSaving}
                  />
                ) : (
                  <SectionCard>
                    <h3 className="text-sm font-medium text-[#faf9f5] mb-2">Optimization Settings</h3>
                    <p className="text-sm text-[#a09d96] mb-4">
                      Could not load optimization preferences.{optimizationError ? ` ${optimizationError}` : ''}
                    </p>
                    <button onClick={() => { void reloadSettings(); }} className="px-4 py-2.5 bg-[#C15F3C] hover:bg-[#A84E2F] text-white rounded-lg text-xs font-medium transition-colors">
                      Retry
                    </button>
                  </SectionCard>
                )}

                {/* User Profile */}
                <SectionCard>
                  <SectionTitle hint="Your display name and email">User Profile</SectionTitle>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <SettingsInput label="Name" value={profileName} onChange={setProfileName} placeholder="Your name" />
                    <SettingsInput label="Email" type="email" value={profileEmail} onChange={setProfileEmail} placeholder="you@example.com" />
                  </div>
                  <div className="flex gap-2 mt-4">
                    <PrimaryButton onClick={handleSaveProfile}>Save Profile</PrimaryButton>
                  </div>
                </SectionCard>

                {/* Proxy Settings */}
                <SectionCard>
                  <SectionTitle hint="Configure HTTP/HTTPS proxy for model downloads">Proxy Settings</SectionTitle>
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                    <SettingsInput label="HTTP Proxy" value={proxyHttp} onChange={setProxyHttp} placeholder="http://proxy:8080" />
                    <SettingsInput label="HTTPS Proxy" value={proxyHttps} onChange={setProxyHttps} placeholder="https://proxy:8443" />
                    <SettingsInput label="No Proxy" value={proxyNoProxy} onChange={setProxyNoProxy} placeholder="localhost,127.0.0.1" />
                  </div>
                  <div className="flex gap-2 mt-4">
                    <PrimaryButton onClick={handleSaveProxy}>Save Proxy</PrimaryButton>
                    <SecondaryButton onClick={handleClearProxy}>Clear</SecondaryButton>
                  </div>
                </SectionCard>
              </>
            )}

            {activeTab === 'integrations' && (
              <>
                <div>
                  <h2 className="font-display text-2xl tracking-display text-[#e8e4dc]">Integrations</h2>
                  <p className="text-sm text-[#a09d96] mt-1">Connect cloud providers and external services</p>
                </div>

                {/* HuggingFace — full width */}
                <HfTokenSection token={token} username={username} onValidate={handleValidateToken} onClear={clearToken} isValidating={isValidating} />

                {/* Cloud Providers — 2-column grid */}
                <SectionCard>
                  <SectionTitle hint="Manage API keys and default wizard models for cloud providers">Cloud Providers</SectionTitle>
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
                    {/* OpenRouter */}
                    <div className="space-y-4">
                      <div className="flex items-baseline justify-between">
                        <h4 className="text-sm font-medium text-[#e8e4dc]">OpenRouter</h4>
                        <span className={`text-[10px] uppercase tracking-widest font-semibold ${openRouterApiKey ? 'text-[#5a9a6e]' : 'text-[#6c6a64]'}`}>
                          {openRouterApiKey ? 'Connected' : 'Not set'}
                        </span>
                      </div>
                      <SettingsInput label="API Key" type="password" value={openRouterApiKeyInput} onChange={setOpenRouterApiKeyInput} placeholder="sk-or-v1-..." />
                      <div className="flex gap-2">
                        <PrimaryButton onClick={() => { setOpenRouterApiKey(openRouterApiKeyInput.trim() || null); addToast(openRouterApiKeyInput.trim() ? 'OpenRouter key saved' : 'OpenRouter key cleared', 'success'); }}>Save</PrimaryButton>
                        <SecondaryButton onClick={() => { setOpenRouterApiKeyInput(''); setOpenRouterApiKey(null); addToast('Cleared', 'info'); }}>Clear</SecondaryButton>
                      </div>
                      <SettingsSelect label="Default Model" value={openRouterModel} onChange={setOpenRouterModel} disabled={loadingModels}
                        options={loadingModels ? [{ value: openRouterModel, label: 'Loading models…' }] : [...openRouterModelOptions.freeModels.map(m => ({ value: m.id, label: m.name })), ...openRouterModelOptions.paidModels.map(m => ({ value: m.id, label: m.name }))]}
                      />
                    </div>

                    {/* Claude */}
                    <div className="space-y-4">
                      <div className="flex items-baseline justify-between">
                        <h4 className="text-sm font-medium text-[#e8e4dc]">Anthropic Claude</h4>
                        <span className={`text-[10px] uppercase tracking-widest font-semibold ${claudeApiKey ? 'text-[#5a9a6e]' : 'text-[#6c6a64]'}`}>
                          {claudeApiKey ? 'Connected' : 'Not set'}
                        </span>
                      </div>
                      <SettingsInput label="API Key" type="password" value={claudeApiKeyInput} onChange={setClaudeApiKeyInput} placeholder="sk-ant-..." />
                      <div className="flex gap-2">
                        <PrimaryButton onClick={() => { setClaudeApiKey(claudeApiKeyInput.trim() || null); addToast(claudeApiKeyInput.trim() ? 'Claude key saved' : 'Claude key cleared', 'success'); }}>Save</PrimaryButton>
                        <SecondaryButton onClick={() => { setClaudeApiKeyInput(''); setClaudeApiKey(null); addToast('Cleared', 'info'); }}>Clear</SecondaryButton>
                      </div>
                      <SettingsSelect label="Default Model" value={claudeModel} onChange={setClaudeModel}
                        options={[{ value: 'claude-sonnet-4-6', label: 'Sonnet 4.6' }, { value: 'claude-haiku-4-5-20251001', label: 'Haiku 4.5' }, { value: 'claude-opus-4-6', label: 'Opus 4.6' }]}
                      />
                    </div>

                    {/* OpenAI */}
                    <div className="space-y-4">
                      <div className="flex items-baseline justify-between">
                        <h4 className="text-sm font-medium text-[#e8e4dc]">OpenAI</h4>
                        <span className={`text-[10px] uppercase tracking-widest font-semibold ${openAiApiKey ? 'text-[#5a9a6e]' : 'text-[#6c6a64]'}`}>
                          {openAiApiKey ? 'Connected' : 'Not set'}
                        </span>
                      </div>
                      <SettingsInput label="API Key" type="password" value={openAiApiKeyInput} onChange={setOpenAiApiKeyInput} placeholder="sk-..." />
                      <div className="flex gap-2">
                        <PrimaryButton onClick={() => { setOpenAiApiKey(openAiApiKeyInput.trim() || null); addToast(openAiApiKeyInput.trim() ? 'OpenAI key saved' : 'OpenAI key cleared', 'success'); }}>Save</PrimaryButton>
                        <SecondaryButton onClick={() => { setOpenAiApiKeyInput(''); setOpenAiApiKey(null); addToast('Cleared', 'info'); }}>Clear</SecondaryButton>
                      </div>
                      <SettingsSelect label="Default Model" value={openAiModel} onChange={setOpenAiModel}
                        options={[{ value: 'gpt-5.4', label: 'GPT-5.4' }, { value: 'gpt-5.4-mini', label: 'GPT-5.4 Mini' }, { value: 'gpt-5-latest', label: 'GPT-5 Latest' }]}
                      />
                    </div>
                  </div>
                </SectionCard>

                {/* Wizard Provider — wide card with rationale */}
                <SectionCard>
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
                    <div className="md:col-span-1">
                      <h4 className="text-sm font-medium text-[#e8e4dc]">Wizard Provider</h4>
                      <p className="text-xs text-[#6c6a64] mt-1.5 leading-relaxed">
                        The AI wizard suggests models, prompts, and configurations. It runs separately from your chats, so this setting only affects the onboarding wizard.
                      </p>
                    </div>
                    <div className="md:col-span-2">
                      <SettingsSelect label="Active Provider" value={wizardProvider} onChange={(v) => setWizardProvider(v as 'openrouter' | 'claude' | 'openai')}
                        options={[{ value: 'openrouter', label: 'OpenRouter' }, { value: 'claude', label: 'Anthropic Claude' }, { value: 'openai', label: 'OpenAI' }]}
                      />
                    </div>
                  </div>
                </SectionCard>

                {/* Team Connection */}
                <SectionCard>
                  <SectionTitle hint="Connect to a team host to access shared models, sessions, and prompts.">Team Connection</SectionTitle>
                  <div className="space-y-4">
                    <p className="text-xs text-[#6c6a64]">
                      Enter the address and auth token provided by your team admin to connect to the shared workspace.
                    </p>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      <SettingsInput label="Host Address" value={hostAddress} onChange={setHostAddress} placeholder="http://192.168.1.100:9876" />
                      <SettingsInput label="Auth Token" type="password" value={hostToken} onChange={setHostToken} placeholder="Paste your team token" />
                    </div>
                    <div className="flex gap-2">
                      <PrimaryButton onClick={handleConnect} disabled={!hostAddress.trim() || !hostToken.trim()}>
                        {connecting ? 'Connecting...' : 'Connect'}
                      </PrimaryButton>
                      {isConnected && (
                        <SecondaryButton onClick={handleDisconnect}>Disconnect</SecondaryButton>
                      )}
                    </div>
                    {connectionStatus && (
                      <p className={`text-xs ${connectionStatus.startsWith('Connected') ? 'text-emerald-400' : 'text-red-400'}`}>
                        {connectionStatus}
                      </p>
                    )}
                  </div>
                </SectionCard>
                {/* Team Enforcement */}
                <SectionCard>
                  <SectionTitle hint="Sync admin-enforced settings and check feature restrictions.">Team Enforcement</SectionTitle>
                  <div className="space-y-4">
                    <div className="flex gap-2">
                      <PrimaryButton onClick={handleSyncEnforcement} loading={enforcementLoading}>Sync Enforcement</PrimaryButton>
                      <SecondaryButton onClick={handleCheckFeature}>Check Feature</SecondaryButton>
                    </div>
                    <SettingsInput label="Feature Key" value={featureCheck} onChange={setFeatureCheck} placeholder="e.g. cloud_providers" />
                    {featureAllowed !== null && (
                      <p className={`text-xs ${featureAllowed ? 'text-emerald-400' : 'text-red-400'}`}>
                        {featureAllowed ? 'Allowed' : 'Blocked'}
                      </p>
                    )}
                    {enforcement && (
                      <div className="bg-[#252320] rounded-xl border border-[rgba(250,249,245,0.07)] p-4 space-y-2">
                        <p className="text-xs text-[#a09d96]">Disabled Features: {enforcement.disabledFeatures.join(', ') || 'None'}</p>
                        <p className="text-xs text-[#a09d96]">Model Host: {enforcement.modelHost || 'Not set'}</p>
                        <p className="text-xs text-[#a09d96]">Force Local Only: {enforcement.forceLocalOnly ? 'Yes' : 'No'}</p>
                      </div>
                    )}
                  </div>
                </SectionCard>

                {/* Air-Gap & Compliance */}
                <SectionCard>
                  <SectionTitle hint="Restrict outbound network access for compliance.">Air-Gap & Compliance</SectionTitle>
                  <div className="space-y-4">
                    <label className="flex items-center gap-3 cursor-pointer">
                      <input type="checkbox" checked={airGapEnabled} onChange={e => setAirGapEnabled(e.target.checked)}
                        className="w-4 h-4 rounded border-gray-600 bg-[#1a1a18] text-[#C15F3C] focus:ring-[#C15F3C]" />
                      <span className="text-xs text-[#e8e4dc]">Enable air-gap mode</span>
                    </label>
                    <label className="flex items-center gap-3 cursor-pointer">
                      <input type="checkbox" checked={airGapBlockExternal} onChange={e => setAirGapBlockExternal(e.target.checked)}
                        className="w-4 h-4 rounded border-gray-600 bg-[#1a1a18] text-[#C15F3C] focus:ring-[#C15F3C]" />
                      <span className="text-xs text-[#e8e4dc]">Block all external URLs</span>
                    </label>
                    <SettingsInput label="Allowed Domains (comma-separated)" value={airGapDomains} onChange={setAirGapDomains} placeholder="okta.com, mycompany.com" />
                    <div className="flex gap-2">
                      <PrimaryButton onClick={handleSaveAirGap}>Save Air-Gap</PrimaryButton>
                      <SecondaryButton onClick={handleCheckUrl}>Check URL</SecondaryButton>
                    </div>
                    <SettingsInput label="URL to Check" value={urlCheck} onChange={setUrlCheck} placeholder="https://example.com" />
                    {urlAllowed !== null && (
                      <p className={`text-xs ${urlAllowed ? 'text-emerald-400' : 'text-red-400'}`}>
                        {urlAllowed ? 'Allowed' : 'Blocked'}
                      </p>
                    )}
                    <div className="flex gap-2 flex-wrap">
                      <SecondaryButton onClick={handleGenerateAccessReport}>Access Report</SecondaryButton>
                      <SecondaryButton onClick={handleExportUserData}>Export User Data</SecondaryButton>
                      <SecondaryButton onClick={handleEraseUserData}>Erase User Data</SecondaryButton>
                    </div>
                    <SettingsInput label="User ID to Export" value={exportUserId} onChange={setExportUserId} placeholder="user-123" />
                  </div>
                </SectionCard>

                {/* SSO Configuration */}
                <SectionCard>
                  <SectionTitle hint="Configure OIDC or SAML single sign-on.">SSO Configuration</SectionTitle>
                  <div className="space-y-4">
                    <div className="flex items-center gap-3">
                      <span className={`text-xs ${ssoEnabled ? 'text-emerald-400' : 'text-[#6c6a64]'}`}>
                        {ssoEnabled ? 'SSO Enabled' : 'SSO Disabled'}
                      </span>
                      {ssoSession && (
                        <span className="text-xs text-[#a09d96]">Signed in as {ssoSession.email || ssoSession.userId}</span>
                      )}
                    </div>
                    <SettingsSelect label="Provider Type" value={ssoProviderType} onChange={setSsoProviderType}
                      options={[{ value: 'oidc', label: 'OIDC' }, { value: 'saml', label: 'SAML' }]} />
                    <SettingsInput label="Provider Name" value={ssoProviderName} onChange={setSsoProviderName} placeholder="Okta" />
                    <SettingsInput label="Issuer URL" value={ssoIssuerUrl} onChange={setSsoIssuerUrl} placeholder="https://company.okta.com" />
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      <SettingsInput label="Client ID" value={ssoClientId} onChange={setSsoClientId} />
                      <SettingsInput label="Client Secret" type="password" value={ssoClientSecret} onChange={setSsoClientSecret} />
                    </div>
                    <SettingsInput label="Redirect URI" value={ssoRedirectUri} onChange={setSsoRedirectUri} placeholder="http://localhost:1420" />
                    <SettingsInput label="Scopes (comma-separated)" value={ssoScopes} onChange={setSsoScopes} placeholder="openid,email,profile" />
                    <div>
                      <label className="text-xs font-medium text-[#a09d96] block mb-2">Group-to-Tier Mapping (JSON)</label>
                      <textarea value={ssoGroupMapping} onChange={e => setSsoGroupMapping(e.target.value)} rows={3}
                        className="w-full px-4 py-3 bg-[#1a1a18] border border-[rgba(250,249,245,0.07)] rounded-xl text-sm text-[#e8e4dc] placeholder-[#6c6a64] focus:outline-none focus:border-[#C15F3C] transition-colors resize-none font-mono" />
                    </div>
                    <div className="flex gap-2 flex-wrap">
                      <PrimaryButton onClick={handleSaveSso}>Save SSO Config</PrimaryButton>
                      <SecondaryButton onClick={handleBeginOidc}>Begin OIDC Auth</SecondaryButton>
                      {ssoSession && <SecondaryButton onClick={handleSsoSignOut}>Sign Out</SecondaryButton>}
                    </div>
                    <SettingsInput label="OIDC Authorization Code" value={oidcCode} onChange={setOidcCode} placeholder="Paste callback code" />
                    <SecondaryButton onClick={handleCompleteOidc}>Complete OIDC Auth</SecondaryButton>
                  </div>
                </SectionCard>

                {/* IT Administration */}
                <SectionCard>
                  <SectionTitle hint="Deployment config, auto-updates, proxy, and GPO templates.">IT Administration</SectionTitle>
                  <div className="space-y-4">
                    <div>
                      <label className="text-xs font-medium text-[#a09d96] block mb-2">Deployment Config (JSON)</label>
                      <textarea value={deploymentJson} onChange={e => setDeploymentJson(e.target.value)} rows={5}
                        className="w-full px-4 py-3 bg-[#1a1a18] border border-[rgba(250,249,245,0.07)] rounded-xl text-sm text-[#e8e4dc] placeholder-[#6c6a64] focus:outline-none focus:border-[#C15F3C] transition-colors resize-none font-mono" />
                    </div>
                    <div className="flex gap-2 flex-wrap">
                      <PrimaryButton onClick={handleApplyDeployment}>Apply Config</PrimaryButton>
                      <SecondaryButton onClick={handleLoadDeployment}>Load Current</SecondaryButton>
                      <SecondaryButton onClick={handleExportGpo}>Export GPO Template</SecondaryButton>
                    </div>
                    {autoUpdate && (
                      <div className="bg-[#252320] rounded-xl border border-[rgba(250,249,245,0.07)] p-4 space-y-3">
                        <label className="flex items-center gap-3 cursor-pointer">
                          <input type="checkbox" checked={autoUpdate.enabled} onChange={e => setAutoUpdate({ ...autoUpdate, enabled: e.target.checked })}
                            className="w-4 h-4 rounded border-gray-600 bg-[#1a1a18] text-[#C15F3C] focus:ring-[#C15F3C]" />
                          <span className="text-xs text-[#e8e4dc]">Auto-update enabled</span>
                        </label>
                        <SettingsSelect label="Update Channel" value={autoUpdate.updateChannel} onChange={v => setAutoUpdate({ ...autoUpdate, updateChannel: v })}
                          options={[{ value: 'stable', label: 'Stable' }, { value: 'beta', label: 'Beta' }, { value: 'nightly', label: 'Nightly' }]} />
                        <SettingsInput label="Check Interval (hours)" type="number" value={String(autoUpdate.checkIntervalHours)} onChange={v => setAutoUpdate({ ...autoUpdate, checkIntervalHours: parseInt(v) || 24 })} />
                        <label className="flex items-center gap-3 cursor-pointer">
                          <input type="checkbox" checked={autoUpdate.requireAdminApproval} onChange={e => setAutoUpdate({ ...autoUpdate, requireAdminApproval: e.target.checked })}
                            className="w-4 h-4 rounded border-gray-600 bg-[#1a1a18] text-[#C15F3C] focus:ring-[#C15F3C]" />
                          <span className="text-xs text-[#e8e4dc]">Require admin approval</span>
                        </label>
                        <PrimaryButton onClick={handleSaveAutoUpdate}>Save Auto-Update</PrimaryButton>
                      </div>
                    )}
                    {proxyConfig && (
                      <div className="bg-[#252320] rounded-xl border border-[rgba(250,249,245,0.07)] p-4 space-y-3">
                        <p className="text-xs text-[#a09d96]">IT Proxy Config</p>
                        <p className="text-[11px] text-[#6c6a64]">HTTP: {proxyConfig.httpProxy || 'None'}</p>
                        <p className="text-[11px] text-[#6c6a64]">HTTPS: {proxyConfig.httpsProxy || 'None'}</p>
                        <p className="text-[11px] text-[#6c6a64]">No Proxy: {proxyConfig.noProxy.join(', ') || 'None'}</p>
                      </div>
                    )}
                    <div className="flex gap-2 items-center">
                      <SettingsInput label="License Tier for IT Report" value={itLicenseTier} onChange={setItLicenseTier} placeholder="team" />
                      <SecondaryButton onClick={handleGenerateItReport}>Generate IT Report</SecondaryButton>
                    </div>
                  </div>
                </SectionCard>

                {currentSettings && (
                  <WebSearchSettingsSection
                    settings={currentSettings}
                    onChange={handleSettingsChange}
                  />
                )}
                <EnvironmentVariablesSection />
              </>
            )}

            {activeTab === 'about' && (
              <>
                <div>
                  <h2 className="font-display text-2xl tracking-display text-[#e8e4dc]">About</h2>
                  <p className="text-sm text-[#a09d96] mt-1">OpenLLM Studio</p>
                </div>
                <SectionCard>
                  <div className="text-center">
                    <img src="/logo.png" alt="OpenLLM Studio" className="w-16 h-16 mx-auto mb-4 rounded-2xl object-contain" />
                    <h3 className="font-display text-xl tracking-display text-[#e8e4dc]">OpenLLM Studio</h3>
                    <p className="text-sm text-[#a09d96] mt-1">Version {APP_VERSION}</p>
                    <p className="text-xs text-[#6c6a64] mt-4 max-w-sm mx-auto">
                      Your private AI assistant running entirely on your machine. No data leaves your computer.
                    </p>
                  </div>
                </SectionCard>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
