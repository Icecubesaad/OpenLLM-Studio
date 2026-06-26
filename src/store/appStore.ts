import { create } from 'zustand';
import type { Model, Conversation, Message, LoadedModel, HardwareInfo, OptimizationSettings, HfDownloadProgress } from '../lib/types';
import type { ToastMessage } from '../components/ToastContainer';
import type { ReleaseManifest } from '../lib/release';

export interface ReleaseUpdateInfo extends ReleaseManifest {
  detectedAt: string;
}

export interface EditorPreferences {
  fontSize: number;
  fontFamily: string;
  tabSize: number;
  wordWrap: boolean;
  minimapEnabled: boolean;
  lineNumbersEnabled: boolean;
}

const DEFAULT_EDITOR_PREFS: EditorPreferences = {
  fontSize: 14,
  fontFamily: "'JetBrains Mono', 'Cascadia Code', 'Fira Code', 'Consolas', monospace",
  tabSize: 4,
  wordWrap: false,
  minimapEnabled: true,
  lineNumbersEnabled: true,
};

const EDITOR_PREFS_KEY = 'openllm-editor-preferences';

function loadEditorPreferences(): EditorPreferences {
  try {
    const raw = localStorage.getItem(EDITOR_PREFS_KEY);
    if (raw) {
      const stored = JSON.parse(raw);
      return { ...DEFAULT_EDITOR_PREFS, ...stored };
    }
  } catch { /* ignore corrupt data */ }
  return DEFAULT_EDITOR_PREFS;
}

function saveEditorPreferences(prefs: EditorPreferences) {
  localStorage.setItem(EDITOR_PREFS_KEY, JSON.stringify(prefs));
}

interface AppState {
  // Ollama connection
  ollamaConnected: boolean;
  ollamaVersion: string | null;
  
  // Models
  installedModels: Model[];
  loadedModel: LoadedModel | null;
  
  // Conversations
  conversations: Conversation[];
  currentConversationId: string | null;
  
  // Messages per conversation (keyed by conversation ID)
  messagesByConversation: Map<string, Message[]>;
  
  // Optimistic updates tracking
  pendingMessages: Set<string>;
  failedMessages: Set<string>;
  
  toasts: ToastMessage[];
  releaseUpdate: ReleaseUpdateInfo | null;
  
  // Hardware and optimization
  hardwareInfo: HardwareInfo | null;
  optimizationSettings: OptimizationSettings | null;
  
  // HuggingFace
  hfToken: string | null;
  hfUsername: string | null;
  recommendationApiKey: string | null;
  hfDownloads: Map<string, HfDownloadProgress>;
  
  // External AI API Keys
  openRouterApiKey: string | null;
  claudeApiKey: string | null;
  openAiApiKey: string | null;
  
  // Selected AI models for wizard
  wizardProvider: 'openrouter' | 'claude' | 'openai';
  openRouterModel: string;
  claudeModel: string;
  openAiModel: string;

  // Editor preferences
  editorPreferences: EditorPreferences;

  // Workspace / project root
  workspaceRoot: string | null;

  // B2B Licensing
  licenseTier: 'free' | 'pro' | 'team' | 'enterprise';
  licenseEmail: string | null;
  licenseExpiry: number | null;
  featureFlags: Record<string, boolean>;
  licenseLoading: boolean;
  showUpgradeBanner: string | null; // feature name that triggered it
  upgradeBannerFeature: string | null;

  // Team connection
  teamConnection: { host: string; token: string } | null;

  // Enterprise
  isAirGapped: boolean;
  autoUpdateDisabled: boolean;

  // Actions
  setEditorPreferences: (prefs: Partial<EditorPreferences>) => void;
  setWorkspaceRoot: (path: string | null) => void;

