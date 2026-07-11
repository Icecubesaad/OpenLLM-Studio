import { useState, useCallback, useEffect, useRef, useMemo } from 'react';
import { SessionSidebar, type AgentMode } from './SessionSidebar';
import { AgentWorkspace } from './AgentWorkspace';
import { AgentComposer } from './AgentComposer';
import { AgentChatPanel, type AgentChatPanelHandle, type AgentToolEvent } from '../CodingWindow/AgentChatPanel';
import { AgentInspector } from './AgentInspector';
import type { InspectorView } from '../../lib/coding/types';
import { TerminalPanel } from '../CodingWindow/TerminalPanel';
import { useAppStore } from '../../store/appStore';
import { openFolderDialog, openFileDialog, runGitCommand } from '../../lib/coding/tauri';
import type { CategorizedModels } from '../../hooks/useCloudModels';
import type { PendingEdit, ChatSession, CommandHistoryItem } from '../../lib/coding/types';
import { AgentPhase, PHASE_LABELS } from '../../lib/coding/agentState';
import type { PlanState } from '../../lib/coding/agentRunner';
import { listAgentSessions, listProjects, upsertProject, renameAgentSession, deleteAgentSession, deleteProject, saveAgentMessage } from '../../lib/coding/tauri';
import type { Project } from '../../lib/coding/tauri';
import { McpPage } from '../CodingWindow/McpPage';
import { SkillsBrowseDialog } from './SkillsBrowseDialog';
import { NewSkillDialog } from './NewSkillDialog';
import {
  loadSkillsConfig,
  saveSkillsConfig,
} from '../../lib/coding/skillsConfig';
import { clearAgentPrepCache } from '../../lib/coding/agentPrepCache';

interface AgentTabProps {
  workspaceRoot: string | null;
  categorizedModels: CategorizedModels;
}

function normalizeRoot(root: string | null): string | null {
  if (!root) return null;
  let normalized = root.replace(/\\/g, '/').replace(/\/+$/, '');
  // Lowercase the entire path: Windows filesystem paths are case-insensitive,
  // and OneDrive/backend canonicalization can yield different casing, which
  // previously let the same project appear twice (duplicate highlighted tabs).
  normalized = normalized.toLowerCase();
  return normalized || root;
}

function dedupeProjects(projects: Project[]): Project[] {
  const seen = new Set<string>();
  const result: Project[] = [];
  for (const p of projects) {
    const root = normalizeRoot(p.workspace_root);
    if (!root || seen.has(root.toLowerCase())) continue;
    seen.add(root.toLowerCase());
    result.push({ ...p, workspace_root: root });
  }
  return result;
}

// Per-project pinned context files, persisted to localStorage so they survive
// project switches AND app restarts (previously a single global array that
// leaked across projects and was lost on reload).
const PROJECT_CONTEXT_KEY = 'openllm.projectContextFiles.v1';
type ProjectContextMap = Record<string, string[]>;
function loadProjectContextMap(): ProjectContextMap {
  try {
    const raw = localStorage.getItem(PROJECT_CONTEXT_KEY);
    return raw ? (JSON.parse(raw) as ProjectContextMap) : {};
  } catch {
    return {};
  }
}
function saveProjectContextMap(map: ProjectContextMap) {
  try {
    localStorage.setItem(PROJECT_CONTEXT_KEY, JSON.stringify(map));
  } catch {
    /* storage unavailable — fall back to in-memory only */
  }
}

