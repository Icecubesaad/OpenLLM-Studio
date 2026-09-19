import { useState, useCallback, useEffect, useRef, useMemo } from 'react';
import { SessionSidebar, type AgentMode } from './SessionSidebar';
import { AgentWorkspace } from './AgentWorkspace';
import { AgentComposer } from './AgentComposer';
import { AgentChatPanel, type AgentChatPanelHandle, type AgentToolEvent } from '../CodingWindow/AgentChatPanel';
import { AgentInspector } from './AgentInspector';
import type { InspectorView } from '../../lib/coding/types';
import { clearRewindPoints } from '../../lib/coding/rewindStore';
import { TerminalPanel } from '../CodingWindow/TerminalPanel';
import { useAppStore } from '../../store/appStore';
import { openFolderDialog, openFileDialog, runGitCommand, writeWorkspaceFile, logFlow } from '../../lib/coding/tauri';
import type { CategorizedModels } from '../../hooks/useCloudModels';
import type { PendingEdit, ChatSession, CommandHistoryItem } from '../../lib/coding/types';
import { AgentPhase, PHASE_LABELS } from '../../lib/coding/agentState';
import type { PlanState } from '../../lib/coding/agentRunner';
import { hasActiveAgentRun } from '../../lib/coding/agentRunner';
import { listAgentSessions, listProjects, upsertProject, renameAgentSession, deleteAgentSession, deleteProject } from '../../lib/coding/tauri';
import type { Project } from '../../lib/coding/tauri';
import { McpPage } from '../CodingWindow/McpPage';
import { SkillsBrowseDialog } from './SkillsBrowseDialog';
import { NewSkillDialog } from './NewSkillDialog';
import { PersonasDialog } from './PersonasDialog';
import {
  listPersonas,
  savePersonas,
  resolvePersonaModel,
  type AgentPersona,
} from '../../lib/coding/personas';
import {
  loadSkillsConfig,
  saveSkillsConfig,
} from '../../lib/coding/skillsConfig';
import { clearAgentPrepCache } from '../../lib/coding/agentPrepCache';
import { clearHybridIndex } from '../../lib/coding/hybridIndex';
import { isPinableContextFilePath } from '../CodingWindow/ToolCards';
import { resetAgentWorkspaceState } from '../../lib/coding/agentWorkspaceReset';
import {
  clearPinnedContextForProject,
  forgetProjectLocally,
  loadProjectContextMap,
  saveProjectContextMap,
} from '../../lib/coding/projectLocalState';
import { addRecentProject } from '../../lib/coding/workspace';
import {
  cleanupBackgroundSubagents,
  evictFinishedSubagentActivities,
  hasActiveSubagentForWorkspace,
  remapSubagentActivities,
  subscribeSubagentCommandActivity,
} from '../../lib/coding/subagents';

interface AgentTabProps {
  workspaceRoot: string | null;
  categorizedModels: CategorizedModels;
  /** True while the model catalog is still loading — suppresses the
   *  "no models" empty state until the first fetch resolves. */
  modelsLoading?: boolean;
}