  // B2B Actions
  setLicenseTier: (tier: 'free' | 'pro' | 'team' | 'enterprise') => void;
  setLicenseInfo: (info: { tier: string; email: string | null; expiresAt: number | null }) => void;
  setFeatureFlags: (flags: Record<string, boolean>) => void;
  setLicenseLoading: (loading: boolean) => void;
  triggerUpgradeBanner: (feature: string) => void;
  dismissUpgradeBanner: () => void;
  setTeamConnection: (connection: { host: string; token: string } | null) => void;
  setAirGapped: (isAirGapped: boolean) => void;
  setAutoUpdateDisabled: (disabled: boolean) => void;
  activateLicense: (key: string) => Promise<{ tier: string; email: string | null; activatedAt: number; expiresAt: number | null; seat_limit: number }>;
  checkLicense: () => Promise<void>;
  connectToTeam: (host: string, token: string) => Promise<void>;
  startTeamHost: () => Promise<void>;
  setOllamaConnected: (connected: boolean) => void;
  setOllamaVersion: (version: string | null) => void;
  setInstalledModels: (models: Model[]) => void;
  setLoadedModel: (model: LoadedModel | null) => void;
  setConversations: (conversations: Conversation[]) => void;
  selectConversation: (id: string | null) => void;
  getMessages: (conversationId: string) => Message[];
  setMessages: (conversationId: string, messages: Message[]) => void;
  addMessage: (conversationId: string, message: Message) => void;
  updateMessage: (conversationId: string, messageId: string, content: string) => void;
  removeMessage: (conversationId: string, messageId: string) => void;
  markMessagePending: (messageId: string) => void;
  markMessageConfirmed: (messageId: string) => void;
  markMessageFailed: (messageId: string) => void;
  retryMessage: (messageId: string) => void;
  setHardwareInfo: (info: HardwareInfo | null) => void;
  setOptimizationSettings: (settings: OptimizationSettings | null) => void;
  setHfToken: (token: string | null) => void;
  setHfUsername: (username: string | null) => void;
  setRecommendationApiKey: (apiKey: string | null) => void;
  setOpenRouterApiKey: (apiKey: string | null) => void;
  setClaudeApiKey: (apiKey: string | null) => void;
  setOpenAiApiKey: (apiKey: string | null) => void;
  setWizardProvider: (provider: 'openrouter' | 'claude' | 'openai') => void;
  setOpenRouterModel: (model: string) => void;
  setClaudeModel: (model: string) => void;
  setOpenAiModel: (model: string) => void;
  updateHfDownload: (modelName: string, progress: HfDownloadProgress) => void;
  removeHfDownload: (modelName: string) => void;
  addToast: (message: string, type: ToastMessage['type']) => void;
  removeToast: (id: string) => void;
  setReleaseUpdate: (releaseUpdate: ReleaseUpdateInfo | null) => void;
}

