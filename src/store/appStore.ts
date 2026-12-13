import { create } from 'zustand';
import type { Model, Conversation, Message, LoadedModel, HardwareInfo, OptimizationSettings, HfDownloadProgress } from '../lib/types';
import type { ToastMessage } from '../components/ToastContainer';
import type { ReleaseManifest } from '../lib/release';
import type { AgentDefinition } from '../lib/coding/agents';
import { loadCustomAgents, toAgentDefinition } from '../lib/coding/agentsConfig';
import type { Project } from '../lib/coding/tauri';
import type { ChatSession, PendingEdit, CommandHistoryItem } from '../lib/coding/types';
import { AgentPhase } from '../lib/coding/agentState';
import { invokeUnpinned } from '../lib/tauriInvoke';
import { enqueueWorkspacePin } from '../lib/workspacePin';
import { activateLicense as activateLicenseCmd, getLicenseInfo } from '../lib/tauri';
import { normalizeWorkspacePath } from '../lib/coding/pathCompat';
import { calculateLineDiffStats } from '../lib/coding/diffStats';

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

const APP_SECRET_KEYS = {
  openRouter: 'openrouter',
  claude: 'claude',
  openAi: 'openai',
  huggingFace: 'huggingface',
} as const;

type WizardProvider = 'openrouter' | 'claude' | 'openai';

function readPersistedWizardProvider(): WizardProvider {
  const provider = localStorage.getItem('openllm-wizard-provider');
  return provider === 'openrouter' || provider === 'claude' || provider === 'openai'
    ? provider
    : 'openai';
}

