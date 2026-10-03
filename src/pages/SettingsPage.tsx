import { useState, useEffect, useMemo, useRef } from 'react';
import { CustomTitleBar } from '../components/CustomTitleBar';
import { HardwareInfoSection } from '../components/HardwareInfoSection';
import { OptimizationSettingsSection } from '../components/OptimizationSettingsSection';
import { HfTokenSection } from '../components/HfTokenSection';
import { EnvironmentVariablesSection } from '../components/EnvironmentVariablesSection';
import { WebSearchSettingsSection } from '../components/WebSearchSettingsSection';
import { RuntimeSection } from '../components/RuntimeSection';
import { DiagnosticsSection } from '../components/DiagnosticsSection';
import { BackupSection } from '../components/BackupSection';
import { ModelStorageSection } from '../components/ModelStorageSection';
import { ExternalModelsSection } from '../components/ExternalModelsSection';
import { ModelManagementSection } from '../components/ModelManagementSection';
import { useHardwareInfo } from '../hooks/useHardwareInfo';
import { useOptimizationSettings } from '../hooks/useOptimizationSettings';
import { useHfToken } from '../hooks/useHfToken';
import { APP_VERSION } from '../lib/release';
import { useAppStore } from '../store/appStore';
import { invoke } from '../lib/tauriInvoke';
import { ModelMetricsPanel } from '../components/AgentTab/ModelMetricsPanel';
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
import { SettingsGroup, SettingsRow, GroupHeader, rowInputClass, rowSelectClass } from '../components/settings/SettingsKit';
import { LicenseActivation } from '../components/LicenseActivation';
import { PrioritySupportBadge } from '../components/PrioritySupportBadge';

type SettingsTab = 'general' | 'models' | 'connections' | 'usage' | 'performance' | 'team' | 'about';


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
  { id: 'models', label: 'Models', icon: 'M20 7l-8-4-8 4m16 0l-8 4m8-4v10l-8 4m0-10L4 7m8 4v10M4 7v10l8 4' },
  { id: 'connections', label: 'Connections', icon: 'M11 4a2 2 0 114 0v1a1 1 0 001 1h3a1 1 0 011 1v3a1 1 0 01-1 1h-1a2 2 0 100 4h1a1 1 0 011 1v3a1 1 0 01-1 1h-3a1 1 0 01-1-1v-1a2 2 0 10-4 0v1a1 1 0 01-1 1H7a1 1 0 01-1-1v-3a1 1 0 00-1-1H4a2 2 0 110-4h1a1 1 0 001-1V7a1 1 0 011-1h3a1 1 0 001-1V4z' },
  { id: 'usage', label: 'Usage', icon: 'M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z' },
  { id: 'performance', label: 'Performance', icon: 'M13 10V3L4 14h7v7l9-11h-7z' },
  { id: 'team', label: 'Team & Enterprise', icon: 'M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0zm6 3a2 2 0 11-4 0 2 2 0 014 0zM7 10a2 2 0 11-4 0 2 2 0 014 0z' },
  { id: 'about', label: 'About', icon: 'M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z' },
];

function SectionCard({ children }: { children: React.ReactNode }) {
  return (
    <div className="py-7 border-b border-[rgba(214,228,243,0.05)] first:pt-0 last:border-b-0">
      {children}
    </div>
  );
}

function SectionTitle({ children, hint }: { children: React.ReactNode; hint?: string }) {
  return (
    <div className="mb-5">
      <div className="text-[11px] font-mono uppercase tracking-[0.2em] text-[#8d9cac]">settings</div>
      <h3 className="mt-1.5 font-display text-lg tracking-display text-[#eef3f8]">{children}</h3>
      {hint && <p className="mt-1 text-xs leading-relaxed text-[#627181]">{hint}</p>}
    </div>
  );
}

