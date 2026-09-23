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

type SettingsTab = 'general' | 'models' | 'runtime' | 'integrations' | 'usage' | 'diagnostics' | 'about';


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
  { id: 'runtime', label: 'Runtime', icon: 'M13 10V3L4 14h7v7l9-11h-7z' },
  { id: 'integrations', label: 'Integrations', icon: 'M11 4a2 2 0 114 0v1a1 1 0 001 1h3a1 1 0 011 1v3a1 1 0 01-1 1h-1a2 2 0 100 4h1a1 1 0 011 1v3a1 1 0 01-1 1h-3a1 1 0 01-1-1v-1a2 2 0 10-4 0v1a1 1 0 01-1 1H7a1 1 0 01-1-1v-3a1 1 0 00-1-1H4a2 2 0 110-4h1a1 1 0 001-1V7a1 1 0 011-1h3a1 1 0 001-1V4z' },
  { id: 'usage', label: 'Usage', icon: 'M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z' },
  { id: 'diagnostics', label: 'Diagnostics', icon: 'M9 3v6m0 0v6m0-6h6m-6 0H3m18 0a9 9 0 11-18 0 9 9 0 0118 0z' },
  { id: 'about', label: 'About', icon: 'M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z' },
];

function SectionCard({ children }: { children: React.ReactNode }) {
  return (
    <div className="py-7 border-b border-[rgba(250,249,245,0.05)] first:pt-0 last:border-b-0">
      {children}
    </div>
  );
}