function persistAppSecret(name: string, value: string | null): void {
  void invokeUnpinned(value ? 'set_app_secret' : 'delete_app_secret', value
    ? { name, value }
    : { name }).catch((error) => {
    console.error(`[appStore] Failed to persist ${name} secret:`, error);
  });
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

/** Timestamp alone collides for toasts added in the same millisecond. */
let toastSequence = 0;

export function normalizeWorkspaceRoot(path: string | null): string | null {
  // Delegate to the shared canonical normalizer so the store, AgentTab,
  // SessionSidebar and the Rust backend agree on one root form. The old
  // store-only form lowercased just the drive letter and drifted from the
  // agent surfaces, producing duplicate project rows for the same folder.
  return normalizeWorkspacePath(path);
}

function readHydratedWorkspaceRoot(): string | null {
  try {
    return normalizeWorkspaceRoot(localStorage.getItem('openllm-last-workspace-root'));
  } catch {
    return null;
  }
}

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
import { DEFAULT_OPENROUTER_MODEL } from '../lib/cloudModels';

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
  wizardProvider: WizardProvider;
  openRouterModel: string;
  claudeModel: string;
  openAiModel: string;

  // Secret hydration gates provider consumers during startup.
  secretsReady: boolean;
  secretsError: string | null;
  secretHydrationRevision: number;

  // Editor preferences
  editorPreferences: EditorPreferences;

  // Workspace / project root
  workspaceRoot: string | null;
  /** Zed-style unified left sidebar: the title-bar logo toggles it across
   *  every page — chat history, sessions, and settings nav all obey it. */
  appSidebarOpen: boolean;
  toggleAppSidebar: () => void;
  /** True only after the Rust workspace and sandbox pins have both succeeded. */
  workspaceReady: boolean;
  workspaceError: string | null;

  // Persisted projects from the backend.
  projects: Project[];

  // Main workspace tab: 'editor' for the IDE, 'agent' for the agent chat workspace.
  // Session-only: no consumer restores a tab from storage on startup.
  activeMainTab: 'editor' | 'agent';

  // Bumped when the user switches INTO the agent tab so its chat/session data
  // re-fetches the backend state. Both tabs stay mounted (hidden), so nothing
  // re-fetches automatically on switch without this nudge.
  agentRefreshNonce: number;

  // Coding agent: post-edit LSP/linter diagnostics toggle.
  // When false, toolExecutor skips runLinter after write_file/edit_file/
  // apply_patch/batch_patch so the model doesn't see lint output.
  lspEnabled: boolean;

  // Custom agents loaded from `.openllm/agents/*.md` in the current workspace.
  customAgents: AgentDefinition[];

  // Licensing & upgrades
  licenseTier: 'free' | 'pro' | 'team' | 'enterprise';
  licenseEmail: string | null;
  licenseLoading: boolean;
  showUpgradeBanner: boolean;
  upgradeBannerFeature: string | null;
  teamConnection: { host: string; token: string } | null;

  // Shared agent state across the editor and agent tabs.
  agentSessions: ChatSession[];
  activeAgentSessionId: string;
  pendingAgentEdits: PendingEdit[];
  /**
   * Files the agent applied this turn (including auto-applied). Survives
   * accept-all so Review can still show diffs and Undo-all can restore originals.
   * Single source of truth shared by Agent tab + Editor agent pane.
   */
  agentTurnChanges: PendingEdit[];
  agentPhase: AgentPhase;
  agentContextFiles: string[];
  agentCommandHistory: CommandHistoryItem[];
  activeFile: string | null;
  editorSelection: string | null;
  agentSessionMessagesVersion: number;

  // Actions
  setEditorPreferences: (prefs: Partial<EditorPreferences>) => void;
  setWorkspaceRoot: (path: string | null) => Promise<void>;
  setProjects: (projects: Project[]) => void;
  loadProjects: () => Promise<void>;
  setActiveMainTab: (tab: 'editor' | 'agent') => void;
  setLspEnabled: (enabled: boolean) => void;
  setCustomAgents: (agents: AgentDefinition[]) => void;
  loadCustomAgents: () => Promise<void>;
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
  hydrateAppSecrets: (secrets: Record<string, string>, expectedRevision?: number) => void;
  setSecretsReady: (ready: boolean, error?: string | null) => void;
  setWizardProvider: (provider: WizardProvider) => void;
  setOpenRouterModel: (model: string) => void;
  setClaudeModel: (model: string) => void;
  setOpenAiModel: (model: string) => void;
  updateHfDownload: (modelName: string, progress: HfDownloadProgress) => void;
  removeHfDownload: (modelName: string) => void;
  addToast: (message: string, type: ToastMessage['type']) => void;
  removeToast: (id: string) => void;
  setReleaseUpdate: (releaseUpdate: ReleaseUpdateInfo | null) => void;
  activateLicense: (key: string) => Promise<{ tier: 'free' | 'pro' | 'team' | 'enterprise' }>;
  checkLicense: () => Promise<void>;
  dismissUpgradeBanner: () => void;
  setUpgradeBanner: (feature: string | null) => void;
  setTeamConnection: (connection: { host: string; token: string } | null) => void;

  // Shared agent state setters
  setAgentSessions: (sessions: ChatSession[] | ((prev: ChatSession[]) => ChatSession[])) => void;
  setActiveAgentSessionId: (id: string | ((prev: string) => string)) => void;
  setPendingAgentEdits: (edits: PendingEdit[] | ((prev: PendingEdit[]) => PendingEdit[])) => void;
  setAgentTurnChanges: (edits: PendingEdit[] | ((prev: PendingEdit[]) => PendingEdit[])) => void;
  /** Merge applied edits into the turn log (path-keyed; keeps earliest original). */
  recordAgentTurnChanges: (edits: PendingEdit[]) => void;
  clearAgentTurnChanges: () => void;
  setAgentPhase: (phase: AgentPhase | ((prev: AgentPhase) => AgentPhase)) => void;
  setAgentContextFiles: (files: string[] | ((prev: string[]) => string[])) => void;
  setAgentCommandHistory: (history: CommandHistoryItem[] | ((prev: CommandHistoryItem[]) => CommandHistoryItem[])) => void;
  setActiveFile: (path: string | null | ((prev: string | null) => string | null)) => void;
  setEditorSelection: (selection: string | null | ((prev: string | null) => string | null)) => void;
  bumpAgentSessionMessagesVersion: () => void;
}