export const useAppStore = create<AppState>((set, get) => ({
  // Initial state
  ...(function hydrateApiState() {
    const legacyRecommendationApiKey = localStorage.getItem('openllm-recommendation-api-key');
    const openRouterApiKey = localStorage.getItem('openllm-openrouter-api-key') || legacyRecommendationApiKey;
    const claudeApiKey = localStorage.getItem('openllm-claude-api-key');
    const openAiApiKey = localStorage.getItem('openllm-openai-api-key');
    const savedWizardProvider = localStorage.getItem('openllm-wizard-provider') as 'openrouter' | 'claude' | 'openai' | null;

    return {
      recommendationApiKey: legacyRecommendationApiKey,
      openRouterApiKey,
      claudeApiKey,
      openAiApiKey,
      wizardProvider:
        savedWizardProvider ||
        (openRouterApiKey ? 'openrouter' : claudeApiKey ? 'claude' : 'openai'),
    };
  })(),
  ollamaConnected: false,
  ollamaVersion: null,
  installedModels: [],
  loadedModel: null,
  conversations: [],
  currentConversationId: null,
  messagesByConversation: new Map(),
  pendingMessages: new Set(),
  failedMessages: new Set(),
  toasts: [],
  releaseUpdate: null,
  hardwareInfo: null,
  optimizationSettings: null,
  hfToken: localStorage.getItem('openllm-hf-token'),
  hfUsername: localStorage.getItem('openllm-hf-username'),
  hfDownloads: new Map(),
  openRouterModel: localStorage.getItem('openllm-openrouter-model') || 'google/gemma-4-27b-it:free',
  claudeModel: localStorage.getItem('openllm-claude-model') || 'claude-sonnet-4-6',
  openAiModel: localStorage.getItem('openllm-openai-model') || 'gpt-5.4',

  editorPreferences: loadEditorPreferences(),

  workspaceRoot: null,

  // B2B Licensing — default to free until validated
  licenseTier: 'free',
  licenseEmail: null,
  licenseExpiry: null,
  featureFlags: {},
  licenseLoading: true,
  showUpgradeBanner: null,
  upgradeBannerFeature: null,

  teamConnection: null,

  isAirGapped: false,
  autoUpdateDisabled: false,

  // Actions
  setOllamaConnected: (connected) => set({ ollamaConnected: connected }),
  
  setOllamaVersion: (version) => set({ ollamaVersion: version }),
  
  setInstalledModels: (models) => set({ installedModels: models }),
  
  setLoadedModel: (model) => set({ loadedModel: model }),
  
  setConversations: (conversations) => set({ conversations }),
  
  selectConversation: (id) => set({ currentConversationId: id }),
  
  getMessages: (conversationId) => {
    const state = get();
    return state.messagesByConversation.get(conversationId) || [];
  },
  
  setMessages: (conversationId, messages) => set((state) => {
    const newMap = new Map(state.messagesByConversation);
    newMap.set(conversationId, messages);
    return { messagesByConversation: newMap };
  }),
  
  addMessage: (conversationId, message) => set((state) => {
    const currentMessages = state.messagesByConversation.get(conversationId) || [];
    const newMap = new Map(state.messagesByConversation);
    newMap.set(conversationId, [...currentMessages, message]);
    return { messagesByConversation: newMap };
  }),
  
  updateMessage: (conversationId, messageId, content) => set((state) => {
    const currentMessages = state.messagesByConversation.get(conversationId) || [];
    const newMap = new Map(state.messagesByConversation);
    newMap.set(
      conversationId,
      currentMessages.map((msg) => (msg.id === messageId ? { ...msg, content } : msg))
    );
    return { messagesByConversation: newMap };
  }),
  
  removeMessage: (conversationId, messageId) => set((state) => {
    const currentMessages = state.messagesByConversation.get(conversationId) || [];
    const newMap = new Map(state.messagesByConversation);
    newMap.set(
      conversationId,
      currentMessages.filter((msg) => msg.id !== messageId)
    );
    return {
      messagesByConversation: newMap,
      pendingMessages: new Set([...state.pendingMessages].filter(id => id !== messageId)),
      failedMessages: new Set([...state.failedMessages].filter(id => id !== messageId)),
    };
  }),
  
  markMessagePending: (messageId) => set((state) => ({
    pendingMessages: new Set([...state.pendingMessages, messageId]),
    failedMessages: new Set([...state.failedMessages].filter(id => id !== messageId)),
  })),
  
  markMessageConfirmed: (messageId) => set((state) => ({
    pendingMessages: new Set([...state.pendingMessages].filter(id => id !== messageId)),
    failedMessages: new Set([...state.failedMessages].filter(id => id !== messageId)),
  })),
  
  markMessageFailed: (messageId) => set((state) => ({
    pendingMessages: new Set([...state.pendingMessages].filter(id => id !== messageId)),
    failedMessages: new Set([...state.failedMessages, messageId]),
  })),
  
  retryMessage: (messageId) => set((state) => ({
    pendingMessages: new Set([...state.pendingMessages, messageId]),
    failedMessages: new Set([...state.failedMessages].filter(id => id !== messageId)),
  })),
  
  setHardwareInfo: (info) => set({ hardwareInfo: info }),
  
  setOptimizationSettings: (settings) => set({ optimizationSettings: settings }),
  
  setHfToken: (token) => {
    if (token) {
      localStorage.setItem('openllm-hf-token', token);
    } else {
      localStorage.removeItem('openllm-hf-token');
    }
    set({ hfToken: token });
  },
  
  setHfUsername: (username) => {
    if (username) {
      localStorage.setItem('openllm-hf-username', username);
    } else {
      localStorage.removeItem('openllm-hf-username');
    }
    set({ hfUsername: username });
  },

  setRecommendationApiKey: (apiKey) => {
    if (apiKey) {
      localStorage.setItem('openllm-recommendation-api-key', apiKey);
    } else {
      localStorage.removeItem('openllm-recommendation-api-key');
    }
    set({ recommendationApiKey: apiKey });
  },

  setOpenRouterApiKey: (apiKey) => {
    if (apiKey) {
      localStorage.setItem('openllm-openrouter-api-key', apiKey);
      localStorage.setItem('openllm-recommendation-api-key', apiKey);
    } else {
      localStorage.removeItem('openllm-openrouter-api-key');
      localStorage.removeItem('openllm-recommendation-api-key');
    }
    set({ openRouterApiKey: apiKey, recommendationApiKey: apiKey });
  },

  setClaudeApiKey: (apiKey) => {
    if (apiKey) {
      localStorage.setItem('openllm-claude-api-key', apiKey);
    } else {
      localStorage.removeItem('openllm-claude-api-key');
    }
    set({ claudeApiKey: apiKey });
  },

  setOpenAiApiKey: (apiKey) => {
    if (apiKey) {
      localStorage.setItem('openllm-openai-api-key', apiKey);
    } else {
      localStorage.removeItem('openllm-openai-api-key');
    }
    set({ openAiApiKey: apiKey });
  },

  setWizardProvider: (provider) => {
    localStorage.setItem('openllm-wizard-provider', provider);
    set({ wizardProvider: provider });
  },

  setOpenRouterModel: (model) => {
    localStorage.setItem('openllm-openrouter-model', model);
    set({ openRouterModel: model });
  },

  setClaudeModel: (model) => {
    localStorage.setItem('openllm-claude-model', model);
    set({ claudeModel: model });
  },

  setOpenAiModel: (model) => {
    localStorage.setItem('openllm-openai-model', model);
    set({ openAiModel: model });
  },
  
  updateHfDownload: (modelName, progress) => set((state) => {
    const newDownloads = new Map(state.hfDownloads);
    newDownloads.set(modelName, progress);
    return { hfDownloads: newDownloads };
  }),
  
  removeHfDownload: (modelName) => set((state) => {
    const newDownloads = new Map(state.hfDownloads);
    newDownloads.delete(modelName);
    return { hfDownloads: newDownloads };
  }),
  
  addToast: (message, type) => set((state) => ({
    toasts: [...state.toasts, { id: Date.now().toString(), message, type }],
  })),
  
  removeToast: (id) => set((state) => ({
    toasts: state.toasts.filter((toast) => toast.id !== id),
  })),

  setReleaseUpdate: (releaseUpdate) => set({ releaseUpdate }),

  setEditorPreferences: (partial) => set((state) => {
    const merged = { ...state.editorPreferences, ...partial };
    saveEditorPreferences(merged);
    return { editorPreferences: merged };
  }),

  setWorkspaceRoot: (path) => set({ workspaceRoot: path }),

  // B2B Licensing actions
  setLicenseTier: (tier) => set({ licenseTier: tier }),
  setLicenseInfo: (info: { tier: string; email: string | null; expiresAt: number | null }) => set({
    licenseTier: info.tier as 'free' | 'pro' | 'team' | 'enterprise',
    licenseEmail: info.email ?? null,
    licenseExpiry: info.expiresAt ?? null,
  }),
  setFeatureFlags: (flags) => set({ featureFlags: flags, licenseLoading: false }),
  setLicenseLoading: (loading) => set({ licenseLoading: loading }),

  triggerUpgradeBanner: (feature: string) => set({ showUpgradeBanner: feature, upgradeBannerFeature: feature }),
  dismissUpgradeBanner: () => set({ showUpgradeBanner: null, upgradeBannerFeature: null }),

  setTeamConnection: (connection) => set({ teamConnection: connection }),
  setAirGapped: (isAirGapped) => set({ isAirGapped }),
  setAutoUpdateDisabled: (disabled) => set({ autoUpdateDisabled: disabled }),

  activateLicense: async (key: string) => {
    const { invoke } = await import('@tauri-apps/api/core');
    try {
      set({ licenseLoading: true });
      const result = await invoke('activate_license', { key }) as {
        tier: string;
        email: string | null;
        activatedAt: number;
        expiresAt: number | null;
        seat_limit: number;
      };
      set({
        licenseTier: result.tier as 'free' | 'pro' | 'team' | 'enterprise',
        licenseEmail: result.email ?? null,
        licenseExpiry: result.expiresAt ?? null,
        licenseLoading: false,
      });
      const flags = await invoke('get_feature_flags') as Record<string, boolean>;
      set({ featureFlags: flags });
      return result;
    } catch (e) {
      set({ licenseLoading: false });
      throw e;
    }
  },

  checkLicense: async () => {
    const { invoke } = await import('@tauri-apps/api/core');
    try {
      set({ licenseLoading: true });
      const info = await invoke('get_license_info') as {
        tier: string;
        email: string | null;
        expiresAt: number | null;
        activatedAt: number;
      } | null;
      if (info && info.tier !== 'free') {
        set({
          licenseTier: info.tier as 'free' | 'pro' | 'team' | 'enterprise',
          licenseEmail: info.email ?? null,
          licenseExpiry: info.expiresAt ?? null,
        });
      }
      const flags = await invoke('get_feature_flags') as Record<string, boolean>;
      set({ featureFlags: flags, licenseLoading: false });
    } catch {
      // Offline or first run — stay on free tier
      set({ licenseLoading: false });
    }
  },

  connectToTeam: async (host: string, token: string) => {
    set({ teamConnection: { host, token } });
  },

  startTeamHost: async () => {
    const { invoke } = await import('@tauri-apps/api/core');
    return invoke('start_team_host');
  },
}));