function SectionTitle({ children, hint }: { children: React.ReactNode; hint?: string }) {
  return (
    <div className="mb-5">
      <div className="text-[11px] font-mono uppercase tracking-[0.2em] text-[#a09d96]">settings</div>
      <h3 className="mt-1.5 font-display text-lg tracking-display text-[#faf9f5]">{children}</h3>
      {hint && <p className="mt-1 text-xs leading-relaxed text-[#6c6a64]">{hint}</p>}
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
        className="w-full px-4 py-3 bg-[#1a1a18] border border-[rgba(250,249,245,0.07)] rounded-xl text-sm text-[#e8e4dc] placeholder-[#6c6a64] focus:outline-none focus:border-[rgba(250,249,245,0.25)] transition-colors disabled:opacity-50"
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
        className="w-full px-4 py-3 bg-[#1a1a18] border border-[rgba(250,249,245,0.07)] rounded-xl text-sm text-[#e8e4dc] focus:outline-none focus:border-[rgba(250,249,245,0.25)] transition-colors appearance-none cursor-pointer disabled:opacity-50"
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

  // Load user profile
  useEffect(() => {
    (async () => {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        const profile = await invoke<{ name: string; email: string }>('get_user_profile');
        setProfileName(profile.name);
        setProfileEmail(profile.email);
      } catch {}
    })();
  }, []);

  // Load proxy settings
  useEffect(() => {
    (async () => {
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        const proxy = await invoke<{ http_proxy: string; https_proxy: string; no_proxy: string }>('get_proxy_settings');
        setProxyHttp(proxy.http_proxy);
        setProxyHttps(proxy.https_proxy);
        setProxyNoProxy(proxy.no_proxy);
      } catch {}
    })();
  }, []);

  const handleSaveProfile = async () => {
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      await invoke('set_user_profile', { name: profileName.trim(), email: profileEmail.trim() });
      addToast('Profile saved', 'success');
    } catch (e) {
      addToast(`Failed to save profile: ${e}`, 'error');
    }
  };

  const handleSaveProxy = async () => {
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      await invoke('set_proxy_settings', {
        settings: { http_proxy: proxyHttp.trim(), https_proxy: proxyHttps.trim(), no_proxy: proxyNoProxy.trim() },
      });
      addToast('Proxy settings saved', 'success');
    } catch (e) {
      addToast(`Failed to save proxy: ${e}`, 'error');
    }
  };

  const handleClearProxy = async () => {
    setProxyHttp(''); setProxyHttps(''); setProxyNoProxy('');
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      await invoke('set_proxy_settings', {
        settings: { http_proxy: '', https_proxy: '', no_proxy: '' },
      });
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

  return (
    <div className="h-full min-h-0 flex flex-col bg-[#141413]">
      <CustomTitleBar />
      <div className="flex flex-1 overflow-hidden">
        {/* Sidebar */}
        <div className={`w-56 border-r border-[rgba(250,249,245,0.05)] flex-col bg-[#1a1a18] ${appSidebarOpen ? 'flex' : 'hidden'}`}>
          <div className="px-5 py-5 border-b border-[rgba(250,249,245,0.05)]">
            <div className="text-[11px] font-mono uppercase tracking-[0.2em] text-[#a09d96]">studio</div>
            <h1 className="mt-1 font-display text-xl tracking-display text-[#e8e4dc]">Settings</h1>
            <p className="text-[11px] text-[#6c6a64] mt-0.5 font-mono">Configure OpenLLM Studio</p>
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
                      ? 'bg-[rgba(250,249,245,0.03)] text-[#faf9f5] shadow-[inset_2px_0_0_0_#C15F3C]'
                      : 'text-[#6c6a64] hover:text-[#a09d96] hover:bg-[rgba(250,249,245,0.03)]'
                  }`}
                >
                  <svg className={`w-4 h-4 ${active ? 'text-[#a09d96]' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.8}>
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
          <div className="px-10 py-8 max-w-4xl space-y-0">
            {activeTab === 'general' && (
              <>
                <div className="max-w-4xl">
                  <div className="text-[11px] font-mono uppercase tracking-[0.2em] text-[#a09d96]">system</div>
                  <h2 className="mt-1 font-display text-2xl tracking-display text-[#e8e4dc]">General</h2>
                  <p className="mt-1 text-sm text-[#a09d96]">Hardware, runtime, and performance settings</p>
                </div>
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

            {activeTab === 'runtime' && (
              <>
                <div className="max-w-4xl">
                  <div className="text-[11px] font-mono uppercase tracking-[0.2em] text-[#a09d96]">runtime</div>
                  <h2 className="mt-1 font-display text-2xl tracking-display text-[#e8e4dc]">Runtime</h2>
                  <p className="mt-1 text-sm text-[#a09d96]">Hardware detection, binary runtimes, and performance tuning</p>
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
                </div>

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

                <RuntimeSection />
              </>
            )}
            {activeTab === 'models' && (
              <>
                <div className="max-w-4xl">
                  <div className="text-[11px] font-mono uppercase tracking-[0.2em] text-[#a09d96]">models</div>
                  <h2 className="mt-1 font-display text-2xl tracking-display text-[#e8e4dc]">Models</h2>
                  <p className="mt-1 text-sm text-[#a09d96]">Storage, external directories, and model management</p>
                </div>
                {dbPath && <ModelStorageSection dbPath={dbPath} />}

                {dbPath && <ExternalModelsSection dbPath={dbPath} />}

                <ModelManagementSection />

              </>
            )}
            {activeTab === 'integrations' && (
              <>
                <div className="max-w-4xl">
                  <div className="text-[11px] font-mono uppercase tracking-[0.2em] text-[#a09d96]">connections</div>
                  <h2 className="mt-1 font-display text-2xl tracking-display text-[#e8e4dc]">Integrations</h2>
                  <p className="mt-1 text-sm text-[#a09d96]">Connect cloud providers and external services</p>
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
                        <span className={`flex items-center gap-1.5 text-[10px] uppercase tracking-widest font-semibold ${openRouterApiKey ? 'text-[#7bbf7b]' : 'text-[#6c6a64]'}`}>
                          <span className={`h-1.5 w-1.5 rounded-full ${openRouterApiKey ? 'bg-[#7bbf7b]' : 'bg-[#6c6a64]'}`} />
                          {openRouterApiKey ? 'Connected' : 'Not set'}
                        </span>
                      </div>
                      <SettingsInput label="API Key" type="password" value={openRouterApiKeyInput} onChange={setOpenRouterApiKeyInput} placeholder="sk-or-v1-..." />
                      <p className="text-[10px] leading-relaxed text-[#6c6a64]">
                        To route agent traffic through an OpenAI-compatible proxy (e.g. a local router),
                        set the environment variable <code className="text-[#8a8880]">OPENLLM_OPENROUTER_BASE_URL</code> (host root, no /v1)
                        before launching. Default: openrouter.ai
                      </p>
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
                        <span className={`flex items-center gap-1.5 text-[10px] uppercase tracking-widest font-semibold ${claudeApiKey ? 'text-[#7bbf7b]' : 'text-[#6c6a64]'}`}>
                          <span className={`h-1.5 w-1.5 rounded-full ${claudeApiKey ? 'bg-[#7bbf7b]' : 'bg-[#6c6a64]'}`} />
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
                        <span className={`flex items-center gap-1.5 text-[10px] uppercase tracking-widest font-semibold ${openAiApiKey ? 'text-[#7bbf7b]' : 'text-[#6c6a64]'}`}>
                          <span className={`h-1.5 w-1.5 rounded-full ${openAiApiKey ? 'bg-[#7bbf7b]' : 'bg-[#6c6a64]'}`} />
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

                {/* Custom OpenAI-compatible provider — zcode-style */}
                <SectionCard>
                  <SectionTitle hint="Any OpenAI-compatible endpoint works: llama.cpp server, LM Studio, vLLM, LiteLLM…">
                    Custom provider
                  </SectionTitle>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <SettingsInput
                      label="Base URL"
                      value={customBaseUrl}
                      onChange={setCustomBaseUrl}
                      placeholder="http://localhost:8080"
                      hint="Host root, no /v1 — /v1/chat/completions is appended."
                    />
                    <div>
                      <label className="text-xs font-medium text-[#a09d96] block mb-2">Status</label>
                      <div className="flex items-center gap-2 px-4 py-3 bg-[#1a1a18] border border-[rgba(250,249,245,0.07)] rounded-xl">
                        <span className={`h-1.5 w-1.5 rounded-full ${customBaseUrl ? 'bg-[#7bbf7b]' : 'bg-[#6c6a64]'}`} />
                        <span className={`text-xs ${customBaseUrl ? 'text-[#7bbf7b]' : 'text-[#6c6a64]'}`}>
                          {customBaseUrl ? 'Traffic routes to your endpoint' : 'Default: openrouter.ai'}
                        </span>
                      </div>
                      <p className="text-[11px] text-[#6c6a64] mt-2">
                        Uses the OpenRouter API key above as the Bearer token. Pick the model id from the same picker.
                      </p>
                    </div>
                  </div>
                  <div className="flex gap-2 mt-4">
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
                      Save endpoint
                    </PrimaryButton>
                    <SecondaryButton
                      onClick={async () => {
                        await invoke('set_openrouter_base_url', { url: '' });
                        setCustomBaseUrl('');
                        localStorage.removeItem('openllm-custom-base-url');
                        addToast('Reverted to openrouter.ai', 'info');
                      }}
                    >
                      Reset to default
                    </SecondaryButton>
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

                        {activeTab === 'diagnostics' && (
              <>
                <div className="max-w-4xl">
                  <div className="text-[11px] font-mono uppercase tracking-[0.2em] text-[#a09d96]">diagnostics</div>
                  <h2 className="mt-1 font-display text-2xl tracking-display text-[#e8e4dc]">Diagnostics</h2>
                  <p className="mt-1 text-sm text-[#a09d96]">Logs, health checks, and troubleshooting</p>
                </div>
                <DiagnosticsSection />

                <BackupSection />


              </>
            )}

            {activeTab === 'usage' && (
              <>
                <div className="max-w-4xl">
                  <div className="text-[11px] font-mono uppercase tracking-[0.2em] text-[#a09d96]">usage</div>
                  <h2 className="mt-1 font-display text-2xl tracking-display text-[#e8e4dc]">Usage</h2>
                  <p className="mt-1 text-sm text-[#a09d96]">Token throughput and per-model breakdown across all turns</p>
                </div>
                <div className="max-w-4xl rounded-2xl border border-[rgba(250,249,245,0.06)] bg-[#1a1917] p-5">
                  <ModelMetricsPanel />
                </div>
              </>
            )}

            {activeTab === 'about' && (
              <>
                <div className="max-w-4xl">
                  <div className="text-[11px] font-mono uppercase tracking-[0.2em] text-[#a09d96]">about</div>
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

                {/* Report a Bug */}
                <SectionCard>
                  <SectionTitle hint="Found a bug? Report it directly from the app.">Report a Bug</SectionTitle>
                  <div className="space-y-3">
                    <div>
                      <label className="block text-xs text-[#a09d96] mb-1.5">What happened?</label>
                      <textarea
                        id="bug-description"
                        className="w-full bg-[#141413] border border-[rgba(250,249,245,0.08)] rounded-lg p-3 text-sm text-[#e8e4dc] placeholder:text-[#4a4844] focus:outline-none focus:border-[rgba(250,249,245,0.2)] min-h-[100px] resize-y"
                        placeholder="Describe the bug — what were you doing, what did you expect, what happened instead?"
                      />
                    </div>
                    <div>
                      <label className="block text-xs text-[#a09d96] mb-1.5">Steps to reproduce (optional)</label>
                      <textarea
                        id="bug-steps"
                        className="w-full bg-[#141413] border border-[rgba(250,249,245,0.08)] rounded-lg p-3 text-sm text-[#e8e4dc] placeholder:text-[#4a4844] focus:outline-none focus:border-[rgba(250,249,245,0.2)] min-h-[60px] resize-y"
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
                        className="px-4 py-2 text-sm font-medium rounded-lg bg-[#C15F3C] text-white hover:bg-[#D06A47] transition-colors"
                      >
                        Open Bug Report
                      </button>
                      <span className="text-xs text-[#6c6a64]">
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
                          className="flex items-center gap-2 px-3 py-2 text-xs font-medium rounded-lg bg-[#252320] hover:bg-[#2c2a26] text-[#B1ADA1] hover:text-[#e8e4dc] transition-colors border border-[rgba(250,249,245,0.06)]"
                        >
                          <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2}>
                            <path strokeLinecap="round" strokeLinejoin="round" d={item.icon} />
                          </svg>
                          {item.label}
                        </button>
                      ))}
                    </div>
                    <p className="text-xs text-[#6c6a64]">
                      Feedback opens a GitHub issue. You can also email{' '}
                      <a href="mailto:hello@openllm.studio" className="text-[#a09d96] hover:underline">hello@openllm.studio</a>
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
                        className="flex items-center gap-3 px-4 py-3 rounded-lg bg-[#252320] hover:bg-[#2c2a26] border border-[rgba(250,249,245,0.06)] hover:border-[rgba(250,249,245,0.12)] transition-all group"
                      >
                        <svg className="w-5 h-5 text-[#6c6a64] group-hover:text-[#a09d96] transition-colors" fill="currentColor" viewBox="0 0 24 24">
                          <path d={link.icon} />
                        </svg>
                        <span className="text-sm text-[#B1ADA1] group-hover:text-[#e8e4dc] transition-colors">{link.label}</span>
                      </a>
                    ))}
                  </div>
                </SectionCard>

                {/* Crash / Debug Report */}
                <SectionCard>
                  <SectionTitle hint="Export a diagnostic bundle if the app crashed or is misbehaving.">Export Diagnostics</SectionTitle>
                  <div className="space-y-3">
                    <p className="text-xs text-[#a09d96] leading-relaxed">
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
                      className="px-4 py-2 text-sm font-medium rounded-lg bg-[#252320] hover:bg-[#2c2a26] text-[#B1ADA1] hover:text-[#e8e4dc] transition-colors border border-[rgba(250,249,245,0.08)] flex items-center gap-2"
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