const hydratedWorkspaceRoot = readHydratedWorkspaceRoot();
async function applyWorkspacePin(root: string | null): Promise<void> {
  if (!root) {
    await invokeUnpinned('clear_workspace_root');
    await invokeUnpinned('sandbox_clear');
    return;
  }

  try {
    await invokeUnpinned('set_workspace_root', { workspaceRoot: root });
    try {
      await invokeUnpinned('sandbox_apply', {
        workspaceRoot: root,
        profile: 'workspace',
        allowedRead: [],
        allowedWrite: [],
        // Child processes are network-denied by default. The model/runtime
        // connection is separate from shell/MCP capabilities.
        networkEnabled: false,
      });
    } catch (sandboxError) {
      // A sandbox setup failure must NOT clear the workspace pin: every
      // guarded DB command (agent sessions, message saves) requires the pin,
      // and dropping it turned a sandbox problem into "messages aren't being
      // saved" across the whole app. The sandbox stays off for this run;
      // child-process containment degrades to policy logging in Rust.
      console.error('[workspace] sandbox_apply failed — continuing without child sandbox:', sandboxError);
    }
  } catch (error) {
    // Only a failed PIN itself (not the sandbox) invalidates the root.
    await invokeUnpinned('clear_workspace_root').catch(() => undefined);
    await invokeUnpinned('sandbox_clear').catch(() => undefined);
    throw error;
  }
}