function PrimaryButton({ onClick, disabled, children, loading }: { onClick: () => void; disabled?: boolean; children: React.ReactNode; loading?: boolean }) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      className="px-4 py-2.5 bg-[#f7a41d] hover:bg-[#e0920f] text-[#1b1203] rounded-lg text-xs font-medium transition-colors disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-2"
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
      className="px-4 py-2.5 bg-[#1c2733] hover:bg-[#263242] border border-[rgba(214,228,243,0.07)] text-[#d6dfe9] rounded-lg text-xs font-medium transition-all disabled:opacity-50 disabled:cursor-not-allowed"
    >
      {children}
    </button>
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
      <label className="text-xs font-medium text-[#8d9cac] block mb-2">{label}</label>
      <input
        type={type}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        disabled={disabled}
        className="w-full px-4 py-3 bg-[#101820] border border-[rgba(214,228,243,0.07)] rounded-xl text-sm text-[#d6dfe9] placeholder-[#627181] focus:outline-none focus:border-[#f7a41d] transition-colors disabled:opacity-50"
      />
      {hint && <p className="text-[11px] text-[#627181] mt-2">{hint}</p>}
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
      <label className="text-xs font-medium text-[#8d9cac] block mb-2">{label}</label>
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        disabled={disabled}
        className="w-full px-4 py-3 bg-[#101820] border border-[rgba(214,228,243,0.07)] rounded-xl text-sm text-[#d6dfe9] focus:outline-none focus:border-[#f7a41d] transition-colors appearance-none cursor-pointer disabled:opacity-50"
      >
        {options.map((opt) => (
          <option key={opt.value} value={opt.value}>{opt.label}</option>
        ))}
      </select>
      {hint && <p className="text-[11px] text-[#627181] mt-2">{hint}</p>}
    </div>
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
  const appSidebarOpen = useAppStore((s) => s.appSidebarOpen ?? true);
  const [customBaseUrl, setCustomBaseUrl] = useState<string>(() => {
    try {
      return localStorage.getItem('openllm-custom-base-url') || '';
    } catch {
      return '';
    }
  });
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
  // B2B enforcement: cloud provider keys are disabled in force-local-only mode.
  const keysBlocked = enforcement?.forceLocalOnly === true;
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
    if (activeTab === 'connections') {
      setLoadingModels(true);
      fetch('https://openrouter.ai/api/v1/models')
        .then(r => r.json())
        .then(data => setOpenRouterModels(data.data || []))
        .catch(() => addToast('Failed to load OpenRouter models', 'error'))
        .finally(() => setLoadingModels(false));
    }
  }, [activeTab, addToast]);

  const hasSeededPendingRef = useRef(false);
  useEffect(() => {
    if (settings && !hasSeededPendingRef.current) {
      hasSeededPendingRef.current = true;
      setPendingSettings(settings);
    }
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
    <div className="h-full min-h-0 flex bg-[#0b1118] relative">
      <CustomTitleBar overlay />
      <div className="flex flex-1 overflow-hidden">
        {/* Sidebar */}
        <div className={`w-56 pt-10 border-r border-[rgba(214,228,243,0.05)] flex-col bg-[#101820] ${appSidebarOpen ? 'flex' : 'hidden'}`}>
          <div className="px-5 py-5 border-b border-[rgba(214,228,243,0.05)]">
            <div className="text-[11px] font-mono uppercase tracking-[0.2em] text-[#8d9cac]">studio</div>
            <h1 className="mt-1 font-display text-xl tracking-display text-[#d6dfe9]">Settings</h1>
            <p className="text-[11px] text-[#627181] mt-0.5 font-mono">Configure OpenLLM Studio</p>
          </div>

          <nav className="flex-1 px-3 py-3 space-y-0.5">
            {tabs.map((tab) => {
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  onClick={() => setActiveTab(tab.id)}
                  className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-[13px] transition-all ${
                    active
                      ? 'bg-[rgba(214,228,243,0.06)] text-[#eef3f8]'
                      : 'text-[#627181] hover:text-[#8d9cac] hover:bg-[rgba(214,228,243,0.03)]'
                  }`}
                >
                  <svg className={`w-4 h-4 ${active ? 'text-[#8d9cac]' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.8}>
                    <path strokeLinecap="round" strokeLinejoin="round" d={tab.icon} />
                  </svg>
                  {tab.label}
                </button>
              );
            })}
          </nav>

          <div className="px-4 py-3 border-t border-[rgba(214,228,243,0.05)]">
            <p className="text-[10px] text-[#3e4a59] font-mono uppercase tracking-[0.2em]">OpenLLM Studio</p>
            <p className="text-[11px] text-[#627181] mt-0.5 font-mono">v{APP_VERSION}</p>
          </div>
        </div>

        {/* Content */}
        <div className="flex-1 overflow-y-auto">
          <div className="mx-auto w-full max-w-[820px] px-8 pt-14 pb-16 space-y-5">
            {activeTab === 'general' && (
              <>
                <div className="mb-6">
                  <h1 className="text-[26px] font-semibold tracking-tight text-[#eef3f8]">General</h1>
                  <p className="mt-1 text-[13px] text-[#627181]">Your profile, and how the app reaches the internet — most people never need the proxy part</p>
                </div>
                <GroupHeader title="Your Profile" action={<PrimaryButton onClick={handleSaveProfile}>Save Profile</PrimaryButton>} />
                <SettingsGroup>
                  <SettingsRow title="Name" description="Your display name across the app">
                    <input type="text" value={profileName} onChange={(e) => setProfileName(e.target.value)} placeholder="Your name" className={`${rowInputClass} w-72`} />
                  </SettingsRow>
                  <SettingsRow title="Email" description="Contact email for your profile">
                    <input type="email" value={profileEmail} onChange={(e) => setProfileEmail(e.target.value)} placeholder="you@example.com" className={`${rowInputClass} w-72`} />
                  </SettingsRow>
                </SettingsGroup>

                <GroupHeader
                  title="Proxy"
                  hint="Only needed on managed work or school networks"
                  action={
                    <>
                      <SecondaryButton onClick={handleClearProxy}>Clear</SecondaryButton>
                      <PrimaryButton onClick={handleSaveProxy}>Save Proxy</PrimaryButton>
                    </>
                  }
                />
                <SettingsGroup>
                  <SettingsRow title="HTTP Proxy" description="Send the app's web traffic through this server — usually only needed on work or school networks">
                    <input type="text" value={proxyHttp} onChange={(e) => setProxyHttp(e.target.value)} placeholder="http://proxy:8080" className={`${rowInputClass} w-72`} />
                  </SettingsRow>
                  <SettingsRow title="HTTPS Proxy" description="For secure (https) addresses — set this too if your network team provided one">
                    <input type="text" value={proxyHttps} onChange={(e) => setProxyHttps(e.target.value)} placeholder="https://proxy:8443" className={`${rowInputClass} w-72`} />
                  </SettingsRow>
                  <SettingsRow title="No Proxy" description="Addresses that skip the proxy, like internal company tools">
                    <input type="text" value={proxyNoProxy} onChange={(e) => setProxyNoProxy(e.target.value)} placeholder="localhost,127.0.0.1" className={`${rowInputClass} w-72`} />
                  </SettingsRow>
</SettingsGroup>
              </>
            )}

            {activeTab === 'models' && (
              <>
                <div className="mb-6">
                  <h1 className="text-[26px] font-semibold tracking-tight text-[#eef3f8]">Models</h1>
                  <p className="mt-1 text-[13px] text-[#627181]">Where your models are saved, and how to add or remove them</p>
                </div>
                {dbPath && <ModelStorageSection dbPath={dbPath} />}

                {dbPath && <ExternalModelsSection dbPath={dbPath} />}

                <ModelManagementSection />

              </>
            )}
            {activeTab === 'connections' && (
              <>
                <div className="mb-6">
                  <h1 className="text-[26px] font-semibold tracking-tight text-[#eef3f8]">Connections</h1>
                  <p className="mt-1 text-[13px] text-[#627181]">Link Hugging Face, cloud AI services, and web search to the app</p>
                </div>

                {/* HuggingFace — full width */}
                <HfTokenSection token={token} username={username} onValidate={handleValidateToken} onClear={clearToken} isValidating={isValidating} />

                <GroupHeader title="Cloud Providers" hint="Manage API keys and default wizard models for cloud providers" />

                {keysBlocked && (
                  <div className="px-3 py-2 bg-[#f7a41d]/10 border border-[#f7a41d]/20 rounded">
                    <p className="text-[#a5b3c1] text-sm">
                      Cloud model API keys are disabled by your team policy (local-only mode).
                    </p>
                  </div>
                )}

                <SettingsGroup>
                  <SettingsRow title="Model wizard provider" description="The setup wizard suggests models from this AI service">
                    <select value={wizardProvider} onChange={(v) => setWizardProvider(v.target.value as 'openrouter' | 'claude' | 'openai')} className={`${rowSelectClass} w-64`}>
                      <option value="openrouter">OpenRouter</option>
                      <option value="claude">Anthropic Claude</option>
                      <option value="openai">OpenAI</option>
                    </select>
                  </SettingsRow>
                </SettingsGroup>

                {/* OpenRouter */}
                <SettingsGroup>
                  <SettingsRow title="Status" description="One key unlocks many cloud models — free and paid">
                    <span className={`flex items-center gap-1.5 text-[11px] ${openRouterApiKey ? 'text-[#5fd3b3]' : 'text-[#627181]'}`}>
                      <span className={`h-1.5 w-1.5 rounded-full ${openRouterApiKey ? 'bg-[#5fd3b3]' : 'bg-[#627181]'}`} />
                      {openRouterApiKey ? 'Connected' : 'Not set'}
                    </span>
                  </SettingsRow>
                  <SettingsRow title="API key" description="Stored locally — never uploaded" stack>
                    <div className="flex items-center gap-2">
                      <input type="password" value={openRouterApiKeyInput} onChange={(e) => setOpenRouterApiKeyInput(e.target.value)} placeholder="sk-or-v1-..." disabled={keysBlocked} className={`${rowInputClass} flex-1`} />
                      <SecondaryButton disabled={keysBlocked} onClick={() => { setOpenRouterApiKeyInput(''); setOpenRouterApiKey(null); addToast('Cleared', 'info'); }}>Clear</SecondaryButton>
                      <PrimaryButton disabled={keysBlocked} onClick={() => { setOpenRouterApiKey(openRouterApiKeyInput.trim() || null); addToast(openRouterApiKeyInput.trim() ? 'OpenRouter key saved' : 'OpenRouter key cleared', 'success'); }}>Save</PrimaryButton>
                    </div>
                  </SettingsRow>
                  <SettingsRow title="Default model" description="The model the setup wizard picks first">
                    <select value={openRouterModel} onChange={(e) => setOpenRouterModel(e.target.value)} disabled={loadingModels} className={`${rowSelectClass} w-64`}>
                      {(loadingModels ? [{ value: openRouterModel, label: 'Loading models…' }] : [...openRouterModelOptions.freeModels.map(m => ({ value: m.id, label: m.name })), ...openRouterModelOptions.paidModels.map(m => ({ value: m.id, label: m.name }))]).map((opt) => (
                        <option key={opt.value} value={opt.value}>{opt.label}</option>
                      ))}
                    </select>
                  </SettingsRow>
                  <SettingsRow title="Custom endpoint" description="Advanced: use a different server for OpenRouter. Leave empty for normal use">
                    <input type="text" value={customBaseUrl} onChange={(e) => setCustomBaseUrl(e.target.value)} placeholder="http://localhost:8080" className={`${rowInputClass} w-64`} />
                    <SecondaryButton
                      onClick={async () => {
                        await invoke('set_openrouter_base_url', { url: '' });
                        setCustomBaseUrl('');
                        localStorage.removeItem('openllm-custom-base-url');
                        addToast('Reverted to openrouter.ai', 'info');
                      }}
                    >
                      Reset
                    </SecondaryButton>
                    <PrimaryButton
                      onClick={async () => {
                        try {
                          await invoke('set_openrouter_base_url', { url: customBaseUrl });
                          localStorage.setItem('openllm-custom-base-url', customBaseUrl);
                          addToast(customBaseUrl.trim() ? 'Custom endpoint saved' : 'Reverted to openrouter.ai', 'success');
                        } catch (err) {
                          addToast(err instanceof Error ? err.message : String(err), 'error');
                        }
                      }}
                    >
                      Save
                    </PrimaryButton>
                  </SettingsRow>
                </SettingsGroup>

                {/* Anthropic Claude */}
                <SettingsGroup>
                  <SettingsRow title="Status" description="Use Claude cloud models with an Anthropic API key">
                    <span className={`flex items-center gap-1.5 text-[11px] ${claudeApiKey ? 'text-[#5fd3b3]' : 'text-[#627181]'}`}>
                      <span className={`h-1.5 w-1.5 rounded-full ${claudeApiKey ? 'bg-[#5fd3b3]' : 'bg-[#627181]'}`} />
                      {claudeApiKey ? 'Connected' : 'Not set'}
                    </span>
                  </SettingsRow>
                  <SettingsRow title="API key" description="Stored locally — never uploaded" stack>
                    <div className="flex items-center gap-2">
                      <input type="password" value={claudeApiKeyInput} onChange={(e) => setClaudeApiKeyInput(e.target.value)} placeholder="sk-ant-..." disabled={keysBlocked} className={`${rowInputClass} flex-1`} />
                      <SecondaryButton disabled={keysBlocked} onClick={() => { setClaudeApiKeyInput(''); setClaudeApiKey(null); addToast('Cleared', 'info'); }}>Clear</SecondaryButton>
                      <PrimaryButton disabled={keysBlocked} onClick={() => { setClaudeApiKey(claudeApiKeyInput.trim() || null); addToast(claudeApiKeyInput.trim() ? 'Claude key saved' : 'Claude key cleared', 'success'); }}>Save</PrimaryButton>
                    </div>
                  </SettingsRow>
                  <SettingsRow title="Default model" description="The model the setup wizard picks first">
                    <select value={claudeModel} onChange={(e) => setClaudeModel(e.target.value)} className={`${rowSelectClass} w-64`}>
                      {[{ value: 'claude-sonnet-4-6', label: 'Sonnet 4.6' }, { value: 'claude-haiku-4-5-20251001', label: 'Haiku 4.5' }, { value: 'claude-opus-4-6', label: 'Opus 4.6' }].map((opt) => (
                        <option key={opt.value} value={opt.value}>{opt.label}</option>
                      ))}
                    </select>
                  </SettingsRow>
                </SettingsGroup>

                {/* OpenAI */}
                <SettingsGroup>
                  <SettingsRow title="Status" description="Use GPT cloud models with an OpenAI API key">
                    <span className={`flex items-center gap-1.5 text-[11px] ${openAiApiKey ? 'text-[#5fd3b3]' : 'text-[#627181]'}`}>
                      <span className={`h-1.5 w-1.5 rounded-full ${openAiApiKey ? 'bg-[#5fd3b3]' : 'bg-[#627181]'}`} />
                      {openAiApiKey ? 'Connected' : 'Not set'}
                    </span>
                  </SettingsRow>
                  <SettingsRow title="API key" description="Stored locally — never uploaded" stack>
                    <div className="flex items-center gap-2">
                      <input type="password" value={openAiApiKeyInput} onChange={(e) => setOpenAiApiKeyInput(e.target.value)} placeholder="sk-..." disabled={keysBlocked} className={`${rowInputClass} flex-1`} />
                      <SecondaryButton disabled={keysBlocked} onClick={() => { setOpenAiApiKeyInput(''); setOpenAiApiKey(null); addToast('Cleared', 'info'); }}>Clear</SecondaryButton>
                      <PrimaryButton disabled={keysBlocked} onClick={() => { setOpenAiApiKey(openAiApiKeyInput.trim() || null); addToast(openAiApiKeyInput.trim() ? 'OpenAI key saved' : 'OpenAI key cleared', 'success'); }}>Save</PrimaryButton>
                    </div>
                  </SettingsRow>
                  <SettingsRow title="Default model" description="The model the setup wizard picks first">
                    <select value={openAiModel} onChange={(e) => setOpenAiModel(e.target.value)} className={`${rowSelectClass} w-64`}>
                      {[{ value: 'gpt-5.4', label: 'GPT-5.4' }, { value: 'gpt-5.4-mini', label: 'GPT-5.4 Mini' }, { value: 'gpt-5-latest', label: 'GPT-5 Latest' }].map((opt) => (
                        <option key={opt.value} value={opt.value}>{opt.label}</option>
                      ))}
                    </select>
                  </SettingsRow>
                </SettingsGroup>

                {currentSettings && (
                  <WebSearchSettingsSection
                    settings={currentSettings}
                    onChange={handleSettingsChange}
                  />
                )}
              </>
            )}

            {activeTab === 'performance' && (
              <>
                <div className="mb-6">
                  <h1 className="text-[26px] font-semibold tracking-tight text-[#eef3f8]">Performance</h1>
                  <p className="mt-1 text-[13px] text-[#627181]">How fast the AI runs and how much memory it uses — safe to leave at the defaults</p>
                </div>

                <HardwareInfoSection
                  hardwareInfo={hardwareInfo}
                  onRedetect={() => { redetect(); addToast('Hardware re-detected', 'success'); }}
                  isDetecting={isDetecting}
                  selectedGpuName={currentSettings?.selected_gpu_name ?? null}
                  isSavingSelection={isSaving}
                  onSelectGpu={handleSelectGpu}
                />

                {isLoading ? (
                  <SectionCard>
                    <div className="flex flex-col items-center justify-center py-6">
                      <img src="/animation-logo.gif" alt="Loading" className="w-12 h-12 rounded-lg object-contain mb-3" />
                      <p className="text-sm text-[#8d9cac]">Loading optimization settings...</p>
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
                    <h3 className="text-sm font-medium text-[#eef3f8] mb-2">Optimization Settings</h3>
                    <p className="text-sm text-[#8d9cac] mb-4">
                      Could not load optimization preferences.{optimizationError ? ` ${optimizationError}` : ''}
                    </p>
                    <button onClick={() => { void reloadSettings(); }} className="px-4 py-2.5 bg-[#f7a41d] hover:bg-[#e0920f] text-[#1b1203] rounded-lg text-xs font-medium transition-colors">
                      Retry
                    </button>
                  </SectionCard>
                )}

                <RuntimeSection />

                <EnvironmentVariablesSection />

                <DiagnosticsSection />

                <BackupSection />
              </>
            )}

            {activeTab === 'team' && (
              <>
                <div className="mb-6">
                  <h1 className="text-[26px] font-semibold tracking-tight text-[#eef3f8]">Team & Enterprise</h1>
                  <p className="mt-1 text-[13px] text-[#627181]">Team sharing, company sign-in, and admin controls — usually set up once by your IT team</p>
                </div>

                {/* Team Connection */}
                <GroupHeader title="Team Connection" hint="Share models, sessions, and prompts from your team's server" />
                <SettingsGroup>
                  <div className="space-y-4 p-4">
                    <p className="text-xs text-[#627181]">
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
                </SettingsGroup>

                {/* Team Enforcement */}
                <GroupHeader title="Team Enforcement" hint="Rules your IT admin applies to the whole team" />
                <SettingsGroup>
                  <div className="space-y-4 p-4">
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
                      <div className="bg-[#1c2733] rounded-xl border border-[rgba(214,228,243,0.07)] p-4 space-y-2">
                        <p className="text-xs text-[#8d9cac]">Disabled Features: {enforcement.disabledFeatures.join(', ') || 'None'}</p>
                        <p className="text-xs text-[#8d9cac]">Model Host: {enforcement.modelHost || 'Not set'}</p>
                        <p className="text-xs text-[#8d9cac]">Force Local Only: {enforcement.forceLocalOnly ? 'Yes' : 'No'}</p>
                      </div>
                    )}
                  </div>
                </SettingsGroup>

                {/* Air-Gap & Compliance */}
                <GroupHeader title="Air-Gap & Compliance" hint="Restrict where the app can connect — for regulated teams" />
                <SettingsGroup>
                  <div className="space-y-4 p-4">
                    <label className="flex items-center gap-3 cursor-pointer">
                      <input type="checkbox" checked={airGapEnabled} onChange={e => setAirGapEnabled(e.target.checked)}
                        className="w-4 h-4 rounded border-gray-600 bg-[#101820] text-[#f7a41d] focus:ring-[#f7a41d]" />
                      <span className="text-xs text-[#d6dfe9]">Enable air-gap mode</span>
                    </label>
                    <label className="flex items-center gap-3 cursor-pointer">
                      <input type="checkbox" checked={airGapBlockExternal} onChange={e => setAirGapBlockExternal(e.target.checked)}
                        className="w-4 h-4 rounded border-gray-600 bg-[#101820] text-[#f7a41d] focus:ring-[#f7a41d]" />
                      <span className="text-xs text-[#d6dfe9]">Block all external URLs</span>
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
                </SettingsGroup>

                {/* SSO Configuration */}
                <GroupHeader title="Single Sign-On (SSO)" hint="Sign in with your company account instead of a separate password" />
                <SettingsGroup>
                  <div className="space-y-4 p-4">
                    <div className="flex items-center gap-3">
                      <span className={`text-xs ${ssoEnabled ? 'text-emerald-400' : 'text-[#627181]'}`}>
                        {ssoEnabled ? 'SSO Enabled' : 'SSO Disabled'}
                      </span>
                      {ssoSession && (
                        <span className="text-xs text-[#8d9cac]">Signed in as {ssoSession.email || ssoSession.userId}</span>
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
                      <label className="text-xs font-medium text-[#8d9cac] block mb-2">Group-to-Tier Mapping (JSON)</label>
                      <textarea value={ssoGroupMapping} onChange={e => setSsoGroupMapping(e.target.value)} rows={3}
                        className="w-full px-4 py-3 bg-[#101820] border border-[rgba(214,228,243,0.07)] rounded-xl text-sm text-[#d6dfe9] placeholder-[#627181] focus:outline-none focus:border-[#f7a41d] transition-colors resize-none font-mono" />
                    </div>
                    <div className="flex gap-2 flex-wrap">
                      <PrimaryButton onClick={handleSaveSso}>Save SSO Config</PrimaryButton>
                      <SecondaryButton onClick={handleBeginOidc}>Begin OIDC Auth</SecondaryButton>
                      {ssoSession && <SecondaryButton onClick={handleSsoSignOut}>Sign Out</SecondaryButton>}
                    </div>
                    <SettingsInput label="OIDC Authorization Code" value={oidcCode} onChange={setOidcCode} placeholder="Paste callback code" />
                    <SecondaryButton onClick={handleCompleteOidc}>Complete OIDC Auth</SecondaryButton>
                  </div>
                </SettingsGroup>

                {/* IT Administration */}
                <GroupHeader title="IT Administration" hint="Deployment, updates, proxy, and Windows GPO templates" />
                <SettingsGroup>
                  <div className="space-y-4 p-4">
                    <div>
                      <label className="text-xs font-medium text-[#8d9cac] block mb-2">Deployment Config (JSON)</label>
                      <textarea value={deploymentJson} onChange={e => setDeploymentJson(e.target.value)} rows={5}
                        className="w-full px-4 py-3 bg-[#101820] border border-[rgba(214,228,243,0.07)] rounded-xl text-sm text-[#d6dfe9] placeholder-[#627181] focus:outline-none focus:border-[#f7a41d] transition-colors resize-none font-mono" />
                    </div>
                    <div className="flex gap-2 flex-wrap">
                      <PrimaryButton onClick={handleApplyDeployment}>Apply Config</PrimaryButton>
                      <SecondaryButton onClick={handleLoadDeployment}>Load Current</SecondaryButton>
                      <SecondaryButton onClick={handleExportGpo}>Export GPO Template</SecondaryButton>
                    </div>
                    {autoUpdate && (
                      <div className="bg-[#1c2733] rounded-xl border border-[rgba(214,228,243,0.07)] p-4 space-y-3">
                        <label className="flex items-center gap-3 cursor-pointer">
                          <input type="checkbox" checked={autoUpdate.enabled} onChange={e => setAutoUpdate({ ...autoUpdate, enabled: e.target.checked })}
                            className="w-4 h-4 rounded border-gray-600 bg-[#101820] text-[#f7a41d] focus:ring-[#f7a41d]" />
                          <span className="text-xs text-[#d6dfe9]">Auto-update enabled</span>
                        </label>
                        <SettingsSelect label="Update Channel" value={autoUpdate.updateChannel} onChange={v => setAutoUpdate({ ...autoUpdate, updateChannel: v })}
                          options={[{ value: 'stable', label: 'Stable' }, { value: 'beta', label: 'Beta' }, { value: 'nightly', label: 'Nightly' }]} />
                        <SettingsInput label="Check Interval (hours)" type="number" value={String(autoUpdate.checkIntervalHours)} onChange={v => setAutoUpdate({ ...autoUpdate, checkIntervalHours: parseInt(v) || 24 })} />
                        <label className="flex items-center gap-3 cursor-pointer">
                          <input type="checkbox" checked={autoUpdate.requireAdminApproval} onChange={e => setAutoUpdate({ ...autoUpdate, requireAdminApproval: e.target.checked })}
                            className="w-4 h-4 rounded border-gray-600 bg-[#101820] text-[#f7a41d] focus:ring-[#f7a41d]" />
                          <span className="text-xs text-[#d6dfe9]">Require admin approval</span>
                        </label>
                        <PrimaryButton onClick={handleSaveAutoUpdate}>Save Auto-Update</PrimaryButton>
                      </div>
                    )}
                    {proxyConfig && (
                      <div className="bg-[#1c2733] rounded-xl border border-[rgba(214,228,243,0.07)] p-4 space-y-3">
                        <p className="text-xs text-[#8d9cac]">IT Proxy Config</p>
                        <p className="text-[11px] text-[#627181]">HTTP: {proxyConfig.httpProxy || 'None'}</p>
                        <p className="text-[11px] text-[#627181]">HTTPS: {proxyConfig.httpsProxy || 'None'}</p>
                        <p className="text-[11px] text-[#627181]">No Proxy: {proxyConfig.noProxy.join(', ') || 'None'}</p>
                      </div>
                    )}
                    <div className="flex gap-2 items-center">
                      <SettingsInput label="License Tier for IT Report" value={itLicenseTier} onChange={setItLicenseTier} placeholder="team" />
                      <SecondaryButton onClick={handleGenerateItReport}>Generate IT Report</SecondaryButton>
                    </div>
                  </div>
                </SettingsGroup>
              </>
            )}

            {activeTab === 'usage' && (
              <>
                <div className="mb-6">
                  <h1 className="text-[26px] font-semibold tracking-tight text-[#eef3f8]">Usage</h1>
                  <p className="mt-1 text-[13px] text-[#627181]">See how much you've used each model</p>
                </div>
                  <ModelMetricsPanel variant="page" />
              </>
            )}

            {activeTab === 'about' && (
              <>
                <div className="mb-6">
                  <h1 className="text-[26px] font-semibold tracking-tight text-[#eef3f8]">About</h1>
                  <p className="mt-1 text-[13px] text-[#627181]">The app itself, plus how to report problems and get in touch</p>
                </div>
                <SectionCard>
                  <div className="text-center">
                    <img src="/logo.png" alt="OpenLLM Studio" className="w-16 h-16 mx-auto mb-4 rounded-2xl object-contain" />
                    <h3 className="font-display text-xl tracking-display text-[#d6dfe9]">OpenLLM Studio</h3>
                    <div className="flex items-center justify-center gap-2 mt-1">
                      <p className="text-sm text-[#8d9cac]">Version {APP_VERSION}</p>
                      <PrioritySupportBadge />
                    </div>
                    <p className="text-xs text-[#627181] mt-4 max-w-sm mx-auto">
                      Your private AI assistant running entirely on your machine. No data leaves your computer.
                    </p>
                  </div>
                </SectionCard>

                {/* License */}
                <SectionCard>
                  <SectionTitle hint="Activate a license key to unlock premium features — or keep using the free tier.">License</SectionTitle>
                  <LicenseActivation />
                </SectionCard>

                {/* Report a Bug */}
                <SectionCard>
                  <SectionTitle hint="Found a bug? Report it directly from the app.">Report a Bug</SectionTitle>
                  <div className="space-y-3">
                    <div>
                      <label className="block text-xs text-[#8d9cac] mb-1.5">What happened?</label>
                      <textarea
                        id="bug-description"
                        className="w-full bg-[#0b1118] border border-[rgba(214,228,243,0.08)] rounded-lg p-3 text-sm text-[#d6dfe9] placeholder:text-[#3e4a59] focus:outline-none focus:border-[rgba(214,228,243,0.2)] min-h-[100px] resize-y"
                        placeholder="Describe the bug — what were you doing, what did you expect, what happened instead?"
                      />
                    </div>
                    <div>
                      <label className="block text-xs text-[#8d9cac] mb-1.5">Steps to reproduce (optional)</label>
                      <textarea
                        id="bug-steps"
                        className="w-full bg-[#0b1118] border border-[rgba(214,228,243,0.08)] rounded-lg p-3 text-sm text-[#d6dfe9] placeholder:text-[#3e4a59] focus:outline-none focus:border-[rgba(214,228,243,0.2)] min-h-[60px] resize-y"
                        placeholder="1. Open project...&#10;2. Click Run...&#10;3. ..."
                      />
                    </div>
                    <div className="flex items-center gap-3">
                      <button
                        onClick={() => {
                          const desc = (document.getElementById('bug-description') as HTMLTextAreaElement)?.value?.trim() || '';
                          const steps = (document.getElementById('bug-steps') as HTMLTextAreaElement)?.value?.trim() || '';
                          if (!desc) return;
                          const title = encodeURIComponent(`[Bug] ${desc.slice(0, 80)}`);
                          const body = encodeURIComponent(
                            `## Bug Description\n${desc}\n\n` +
                            (steps ? `## Steps to Reproduce\n${steps}\n\n` : '') +
                            `## Environment\n- App: OpenLLM Studio v${APP_VERSION}\n- OS: ${navigator.platform}\n- Date: ${new Date().toISOString()}\n`
                          );
                          window.open(`https://github.com/Icecubesaad/OpenLLM-Studio/issues/new?title=${title}&body=${body}`, '_blank');
                        }}
                        className="px-4 py-2 text-sm font-medium rounded-lg bg-[#f7a41d] text-[#1b1203] hover:bg-[#D06A47] transition-colors"
                      >
                        Open Bug Report
                      </button>
                      <span className="text-xs text-[#627181]">
                        Opens a pre-filled GitHub issue with your app version and OS info
                      </span>
                    </div>
                  </div>
                </SectionCard>

                {/* Send Feedback */}
                <SectionCard>
                  <SectionTitle hint="Ideas, feature requests, or general feedback.">Send Feedback</SectionTitle>
                  <div className="space-y-3">
                    <div className="flex flex-wrap gap-2">
                      {[
                        { label: 'Feature Request', template: 'feature_request.yml', icon: 'M9.663 17h4.673M12 3v1m6.364 1.636l-.707.707M21 12h-1M4 12H3m3.343-5.657l-.707-.707m2.828 9.9a5 5 0 117.072 0l-.548.547A3.374 3.374 0 0014 18.469V19a2 2 0 11-4 0v-.531c0-.895-.356-1.754-.988-2.386l-.548-.547z' },
                        { label: 'Bug Report', template: 'bug_report.yml', icon: 'M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z' },
                        { label: 'General Feedback', template: '', icon: 'M7 8h10M7 12h4m1 8l-4-4H5a2 2 0 01-2-2V6a2 2 0 012-2h14a2 2 0 012 2v8a2 2 0 01-2 2h-3l-4 4z' },
                      ].map((item) => (
                        <button
                          key={item.label}
                          onClick={() => {
                            const base = 'https://github.com/Icecubesaad/OpenLLM-Studio/issues/new';
                            const url = item.template ? `${base}?template=${item.template}` : base;
                            window.open(url, '_blank');
                          }}
                          className="flex items-center gap-2 px-3 py-2 text-xs font-medium rounded-lg bg-[#1c2733] hover:bg-[#223041] text-[#a5b3c1] hover:text-[#d6dfe9] transition-colors border border-[rgba(214,228,243,0.06)]"
                        >
                          <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2}>
                            <path strokeLinecap="round" strokeLinejoin="round" d={item.icon} />
                          </svg>
                          {item.label}
                        </button>
                      ))}
                    </div>
                    <p className="text-xs text-[#627181]">
                      Feedback opens a GitHub issue. You can also email{' '}
                      <a href="mailto:hello@openllm.studio" className="text-[#8d9cac] hover:underline">hello@openllm.studio</a>
                    </p>
                  </div>
                </SectionCard>

                {/* Community */}
                <SectionCard>
                  <SectionTitle hint="Connect with other users and the team.">Community</SectionTitle>
                  <div className="grid grid-cols-2 gap-3">
                    {[
                      { label: 'GitHub', url: 'https://github.com/Icecubesaad/OpenLLM-Studio', icon: 'M12 0c-6.626 0-12 5.373-12 12 0 5.302 3.438 9.8 8.207 11.387.599.111.793-.261.793-.577v-2.234c-3.338.726-4.033-1.416-4.033-1.416-.546-1.387-1.333-1.756-1.333-1.756-1.089-.745.083-.729.083-.729 1.205.084 1.839 1.237 1.839 1.237 1.07 1.834 2.807 1.304 3.492.997.107-.775.418-1.305.762-1.604-2.665-.305-5.467-1.334-5.467-5.931 0-1.311.469-2.381 1.236-3.221-.124-.303-.535-1.524.117-3.176 0 0 1.008-.322 3.301 1.23A11.509 11.509 0 0112 5.803c1.02.005 2.047.138 3.006.404 2.291-1.552 3.297-1.23 3.297-1.23.653 1.653.242 2.874.118 3.176.77.84 1.235 1.911 1.235 3.221 0 4.609-2.807 5.624-5.479 5.921.43.372.823 1.102.823 2.222v3.293c0 .319.192.694.801.576C20.566 21.797 24 17.3 24 12c0-6.627-5.373-12-12-12z' },
                      { label: 'Discord', url: 'https://discord.gg/openllm', icon: 'M20.317 4.37a19.791 19.791 0 00-4.885-1.515.074.074 0 00-.079.037c-.21.375-.444.864-.608 1.25a18.27 18.27 0 00-5.487 0 12.64 12.64 0 00-.617-1.25.077.077 0 00-.079-.037A19.736 19.736 0 003.677 4.37a.07.07 0 00-.032.027C.533 9.046-.32 13.58.099 18.057a.082.082 0 00.031.057 19.9 19.9 0 005.993 3.03.078.078 0 00.084-.028c.462-.63.874-1.295 1.226-1.994a.076.076 0 00-.041-.106 13.107 13.107 0 01-1.872-.892.077.077 0 01-.008-.128 10.2 10.2 0 00.372-.292.074.074 0 01.077-.01c3.928 1.793 8.18 1.793 12.062 0a.074.074 0 01.078.01c.12.098.246.198.373.292a.077.077 0 01-.006.127 12.299 12.299 0 01-1.873.892.077.077 0 00-.041.107c.36.698.772 1.362 1.225 1.993a.076.076 0 00.084.028 19.839 19.839 0 006.002-3.03.077.077 0 00.032-.054c.5-5.177-.838-9.674-3.549-13.66a.061.061 0 00-.031-.03zM8.02 15.33c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.956-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.956 2.418-2.157 2.418zm7.975 0c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.955-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.946 2.418-2.157 2.418z' },
                      { label: 'Documentation', url: 'https://openllm.studio/docs', icon: 'M12 6.253v13m0-13C10.832 5.477 9.246 5 7.5 5S4.168 5.477 3 6.253v13C4.168 18.477 5.754 18 7.5 18s3.332.477 4.5 1.253m0-13C13.168 5.477 14.754 5 16.5 5c1.747 0 3.332.477 4.5 1.253v13C19.832 18.477 18.247 18 16.5 18c-1.746 0-3.332.477-4.5 1.253' },
                      { label: 'Email Support', url: 'mailto:hello@openllm.studio', icon: 'M3 8l7.89 5.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z' },
                    ].map((link) => (
                      <a
                        key={link.label}
                        href={link.url}
                        target={link.url.startsWith('mailto') ? undefined : '_blank'}
                        rel="noopener noreferrer"
                        className="flex items-center gap-3 px-4 py-3 rounded-lg bg-[#1c2733] hover:bg-[#223041] border border-[rgba(214,228,243,0.06)] hover:border-[rgba(214,228,243,0.12)] transition-all group"
                      >
                        <svg className="w-5 h-5 text-[#627181] group-hover:text-[#8d9cac] transition-colors" fill="currentColor" viewBox="0 0 24 24">
                          <path d={link.icon} />
                        </svg>
                        <span className="text-sm text-[#a5b3c1] group-hover:text-[#d6dfe9] transition-colors">{link.label}</span>
                      </a>
                    ))}
                  </div>
                </SectionCard>

                {/* Crash / Debug Report */}
                <SectionCard>
                  <SectionTitle hint="Export a diagnostic bundle if the app crashed or is misbehaving.">Export Diagnostics</SectionTitle>
                  <div className="space-y-3">
                    <p className="text-xs text-[#8d9cac] leading-relaxed">
                      Generates a text summary with your app version, OS, hardware info, and recent agent logs.
                      No personal data, API keys, or file contents are included. Attach this to your bug report.
                    </p>
                    <button
                      onClick={() => {
                        const lines: string[] = [];
                        lines.push('=== OpenLLM Studio Diagnostic Report ===');
                        lines.push(`App Version: ${APP_VERSION}`);
                        lines.push(`Platform: ${navigator.platform}`);
                        lines.push(`User Agent: ${navigator.userAgent}`);
                        lines.push(`Date: ${new Date().toISOString()}`);
                        lines.push('');
                        lines.push('=== Recent Agent Logs ===');
                        // The agent logs are stored in the console — grab the last
                        // agent log lines if available from localStorage.
                        try {
                          const logs = localStorage.getItem('openllm:agentLogs');
                          if (logs) {
                            const parsed = JSON.parse(logs);
                            const recent = Array.isArray(parsed) ? parsed.slice(-50) : [];
                            lines.push(...recent.map((l: string, i: number) => `${i + 1}. ${l}`));
                          } else {
                            lines.push('(no agent logs captured)');
                          }
                        } catch {
                          lines.push('(failed to read agent logs)');
                        }
                        lines.push('');
                        lines.push('=== End Report ===');
                        const blob = new Blob([lines.join('\n')], { type: 'text/plain' });
                        const url = URL.createObjectURL(blob);
                        const a = document.createElement('a');
                        a.href = url;
                        a.download = `openllm-studio-diagnostic-${Date.now()}.txt`;
                        a.click();
                        URL.revokeObjectURL(url);
                      }}
                      className="px-4 py-2 text-sm font-medium rounded-lg bg-[#1c2733] hover:bg-[#223041] text-[#a5b3c1] hover:text-[#d6dfe9] transition-colors border border-[rgba(214,228,243,0.08)] flex items-center gap-2"
                    >
                      <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2}>
                        <path strokeLinecap="round" strokeLinejoin="round" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
                      </svg>
                      Export Diagnostic Report
                    </button>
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