export function AgentTab({ workspaceRoot: rawWorkspaceRoot, categorizedModels }: AgentTabProps) {
  const workspaceRoot = normalizeRoot(rawWorkspaceRoot);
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
  // AgentTab owns the session list for the current workspace so we can
  // coordinate loads, prevent stale loads from overwriting mutations, and
  // propagate child-panel mutations back to the DB.
  const [sessions, setSessions] = useState<ChatSession[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string>('');
  const [projects, setProjects] = useState<Project[]>([]);
  const [showTerminal, setShowTerminal] = useState(false);
  const terminalHeight = 220;
  const pendingEdits = useAppStore((s) => s.pendingAgentEdits);
  const setPendingEdits = useAppStore((s) => s.setPendingAgentEdits);
  const [isRunning, setIsRunning] = useState(false);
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
  const [rightPanelOpen, setRightPanelOpen] = useState(true);
  const [chatLoading, setChatLoading] = useState(false);
  const [hasActiveConversation, setHasActiveConversation] = useState(false);
  const [mcpPageOpen, setMcpPageOpen] = useState(false);
  const [disabledSkillIds, setDisabledSkillIds] = useState<string[]>([]);
  // Durable disable: seed from .openllm/skills.json on project open.
  useEffect(() => {
    if (!workspaceRoot) return;
    let cancelled = false;
    loadSkillsConfig(workspaceRoot)
      .then((cfg) => {
        if (!cancelled) setDisabledSkillIds(cfg.disabled);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [workspaceRoot]);
  const [planRefreshKey, setPlanRefreshKey] = useState(0);
  const [gitRefreshKey, setGitRefreshKey] = useState(0);
  const [livePlan, setLivePlan] = useState<PlanState | null>(null);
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

  // Ref to capture latest selectedModel without triggering session reload.
  const selectedModelRef = useRef(selectedModel);
  useEffect(() => { selectedModelRef.current = selectedModel; }, [selectedModel]);

  const [approvalMode, setApprovalMode] = useState<'ask' | 'auto' | 'readonly'>('ask');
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
    return ids;
  }, [categorizedModels]);

  // Active session's message history — feeds the composer's context-usage dial.
  const activeSessionMessages = useMemo(
    () => sessions.find((s) => s.id === activeSessionId)?.messages ?? [],
    [sessions, activeSessionId]
  );

  const hasModels = allModelIds.length > 0;

  // If the persisted model selection is not actually available (no API key,
  // model uninstalled, etc.), fall back to the first available model so the
  // composer is never stuck with an invalid selection.
  useEffect(() => {
    if (hasModels && !allModelIds.includes(selectedModel)) {
      setSelectedModel(allModelIds[0]);
    }
  }, [hasModels, allModelIds, selectedModel]);


  const agentPanelRef = useRef<AgentChatPanelHandle>(null);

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
        for (const p of normalizedProjects) {
          try {
            const sessions = await listAgentSessions(p.workspace_root);
            sessionsMap.set(p.workspace_root, sessions.map((s) => ({
              id: s.id,
              title: s.title,
              messages: [],
              modelName: s.model_name,
              createdAt: s.created_at,
              lastActiveAt: s.updated_at,
            })));
          } catch (e) {
            // Ignore failure for individual project
          }
        }
        setProjectSessions(sessionsMap);
      }
    } catch {
      setProjects([]);
    } finally {
      loadingProjectsRef.current = false;
      setIsLoadingProjects(false);
    }
  }, []);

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
          setActiveSessionId(temp.id);
          emptySessionIdsRef.current.set(workspaceRoot, new Set([temp.id]));
          return;
        }
        const loaded: ChatSession[] = dbSessions.map((s) => ({
          id: s.id,
          title: s.title,
          messages: [],
          modelName: s.model_name,
          createdAt: s.created_at,
          lastActiveAt: s.updated_at,
        }));
        loaded.sort((a, b) => new Date(b.lastActiveAt).getTime() - new Date(a.lastActiveAt).getTime());
        if (loadId !== sessionLoadIdRef.current) return;
        const temp = makeTemp();
        // Temp composer first (active); history follows for the sidebar.
        setSessions([temp, ...loaded]);
        setActiveSessionId(temp.id);
        emptySessionIdsRef.current.set(workspaceRoot, new Set([temp.id]));
      } catch {
        if (loadId !== sessionLoadIdRef.current) return;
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
    try {
      const selected = await openFolderDialog();
      if (selected && typeof selected === 'string') {
        // Load this project's previously-pinned context (persisted per-project),
        // instead of leaking or clearing — each project keeps its own sources.
        setContextFiles(loadProjectContextMap()[normalizeRoot(selected) ?? ''] ?? []);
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
  }, [setWorkspaceRoot, setContextFiles]);

  // Stable callback so the memoized SessionSidebar doesn't re-render on every
  // AgentTab render (an inline arrow here was breaking React.memo and forcing
  // the entire left sidebar to reconcile during agent runs).
  const handleOpenPlugins = useCallback(() => setMcpPageOpen(true), [setMcpPageOpen]);
  const [skillBrowseOpen, setSkillBrowseOpen] = useState(false);
  const [newSkillOpen, setNewSkillOpen] = useState(false);
  const handleBrowseSkills = useCallback(() => setSkillBrowseOpen(true), []);
  // Bumped whenever a skill is created/added/imported so the project
  // SkillsPanel re-discovers it. Without this, a skill authored in the same
  // workspace is written to disk but never shows up in the UI.
  const [skillRefreshKey, setSkillRefreshKey] = useState(0);
  const bumpSkillRefresh = useCallback(() => {
    setSkillRefreshKey((k) => k + 1);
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
          () => {},
        );
      }
    },
    [workspaceRoot],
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

  const handleOpenGitDiff = useCallback((path: string, oldPath?: string) => {
    setInspectorView({ type: 'diff', path, oldPath });
  }, []);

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

  // Route agent tool activity to the right inspector view (UX plan §3) and
  // accumulate read/search targets into the Sources panel (§4A).
  // Non-disruptive: only auto-switch when the user is currently on the
  // Environment overview. Otherwise increment row badges and let the user
  // decide when to open the relevant panel.
  const handleToolEvent = useCallback((event: AgentToolEvent) => {
    if (event.type === 'command') {
      const newItem: CommandHistoryItem = {
        id: crypto.randomUUID(),
        command: event.command,
        output: event.output,
        timestamp: Date.now(),
      };
      setCommandHistory((prev) => [...prev, newItem]);
      setCommandBadgeCount((c) => c + 1);
      if (inspectorView.type === 'environment') {
        setInspectorView({ type: 'command', selectedCommandId: newItem.id });
      }
    } else if (event.type === 'edit') {
      if (inspectorView.type === 'environment') {
        setInspectorView({ type: 'review' });
      }
      setGitRefreshKey((k) => k + 1);
      const planFiles = ['plan.md', 'task.md', '.openllm/plan.md', 'PLAN.md', 'TODO.md'];
      const lower = event.path.toLowerCase();
      if (planFiles.some((p) => lower.endsWith(p.toLowerCase()))) {
        setPlanRefreshKey((k) => k + 1);
      }
    } else if (event.type === 'contextFile') {
      if (!contextFilesRef.current.includes(event.path)) {
        persistContextFor(workspaceRoot, [...contextFilesRef.current, event.path]);
      }
    } else if (event.type === 'plan') {
      setPlanRefreshKey((k) => k + 1);
      if (inspectorView.type === 'environment') {
        setInspectorView({ type: 'plan' });
      }
    } else if (event.type === 'git') {
      setGitRefreshKey((k) => k + 1);
      if (inspectorView.type === 'environment') {
        setInspectorView({ type: 'git' });
      }
    } else if (event.type === 'file') {
      setGitRefreshKey((k) => k + 1);
      if (event.path && !contextFilesRef.current.includes(event.path)) {
        persistContextFor(workspaceRoot, [...contextFilesRef.current, event.path]);
      }
    }
  }, [inspectorView.type, setCommandHistory, setContextFiles, workspaceRoot]);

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
  }, [workspaceRoot, selectedModel, addToast, sessions]);

  const handleSelectProject = useCallback((root: string) => {
    // Switching to a different project: show the loading state immediately and
    // load that project's pinned sources (persisted per-project) rather than
    // leaking or wiping them. Always land on a fresh temp composer for the
    // project; real chats load in the background via the workspaceRoot effect.
    setChatLoading(true);
    setHasActiveConversation(false);
    setContextFiles(loadProjectContextMap()[normalizeRoot(root) ?? ''] ?? []);
    const cached = (projectSessions.get(root) ?? []).filter((s) => !s.id.startsWith('temp-'));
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
    setWorkspaceRoot(root);
    setActiveMainTab('agent');
  }, [setWorkspaceRoot, setActiveMainTab, projectSessions, setSessions, setActiveSessionId, setContextFiles, selectedModel]);

  const handleSelectSession = useCallback((id: string | null, root?: string) => {
    // If the chat belongs to a different project than the one currently open,
    // switch into that project first (preserving its pinned context + chat list).
    if (root && normalizeRoot(root) !== workspaceRoot) {
      handleSelectProject(root);
      // After project switch lands on a temp composer; jump to the requested chat.
      if (id) {
        setTimeout(() => {
          setActiveSessionId(id);
          setHasActiveConversation(true);
        }, 0);
      }
      return;
    }
    setChatLoading(true);
    setActiveSessionId(id ?? '');
    // Selecting a real history chat should leave the welcome hero.
    if (id && !id.startsWith('temp-')) {
      setHasActiveConversation(true);
    } else {
      setHasActiveConversation(false);
    }
  }, [workspaceRoot, handleSelectProject]);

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
    try {
      await deleteAgentSession(sessionId);
    } catch (err) {
      addToast(`Delete failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
      return;
    }
    // If the active session was deleted, switch to another (or clear).
    if (activeSessionId === sessionId) {
      if (remaining.length > 0) {
        setActiveSessionId(remaining[0].id);
      } else {
        setActiveSessionId('');
      }
    }
  }, [sessions, activeSessionId, addToast]);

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

  // Delete a project entirely: drop it from the DB, prune it from the local
  // project list + cross-project session cache, and clear its pinned context.
  // If the deleted project is the one currently open, fall back gracefully.
  const handleDeleteProject = useCallback(async (root: string) => {
    const normalized = normalizeRoot(root) ?? root;
    try {
      await deleteProject(normalized);
    } catch (err) {
      addToast(`Delete project failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
      return;
    }
    setProjects((prev) => prev.filter((p) => normalizeRoot(p.workspace_root) !== normalized));
    setProjectSessions((prev) => {
      const next = new Map(prev);
      next.delete(normalized);
      return next;
    });
    // Clear this project's pinned context (both store map + localStorage).
    const map = loadProjectContextMap();
    delete map[normalized];
    saveProjectContextMap(map);
    // If we just deleted the open project, switch back to the most recent one
    // (or to an empty state if none remain).
    if (normalizeRoot(workspaceRoot) === normalized) {
      const remaining = projects.filter((p) => normalizeRoot(p.workspace_root) !== normalized);
      if (remaining.length > 0) {
        handleSelectProject(normalizedWorkspaceRootSafe(remaining[0].workspace_root));
      } else {
        setWorkspaceRoot('');
        setSessions([]);
        setActiveSessionId('');
      }
    }
  }, [addToast, deleteProject, projects, workspaceRoot, setWorkspaceRoot, setSessions, setActiveSessionId, handleSelectProject]);

  // Small helper so the delete-fallback can reuse the same normalized-root
  // logic as handleSelectProject without re-declaring it inline.
  const normalizedWorkspaceRootSafe = (root: string) => normalizeRoot(root) ?? root;

  const handleNewSessionInProject = useCallback(async (root: string) => {
    // When switching to a *different* project, load that project's pinned
    // sources (persisted per-project); starting a new chat in the same project
    // keeps its existing pins.
    if (normalizeRoot(root) !== workspaceRoot) {
      setContextFiles(loadProjectContextMap()[normalizeRoot(root) ?? ''] ?? []);
    }
    setWorkspaceRoot(root);
    setActiveMainTab('agent');
    setHasActiveConversation(false);

    const listForRoot = projectSessions.get(root) ?? sessions;
    const existingEmpty = listForRoot.find(
      (s) => s.messages.length === 0 && s.id.startsWith('temp-'),
    );
    if (existingEmpty) {
      setActiveSessionId(existingEmpty.id);
      return;
    }

    const projectName = root.replace(/\\/g, '/').split('/').filter(Boolean).pop() || root;
    await upsertProject(normalizeRoot(root) ?? root, projectName);
    const updatedProjects = await listProjects();
    setProjects(dedupeProjects(updatedProjects));

    // Draft only — no DB session until first message is sent in this project.
    const temp: ChatSession = {
      id: `temp-${Date.now()}`,
      title: 'New Chat',
      messages: [],
      modelName: selectedModel,
      createdAt: new Date().toISOString(),
      lastActiveAt: new Date().toISOString(),
    };
    setSessions((prev) => [
      temp,
      ...prev.filter((s) => !(s.id.startsWith('temp-') && s.messages.length === 0)),
    ]);
    setActiveSessionId(temp.id);
    const projectSet = emptySessionIdsRef.current.get(root) ?? new Set<string>();
    projectSet.add(temp.id);
    emptySessionIdsRef.current.set(root, projectSet);
  }, [setWorkspaceRoot, setActiveMainTab, selectedModel, projectSessions, sessions]);

  const handleSend = useCallback((message: string, attachment?: { name: string; text: string }) => {
    agentPanelRef.current?.sendMessage?.(message, attachment);
    if (workspaceRoot && activeSessionId) {
      emptySessionIdsRef.current.get(workspaceRoot)?.delete(activeSessionId);
    }
  }, [workspaceRoot, activeSessionId]);

  const handleStop = useCallback(() => {
    agentPanelRef.current?.stop?.();
  }, []);

  const handleAcceptEdit = useCallback(async (id: string) => {
    await agentPanelRef.current?.acceptEdit(id);
    setInspectorView((prev) => (prev.type === 'diff' && 'editId' in prev && prev.editId === id ? { type: 'review' } : prev));
  }, []);

  const handleRejectEdit = useCallback(async (id: string) => {
    await agentPanelRef.current?.rejectEdit(id);
    setInspectorView((prev) => (prev.type === 'diff' && 'editId' in prev && prev.editId === id ? { type: 'review' } : prev));
  }, []);

  const handleEditsUpdate = useCallback((edits: PendingEdit[]) => {
    setPendingEdits(edits);
  }, []);

  const handleHasMessagesChange = useCallback((hasMessages: boolean) => {
    setHasActiveConversation(hasMessages);
    if (hasMessages && workspaceRoot && activeSessionId) {
      emptySessionIdsRef.current.get(workspaceRoot)?.delete(activeSessionId);
    }
  }, [workspaceRoot, activeSessionId]);

  // Stable handler: passing an inline arrow here would make AgentChatPanel's
  // `onPlanUpdate` effect re-run on every render and loop infinitely (the
  // `setPlanRefreshKey(k => k + 1)` always produces a new value).
  const handlePlanUpdate = useCallback((plan: unknown) => {
    setLivePlan(plan as PlanState | null);
    if (plan) setPlanRefreshKey((k) => k + 1);
  }, []);

  const sessionsRef = useRef(sessions);
  sessionsRef.current = sessions;

  // Receive session mutations from AgentChatPanel and persist them to the DB.
  // Because the panel runs in controlled mode, it no longer writes sessions or
  // messages itself; AgentTab is the source of truth and propagates changes.
  const handleSessionsChange = useCallback((nextSessions: ChatSession[]) => {
    // Always accept full nextSessions including messages. Streaming tokens do
    // not flow through this path (they use streamingContent), so re-renders
    // here are message-boundary events, not per-token.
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

    if (!workspaceRoot) return;
    const prevSessions = sessionsRef.current;
    for (const next of nextSessions) {
      const prev = prevSessions.find((s) => s.id === next.id);
      if (prev && next.title !== prev.title) {
        renameAgentSession(next.id, next.title).catch(() => {});
      }
      for (const msg of next.messages) {
        if (!msg.id || persistedMessageIdsRef.current.has(msg.id)) continue;
        persistedMessageIdsRef.current.add(msg.id);
        const hasStructured = msg.toolCalls || msg.toolResults || msg.pendingEdits || msg.editSummary;
        const toolCallsJson = hasStructured
          ? JSON.stringify({
              toolCalls: msg.toolCalls,
              toolResults: msg.toolResults,
              pendingEdits: msg.pendingEdits,
              editSummary: msg.editSummary,
            })
          : undefined;
        saveAgentMessage(next.id, msg.role, msg.content, toolCallsJson, {
          id: msg.id,
          createdAt: msg.createdAt,
          attachmentName: msg.attachmentName ?? null,
        }).catch((err) => {
          // Allow a later retry if the write failed.
          persistedMessageIdsRef.current.delete(msg.id);
          handleDbError(err instanceof Error ? err.message : String(err));
        });
      }
    }
  }, [workspaceRoot, handleDbError]);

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
    // Refresh the right sidebar inspector sections.
    setGitRefreshKey((k) => k + 1);
    setPlanRefreshKey((k) => k + 1);
    setSkillRefreshKey((k) => k + 1);
    // Re-sync pending edits from the live tool executor.
    const edits = agentPanelRef.current?.getAllEdits?.();
    if (edits) setPendingEdits(edits);
  }, [agentRefreshNonce, workspaceRoot]);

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


  const projectName = workspaceRoot
    ? workspaceRoot.replace(/\\/g, '/').split('/').filter(Boolean).pop() || workspaceRoot
    : 'this project';

  const chatPanel = (
    <AgentChatPanel
      ref={agentPanelRef}
      workspaceRoot={workspaceRoot}
      categorizedModels={categorizedModels}
      pendingEdits={pendingEdits}
      onAcceptEdit={handleAcceptEdit}
      onRejectEdit={handleRejectEdit}
      onEditsUpdate={handleEditsUpdate}
      onFileSelect={(path) => setInspectorView({ type: 'file', path })}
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
      activeSessionId={activeSessionId}
      onActiveSessionChange={handleSelectSession}
      sessions={sessions}
      onSessionsChange={handleSessionsChange}
      contextFiles={contextFiles}
      onDbError={handleDbError}
      disableInternalSessionLoad
      onSessionLoadChange={setChatLoading}
      onHasMessagesChange={handleHasMessagesChange}
      onToggleRightPanel={handleToggleRightPanel}
      approvalMode={approvalMode}
      onReady={setAgentReady}
      onToolEvent={handleToolEvent}
      onPhaseChange={setAgentPhase}
      onPlanUpdate={handlePlanUpdate}
      disabledSkillIds={disabledSkillIds}
      onOpenInspectorView={setInspectorView}
    />
  );

  return (
    <div className="relative flex-1 flex flex-col min-h-0 bg-[#0e0e0d]">
      <div className="flex-1 flex min-h-0 overflow-hidden">
        <SessionSidebar
          workspaceRoot={workspaceRoot}
          sessions={sessions.filter((s) => !s.id.startsWith('temp-'))}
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
          isLoadingProjects={isLoadingProjects}
        />
        <div className="flex-1 flex flex-col min-w-0">
          {mcpPageOpen ? (
            <div className="flex-1 min-w-0 flex flex-col overflow-hidden">
              <McpPage onClose={() => setMcpPageOpen(false)} initialTab="installed" />
            </div>
          ) : (
            <>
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
                {chatLoading && (
                  <div className="absolute inset-0 z-30 flex items-center justify-center bg-[#0e0e0d]" data-testid="chat-loading-overlay">
                    <div className="flex flex-col items-center gap-3 text-[#6c6a64]">
                      <div className="w-6 h-6 border-2 border-[#C15F3C] border-t-transparent rounded-full animate-spin" />
                      <p className="text-sm">Loading conversation…</p>
                    </div>
                  </div>
                )}
                
                {/* ─── Floating Top-Right Toggles (Cursor/VS Code style) ─── */}
                <div className="absolute top-3 right-4 z-20 flex items-center gap-2">
                  {isRunning && (
                    <div
                      className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[rgba(20,20,19,0.8)] backdrop-blur-md border border-[rgba(250,249,245,0.06)] text-[11px] text-[#a09d96] shadow-sm"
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
                  <div className="flex items-center bg-[rgba(20,20,19,0.8)] backdrop-blur-md border border-[rgba(250,249,245,0.06)] rounded-lg p-0.5 shadow-sm">
                    <button
                      onClick={handleToggleTerminal}
                      className={`flex items-center justify-center w-7 h-7 rounded-md transition-all duration-150 focus:outline-none ${
                        showTerminal ? 'text-[#e8e4dc] bg-[rgba(250,249,245,0.1)]' : 'text-[#6c6a64] hover:text-[#a09d96] hover:bg-[rgba(250,249,245,0.04)]'
                      }`}
                      title="Toggle Terminal (Bottom Panel)"
                    >
                      <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.5}>
                        <rect x="3" y="3" width="18" height="18" rx="2" />
                        <path strokeLinecap="round" strokeLinejoin="round" d="M3 15h18" />
                      </svg>
                    </button>
                    <button
                      onClick={handleToggleRightPanel}
                      className={`flex items-center justify-center w-7 h-7 rounded-md transition-all duration-150 focus:outline-none ${
                        rightPanelOpen ? 'text-[#e8e4dc] bg-[rgba(250,249,245,0.1)]' : 'text-[#6c6a64] hover:text-[#a09d96] hover:bg-[rgba(250,249,245,0.04)]'
                      }`}
                      title="Toggle Inspector (Right Sidebar)"
                    >
                      <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.5}>
                        <rect x="3" y="3" width="18" height="18" rx="2" />
                        <path strokeLinecap="round" strokeLinejoin="round" d="M15 3v18" />
                      </svg>
                    </button>
                  </div>
                </div>

                <div
                  className="flex-1 min-h-0 flex flex-col"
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

                      {/* Subtitle */}
                      <p className="text-center text-[14px] text-[#6c6a64] mb-10 max-w-[420px] mx-auto leading-relaxed">
                        Type a task, question, or snippet. The agent remembers the session, 
                        cites its sources, and stops to ask when unsure.
                      </p>

                      {/* Composer */}
                      <AgentComposer
                        agentMode={agentMode}
                        onModeChange={setAgentMode}
                        onSend={handleSend}
                        onStop={handleStop}
                        isRunning={isRunning}
                        disabled={!hasModels || !agentReady}
                        placeholder={
                          !hasModels
                            ? 'No models available — add an API key or install a local model'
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
                        approvalMode={approvalMode}
                        onApprovalModeChange={setApprovalMode}
                        onBranchChange={setBranchName}
                        hasMessages={hasActiveConversation}
                        variant="inline"
                        messages={activeSessionMessages}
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
                    !hasModels
                      ? 'No models available — add an API key or install a local model'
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
                  approvalMode={approvalMode}
                  onApprovalModeChange={setApprovalMode}
                  onBranchChange={setBranchName}
                  hasMessages={hasActiveConversation}
                  messages={activeSessionMessages}
                />
              )}
            </>
          )}
          {showTerminal && (
            <div style={{ height: terminalHeight }} className="flex-shrink-0 border-t border-[rgba(250,249,245,0.04)]">
              <TerminalPanel workspaceRoot={workspaceRoot ?? ''} visible={showTerminal} />
            </div>
          )}
        </div>
        {!mcpPageOpen && rightPanelOpen && (
          <div 
            className="flex-shrink-0 h-full min-h-0 overflow-hidden bg-[#111110] border-l border-[rgba(250,249,245,0.05)] relative flex"
            style={{ width: inspectorWidth }}
          >
            <div
              className="absolute left-0 top-0 bottom-0 w-1 cursor-ew-resize hover:bg-[rgba(193,95,60,0.5)] z-10 transition-colors"
              onPointerDown={handleInspectorResize}
            />
            <div className="flex-1 min-w-0">
              <AgentInspector
                view={inspectorView}
                workspaceRoot={workspaceRoot ?? ''}
                pendingEdits={pendingEdits}
                branchName={branchName ?? undefined}
                contextFiles={contextFiles}
                onRemoveContextFile={handleRemoveContextFile}
                onAddContextFile={handleAddContextFile}
                onViewChange={setInspectorView}
                onClose={handleToggleRightPanel}
                onAcceptEdit={handleAcceptEdit}
                onRejectEdit={handleRejectEdit}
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
                agentMode={agentMode}
                disabledSkillIds={disabledSkillIds}
                onDisabledSkillsChange={persistDisabledSkillIds}
                skillRefreshKey={skillRefreshKey}
              />
            </div>
          </div>
        )}
      </div>

      <SkillsBrowseDialog
        workspaceRoot={workspaceRoot ?? ''}
        open={skillBrowseOpen}
        onClose={() => setSkillBrowseOpen(false)}
        onNewSkill={() => {
          // Stack New Skill above browse (higher z-index). Keep browse open
          // underneath so "Done" still returns to the catalog.
          setNewSkillOpen(true);
        }}
        onAdded={bumpSkillRefresh}
      />

      <NewSkillDialog
        workspaceRoot={workspaceRoot ?? ''}
        open={newSkillOpen}
        onClose={() => setNewSkillOpen(false)}
        onCreated={(skillId) => {
          bumpSkillRefresh();
          // Leave browse open so the user sees the project skills panel refresh
          // path; catalog list is global so we only refresh project discovery.
          void skillId;
        }}
      />
    </div>
  );
}