export const useAppStore = create<AppState>((set, get) => {
  let workspaceTransitionId = 0;
  const initialWorkspaceTransitionId = hydratedWorkspaceRoot ? ++workspaceTransitionId : 0;

  if (hydratedWorkspaceRoot) {
    const initialPin = enqueueWorkspacePin(() => applyWorkspacePin(hydratedWorkspaceRoot));
    void initialPin.then(
      () => {
        const state = get();
        if (
          initialWorkspaceTransitionId === workspaceTransitionId &&
          state.workspaceRoot === hydratedWorkspaceRoot
        ) {
          set({ workspaceReady: true, workspaceError: null });
        }
      },
      (error: unknown) => {
        const state = get();
        if (
          initialWorkspaceTransitionId === workspaceTransitionId &&
          state.workspaceRoot === hydratedWorkspaceRoot
        ) {
          localStorage.removeItem('openllm-last-workspace-root');
          set({
            workspaceRoot: null,
            workspaceReady: false,
            workspaceError: error instanceof Error ? error.message : String(error),
          });
        }
      },
    );
  }

  return ({
  // Initial state
  recommendationApiKey: null,
  openRouterApiKey: null,
  claudeApiKey: null,
  openAiApiKey: null,
  wizardProvider: readPersistedWizardProvider(),
  openRouterModel: (() => {
    const saved = localStorage.getItem('openllm-openrouter-model');
    return saved === 'google/gemma-4-27b-it:free'
      ? DEFAULT_OPENROUTER_MODEL
      : saved || DEFAULT_OPENROUTER_MODEL;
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
  hfToken: null,
  hfUsername: localStorage.getItem('openllm-hf-username'),
  hfDownloads: new Map(),
  claudeModel: localStorage.getItem('openllm-claude-model') || 'claude-sonnet-4-6',
  openAiModel: localStorage.getItem('openllm-openai-model') || 'gpt-5.4',
  secretsReady: false,
  secretsError: null,
  secretHydrationRevision: 0,

  editorPreferences: loadEditorPreferences(),

  // Hydrate last workspace, but treat empty/whitespace as null so a cleared
  // key never becomes a truthy path that re-opens a deleted project.
  workspaceRoot: hydratedWorkspaceRoot,
  appSidebarOpen: true,
  toggleAppSidebar: () => set((s) => ({ appSidebarOpen: !s.appSidebarOpen })),
  workspaceReady: !hydratedWorkspaceRoot,
  workspaceError: null,

  projects: [],

  activeMainTab: 'agent',
  agentRefreshNonce: 0,

  lspEnabled: localStorage.getItem('openllm-lsp-enabled') !== 'false',

  customAgents: [],

  licenseTier: 'free',
  licenseEmail: null,
  licenseLoading: false,
  showUpgradeBanner: false,
  upgradeBannerFeature: null,
  teamConnection: null,

  agentSessions: [],
  activeAgentSessionId: '',
  pendingAgentEdits: [],
  agentTurnChanges: [],
  agentPhase: AgentPhase.explore,
  agentContextFiles: [],
  agentCommandHistory: [],
  activeFile: null,
  editorSelection: null,
  agentSessionMessagesVersion: 0,

  // Actions
  setActiveMainTab: (tab) => {
    // Only the agent tab consumes a refresh nonce; nothing reads an editor
    // nonce or a persisted tab selection, so neither is stored any longer.
    set((state) => ({
      activeMainTab: tab,
      agentRefreshNonce: tab === 'agent' ? state.agentRefreshNonce + 1 : state.agentRefreshNonce,
    }));
  },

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
    persistAppSecret(APP_SECRET_KEYS.huggingFace, token);
    set((state) => ({
      hfToken: token,
      secretHydrationRevision: state.secretHydrationRevision + 1,
    }));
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
    persistAppSecret(APP_SECRET_KEYS.openRouter, apiKey);
    set((state) => ({
      recommendationApiKey: apiKey,
      secretHydrationRevision: state.secretHydrationRevision + 1,
    }));
  },

  setOpenRouterApiKey: (apiKey) => {
    persistAppSecret(APP_SECRET_KEYS.openRouter, apiKey);
    set((state) => ({
      openRouterApiKey: apiKey,
      recommendationApiKey: apiKey,
      secretHydrationRevision: state.secretHydrationRevision + 1,
    }));
  },

  setClaudeApiKey: (apiKey) => {
    persistAppSecret(APP_SECRET_KEYS.claude, apiKey);
    set((state) => ({
      claudeApiKey: apiKey,
      secretHydrationRevision: state.secretHydrationRevision + 1,
    }));
  },

  setOpenAiApiKey: (apiKey) => {
    persistAppSecret(APP_SECRET_KEYS.openAi, apiKey);
    set((state) => ({
      openAiApiKey: apiKey,
      secretHydrationRevision: state.secretHydrationRevision + 1,
    }));
  },

  hydrateAppSecrets: (secrets, expectedRevision) => set((state) => {
    const canHydrate = expectedRevision === undefined
      || state.secretHydrationRevision === expectedRevision;
    if (!canHydrate) {
      return { secretsReady: true, secretsError: null };
    }
    return {
      openRouterApiKey: secrets[APP_SECRET_KEYS.openRouter] ?? state.openRouterApiKey,
      recommendationApiKey: secrets[APP_SECRET_KEYS.openRouter] ?? state.recommendationApiKey,
      claudeApiKey: secrets[APP_SECRET_KEYS.claude] ?? state.claudeApiKey,
      openAiApiKey: secrets[APP_SECRET_KEYS.openAi] ?? state.openAiApiKey,
      hfToken: secrets[APP_SECRET_KEYS.huggingFace] ?? state.hfToken,
      // The provider is a user preference, not a derived value from which
      // keys happen to be present in the vault.
      secretsReady: true,
      secretsError: null,
    };
  }),

  setSecretsReady: (ready, error = null) => set({
    secretsReady: ready,
    secretsError: error,
  }),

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
  
  addToast: (message, type) => {
    const id = `${Date.now()}-${++toastSequence}`;
    return set((state) => ({
      toasts: [...state.toasts, { id, message, type }],
    }));
  },
  
  removeToast: (id) => set((state) => ({
    toasts: state.toasts.filter((toast) => toast.id !== id),
  })),

  setReleaseUpdate: (releaseUpdate) => set({ releaseUpdate }),

  // License activation goes through the Rust LicenseManager (Whop
  // validation, offline grace). The backend tier is capitalized
  // ('Free' | 'Pro' | ...) — lowercase it for the store's shape.
  activateLicense: async (key) => {
    set({ licenseLoading: true });
    try {
      const info = await activateLicenseCmd(key);
      const tier = info.tier.toLowerCase() as 'free' | 'pro' | 'team' | 'enterprise';
      set({ licenseLoading: false, licenseTier: tier, licenseEmail: info.email ?? null });
      return { tier };
    } catch (error) {
      set({ licenseLoading: false });
      throw error;
    }
  },

  checkLicense: async () => {
    try {
      const info = await getLicenseInfo();
      if (info) {
        set({
          licenseTier: info.tier.toLowerCase() as 'free' | 'pro' | 'team' | 'enterprise',
          licenseEmail: info.email ?? null,
        });
      }
    } catch {
      // Leave the cached tier on validation errors — offline grace is the
      // Rust LicenseManager's job.
    }
  },

  dismissUpgradeBanner: () => set({ showUpgradeBanner: false, upgradeBannerFeature: null }),

  // P1-3: surface the upgrade modal when a Rust gate error fires (e.g.
  // "requires a higher tier" / "used all N agent sessions this month").
  // Mounted in App.tsx via <UpgradeModal />.
  setUpgradeBanner: (feature: string | null) =>
    set({ showUpgradeBanner: true, upgradeBannerFeature: feature }),

  setTeamConnection: (teamConnection) => set({ teamConnection }),

  setAgentSessions: (agentSessions) =>
    set((state) => ({
      agentSessions: typeof agentSessions === 'function' ? agentSessions(state.agentSessions) : agentSessions,
      agentSessionMessagesVersion: state.agentSessionMessagesVersion + 1,
    })),
  setActiveAgentSessionId: (activeAgentSessionId) =>
    set((state) => ({
      activeAgentSessionId:
        typeof activeAgentSessionId === 'function' ? activeAgentSessionId(state.activeAgentSessionId) : activeAgentSessionId,
    })),
  setPendingAgentEdits: (pendingAgentEdits) =>
    set((state) => ({
      pendingAgentEdits:
        typeof pendingAgentEdits === 'function' ? pendingAgentEdits(state.pendingAgentEdits) : pendingAgentEdits,
    })),
  setAgentTurnChanges: (agentTurnChanges) =>
    set((state) => ({
      agentTurnChanges:
        typeof agentTurnChanges === 'function' ? agentTurnChanges(state.agentTurnChanges) : agentTurnChanges,
    })),
  recordAgentTurnChanges: (edits) =>
    set((state) => {
      if (!edits.length) return state;
      // Windows roots are case-insensitive; POSIX roots are not. Lowercasing
      // every path merged distinct files such as `Foo.ts` and `foo.ts` on
      // Linux/macOS before the Inspector could review them separately.
      const root = state.workspaceRoot?.replace(/\\/g, '/') ?? '';
      const caseInsensitive = /^[A-Za-z]:\//.test(root) || root.startsWith('//');
      const pathIdentity = (path: string) => {
        const normalized = path.replace(/\\/g, '/');
        return caseInsensitive ? normalized.toLowerCase() : normalized;
      };
      const byPath = new Map(state.agentTurnChanges.map((e) => [pathIdentity(e.path), e]));
      for (const edit of edits) {
        const key = pathIdentity(edit.path);
        const prev = byPath.get(key);
        if (prev) {
          // Keep first original so multi-step edits can fully undo. The
          // incoming step only carries its own counts; recompute the merged
          // diff from the first original to the latest proposed content so a
          // repeated edit to one path does not lose earlier line changes.
          const merged = calculateLineDiffStats(prev.original, edit.proposed);
          byPath.set(key, {
            ...edit,
            id: prev.id,
            original: prev.original,
            addedLines: merged.added,
            removedLines: merged.removed,
            editCount: (prev.editCount || 1) + 1,
            status: edit.status === 'pending' ? 'pending' : 'accepted',
          });
        } else {
          byPath.set(key, { ...edit, status: edit.status === 'pending' ? edit.status : 'accepted' });
        }
      }
      return { agentTurnChanges: Array.from(byPath.values()) };
    }),
  clearAgentTurnChanges: () => set({ agentTurnChanges: [] }),
  setAgentPhase: (agentPhase) =>
    set((state) => ({
      agentPhase: typeof agentPhase === 'function' ? agentPhase(state.agentPhase) : agentPhase,
    })),
  setAgentContextFiles: (agentContextFiles) =>
    set((state) => ({
      agentContextFiles:
        typeof agentContextFiles === 'function' ? agentContextFiles(state.agentContextFiles) : agentContextFiles,
    })),
  setAgentCommandHistory: (agentCommandHistory) =>
    set((state) => ({
      agentCommandHistory:
        typeof agentCommandHistory === 'function' ? agentCommandHistory(state.agentCommandHistory) : agentCommandHistory,
    })),
  setActiveFile: (activeFile) =>
    set((state) => ({
      activeFile: typeof activeFile === 'function' ? activeFile(state.activeFile) : activeFile,
    })),
  setEditorSelection: (editorSelection) =>
    set((state) => ({
      editorSelection:
        typeof editorSelection === 'function' ? editorSelection(state.editorSelection) : editorSelection,
    })),
  bumpAgentSessionMessagesVersion: () =>
    set((state) => ({ agentSessionMessagesVersion: state.agentSessionMessagesVersion + 1 })),

  setEditorPreferences: (partial) => set((state) => {
    const merged = { ...state.editorPreferences, ...partial };
    saveEditorPreferences(merged);
    return { editorPreferences: merged };
  }),

  setWorkspaceRoot: (path) => {
    // Persist the last active workspace so the "Code" entry point can recall it
    // (UX plan §1 Path A) and re-seed the project selector pill without making
    // the user re-open a folder each launch.
    // Empty string and whitespace are treated as "no project" (null) so callers
    // that pass '' after deleting the last project still land on a clean empty state.
    const normalized = typeof path === 'string' ? normalizeWorkspaceRoot(path) : null;
    const transitionId = ++workspaceTransitionId;
    set({ workspaceRoot: normalized, workspaceReady: false, workspaceError: null });
    const pin = enqueueWorkspacePin(() => applyWorkspacePin(normalized));
    void pin.then(
      () => {
        if (transitionId !== workspaceTransitionId) return;
        if (normalized) localStorage.setItem('openllm-last-workspace-root', normalized);
        else localStorage.removeItem('openllm-last-workspace-root');
        set({ workspaceReady: Boolean(normalized), workspaceError: null });
      },
      (error: unknown) => {
        if (transitionId !== workspaceTransitionId) return;
        localStorage.removeItem('openllm-last-workspace-root');
        set({
          workspaceRoot: null,
          workspaceReady: false,
          workspaceError: error instanceof Error ? error.message : String(error),
        });
      },
    );
    return pin;
  },

  setProjects: (projects) => set({ projects }),

  loadProjects: async () => {
    try {
      const { listProjects } = await import('../lib/coding/tauri');
      const projects = await listProjects();
      set({ projects });
    } catch {
      set({ projects: [] });
    }
  },

  setCustomAgents: (agents) => set({ customAgents: agents }),

  loadCustomAgents: async () => {
    const state = get();
    const root = state.workspaceRoot;
    if (!root) {
      set({ customAgents: [] });
      return;
    }
    try {
      const { listWorkspaceFiles, readWorkspaceFile } = await import('../lib/coding/tauri');
      const configs = await loadCustomAgents(root, {
        listFiles: listWorkspaceFiles,
        readFile: readWorkspaceFile,
      });
      set({ customAgents: configs.map(toAgentDefinition) });
    } catch {
      set({ customAgents: [] });
    }
  },

  setLspEnabled: (enabled) => {
    try {
      localStorage.setItem('openllm-lsp-enabled', String(enabled));
    } catch { /* ignore */ }
    set({ lspEnabled: enabled });
  },
  });
});