/** Stable id for command-history entries (crypto.randomUUID may be missing on older WebView2). */
function newCommandId(): string {
  return typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `cmd-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function normalizeRoot(root: string | null | undefined): string | null {
  if (root == null || typeof root !== 'string') return null;
  const trimmed = root.trim();
  if (!trimmed) return null;
  let normalized = trimmed
    .replace(/^\\\\\?\\/, '')
    .replace(/\\/g, '/')
    .replace(/\/+$/, '');
  // Preserve case on POSIX paths. Only Windows path identity is
  // case-insensitive; lowercasing every root made Linux/macOS projects fail.
  if (/^[A-Za-z]:\//.test(normalized)) normalized = normalized.toLowerCase();
  return normalized || null;
}

function workspaceRootKey(root: string): string {
  const normalized = normalizeRoot(root) ?? root;
  return /^[A-Za-z]:\//.test(normalized) ? normalized.toLowerCase() : normalized;
}

const MCP_ROUTE_HASH = '#agent/mcp';

function isMcpRoute(): boolean {
  return typeof window !== 'undefined' && window.location.hash === MCP_ROUTE_HASH;
}

function setMcpRoute(mode: 'push' | 'replace'): void {
  if (typeof window === 'undefined' || isMcpRoute()) return;
  const url = `${window.location.pathname}${window.location.search}${MCP_ROUTE_HASH}`;
  window.history[mode === 'push' ? 'pushState' : 'replaceState'](
    { ...(window.history.state ?? {}), openllmAgentSurface: 'mcp' },
    '',
    url,
  );
}

function clearMcpRoute(): void {
  if (typeof window === 'undefined' || !isMcpRoute()) return;
  const url = `${window.location.pathname}${window.location.search}`;
  window.history.replaceState(
    { ...(window.history.state ?? {}), openllmAgentSurface: 'chat' },
    '',
    url,
  );
}

function dedupeProjects(projects: Project[]): Project[] {
  const seen = new Set<string>();
  const result: Project[] = [];
  for (const p of projects) {
    const root = normalizeRoot(p.workspace_root);
    if (!root || seen.has(workspaceRootKey(root))) continue;
    seen.add(workspaceRootKey(root));
    result.push({ ...p, workspace_root: root });
  }
  return result;
}

export function AgentTab({ workspaceRoot: rawWorkspaceRoot, categorizedModels, modelsLoading }: AgentTabProps) {
  const workspaceReady = useAppStore((s) => s.workspaceReady);
  const workspaceRoot = workspaceReady ? normalizeRoot(rawWorkspaceRoot) : null;
  const setWorkspaceRoot = useAppStore((s) => s.setWorkspaceRoot);
  const setActiveMainTab = useAppStore((s) => s.setActiveMainTab);
  const addToast = useAppStore((s) => s.addToast);
  const storeSelectedModel = useAppStore((s) => {
    const provider = s.wizardProvider;
    if (provider === 'openrouter') return s.openRouterModel;
    if (provider === 'claude') return s.claudeModel;
    return s.openAiModel;
  });

  const [agentMode, setAgentMode] = useState<AgentMode>('build');
  const [selectedModel, setSelectedModel] = useState<string>(storeSelectedModel);
  // Read sessions from the global store so AgentTab and Editor tab stay in sync.
  // We still handle project switching caches locally.
  const sessions = useAppStore((s) => s.agentSessions);
  const setSessions = useAppStore((s) => s.setAgentSessions);
  // One source of truth for both the full Agent workspace and the legacy
  // editor-side agent pane. A local mirror made the two surfaces select
  // different conversations after switching tabs.
  const activeSessionId = useAppStore((s) => s.activeAgentSessionId);
  const setActiveSessionId = useAppStore((s) => s.setActiveAgentSessionId);
  const [projects, setProjects] = useState<Project[]>([]);
  const [showTerminal, setShowTerminal] = useState(false);
  const TERMINAL_HEIGHT_KEY = 'openllm:agentTerminalHeight';
  const [terminalHeight, setTerminalHeight] = useState(() => {
    if (typeof window === 'undefined') return 220;
    const saved = window.localStorage.getItem(TERMINAL_HEIGHT_KEY);
    if (!saved) return 220;
    const parsed = parseInt(saved, 10);
    return Number.isFinite(parsed) && parsed >= 120 && parsed <= 800 ? parsed : 220;
  });
  useEffect(() => {
    if (typeof window === 'undefined') return;
    window.localStorage.setItem(TERMINAL_HEIGHT_KEY, String(terminalHeight));
  }, [terminalHeight]);
  const pendingEdits = useAppStore((s) => s.pendingAgentEdits);
  const setPendingEdits = useAppStore((s) => s.setPendingAgentEdits);
  // Hook form (not getState) so the zustand mock in tests — which only
  // implements the hook — keeps working.
  const clearAgentTurnChanges = useAppStore((s) => s.clearAgentTurnChanges);
  const [isRunning, setIsRunning] = useState(false);
  /** Queued follow-up count from the panel — shown in the composer queue hint. */
  const [queuedCount, setQueuedCount] = useState(0);
  /** PM-09: which session (if any) has a backgrounded agent run. */
  const [runningSessionId, setRunningSessionId] = useState<string | null>(null);
  const [inspectorView, setInspectorView] = useState<InspectorView>({ type: 'environment' });
  // Dynamically-tracked context files for the Sources panel (UX plan §4A).
  // Populated from read_file / search_code tool events emitted by the chat panel.
  const contextFiles = useAppStore((s) => s.agentContextFiles);
  const setContextFiles = useAppStore((s) => s.setAgentContextFiles);
  // Latest context files for use inside event callbacks (avoids stale closures).
  const contextFilesRef = useRef<string[]>(contextFiles);
  useEffect(() => { contextFilesRef.current = contextFiles; }, [contextFiles]);
  // Persist context for a project (store + localStorage keyed by normalized root)
  // so pins survive switches and restarts, and never leak into other projects.
  const persistContextFor = useCallback((root: string | null, files: string[]) => {
    const key = normalizeRoot(root);
    if (!key) return;
    const map = loadProjectContextMap();
    map[key] = files;
    saveProjectContextMap(map);
    setContextFiles(files);
  }, [setContextFiles]);

  // Restore pinned Sources when the workspace is set (incl. app restart via
  // openllm-last-workspace-root). Without this, context only reloads on
  // explicit project pick — restart left Sources empty even though localStorage
  // still had the pins.
  useEffect(() => {
    if (!workspaceRoot) {
      setContextFiles([]);
      return;
    }
    // The shared search index is keyed by workspace root; drop the previous
    // workspace's chunks so the first search reindexes instead of serving
    // stale cross-project results (the per-call internal skip handles the
    // steady state).
    clearHybridIndex();
    const key = normalizeRoot(workspaceRoot) ?? workspaceRoot;
    const map = loadProjectContextMap();
    // Prefer exact key; fall back to any same-root variant (legacy casing).
    let raw = map[key];
    if (!raw) {
      const hit = Object.entries(map).find(([k]) => normalizeRoot(k) === key);
      raw = hit?.[1] ?? [];
    }
    const loaded = (raw ?? []).filter(
      (p) => typeof p === 'string' && p.trim().length > 0 && isPinableContextFilePath(p),
    );
    setContextFiles(loaded);
  }, [workspaceRoot, setContextFiles]);
  const [rightPanelOpen, setRightPanelOpen] = useState(true);
  const [leftPanelOpen, setLeftPanelOpen] = useState(true);
  const [chatLoading, setChatLoading] = useState(false);
  // PM-10: when the 5s safety timeout fires, surface a load error instead of
  // silently leaving a half-loaded panel with no spinner and no message.
  const [chatLoadError, setChatLoadError] = useState<string | null>(null);
  useEffect(() => {
    if (!chatLoading) return;
    const timer = setTimeout(() => {
      setChatLoading(false);
      setChatLoadError('Loading timed out. The chat may be incomplete — try selecting it again.');
    }, 5000);
    return () => clearTimeout(timer);
  }, [chatLoading]);
  const [hasActiveConversation, setHasActiveConversation] = useState(false);
  const [mcpPageOpen, setMcpPageOpen] = useState(() => isMcpRoute());
  // Keep the full MCP surface reachable with browser Back/Forward as well as
  // the in-app close control. This is intentionally scoped to the page-like
  // MCP view; inspector drill-ins retain their existing local Back stack.
  useEffect(() => {
    const syncMcpRoute = () => setMcpPageOpen(isMcpRoute());
    window.addEventListener('popstate', syncMcpRoute);
    window.addEventListener('hashchange', syncMcpRoute);
    return () => {
      window.removeEventListener('popstate', syncMcpRoute);
      window.removeEventListener('hashchange', syncMcpRoute);
    };
  }, []);
  const openMcpPage = useCallback(() => {
    setMcpRoute('push');
    setMcpPageOpen(true);
  }, []);
  const closeMcpPage = useCallback(() => {
    clearMcpRoute();
    setMcpPageOpen(false);
    setMcpRefreshKey((key) => key + 1);
  }, []);
  // Bumped when the MCP page closes so the sidebar MCP row/panel picks up
  // servers the user just installed, started, or stopped.
  const [mcpRefreshKey, setMcpRefreshKey] = useState(0);
  const [disabledSkillIds, setDisabledSkillIds] = useState<string[]>([]);
  // ── Agent Personas (custom-GPT-style presets) ──
  const [personas, setPersonas] = useState<AgentPersona[]>([]);
  const [activePersonaId, setActivePersonaId] = useState<string | null>(null);
  const [personasDialogOpen, setPersonasDialogOpen] = useState(false);
  useEffect(() => {
    let cancelled = false;
    listPersonas().then((list) => {
      if (!cancelled) setPersonas(list);
    }).catch(() => {});
    return () => { cancelled = true; };
  }, []);
  const activePersona = useMemo(
    () => personas.find((p) => p.id === activePersonaId) ?? null,
    [personas, activePersonaId],
  );
  /** Persona's extra system-prompt block injected into every run path. */
  const personaSystemExtra = activePersona?.systemPromptExtra || undefined;
  /** Union of user-disabled skills and the active persona's disabled skills. */
  const effectiveDisabledSkillIds = useMemo(() => {
    const personaDisabled = activePersona?.disabledSkillIds ?? [];
    if (personaDisabled.length === 0) return disabledSkillIds;
    return Array.from(new Set([...disabledSkillIds, ...personaDisabled]));
  }, [disabledSkillIds, activePersona]);
  // Selecting a persona with a preferredModel switches the model (user's later
  // manual picks still win because handleModelChange writes selectedModel).
  const handlePersonaChange = useCallback((id: string | null) => {
    setActivePersonaId(id);
    if (!id) return;
    const persona = personas.find((p) => p.id === id);
    if (persona) {
      setSelectedModel(resolvePersonaModel(selectedModelRef.current, persona, false));
    }
  }, [personas]);
  const handleSavePersonas = useCallback((next: AgentPersona[]) => {
    setPersonas(next);
    void savePersonas(next).catch(() => {});
    // Deselect a deleted persona.
    setActivePersonaId((current) =>
      current && next.some((p) => p.id === current) ? current : null,
    );
  }, []);
  // Durable disable: seed from .openllm/skills.json on project open.
  useEffect(() => {
    // Clear first so a slow/missing config in project B never displays project
    // A's disabled skills while the new file is loading.
    setDisabledSkillIds([]);
    if (!workspaceRoot) return;
    let cancelled = false;
    loadSkillsConfig(workspaceRoot)
      .then((cfg) => {
        if (!cancelled) setDisabledSkillIds(cfg.disabled);
      })
      .catch(() => {
        if (!cancelled) setDisabledSkillIds([]);
      });
    return () => {
      cancelled = true;
    };
  }, [workspaceRoot]);
  const [planRefreshKey, setPlanRefreshKey] = useState(0);
  const [gitRefreshKey, setGitRefreshKey] = useState(0);
  const [livePlan, setLivePlan] = useState<PlanState | null>(null);
  /** Model-facing tokens for composer dial (set by panel after /compact). */
  const [modelContextUsed, setModelContextUsed] = useState<number | null>(null);
  const commandHistory = useAppStore((s) => s.agentCommandHistory);
  const setCommandHistory = useAppStore((s) => s.setAgentCommandHistory);
  const [commandBadgeCount, setCommandBadgeCount] = useState(0);
  const INSPECTOR_WIDTH_KEY = 'openllm:agentInspectorWidth';
  const [inspectorWidth, setInspectorWidth] = useState(() => {
    if (typeof window === 'undefined') return 300;
    const saved = window.localStorage.getItem(INSPECTOR_WIDTH_KEY);
    if (!saved) return 300;
    const parsed = parseInt(saved, 10);
    return Number.isFinite(parsed) && parsed >= 180 && parsed <= 800 ? parsed : 300;
  });

  useEffect(() => {
    if (typeof window === 'undefined') return;
    window.localStorage.setItem(INSPECTOR_WIDTH_KEY, String(inspectorWidth));
  }, [inspectorWidth]);

  const [branchName, setBranchName] = useState<string | null>(null);

  // Project-scoped UI state must never survive a workspace change. This also
  // covers roots changed outside this component (for example, Landing recents),
  // not only switches initiated by the Agent sidebar.
  useEffect(() => {
    setInspectorView({ type: 'environment' });
    setLivePlan(null);
    setModelContextUsed(null);
    setCommandBadgeCount(0);
    setChatLoadError(null);
    setPendingEdits([]);
    clearAgentTurnChanges();
  }, [workspaceRoot, setPendingEdits, clearAgentTurnChanges]);

  /** Called after a successful `git checkout` from the composer branch
   *  dropdown. Updates the pill AND refreshes the Git view so the right
   *  sidebar immediately reflects the new branch instead of stale status. */
  const handleBranchChange = useCallback((name: string) => {
    setBranchName(name);
    logFlow('git', 'branch switched', { branch: name });
    setGitRefreshKey((k) => k + 1);
  }, []);

  // Ref to capture latest selectedModel without triggering session reload.
  const selectedModelRef = useRef(selectedModel);
  useEffect(() => { selectedModelRef.current = selectedModel; }, [selectedModel]);

  const [agentReady, setAgentReady] = useState(false);
  const agentPhase = useAppStore((s) => s.agentPhase);
  const setAgentPhase = useAppStore((s) => s.setAgentPhase);
  // Track empty/newly-created sessions per project so repeated "New chat" clicks
  // don't spawn unlimited empty chats. One empty session per project is enough.
  const emptySessionIdsRef = useRef<Map<string, Set<string>>>(new Map());
  const loadingProjectsRef = useRef(false);
  const [isLoadingProjects, setIsLoadingProjects] = useState(false);
  // Monotonic load ID so stale async session loads never overwrite newer state
  // during rapid workspace switches.
  const sessionLoadIdRef = useRef(0);
  // Track message ids already persisted or loaded from DB (idempotent saves).
  const persistedMessageIdsRef = useRef<Set<string>>(new Set());

  const allModelIds = useMemo(() => {
    const ids: string[] = [];
    ids.push(...categorizedModels.local);
    ids.push(...categorizedModels.openrouter.map((m) => m.id));
    ids.push(...categorizedModels.openai.map((m) => m.id));
    ids.push(...categorizedModels.claude.map((m) => m.id));
    // 9router models MUST be included: this list drives the "selection still
    // valid?" guard below — omitting them made every 9router pick snap back
    // to allModelIds[0] immediately after selection.
    ids.push(...(categorizedModels.ninerouter ?? []).map((m) => m.id));
    return ids;
  }, [categorizedModels]);

  // Active session's message history — feeds the composer's context-usage dial.
  const activeSessionMessages = useMemo(
    () => sessions.find((s) => s.id === activeSessionId)?.messages ?? [],
    [sessions, activeSessionId]
  );

  const hasModels = allModelIds.length > 0;

  // Stable identity for the memoized SessionSidebar: only recompute when the
  // session list itself changes, not on every streaming-tick parent render.
  const persistentSessions = useMemo(
    () => sessions.filter((s) => !s.id.startsWith('temp-')),
    [sessions],
  );

  // If the persisted model selection is not actually available (no API key,
  // model uninstalled, etc.), fall back to the first available model so the
  // composer is never stuck with an invalid selection. Gated on the catalog
  // finishing its first load — otherwise an empty mid-fetch list triggers a
  // snap to '' and the composer flashes "no models" on every cold start.
  useEffect(() => {
    if (modelsLoading) return;
    if (hasModels && !allModelIds.includes(selectedModel)) {
      setSelectedModel(allModelIds[0]);
    }
  }, [modelsLoading, hasModels, allModelIds, selectedModel]);


  const agentPanelRef = useRef<AgentChatPanelHandle>(null);
  const pendingSessionIdRef = useRef<string | null>(null);

  const [projectSessions, setProjectSessions] = useState<Map<string, ChatSession[]>>(new Map());

  // Load persisted projects and their sessions
  const loadProjectsAndSessions = useCallback(async () => {
    if (loadingProjectsRef.current) return;
    loadingProjectsRef.current = true;
    setIsLoadingProjects(true);
    try {
      const dbProjects = await listProjects();
      const normalizedProjects = dedupeProjects(dbProjects);
      setProjects(normalizedProjects);
      if (normalizedProjects.length > 0) {
        const sessionsMap = new Map<string, ChatSession[]>();
        let sessionLoadFailures = 0;
        for (const p of normalizedProjects) {
          try {
            const sessions = await listAgentSessions(p.workspace_root);
            sessionsMap.set(p.workspace_root, sessions.map((s) => ({
              id: s.id,
              title: s.title || 'New Chat',
              messages: [],
              modelName: s.model_name || '',
              createdAt: s.created_at,
              lastActiveAt: s.updated_at,
            })));
          } catch {
            // PM-05: don't silently swallow — count and toast after the loop.
            sessionLoadFailures += 1;
            sessionsMap.set(p.workspace_root, []);
          }
        }
        setProjectSessions(sessionsMap);
        if (sessionLoadFailures > 0) {
          addToast(
            sessionLoadFailures === 1
              ? 'Failed to load chats for 1 project'
              : `Failed to load chats for ${sessionLoadFailures} projects`,
            'error',
          );
        }
      }
    } catch (err) {
      setProjects([]);
      addToast(
        `Failed to load projects: ${err instanceof Error ? err.message : String(err)}`,
        'error',
      );
    } finally {
      loadingProjectsRef.current = false;
      setIsLoadingProjects(false);
    }
  }, [addToast]);

  // Move the given project to the top of the sidebar list locally (without a
  // full backend round-trip) so the "most recent project" ordering updates
  // smoothly instead of the whole list re-sorting + refetching on every switch.
  const touchProject = useCallback((root: string) => {
    setProjects((prev) => {
      if (prev.length === 0) return prev;
      const idx = prev.findIndex((p) => normalizeRoot(p.workspace_root) === root);
      if (idx <= 0) return prev; // already on top or not present
      const next = prev.slice();
      const [moved] = next.splice(idx, 1);
      next.unshift(moved);
      return next;
    });
  }, []);

  useEffect(() => {
    if (workspaceRoot) {
      const projectName = workspaceRoot.replace(/\\/g, '/').split('/').filter(Boolean).pop() || 'Unknown Project';
      // Persist last-opened (fire-and-forget). Update the local list order in
      // place; do NOT trigger the full reload below, which re-sorts + refetches
      // every project's sessions and causes visible list jitter on each switch.
      upsertProject(workspaceRoot, projectName).catch(() => {});
      touchProject(workspaceRoot);
    }
  }, [workspaceRoot, touchProject]);

  // Initial load only — populate the project/session sidebar once on mount.
  // Subsequent ordering changes are handled in-place by touchProject so the
  // list doesn't re-sort/jitter on every workspace switch.
  useEffect(() => {
    loadProjectsAndSessions();
  }, [loadProjectsAndSessions]);

  // Load sessions when workspace changes. A monotonic loadId cancels stale
  // results so rapid project switches never leave the UI with the wrong list.
  useEffect(() => {
    if (!workspaceRoot) {
      setSessions([]);
      setActiveSessionId('');
      return;
    }
    // Reset per-workspace persistence tracking so new project ids can save.
    persistedMessageIdsRef.current = new Set();
    // Guard against creating sessions with an empty/invalid model while models load.
    const modelToUse = allModelIds.includes(selectedModelRef.current) ? selectedModelRef.current : allModelIds[0] || '';
    const loadId = ++sessionLoadIdRef.current;
    (async () => {
      try {
        const dbSessions = await listAgentSessions(workspaceRoot);
        if (loadId !== sessionLoadIdRef.current) return;
        // Always open on an in-memory temp composer for this project. Real
        // sessions are only created when the user sends a message (lazy).
        const makeTemp = (): ChatSession => ({
          id: `temp-${Date.now()}`,
          title: 'New Chat',
          messages: [],
          modelName: modelToUse,
          createdAt: new Date().toISOString(),
          lastActiveAt: new Date().toISOString(),
        });
        if (dbSessions.length === 0) {
          if (loadId !== sessionLoadIdRef.current) return;
          const temp = makeTemp();
          setSessions([temp]);
          if (pendingSessionIdRef.current) {
            setActiveSessionId(pendingSessionIdRef.current);
            setHasActiveConversation(true);
            pendingSessionIdRef.current = null;
          } else {
            setActiveSessionId(temp.id);
            setHasActiveConversation(false);
          }
          emptySessionIdsRef.current.set(workspaceRoot, new Set([temp.id]));
          return;
        }
        const loaded: ChatSession[] = dbSessions.map((s) => ({
          id: s.id,
          title: s.title || 'New Chat',
          messages: [],
          modelName: s.model_name || '',
          createdAt: s.created_at,
          lastActiveAt: s.updated_at,
        }));
        loaded.sort((a, b) => new Date(b.lastActiveAt).getTime() - new Date(a.lastActiveAt).getTime());
        if (loadId !== sessionLoadIdRef.current) return;
        // Always land on a fresh temp composer when opening a project.
        // Auto-selecting the last real chat rehydrated old todowrite checklists
        // into Tasks/Plan and felt like "ghost todos" after reimport.
        // History stays in the sidebar — user clicks a chat to reopen it.
        //
        // Never merge message bodies from prior React state here: that kept
        // todowrite tool results alive across project open and painted ghost tasks.
        // Selecting a history chat loads messages from the DB instead.
        const temp = makeTemp();
        setSessions([temp, ...loaded]);
        // Clear plan/todos immediately so a previous project's checklist never
        // sticks while messages for a history chat load.
        setLivePlan(null);
        setModelContextUsed(null);
        if (pendingSessionIdRef.current) {
          setActiveSessionId(pendingSessionIdRef.current);
          setHasActiveConversation(true);
          pendingSessionIdRef.current = null;
        } else {
          setActiveSessionId(temp.id);
          setHasActiveConversation(false);
        }
        emptySessionIdsRef.current.set(workspaceRoot, new Set([temp.id]));
      } catch (err) {
        if (loadId !== sessionLoadIdRef.current) return;
        // PM-05: surface read-side failures so the panel isn't silently empty.
        addToast(
          `Failed to load chats: ${err instanceof Error ? err.message : String(err)}`,
          'error',
        );
        setChatLoadError(
          `Failed to load chats: ${err instanceof Error ? err.message : String(err)}`,
        );
        const fallback: ChatSession = {
          id: `temp-${Date.now()}`,
          title: 'New Chat',
          messages: [],
          modelName: modelToUse,
          createdAt: new Date().toISOString(),
          lastActiveAt: new Date().toISOString(),
        };
        setSessions([fallback]);
        setActiveSessionId(fallback.id);
        emptySessionIdsRef.current.set(workspaceRoot, new Set([fallback.id]));
      } finally {
        if (loadId === sessionLoadIdRef.current) {
          setChatLoading(false);
        }
      }
    })();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workspaceRoot]);

  // Keep the cross-project session cache in sync with the current project's
  // session list. This is what makes existing projects and their chats show
  // up reliably in the left sidebar when the user switches projects.
  useEffect(() => {
    if (!workspaceRoot) return;
    const persisted = sessions.filter((s) => !s.id.startsWith('temp-'));
    setProjectSessions((prev) => {
      const existing = prev.get(workspaceRoot);
      if (
        existing &&
        existing.length === persisted.length &&
        existing.every((s, i) => s.id === persisted[i]?.id)
      ) {
        return prev;
      }
      const next = new Map(prev);
      next.set(workspaceRoot, persisted);
      return next;
    });
  }, [workspaceRoot, sessions]);

  const handleOpenProject = useCallback(async () => {
    if (isRunning || (workspaceRoot && hasActiveAgentRun(workspaceRoot)) || (workspaceRoot && hasActiveSubagentForWorkspace(workspaceRoot))) {
      addToast('Stop all active agents and resolve queued approvals before switching projects.', 'error');
      return;
    }
    try {
      const selected = await openFolderDialog();
      if (selected && typeof selected === 'string') {
        // Load this project's previously-pinned context (persisted per-project),
        // instead of leaking or clearing — each project keeps its own sources.
        setContextFiles(loadProjectContextMap()[normalizeRoot(selected) ?? ''] ?? []);
        addRecentProject(selected);
        setWorkspaceRoot(selected);
        setActiveMainTab('agent');
        const projectName = selected.replace(/\\/g, '/').split('/').filter(Boolean).pop() || selected;
        await upsertProject(normalizeRoot(selected) ?? selected, projectName);
        const updatedProjects = await listProjects();
        setProjects(dedupeProjects(updatedProjects));
      }
    } catch (err) {
      console.error('[AgentTab] Failed to open directory:', err);
    }
  }, [isRunning, workspaceRoot, addToast, setWorkspaceRoot, setContextFiles, setActiveMainTab]);

  // Stable callback so the memoized SessionSidebar doesn't re-render on every
  // AgentTab render (an inline arrow here was breaking React.memo and forcing
  // the entire left sidebar to reconcile during agent runs).
  const handleOpenPlugins = useCallback(() => openMcpPage(), [openMcpPage]);
  const [skillBrowseOpen, setSkillBrowseOpen] = useState(false);
  const [newSkillOpen, setNewSkillOpen] = useState(false);
  const [globalSkillCatalogKey, setGlobalSkillCatalogKey] = useState(0);
  const [highlightedSkillId, setHighlightedSkillId] = useState<string | null>(null);
  const handleBrowseSkills = useCallback(() => setSkillBrowseOpen(true), []);
  // Bumped whenever a skill is created/added/imported so the project
  // SkillsPanel re-discovers it. Without this, a skill authored in the same
  // workspace is written to disk but never shows up in the UI.
  const [skillRefreshKey, setSkillRefreshKey] = useState(0);
  const bumpSkillRefresh = useCallback(() => {
    setSkillRefreshKey((k) => k + 1);
    setGlobalSkillCatalogKey((k) => k + 1);
    // Drop the cached skills list so the next agent turn re-discovers the
    // newly created/added skill immediately (prep cache has a 30s TTL).
    if (workspaceRoot) clearAgentPrepCache(workspaceRoot);
  }, [workspaceRoot]);

  // Persist disabled-skill ids to .openllm/skills.json whenever they change.
  const persistDisabledSkillIds = useCallback(
    (next: string[]) => {
      setDisabledSkillIds(next);
      if (workspaceRoot) {
        saveSkillsConfig(workspaceRoot, { version: 1, disabled: next, imports: [] }).catch(
          () => {
            // Silent failure here means toggles silently revert on next
            // launch — surface it instead of swallowing.
            addToast('Failed to save skill settings — changes may not persist.', 'error');
          },
        );
      }
    },
    [workspaceRoot, addToast],
  );

  const handleNewProject = useCallback(async () => {
    await handleOpenProject();
  }, [handleOpenProject]);

  const handleToggleRightPanel = useCallback(() => {
    setRightPanelOpen((prev) => !prev);
  }, []);

  const handleToggleTerminal = useCallback(() => {
    setShowTerminal((prev) => !prev);
  }, []);

  /** Always open the inspector when navigating from chat (Review, file tools, git). */
  const openInspector = useCallback((view: InspectorView) => {
    setRightPanelOpen(true);
    setInspectorView(view);
  }, []);

  const handleOpenGitDiff = useCallback((path: string, oldPath?: string) => {
    openInspector({ type: 'diff', path, oldPath });
  }, [openInspector]);

  const handleInspectorResize = useCallback((e: React.PointerEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startWidth = inspectorWidth;

    const onPointerMove = (moveEvent: PointerEvent) => {
      const deltaX = startX - moveEvent.clientX; // Leftward movement increases width
      const newWidth = Math.max(200, Math.min(startWidth + deltaX, 800));
      setInspectorWidth(newWidth);
    };

    const onPointerUp = () => {
      document.removeEventListener('pointermove', onPointerMove);
      document.removeEventListener('pointerup', onPointerUp);
    };

    document.addEventListener('pointermove', onPointerMove);
    document.addEventListener('pointerup', onPointerUp);
  }, [inspectorWidth]);

  const handleTerminalResize = useCallback((e: React.PointerEvent) => {
    e.preventDefault();
    const startY = e.clientY;
    const startHeight = terminalHeight;

    const onPointerMove = (moveEvent: PointerEvent) => {
      const deltaY = startY - moveEvent.clientY; // Upward movement increases height
      const newHeight = Math.max(120, Math.min(startHeight + deltaY, 800));
      setTerminalHeight(newHeight);
    };

    const onPointerUp = () => {
      document.removeEventListener('pointermove', onPointerMove);
      document.removeEventListener('pointerup', onPointerUp);
    };

    document.addEventListener('pointermove', onPointerMove);
    document.addEventListener('pointerup', onPointerUp);
  }, [terminalHeight]);

  // Route agent tool activity into badges / history — but NEVER auto-open the
  // right sidebar for commands (or other tool events). Users found the panel
  // jumping on every `run_command` distracting; badges still light up so they
  // can open Command Output / Review when they want.
  const handleToolEvent = useCallback((event: AgentToolEvent) => {
    if (event.type === 'command') {
      const newItem: CommandHistoryItem = {
        id: newCommandId(),
        command: event.command,
        output: event.output,
        timestamp: Date.now(),
        // Prefer the session the command actually ran in (stamped by the runner)
        // so a backgrounded run in another chat is never misattributed here.
        sessionId: event.sessionId || activeSessionId || undefined,
      };
      setCommandHistory((prev) => [...prev.slice(-499), newItem]);
      setCommandBadgeCount((c) => c + 1);
      // The agent often runs git through run_command (e.g. `git add -A && git
      // commit`) instead of the dedicated git_* tools. Refresh the Git status
      // card so the sidebar stays live after those commands too.
      const commandLine = (event.command || '').trim();
      if (/^git(\s|$)/i.test(commandLine) || /\bgit\s+(add|commit|push|pull|checkout|branch|reset|revert|stash|merge|rebase|rm|mv)\b/i.test(commandLine)) {
        setGitRefreshKey((k) => k + 1);
      }
      // Intentionally no auto-switch — Commands badge lights up instead.
    } else if (event.type === 'edit') {
      setGitRefreshKey((k) => k + 1);
      // Do not auto-open Review (no accept/reject gates). User opens via the chat card.
      const planFiles = ['plan.md', 'task.md', '.openllm/plan.md', 'PLAN.md', 'TODO.md'];
      const lower = (event.path ?? '').toLowerCase();
      if (lower && planFiles.some((p) => lower.endsWith(p.toLowerCase()))) {
        setPlanRefreshKey((k) => k + 1);
      }
    } else if (event.type === 'contextFile') {
      if (
        event.path &&
        isPinableContextFilePath(event.path) &&
        !contextFilesRef.current.includes(event.path)
      ) {
        persistContextFor(workspaceRoot, [...contextFilesRef.current, event.path]);
      }
    } else if (event.type === 'plan') {
      setPlanRefreshKey((k) => k + 1);
      openInspector({ type: 'plan' });
    } else if (event.type === 'git') {
      setGitRefreshKey((k) => k + 1);
    } else if (event.type === 'file') {
      setGitRefreshKey((k) => k + 1);
      // Only pin real files (not dirs / create_directory noise).
      if (
        event.path &&
        event.operation !== 'create_directory' &&
        event.operation !== 'delete' &&
        isPinableContextFilePath(event.path) &&
        !contextFilesRef.current.includes(event.path)
      ) {
        persistContextFor(workspaceRoot, [...contextFilesRef.current, event.path]);
      }
    }
  }, [setCommandHistory, workspaceRoot, activeSessionId, persistContextFor, openInspector]);

  // Allow the Sources panel to drop a file from the agent's tracked context.
  const handleRemoveContextFile = useCallback((path: string) => {
    persistContextFor(workspaceRoot, contextFilesRef.current.filter((p) => p !== path));
  }, [workspaceRoot, persistContextFor]);

  // Open the native file picker and pin the chosen file into the agent's
  // context. These paths are injected into the prompt by AgentChatPanel so the
  // agent reasons about them up front (see contextFiles prompt injection).
  const handleAddContextFile = useCallback(async () => {
    if (!workspaceRoot) {
      addToast('Open a project first', 'error');
      return;
    }
    const selected = await openFileDialog();
    if (!selected) return;
    if (!contextFilesRef.current.includes(selected)) {
      persistContextFor(workspaceRoot, [...contextFilesRef.current, selected]);
    }
  }, [workspaceRoot, addToast, persistContextFor]);

  // Surface DB persistence failures as a toast (the panel no longer swallows them).
  const handleDbError = useCallback((message: string) => {
    addToast(`Database save failed: ${message}`, 'error');
  }, [addToast]);

  const handleNewSession = useCallback(() => {
    if (!workspaceRoot) {
      addToast('Open a project first', 'error');
      return;
    }

    // Reuse an existing empty/temp draft for this project (no DB write).
    const existingEmpty = sessions.find(
      (s) =>
        s.messages.length === 0 &&
        (s.id.startsWith('temp-') || emptySessionIdsRef.current.get(workspaceRoot)?.has(s.id)),
    );
    if (existingEmpty) {
      setActiveSessionId(existingEmpty.id);
      setHasActiveConversation(false);
      // Keep project-pinned Sources — new chat ≠ clear context.
      return;
    }

    const temp: ChatSession = {
      id: `temp-${Date.now()}`,
      title: 'New Chat',
      messages: [],
      modelName: selectedModel,
      createdAt: new Date().toISOString(),
      lastActiveAt: new Date().toISOString(),
    };
    setSessions((prev) => [temp, ...prev.filter((s) => !(s.id.startsWith('temp-') && s.messages.length === 0))]);
    setActiveSessionId(temp.id);
    setHasActiveConversation(false);
    const projectSet = emptySessionIdsRef.current.get(workspaceRoot) ?? new Set<string>();
    projectSet.add(temp.id);
    emptySessionIdsRef.current.set(workspaceRoot, projectSet);
    // Project-level pins stay; only explicit Remove / project delete clears them.
  }, [workspaceRoot, selectedModel, addToast, sessions]);

  const handleSelectProject = useCallback((root: string) => {
    const normalizedTarget = normalizeRoot(root) ?? root;
    if (
      normalizedTarget !== workspaceRoot &&
      (isRunning || (workspaceRoot && hasActiveAgentRun(workspaceRoot)) || (workspaceRoot && hasActiveSubagentForWorkspace(workspaceRoot)))
    ) {
      addToast('Stop all active agents and resolve queued approvals before switching projects.', 'error');
      return;
    }
    // Switching to a different project: show the loading state immediately and
    // load that project's pinned sources (persisted per-project) rather than
    // leaking or wiping them. Always land on a fresh temp composer for the
    // project; real chats load in the background via the workspaceRoot effect.
    setChatLoading(true);
    setChatLoadError(null);
    setHasActiveConversation(false);
    // Hard-clear chat-scoped state so previous project's todos / review never stick.
    setLivePlan(null);
    setModelContextUsed(null);
    // PM-03: pending edits are global store state — clear on project switch so
    // project A's diffs never surface while viewing project B.
    setPendingEdits([]);
    clearAgentTurnChanges();
    const loadedCtx = (loadProjectContextMap()[normalizeRoot(root) ?? ''] ?? []).filter(
      (p) => typeof p === 'string' && isPinableContextFilePath(p),
    );
    setContextFiles(loadedCtx);
    // Sidebar stubs only — never carry cached messages across project switch
    // (todowrite lists in those messages rehydrate into the Tasks panel).
    const normalizedRoot = normalizeRoot(root) ?? root;
    const cached = (
      projectSessions.get(root) ??
      projectSessions.get(normalizedRoot) ??
      []
    )
      .filter((s) => !s.id.startsWith('temp-'))
      .map((s) => (s.messages.length > 0 ? { ...s, messages: [] } : s));
    const temp: ChatSession = {
      id: `temp-${Date.now()}`,
      title: 'New Chat',
      messages: [],
      modelName: selectedModel,
      createdAt: new Date().toISOString(),
      lastActiveAt: new Date().toISOString(),
    };
    setSessions([temp, ...cached]);
    setActiveSessionId(temp.id);
    emptySessionIdsRef.current.set(root, new Set([temp.id]));
    emptySessionIdsRef.current.set(normalizedRoot, new Set([temp.id]));
    setWorkspaceRoot(root);
    setActiveMainTab('agent');
  }, [workspaceRoot, isRunning, addToast, setWorkspaceRoot, setActiveMainTab, projectSessions, setSessions, setActiveSessionId, setContextFiles, setPendingEdits, selectedModel]);

  const handleSelectSession = useCallback((id: string | null, root?: string) => {
    // If the chat belongs to a different project than the one currently open,
    // switch into that project first (preserving its pinned context + chat list).
    if (root && normalizeRoot(root) !== workspaceRoot) {
      if (
        isRunning ||
        (workspaceRoot && hasActiveAgentRun(workspaceRoot)) ||
        (workspaceRoot && hasActiveSubagentForWorkspace(workspaceRoot))
      ) {
        addToast('Stop all active agents and resolve queued approvals before switching projects.', 'error');
        return;
      }
      if (id) pendingSessionIdRef.current = id;
      handleSelectProject(root);
      return;
    }
    if (id === activeSessionId) return;
    setChatLoading(true);
    setChatLoadError(null);
    // Todos/plan checklist are per-chat; clear immediately so the previous
    // conversation's tasks never flash in the inspector.
    setLivePlan(null);
    setModelContextUsed(null);
    clearAgentTurnChanges();
    setActiveSessionId(id ?? '');
    // Selecting a real history chat should leave the welcome hero.
    // Keep the conversation chrome if a generation is still running (user may
    // switch tabs mid-run; the run continues in the background).
    if (id && !id.startsWith('temp-')) {
      setHasActiveConversation(true);
    } else if (!isRunning) {
      setHasActiveConversation(false);
    }
  }, [workspaceRoot, handleSelectProject, isRunning, activeSessionId, addToast]);

  // Persist a session rename to the DB and update every local session list
  // (current view + cross-project cache) so the new title shows everywhere.
  const handleRenameSession = useCallback(async (sessionId: string, title: string) => {
    setSessions((prev) => prev.map((s) => s.id === sessionId ? { ...s, title } : s));
    setProjectSessions((prev) => {
      const next = new Map(prev);
      for (const [root, list] of next) {
        next.set(root, list.map((s) => s.id === sessionId ? { ...s, title } : s));
      }
      return next;
    });
    try {
      await renameAgentSession(sessionId, title);
    } catch (err) {
      addToast(`Rename failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
    }
  }, [addToast]);

  // Delete a session from the DB and prune it from all local session lists.
  // If the deleted session was active, fall back to the first remaining session
  // (creating a fresh one if the project is now empty).
  const handleDeleteSession = useCallback(async (sessionId: string) => {
    // PM-04: deleting a session while the agent is writing to it orphans the run.
    if (isRunning) {
      addToast('Stop the running agent before deleting.', 'error');
      return;
    }
    const sessionToDelete = sessions.find(s => s.id === sessionId);
    if (!sessionToDelete) return;

    // PM-01: irreversible — require explicit confirmation.
    const title = sessionToDelete.title?.trim() || 'this chat';
    if (!window.confirm(`Delete "${title}"? This cannot be undone.`)) return;

    const remaining = sessions.filter((s) => s.id !== sessionId);
    setSessions(remaining);
    setProjectSessions((prev) => {
      const next = new Map(prev);
      for (const [root, list] of next) {
        next.set(root, list.filter((s) => s.id !== sessionId));
      }
      return next;
    });
    // Remove from the empty-session tracker as well.
    emptySessionIdsRef.current.forEach((set) => set.delete(sessionId));
    // Rewind points for a deleted session reference orphaned git refs — drop them.
    clearRewindPoints(sessionId);
    try {
      await deleteAgentSession(sessionId);
    } catch (err) {
      addToast(`Delete failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
      // Rollback optimistic delete
      setSessions((prev) => [...prev, sessionToDelete]);
      return;
    }
    // If the active session was deleted, switch to another (or clear).
    if (activeSessionId === sessionId) {
      // Find the next real (non-temp) session to show.
      const nextReal = remaining.find((s) => !s.id.startsWith('temp-') && s.messages.length > 0);
      if (nextReal) {
        setActiveSessionId(nextReal.id);
        setHasActiveConversation(true);
      } else {
        // No real chats left — create a temp session and show the Welcome hero.
        const tempId = `temp-${Date.now()}`;
        const tempSession: ChatSession = {
          id: tempId,
          title: 'New Chat',
          messages: [],
          modelName: selectedModel,
          createdAt: new Date().toISOString(),
          lastActiveAt: new Date().toISOString(),
        };
        setSessions((prev) => [tempSession, ...prev.filter((s) => !s.id.startsWith('temp-'))]);
        setActiveSessionId(tempId);
        setHasActiveConversation(false);
      }
    }
  }, [sessions, activeSessionId, addToast, selectedModel, isRunning]);

  // Rename a project in the DB (upsert with the same normalized root updates
  // the name in place) and update the local list so the sidebar reflects it.
  const handleRenameProject = useCallback(async (root: string, name: string) => {
    const trimmed = name.trim();
    if (!trimmed) return;
    const normalized = normalizeRoot(root) ?? root;
    try {
      await upsertProject(normalized, trimmed);
      setProjects((prev) => prev.map((p) =>
        normalizeRoot(p.workspace_root) === normalized ? { ...p, name: trimmed } : p,
      ));
    } catch (err) {
      addToast(`Rename project failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
    }
  }, [addToast]);

  // Delete a project entirely: DB row + sessions, browser recent/pins/last-
  // workspace, and on-disk agent leftovers (plan.md / .openllm/). Source code
  // is never deleted. The visible workspace is switched only after reset and
  // database deletion both succeed.
  const handleDeleteProject = useCallback(async (root: string) => {
    // PM-04: cascade delete/reset would race foreground or background work.
    if (isRunning || hasActiveAgentRun(root) || hasActiveSubagentForWorkspace(root)) {
      addToast('Stop all active agents and subagents before deleting this project.', 'error');
      return;
    }
    const normalized = normalizeRoot(root) ?? root;
    const project =
      projects.find((p) => normalizeRoot(p.workspace_root) === normalized) ?? null;
    const projectName =
      project?.name?.trim() ||
      normalized.replace(/\\/g, '/').split('/').filter(Boolean).pop() ||
      normalized;
    // Count chats that will be cascade-deleted (from the local cache).
    const chatCount = (projectSessions.get(normalized) ?? sessions)
      .filter((s) => !s.id.startsWith('temp-'))
      .length;
    // PM-01: cascade deletes all sessions + messages — name the consequence.
    const chatLabel =
      chatCount === 0
        ? 'all chats'
        : chatCount === 1
          ? '1 chat'
          : `${chatCount} chats`;
    if (
      !window.confirm(
        `Delete project "${projectName}" and ${chatLabel}?\n\n` +
          'This also removes this project from Recent, clears pinned context, and ' +
          'deletes agent files in the folder (plan.md, .openllm/). Source code is kept.\n\n' +
          'This cannot be undone.',
      )
    ) {
      return;
    }

    const deletingOpen = normalizeRoot(workspaceRoot) === normalized;
    const remaining = projects.filter((p) => normalizeRoot(p.workspace_root) !== normalized);

    // Remove on-disk agent state before the database row. If any selected path
    // cannot be deleted, abort without clearing or switching the UI.
    const fsRoot = root || normalized;
    const resetResult = await resetAgentWorkspaceState(fsRoot);
    if (resetResult.failed.length > 0) {
      addToast(`Delete project stopped: ${resetResult.failed[0].error}`, 'error');
      return;
    }

    try {
      await deleteProject(normalized);
    } catch (err) {
      addToast(
        `Project files were reset, but database deletion failed: ${err instanceof Error ? err.message : String(err)}`,
        'error',
      );
      return;
    }

    for (const session of (projectSessions.get(normalized) ?? sessions)) {
      if (!session.id.startsWith('temp-')) clearRewindPoints(session.id);
    }

    setProjects(remaining);
    setProjectSessions((prev) => {
      const next = new Map(prev);
      next.delete(normalized);
      for (const key of Array.from(next.keys())) {
        if (normalizeRoot(key) === normalized) next.delete(key);
      }
      return next;
    });
    // Clear browser-side state so the landing page + pins don't resurrect this project.
    forgetProjectLocally(root);
    forgetProjectLocally(normalized);
    setLivePlan(null);
    clearAgentPrepCache(normalized);

    // Only now is it safe to clear or switch the visible workspace. A failed
    // reset or DB delete leaves the current project fully usable.
    if (deletingOpen) {
      setLivePlan(null);
      setContextFiles([]);
      setPendingEdits([]);
      setSessions([]);
      setActiveSessionId('');
      setHasActiveConversation(false);
      if (remaining.length > 0) {
        const nextRoot = normalizeRoot(remaining[0].workspace_root) ?? remaining[0].workspace_root;
        handleSelectProject(nextRoot);
      } else {
        setWorkspaceRoot(null);
      }
    }
  }, [
    addToast,
    projects,
    projectSessions,
    sessions,
    workspaceRoot,
    setWorkspaceRoot,
    setSessions,
    setActiveSessionId,
    handleSelectProject,
    setContextFiles,
    setPendingEdits,
    isRunning,
  ]);

  // Wipe on-disk agent artifacts (plan.md, .openllm/, …) + local pins/UI plan
  // state so reopening this folder feels fresh without removing the project.
  const handleResetAgentState = useCallback(async (root: string) => {
    if (isRunning || hasActiveAgentRun(root) || hasActiveSubagentForWorkspace(root)) {
      addToast('Stop all active agents and subagents before resetting agent state', 'error');
      return;
    }
    const normalized = normalizeRoot(root) ?? root;
    const projectName =
      normalized.replace(/\\/g, '/').split('/').filter(Boolean).pop() || normalized;
    const confirmed = window.confirm(
      `Reset agent state for "${projectName}"?\n\n` +
        'This permanently deletes the known agent state files and allowlisted ' +
        'entries under .openllm inside this project. Chat history is kept. ' +
        'Source code and unknown .openllm files are not touched. If a delete ' +
        'fails, the reset restores the files it already removed.',
    );
    if (!confirmed) return;

    // Prefer the original root for filesystem ops (preserves real casing on disk).
    const fsRoot = root || normalized;
    try {
      const result = await resetAgentWorkspaceState(fsRoot);
      if (result.failed.length > 0) {
        addToast(
          `Agent state partially reset (${result.removed.length} removed; ${result.failed.length} failed)`,
          'error',
        );
      } else {
        clearPinnedContextForProject(normalized);
        clearAgentPrepCache(normalized);
        if (normalizeRoot(workspaceRoot) === normalized) {
          setContextFiles([]);
          setLivePlan(null);
          setPlanRefreshKey((k) => k + 1);
          setPendingEdits([]);
        }
      }
      if (result.failed.length === 0 && result.removed.length === 0) {
        addToast('No agent state files found — already clean', 'success');
      } else if (result.failed.length === 0) {
        addToast(`Agent state reset (${result.removed.length} item${result.removed.length === 1 ? '' : 's'} removed)`, 'success');
      }
    } catch (err) {
      addToast(`Reset agent state failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
    }
  }, [addToast, isRunning, workspaceRoot, setContextFiles, setPendingEdits]);

  const handleNewSessionInProject = useCallback((root: string) => {
    if (normalizeRoot(root) !== workspaceRoot) {
      // handleSelectProject creates the fresh draft and restores that project's
      // pinned context. Do not reuse `sessions` here: it belongs to the old
      // workspace and previously caused cross-project drafts/context loss.
      handleSelectProject(root);
      return;
    }
    handleNewSession();
  }, [workspaceRoot, handleSelectProject, handleNewSession]);

  const handleSend = useCallback((message: string, attachment?: { name: string; text: string }) => {
    // A missing panel ref used to drop sends silently (composer enabled but
    // the panel not yet mounted). Log + toast instead of vanishing the message.
    if (!agentPanelRef.current || typeof agentPanelRef.current.sendMessage !== 'function') {
      logFlow('send', 'AgentTab handleSend: panel ref not ready — message dropped', {
        hasRef: !!agentPanelRef.current,
        message: message.slice(0, 120),
      });
      addToast('The chat panel is still loading — try again in a moment.', 'error');
      return;
    }
    agentPanelRef.current.sendMessage(message, attachment);
    if (workspaceRoot && activeSessionId) {
      emptySessionIdsRef.current.get(workspaceRoot)?.delete(activeSessionId);
    }
  }, [workspaceRoot, activeSessionId]);

  const handleStop = useCallback(() => {
    agentPanelRef.current?.stop?.();
  }, []);

  const handlePanelSessionChange = useCallback((id: string | null) => {
    setActiveSessionId(id ?? '');
  }, [setActiveSessionId]);

  const turnChanges = useAppStore((s) => s.agentTurnChanges);
  const clearTurnChanges = useAppStore((s) => s.clearAgentTurnChanges);
  const recordTurnChanges = useAppStore((s) => s.recordAgentTurnChanges);
  const setAgentTurnChanges = useAppStore((s) => s.setAgentTurnChanges);
  const handleAcceptEdit = useCallback(async (id: string) => {
    // Prefer live pending path; also mark turn-log entry as kept.
    await agentPanelRef.current?.acceptEdit(id);
    recordTurnChanges(
      turnChanges
        .filter((e) => e.id === id)
        .map((e) => ({ ...e, status: 'accepted' as const })),
    );
    // If only in turn log (already auto-applied), just drop from pending store.
    setPendingEdits((prev) => prev.filter((e) => e.id !== id));
    setInspectorView((prev) => (prev.type === 'diff' && 'editId' in prev && prev.editId === id ? { type: 'review' } : prev));
  }, [turnChanges, recordTurnChanges, setPendingEdits]);

  const handleRejectEdit = useCallback(async (id: string) => {
    const fromTurn = turnChanges.find((e) => e.id === id);
    const fromPending = pendingEdits.find((e) => e.id === id);
    const edit = fromPending || fromTurn;
    // Always try panel reject first (reverts + clears executor pending).
    await agentPanelRef.current?.rejectEdit(id);
    if (edit && workspaceRoot) {
      try {
        await writeWorkspaceFile(edit.path, edit.original, workspaceRoot);
      } catch { /* best effort if already rejected via executor */ }
    }
    // Remove from turn log
    setAgentTurnChanges((prev) => prev.filter((e) => e.id !== id && e.path !== edit?.path));
    setPendingEdits((prev) => prev.filter((e) => e.id !== id));
    setInspectorView((prev) => (prev.type === 'diff' && 'editId' in prev && prev.editId === id ? { type: 'review' } : prev));
  }, [turnChanges, pendingEdits, workspaceRoot, setPendingEdits, setAgentTurnChanges]);

  const handleUndoAll = useCallback(async () => {
    await agentPanelRef.current?.rejectAllEdits();
    // Panel rejectAll also reverts turn changes when wired; clear residual.
    if (workspaceRoot && turnChanges.length > 0) {
      for (const edit of turnChanges) {
        try {
          await writeWorkspaceFile(edit.path, edit.original, workspaceRoot);
        } catch { /* best effort */ }
      }
    }
    clearTurnChanges();
    setPendingEdits([]);
    setInspectorView({ type: 'review' });
  }, [workspaceRoot, turnChanges, clearTurnChanges, setPendingEdits]);

  const handleEditsUpdate = useCallback((edits: PendingEdit[]) => {
    setPendingEdits(edits);
    if (edits.length > 0) {
      recordTurnChanges(edits);
    }
  }, [setPendingEdits, recordTurnChanges]);

  const handleHasMessagesChange = useCallback((hasMessages: boolean) => {
    // Never collapse to the empty welcome hero while a real session is selected
    // or while generation is running — that caused "input only" on tab switch.
    const nextHasActiveConversation =
      hasMessages ||
      isRunning ||
      chatLoading || // keep chat chrome while hydrating history
      (activeSessionId != null && !activeSessionId.startsWith('temp-')) ||
      // In-memory session with messages (temp promoted mid-stream, etc.)
      (sessions.find((s) => s.id === activeSessionId)?.messages.length ?? 0) > 0;
    setHasActiveConversation(nextHasActiveConversation);
    if (hasMessages && workspaceRoot && activeSessionId) {
      emptySessionIdsRef.current.get(workspaceRoot)?.delete(activeSessionId);
    }
  }, [workspaceRoot, activeSessionId, isRunning, chatLoading, sessions]);

  // Derive conversation chrome from session list so Editor↔Agent tab switches
  // (and remount edge cases) never flash the empty welcome over an open chat.
  useEffect(() => {
    const sess = sessions.find((s) => s.id === activeSessionId);
    if (sess && sess.messages.length > 0) {
      setHasActiveConversation(true);
      return;
    }
    if (activeSessionId && !activeSessionId.startsWith('temp-')) {
      setHasActiveConversation(true);
    }
  }, [sessions, activeSessionId]);

  // Reset per-session badge state when switching sessions so the command
  // badge from session A doesn't bleed into session B.
  useEffect(() => {
    setCommandBadgeCount(0);
  }, [activeSessionId]);

  // Subagent registry hygiene. The module-level activity map used to grow for
  // the lifetime of the process and the Subagents panel kept rendering cards
  // from projects the user had already left. Evict only FINISHED cards on
  // project switch — a blanket clear would kill cards for runs still going in
  // the background — and reap finished background handles on an interval.
  useEffect(() => {
    evictFinishedSubagentActivities();
    cleanupBackgroundSubagents(0);
  }, [workspaceRoot]);

  useEffect(() => {
    const id = window.setInterval(() => {
      cleanupBackgroundSubagents();
    }, 5 * 60 * 1000);
    return () => window.clearInterval(id);
  }, []);

  // Delegate terminal/test output is emitted by subagents.ts after a command
  // completes. Keep it session-tagged in the shared history so the Command
  // Output inspector can show delegated verification/build logs alongside the
  // parent agent's own commands, without leaking them into another chat.
  useEffect(() => {
    return subscribeSubagentCommandActivity((event) => {
      const item: CommandHistoryItem = {
        id: newCommandId(),
        command: event.command,
        output: event.output,
        timestamp: event.timestamp,
        sessionId: event.sessionId,
        agentName: event.agentName,
      };
      setCommandHistory((prev) => [...prev.slice(-499), item]);
      if (!event.sessionId || event.sessionId === activeSessionId) {
        setCommandBadgeCount((count) => count + 1);
      }
    });
  }, [activeSessionId, setCommandHistory]);

  // Stable handler: passing an inline arrow here would make AgentChatPanel's
  // `onPlanUpdate` effect re-run on every render and loop infinitely (the
  // `setPlanRefreshKey(k => k + 1)` always produces a new value).
  const handlePlanUpdate = useCallback((plan: unknown) => {
    setLivePlan(plan as PlanState | null);
    if (plan) setPlanRefreshKey((k) => k + 1);
  }, []);

  const sessionsRef = useRef(sessions);
  sessionsRef.current = sessions;

  // Receive session mutations from AgentChatPanel (or the global store).
  // AgentChatPanel now handles its own DB persistence natively, so we only
  // need to sync the React state and update the cross-project cache here.
  const prevSessionIdsRef = useRef<Set<string>>(new Set());
  const handleSessionsChange = useCallback((nextSessions: ChatSession[]) => {
    // Always accept full nextSessions including messages.
    // Detect temp→real promotion: the temp draft id vanishes while a new real
    // id appears. Re-tag subagent activities so the Subagents panel (filtered
    // by the new id) keeps the run's earlier cards instead of orphaning them.
    const prevIds = prevSessionIdsRef.current;
    if (prevIds.size > 0) {
      const nextIds = new Set(nextSessions.map((s) => s.id));
      const goneTemp = [...prevIds].filter((id) => id.startsWith('temp-') && !nextIds.has(id));
      const newReal = nextSessions.map((s) => s.id).filter((id) => !id.startsWith('temp-') && !prevIds.has(id));
      if (goneTemp.length > 0 && newReal.length > 0) {
        for (const from of goneTemp) remapSubagentActivities(from, newReal[newReal.length - 1]);
      }
    }
    prevSessionIdsRef.current = new Set(nextSessions.map((s) => s.id));
    setSessions(nextSessions);
    
    if (workspaceRoot) {
      setProjectSessions((prev) => {
        const existing = prev.get(workspaceRoot);
        const visibleEqual =
          existing &&
          existing.length === nextSessions.length &&
          existing.every((s, i) => {
            const n = nextSessions[i];
            return n && s.id === n.id && s.title === n.title &&
              (s.lastActiveAt ?? '') === (n.lastActiveAt ?? '') &&
              s.modelName === n.modelName;
          });
        if (visibleEqual) return prev;
        const next = new Map(prev);
        // Never cache draft composers (temp-*) in the cross-project list.
        next.set(
          workspaceRoot,
          nextSessions.filter((s) => !s.id.startsWith('temp-')),
        );
        return next;
      });
    }
  }, [workspaceRoot, setSessions, projectSessions]);

  // Fetch the real git branch whenever the workspace changes.
  // A non-git workspace is normal: we silently fall back to 'main' and let
  // GitStatusCard surface the "Initialize Git repository" action.
  useEffect(() => {
    if (!workspaceRoot) {
      setBranchName(null);
      return;
    }
    let cancelled = false;
    runGitCommand(workspaceRoot, ['rev-parse', '--abbrev-ref', 'HEAD'])
      .then((branch) => {
        if (cancelled) return;
        setBranchName(branch.trim() || null);
      })
      .catch(() => {
        if (cancelled) return;
        setBranchName(null);
      });
    return () => { cancelled = true; };
  }, [workspaceRoot]);

  // Refresh Git status when the user opens the Git inspector view.
  useEffect(() => {
    if (inspectorView.type === 'git') {
      setGitRefreshKey((k) => k + 1);
    }
  }, [inspectorView.type]);

  // When switching INTO the agent tab, re-fetch the latest chat + right
  // sidebar (inspector). Both tabs stay mounted (hidden), so they don't reload
  // on switch by themselves — the store bumps agentRefreshNonce on the way in.
  // Skip the very first run (initial mount) since the panel already loads then.
  const agentRefreshNonce = useAppStore((s) => s.agentRefreshNonce);
  const agentRefreshFirstRun = useRef(true);
  useEffect(() => {
    if (agentRefreshFirstRun.current) {
      agentRefreshFirstRun.current = false;
      return;
    }
    if (!workspaceRoot) return;
    agentPanelRef.current?.refresh();
    void loadProjectsAndSessions();
    // Refresh the right sidebar inspector sections.
    setGitRefreshKey((k) => k + 1);
    setPlanRefreshKey((k) => k + 1);
    setSkillRefreshKey((k) => k + 1);
    // Re-sync pending edits from the live tool executor.
    const edits = agentPanelRef.current?.getAllEdits?.();
    if (edits) setPendingEdits(edits);
  }, [agentRefreshNonce, workspaceRoot, loadProjectsAndSessions]);

  // Must run unconditionally (Rules of Hooks) — used only when a workspace is open,
  // but deleting the last project used to crash here by skipping this hook on the
  // empty-state early return.
  const activeSessionTitle = useMemo(() => {
    return sessions.find((s) => s.id === activeSessionId)?.title || 'New Session';
  }, [sessions, activeSessionId]);

  /* ────────────────────────────────────────────────────────
    No workspace — Show sidebar + empty state with project open
     ──────────────────────────────────────────────────────── */
  if (!workspaceRoot) {
    return (
      <div className="flex-1 flex bg-[#0e0e0d]">
        <SessionSidebar
          workspaceRoot={null}
          sessions={[]}
          activeSessionId={null}
          onSelectSession={() => {}}
          onNewSession={() => {
            addToast('Open a project first', 'error');
          }}
          onOpenProject={handleOpenProject}
          onNewProject={handleNewProject}
          onOpenPlugins={handleOpenPlugins}
          onBrowseSkills={handleBrowseSkills}
          projects={projects}
          projectSessions={projectSessions}
          onNewSessionInProject={handleNewSessionInProject}
          onRenameSession={handleRenameSession}
          onDeleteSession={handleDeleteSession}
          onRenameProject={handleRenameProject}
          onDeleteProject={handleDeleteProject}
          onResetAgentState={handleResetAgentState}
          isLoadingProjects={isLoadingProjects}
          runningSessionId={runningSessionId}
          onStopRunningSession={handleStop}
        />
        <div className="flex-1 flex items-center justify-center relative overflow-hidden">
          {/* Subtle ambient glow — Hermes-inspired */}
          <div className="absolute inset-0 pointer-events-none">
            <div className="absolute top-1/4 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[600px] h-[400px] rounded-full bg-[rgba(193,95,60,0.03)] blur-[120px]" />
          </div>
          <div className="text-center relative z-10">
            <h2 className="text-[20px] font-semibold text-[#e8e4dc] mb-2 tracking-[-0.02em]">Open a project to start</h2>
            <p className="text-[13px] text-[#6c6a64] mb-6">Choose a folder and the agent will work inside it.</p>
            <button
              onClick={handleOpenProject}
              className="px-5 py-2.5 text-[13px] font-medium rounded-xl bg-[#C15F3C] text-white hover:bg-[#A84E2F] transition-all duration-200 shadow-[0_0_20px_rgba(193,95,60,0.2)]"
            >
              Open project
            </button>
          </div>
        </div>
      </div>
    );
  }


  const projectName = workspaceRoot.replace(/\\/g, '/').split('/').filter(Boolean).pop() || workspaceRoot;

  const chatPanel = (
    <AgentChatPanel
      ref={agentPanelRef}
      workspaceRoot={workspaceRoot}
      categorizedModels={categorizedModels}
      pendingEdits={pendingEdits}
      onAcceptEdit={handleAcceptEdit}
      onRejectEdit={handleRejectEdit}
      onEditsUpdate={handleEditsUpdate}
      onFileSelect={(path) => openInspector({ type: 'file', path })}
      onFileExplorerRefresh={() => {}}
      // Prefer store-backed editor context (CodingWindow writes activeFile /
      // editorSelection). Omitting null props lets AgentChatPanel fall through
      // to the store via `??`.
      minimal
      externalAgentMode={agentMode}
      selectedModel={selectedModel}
      onAgentModeChange={setAgentMode}
      onModelChange={setSelectedModel}
      onRunningChange={setIsRunning}
      onRunningSessionChange={setRunningSessionId}
      activeSessionId={activeSessionId}
      onActiveSessionChange={handlePanelSessionChange}
      sessions={sessions}
      onSessionsChange={handleSessionsChange}
      contextFiles={contextFiles}
      onDbError={handleDbError}
      disableInternalSessionLoad
      onSessionLoadChange={setChatLoading}
      onHasMessagesChange={handleHasMessagesChange}
      onToggleRightPanel={handleToggleRightPanel}
      onReady={setAgentReady}
      onToolEvent={handleToolEvent}
      onPhaseChange={setAgentPhase}
      onPlanUpdate={handlePlanUpdate}
      disabledSkillIds={effectiveDisabledSkillIds}
      personaSystemExtra={personaSystemExtra}
      onOpenInspectorView={openInspector}
      onModelContextUsageChange={setModelContextUsed}
      onQueuedChange={setQueuedCount}
    />
  );

  return (
    <div className="relative flex-1 flex flex-col min-h-0 h-full overflow-hidden bg-[#0e0e0d]">
      <div className="flex-1 flex min-h-0 overflow-hidden">
        {leftPanelOpen && (
          <SessionSidebar
            workspaceRoot={workspaceRoot}
            // Memoized child: keep the array identity stable across streaming
            // re-renders or the memo never pays off (audit finding #4).
            sessions={persistentSessions}
            activeSessionId={activeSessionId.startsWith('temp-') ? null : activeSessionId}
            onSelectSession={handleSelectSession}
            onNewSession={handleNewSession}
            onOpenProject={handleOpenProject}
            onNewProject={handleNewProject}
            onOpenPlugins={handleOpenPlugins}
            onBrowseSkills={handleBrowseSkills}
            projects={projects}
            projectSessions={projectSessions}
            onNewSessionInProject={handleNewSessionInProject}
            onRenameSession={handleRenameSession}
            onDeleteSession={handleDeleteSession}
            onRenameProject={handleRenameProject}
            onDeleteProject={handleDeleteProject}
            onResetAgentState={handleResetAgentState}
            isLoadingProjects={isLoadingProjects}
            runningSessionId={runningSessionId}
            onStopRunningSession={handleStop}
          />
        )}
        <div className="flex-1 flex flex-col min-w-0 min-h-0 overflow-hidden">
          {mcpPageOpen ? (
            <div className="flex-1 min-w-0 flex flex-col overflow-hidden">
              <McpPage
            onClose={closeMcpPage}
            initialTab="installed"
          />
            </div>
          ) : (
            <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
              {/*
                Chat region. The AgentChatPanel is mounted exactly once and
                never moves in the React tree: toggling `hasActiveConversation`
                only flips CSS `display`, so React never unmounts the panel.
                This preserves session state, the in-flight stream, the
                AbortController, and the ToolExecutor across the empty → active
                transition. The welcome hero renders as a sibling overlay shown
                only while there is no conversation yet.
              */}
              <div className="flex-1 flex flex-col min-h-0 overflow-hidden relative">
                {/* Unified loading overlay shown while switching chats/projects
                    (driven by the panel's session-load signal). Keeps the user
                    oriented during async message hydration. */}
                {chatLoading && hasActiveConversation && (
                  <div className="absolute inset-0 z-30 flex items-center justify-center bg-[#0e0e0d]" data-testid="chat-loading-overlay">
                    <div className="flex flex-col items-center gap-3 text-[#6c6a64]">
                      <div className="w-6 h-6 border-2 border-[#C15F3C] border-t-transparent rounded-full animate-spin" />
                      <p className="text-sm">Loading conversation…</p>
                    </div>
                  </div>
                )}
                {/* PM-10: timed-out / failed load — show recovery, not a blank panel */}
                {chatLoadError && !chatLoading && (
                  <div className="absolute top-14 left-1/2 -translate-x-1/2 z-30 max-w-md w-[min(90%,28rem)]">
                    <div
                      role="alert"
                      data-testid="chat-load-error"
                      className="flex items-start gap-3 rounded-lg border border-[rgba(224,112,112,0.25)] bg-[rgba(224,112,112,0.08)] px-3 py-2.5 text-[12px] text-[#E8A090] shadow-lg"
                    >
                      <p className="flex-1 min-w-0 leading-relaxed">{chatLoadError}</p>
                      <button
                        type="button"
                        onClick={() => setChatLoadError(null)}
                        className="shrink-0 text-[11px] font-medium text-[#a09d96] hover:text-[#e8e4dc] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#C15F3C] rounded"
                        aria-label="Dismiss load error"
                      >
                        Dismiss
                      </button>
                    </div>
                  </div>
                )}

                {/* ─── Top Header Bar matching Image 1 & 2 ─── */}
                <div className="absolute top-2.5 left-4 right-4 z-20 flex items-center justify-between pointer-events-none">
                  <div className="flex items-center gap-2 pointer-events-auto min-w-0">
                    <button
                      onClick={() => setLeftPanelOpen(!leftPanelOpen)}
                      className={`flex items-center justify-center w-7 h-7 rounded-md transition-all duration-150 bg-[rgba(20,20,19,0.85)] backdrop-blur-md border border-[rgba(250,249,245,0.06)] shadow-sm ${
                        leftPanelOpen ? 'text-[#e8e4dc] bg-[rgba(250,249,245,0.1)]' : 'text-[#6c6a64] hover:text-[#a09d96]'
                      }`}
                      title="Toggle Sidebar (Left Panel)"
                      aria-label="Toggle sidebar"
                    >
                      <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.5}>
                        <rect x="3" y="3" width="18" height="18" rx="2" />
                        <path strokeLinecap="round" strokeLinejoin="round" d="M9 3v18" />
                      </svg>
                    </button>

                    {hasActiveConversation && (
                      <div className="flex items-center gap-2 px-2.5 py-1 bg-[rgba(20,20,19,0.85)] backdrop-blur-md border border-[rgba(250,249,245,0.06)] rounded-lg shadow-sm text-[12px] min-w-0">
                        <span className="text-[#dedbd2] font-medium truncate max-w-[280px]">
                          {activeSessionTitle}
                        </span>
                        <div className="flex items-center gap-1 px-1.5 py-0.5 rounded bg-[rgba(250,249,245,0.04)] text-[#a09d96] text-[11px] shrink-0 font-medium">
                          <svg className="w-3 h-3 text-[#6c6a64]" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.5}>
                            <path strokeLinecap="round" strokeLinejoin="round" d="M3 7v10a2 2 0 002 2h14a2 2 0 002-2V9a2 2 0 00-2-2h-6l-2-2H5a2 2 0 00-2 2z" />
                          </svg>
                          <span>{projectName}</span>
                        </div>
                        {branchName && (
                          <div className="flex items-center gap-1 px-1.5 py-0.5 rounded bg-[rgba(250,249,245,0.04)] text-[#a09d96] text-[11px] shrink-0 font-medium">
                            <svg className="w-3 h-3 text-[#6c6a64]" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.5}>
                              <line x1="6" y1="3" x2="6" y2="15" />
                              <circle cx="18" cy="6" r="3" />
                              <circle cx="6" cy="18" r="3" />
                              <path strokeLinecap="round" strokeLinejoin="round" d="M18 9a9 9 0 01-9 9" />
                            </svg>
                            <span>{branchName}</span>
                          </div>
                        )}
                      </div>
                    )}
                  </div>

                  {/* ─── Top-Right Toggles ─── */}
                  <div className="flex items-center gap-2 pointer-events-auto shrink-0">
                    {isRunning && (
                      <div
                        className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[rgba(20,20,19,0.85)] backdrop-blur-md border border-[rgba(250,249,245,0.06)] text-[11px] text-[#a09d96] shadow-sm"
                        data-testid="agent-phase-indicator"
                      >
                        <span
                          className={`w-1.5 h-1.5 rounded-full ${
                            agentPhase === AgentPhase.complete
                              ? 'bg-[#7AC090]'
                              : agentPhase === AgentPhase.repair
                              ? 'bg-[#E07070]'
                              : 'bg-[#C15F3C]'
                          }`}
                        />
                        <span>{PHASE_LABELS[agentPhase]}</span>
                      </div>
                    )}
                    <div className="flex items-center bg-[rgba(20,20,19,0.85)] backdrop-blur-md border border-[rgba(250,249,245,0.06)] rounded-lg p-0.5 shadow-sm">
                      <button
                        onClick={handleToggleTerminal}
                        className={`flex items-center justify-center w-7 h-7 rounded-md transition-all duration-150 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#C15F3C] ${
                          showTerminal ? 'text-[#e8e4dc] bg-[rgba(250,249,245,0.1)]' : 'text-[#6c6a64] hover:text-[#a09d96] hover:bg-[rgba(250,249,245,0.04)]'
                        }`}
                        title="Toggle Terminal"
                        aria-label="Toggle terminal"
                      >
                        <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.5}>
                          <rect x="3" y="3" width="18" height="18" rx="2" />
                          <path strokeLinecap="round" strokeLinejoin="round" d="M3 15h18" />
                        </svg>
                      </button>
                      <button
                        onClick={handleToggleRightPanel}
                        className={`flex items-center justify-center w-7 h-7 rounded-md transition-all duration-150 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#C15F3C] ${
                          rightPanelOpen ? 'text-[#e8e4dc] bg-[rgba(250,249,245,0.1)]' : 'text-[#6c6a64] hover:text-[#a09d96] hover:bg-[rgba(250,249,245,0.04)]'
                        }`}
                        title="Toggle Right Panel (Document / Inspector)"
                        aria-label="Toggle inspector"
                      >
                        <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.5}>
                          <rect x="3" y="3" width="18" height="18" rx="2" />
                          <path strokeLinecap="round" strokeLinejoin="round" d="M15 3v18" />
                        </svg>
                      </button>
                    </div>
                  </div>
                </div>

                <div
                  className="flex-1 min-h-0 min-w-0 h-full flex flex-col overflow-hidden"
                  style={{ display: hasActiveConversation ? 'flex' : 'none' }}
                >
                  <AgentWorkspace>{chatPanel}</AgentWorkspace>
                </div>

                {/* ─── Hermes-inspired welcome hero ─── */}
                {!hasActiveConversation && (
                  <div className="absolute inset-0 flex flex-col items-center justify-center px-6 overflow-y-auto">
                    {/* Ambient glow */}
                    <div className="absolute inset-0 pointer-events-none overflow-hidden">
                      <div className="absolute top-[20%] left-1/2 -translate-x-1/2 -translate-y-1/2 w-[800px] h-[500px] rounded-full bg-[rgba(193,95,60,0.025)] blur-[150px]" />
                      <div className="absolute bottom-[10%] left-1/2 -translate-x-1/2 translate-y-1/2 w-[500px] h-[300px] rounded-full bg-[rgba(140,120,200,0.015)] blur-[120px]" />
                    </div>

                    <div className="w-full max-w-[680px] relative z-10 animate-fade-in-soft">
                      {/* Hero title — Hermes-style serif */}
                      <h1 className="font-display text-[clamp(48px,7vw,72px)] text-center text-[#e8e4dc] leading-[0.95] tracking-[-0.035em] mb-4 select-none"
                          style={{ fontWeight: 400 }}>
                        OPENLLM
                        <br />
                        <span className="text-[#C15F3C]">STUDIO</span>
                      </h1>

                      {/* Project + subtitle — the only text under the logo. */}
                      {workspaceRoot && (
                        <p className="text-center text-[12px] text-[#C15F3C] font-mono mb-8 tracking-wide">
                          {projectName}
                        </p>
                      )}

                      {/* No-model guidance — CTA banner above the (disabled)
                          composer, which stays mounted so its props/handlers
                          (branch pill, model dropdown) keep working. */}
                      {!hasModels && !modelsLoading && (
                        <div className="flex flex-col items-center gap-4 py-6 px-6 mb-4 rounded-2xl border border-[rgba(250,249,245,0.08)] bg-[rgba(20,20,19,0.6)]">
                          <p className="text-center text-[13px] text-[#a09d96] leading-relaxed max-w-[420px]">
                            You need a model before the agent can work — pick a free one from the library or connect an API key in Settings.
                          </p>
                          <div className="flex items-center gap-2.5">
                            <button
                              type="button"
                              onClick={() => window.dispatchEvent(new CustomEvent('navigate-to-library'))}
                              className="px-5 py-2.5 bg-[#C15F3C] hover:bg-[#A84E2F] text-white rounded-lg text-[13px] font-medium transition-colors"
                            >
                              Browse models
                            </button>
                            <button
                              type="button"
                              onClick={() => window.dispatchEvent(new CustomEvent('navigate-to-settings'))}
                              className="px-5 py-2.5 bg-[#252320] hover:bg-[#2A2A30] border border-[rgba(250,249,245,0.07)] text-[#e8e4dc] rounded-lg text-[13px] font-medium transition-colors"
                            >
                              Add API key
                            </button>
                          </div>
                        </div>
                      )}
                      {/* Composer */}
                      <AgentComposer
                        agentMode={agentMode}
                        onModeChange={setAgentMode}
                        onSend={handleSend}
                        onStop={handleStop}
                        isRunning={isRunning}
                        disabled={!hasModels || !agentReady}
                        placeholder={
                          modelsLoading || (!hasModels && !agentReady)
                            ? 'Getting your models ready…'
                            : !hasModels
                            ? 'No models yet — open the Model Library to add one'
                            : !agentReady
                            ? 'Loading agent…'
                            : '+ Start with a goal'
                        }
                        selectedModel={selectedModel}
                        categorizedModels={categorizedModels}
                        onModelChange={setSelectedModel}
                        projectName={projectName}
                        branchName={branchName ?? undefined}
                        workspaceRoot={workspaceRoot ?? ''}
                        onCompact={() => { void agentPanelRef.current?.compactContext?.(); }}
                        onOpenMcp={handleOpenPlugins}
                        onBranchChange={handleBranchChange}
                        hasMessages={hasActiveConversation}
                        variant="inline"
                        messages={activeSessionMessages}
                        modelContextUsed={modelContextUsed}
                        personas={personas}
                        activePersonaId={activePersonaId}
                        onPersonaChange={handlePersonaChange}
                        onManagePersonas={() => setPersonasDialogOpen(true)}
                        queuedCount={queuedCount}
                      />
                    </div>
                  </div>
                )}
              </div>

              {hasActiveConversation && (
                <AgentComposer
                  agentMode={agentMode}
                  onModeChange={setAgentMode}
                  onSend={handleSend}
                  onStop={handleStop}
                  isRunning={isRunning}
                  disabled={!hasModels || !agentReady}
                  placeholder={
                    isRunning
                      ? 'Keep typing to queue follow-up…'
                      : modelsLoading || (!hasModels && !agentReady)
                      ? 'Getting your models ready…'
                      : !hasModels
                      ? 'No models yet — open the Model Library to add one'
                      : !agentReady
                      ? 'Loading agent…'
                      : 'Ask for follow-up changes'
                  }
                  selectedModel={selectedModel}
                  categorizedModels={categorizedModels}
                  onModelChange={setSelectedModel}
                  projectName={projectName}
                  branchName={branchName ?? undefined}
                  workspaceRoot={workspaceRoot ?? ''}
                  onCompact={() => { void agentPanelRef.current?.compactContext?.(); }}
                  onOpenMcp={handleOpenPlugins}
                  onBranchChange={handleBranchChange}
                  hasMessages={hasActiveConversation}
                  messages={activeSessionMessages}
                  modelContextUsed={modelContextUsed}
                  personas={personas}
                  activePersonaId={activePersonaId}
                  onPersonaChange={handlePersonaChange}
                  onManagePersonas={() => setPersonasDialogOpen(true)}
                  queuedCount={queuedCount}
                />
              )}
            </div>
          )}
          {showTerminal && (
            <div style={{ height: terminalHeight }} className="flex-shrink-0 border-t border-[rgba(250,249,245,0.04)] relative">
              <div
                className="absolute top-0 left-0 right-0 h-1.5 cursor-ns-resize hover:bg-[rgba(193,95,60,0.5)] z-20 transition-colors group"
                onPointerDown={handleTerminalResize}
              >
                <div className="absolute top-0 left-1/2 -translate-x-1/2 w-8 h-0.5 mt-0.5 bg-[rgba(250,249,245,0.08)] group-hover:bg-[rgba(250,249,245,0.2)] transition-colors rounded-full" />
              </div>
              <TerminalPanel workspaceRoot={workspaceRoot ?? ''} visible={showTerminal} />
            </div>
          )}
        </div>
        {!mcpPageOpen && rightPanelOpen && (
          <div 
            className="flex-shrink-0 h-full min-h-0 min-w-0 overflow-hidden overflow-x-hidden bg-[#111110] border-l border-[rgba(250,249,245,0.05)] relative flex"
            style={{ width: inspectorWidth }}
          >
            <div
              className="absolute left-0 top-0 bottom-0 w-1 cursor-ew-resize hover:bg-[rgba(193,95,60,0.5)] z-10 transition-colors"
              onPointerDown={handleInspectorResize}
            />
            <div className="flex-1 min-w-0 min-h-0 h-full flex flex-col overflow-hidden">
              <AgentInspector
                selectedModel={selectedModel}
                view={inspectorView}
                workspaceRoot={workspaceRoot ?? ''}
                pendingEdits={pendingEdits}
                turnChanges={turnChanges}
                branchName={branchName ?? undefined}
                contextFiles={contextFiles}
                onRemoveContextFile={handleRemoveContextFile}
                onAddContextFile={handleAddContextFile}
                onViewChange={setInspectorView}
                onClose={handleToggleRightPanel}
                onRejectEdit={handleRejectEdit}
                onUndoAll={handleUndoAll}
                onRefreshEdits={() => {
                  const edits = agentPanelRef.current?.getAllEdits?.();
                  if (edits) setPendingEdits(edits);
                }}
                planRefreshKey={planRefreshKey}
                gitRefreshKey={gitRefreshKey}
                commandHistory={commandHistory}
                commandBadgeCount={commandBadgeCount}
                onClearCommandBadge={() => setCommandBadgeCount(0)}
                onOpenGitDiff={handleOpenGitDiff}
                plan={livePlan}
                // Effective (user + persona-merged) set so the SkillsPanel
                // toggle display matches what the agent actually loads — with
                // an active persona disabling a skill, the panel must show it
                // off, not raw user-only ids.
                disabledSkillIds={effectiveDisabledSkillIds}
                onDisabledSkillsChange={persistDisabledSkillIds}
                skillRefreshKey={skillRefreshKey}
                // Raw id (may be a `temp-` draft id) on purpose: passing null
                // made listSubagentActivities() fall back to "every session",
                // so a fresh chat showed subagent cards from other chats.
                activeSessionId={activeSessionId || null}
                onBrowseGlobalSkills={handleBrowseSkills}
                onNewSkill={() => setNewSkillOpen(true)}
                onOpenMcpPage={handleOpenPlugins}
                mcpRefreshKey={mcpRefreshKey}
              />
            </div>
          </div>
        )}
      </div>

      <SkillsBrowseDialog
        workspaceRoot={workspaceRoot ?? ''}
        open={skillBrowseOpen}
        onClose={() => {
          setSkillBrowseOpen(false);
          setHighlightedSkillId(null);
        }}
        onNewSkill={() => {
          // Stack New Skill above browse (higher z-index). Keep browse open
          // underneath so the catalog reloads with the new skill.
          setNewSkillOpen(true);
        }}
        onAdded={bumpSkillRefresh}
        refreshKey={globalSkillCatalogKey}
        highlightId={highlightedSkillId}
      />

      <NewSkillDialog
        workspaceRoot={workspaceRoot ?? ''}
        open={newSkillOpen}
        defaultScope="global"
        onClose={() => setNewSkillOpen(false)}
        onCreated={(skillId, scope) => {
          bumpSkillRefresh();
          setHighlightedSkillId(skillId);
          // Keep browse open so the new skill appears in the global catalog.
          setSkillBrowseOpen(true);
          // Project skills also show in the right-hand Skills panel.
          if (scope === 'project') {
            setRightPanelOpen(true);
            setInspectorView({ type: 'skills' });
          } else {
            // Global skills are agent-wide; still surface project panel so toggles work after add.
            setRightPanelOpen(true);
            setInspectorView({ type: 'skills' });
          }
        }}
      />

      <PersonasDialog
        open={personasDialogOpen}
        personas={personas}
        onSave={handleSavePersonas}
        onClose={() => setPersonasDialogOpen(false)}
      />
    </div>
  );
}
