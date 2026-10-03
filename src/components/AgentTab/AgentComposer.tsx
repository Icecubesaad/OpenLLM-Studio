import React, { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import type { CategorizedModels } from '../../hooks/useCloudModels';
import type { AgentMessage } from '../../lib/coding/types';
import { runGitCommand } from '../../lib/coding/tauri';
import { parseGitBranch } from '../../lib/coding/gitTools';
import { logFlow } from '../../lib/coding/tauri';
import {
  detectMentionTrigger,
  expandMentions,
  fetchMentionSuggestions,
  insertMention,
  invalidateMentionCache,
  type MentionSuggestion,
} from '../../lib/coding/mentions';
import { listen } from '@tauri-apps/api/event';
import { getContextBudget } from '../../lib/coding/contextBudget';
import { useAppStore } from '../../store/appStore';
import { globSearch, searchCode, lspWorkspaceSymbols } from '../../lib/coding/tauri';
import { readAttachmentFile, readImageAttachment, isImageFile, ATTACHMENT_ACCEPT, type ChatAttachment } from '../../lib/attachments';
import { formatTokens } from './ContextDial';
import { loadAgentSkills, type Skill } from '../../lib/coding/skills';
import type { AgentPersona } from '../../lib/coding/personas';
import { FAST_SKILL_PATTERNS } from '../../lib/coding/agentPrepCache';
import { mcpListServers, type McpServerStatus } from '../../lib/coding/tauri';

export type AgentMode = 'plan' | 'build' | 'auto';

interface AgentComposerProps {
  agentMode: AgentMode;
  onModeChange: (mode: AgentMode) => void;
  onSend: (message: string, attachment?: ChatAttachment) => void;
  onStop?: () => void;
  disabled?: boolean;
  isRunning?: boolean;
  placeholder?: string;
  selectedModel: string;
  categorizedModels: CategorizedModels;
  onModelChange: (model: string) => void;
  projectName?: string;
  branchName?: string;
  workspaceRoot?: string;
  variant?: 'docked' | 'inline';
  onCompact?: () => void;
  /** Open MCP plugins page (/mcp). */
  onOpenMcp?: () => void;
  /** @deprecated use workspaceRoot + onBranchChange for the branch dropdown */
  onBranchClick?: () => void;
  onBranchChange?: (branch: string) => void;
  showTerminal?: boolean;
  onToggleTerminal?: () => void;
  hasMessages?: boolean;
  /** Conversation history, used to estimate live context usage for the dial. */
  messages?: AgentMessage[];
  /**
   * When set (e.g. after /compact), dial uses this model-facing token count
   * instead of summing the full visible transcript.
   */
  modelContextUsed?: number | null;
  /** Available agent personas (GPT-style presets). */
  personas?: AgentPersona[];
  /** Currently active persona id, or null when none. */
  activePersonaId?: string | null;
  /** Select/deselect a persona. */
  onPersonaChange?: (personaId: string | null) => void;
  /** Open the manage-personas dialog. */
  onManagePersonas?: () => void;
  /** Queued follow-up count while the agent is running (ZCode-style hint). */
  queuedCount?: number;
}

const SLASH_COMMANDS: Array<{ id: string; label: string }> = [
  { id: '/mcp', label: 'MCP servers' },
  { id: '/skills', label: 'Skills' },
  { id: '/plan', label: 'Plan mode' },
  { id: '/build', label: 'Build mode' },
  { id: '/auto', label: 'Auto mode' },
  { id: '/lsp on', label: 'LSP on' },
  { id: '/lsp off', label: 'LSP off' },
  { id: '/lsp status', label: 'LSP status' },
  { id: '/help', label: 'Help' },
];

const DEFAULT_MODEL = '5.5 Medium';

export function AgentComposer({
  onSend,
  onStop,
  disabled,
  isRunning,
  placeholder = 'Do anything',
  selectedModel,
  categorizedModels,
  onModelChange,
  projectName = 'this project',
  branchName = 'main',
  workspaceRoot,
  variant = 'docked',
  agentMode,
  onModeChange,
  onCompact,
  onOpenMcp,
  onBranchClick,
  onBranchChange,
  showTerminal,
  onToggleTerminal,
  hasMessages,
  messages,
  modelContextUsed = null,
  personas,
  activePersonaId = null,
  onPersonaChange,
  onManagePersonas,
  queuedCount = 0,
}: AgentComposerProps) {
  const [text, setText] = useState('');
  const [modelDropdownOpen, setModelDropdownOpen] = useState(false);
  const [personaDropdownOpen, setPersonaDropdownOpen] = useState(false);
  const [modeDropdownOpen, setModeDropdownOpen] = useState(false);
  const [branchDropdownOpen, setBranchDropdownOpen] = useState(false);
  const [branches, setBranches] = useState<string[]>([]);
  const [branchLoading, setBranchLoading] = useState(false);
  const [branchError, setBranchError] = useState<string | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const modelDropdownRef = useRef<HTMLDivElement>(null);
  const personaDropdownRef = useRef<HTMLDivElement>(null);
  const modeDropdownRef = useRef<HTMLDivElement>(null);
  const branchDropdownRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [attachment, setAttachment] = useState<ChatAttachment | null>(null);
  const [attaching, setAttaching] = useState(false);
  const [attachError, setAttachError] = useState<string | null>(null);
  const [mentionQuery, setMentionQuery] = useState<string | null>(null);
  const [mentionResults, setMentionResults] = useState<MentionSuggestion[]>([]);
  const [mentionIndex, setMentionIndex] = useState(0);

  const [slashQuery, setSlashQuery] = useState<string | null>(null);
  const [slashIndex, setSlashIndex] = useState(0);

  const [skillQuery, setSkillQuery] = useState<string | null>(null);
  const [skillIndex, setSkillIndex] = useState(0);
  const [availableSkills, setAvailableSkills] = useState<Skill[]>([]);
  const [mcpQuery, setMcpQuery] = useState<string | null>(null);
  const [mcpIndex, setMcpIndex] = useState(0);
  const [availableMcps, setAvailableMcps] = useState<McpServerStatus[]>([]);

  useEffect(() => {
    if (!workspaceRoot) return;
    let cancelled = false;
    // We don't have disabledSkillIds in AgentComposer, so we just load all skills
    loadAgentSkills({ workspaceRoot, patterns: FAST_SKILL_PATTERNS })
      .then(skills => {
        if (!cancelled) setAvailableSkills(skills);
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [workspaceRoot, skillQuery !== null]);

  // Slash menu = fixed meta commands + every discovered skill, so users can
  // pick a skill directly from the / menu (Codex-style skill listing).
  const slashMenuEntries = useMemo(() => {
    const skillEntries = availableSkills.map((s) => ({
      id: `/skills ${s.name}`,
      label: s.description || s.id,
      skillId: s.id,
    }));
    return [...SLASH_COMMANDS, ...skillEntries];
  }, [availableSkills]);

  // Route a slash-menu selection: skill entries insert /skills "<id>", meta
  // commands go through the existing command handler.
  const applySlashEntry = (entry: { id: string; label: string; skillId?: string }) => {
    if (entry.skillId) {
      applySkill(entry.skillId);
    } else {
      applySlashCommand(entry.id);
    }
  };

  // Load installed/running MCP servers when the /mcp picker is open.
  useEffect(() => {
    if (mcpQuery === null) return;
    let cancelled = false;
    if (!workspaceRoot) return () => { cancelled = true; };
    mcpListServers(workspaceRoot)
      .then((servers) => {
        if (cancelled) return;
        // Prefer running servers first, then the rest of the configured list.
        const sorted = [...servers].sort((a, b) => {
          if (a.running === b.running) return a.name.localeCompare(b.name);
          return a.running ? -1 : 1;
        });
        setAvailableMcps(sorted);
      })
      .catch(() => {
        if (!cancelled) setAvailableMcps([]);
      });
    return () => {
      cancelled = true;
    };
  }, [mcpQuery, workspaceRoot]);

  const handleAttach = useCallback(async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setAttaching(true);
    setAttachError(null);
    try {
      // Images bypass the Rust document parser — they become base64 data URLs.
      const att = isImageFile(file) ? await readImageAttachment(file) : await readAttachmentFile(file);
      setAttachment(att);
      // Surface a soft warning when the backend returned an unreadable-note
      // instead of real content, so the user knows what the model will see.
      if (att.text.startsWith('[Attachment "') && att.text.includes('cannot extract text')) {
        setAttachError(`Cannot extract text from ${file.name} — the model will be told it is unreadable.`);
      } else if (att.text.startsWith('[Attachment "') && att.text.includes('failed to read')) {
        setAttachError(`Could not fully read ${file.name} — a note will still be sent to the model.`);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setAttachError(`Error reading ${file.name}: ${msg}`);
    } finally {
      setAttaching(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  }, []);

  // Live context-usage estimate for the dial. Rough 1 token ≈ 4 chars.
  // After /compact, parent passes modelContextUsed (model-facing size) so the
  // meter actually drops instead of still counting the full UI transcript.
  // Local models use Settings → Optimization → Context Length (num_ctx).
  // UX-04/19: message-only estimate undercounts because system + tools + rules +
  // skills + memory are injected outside the visible transcript — add a floor.
  const INJECTED_PREFIX_TOKENS = 2_500;
  const localCtx = useAppStore((s) => s.optimizationSettings?.num_ctx ?? null);
  const budget = getContextBudget(selectedModel, localCtx);
  const usedTokens = useMemo(() => {
    if (typeof modelContextUsed === 'number' && Number.isFinite(modelContextUsed)) {
      return Math.max(0, Math.round(modelContextUsed));
    }
    let total = 0;
    for (const m of messages ?? []) {
      // Compact status lines are UI-only — don't inflate the dial.
      if (
        m.role === 'assistant' &&
        (m.id.includes('compact-notice') ||
          /^Context compacted(?: for the model)?:/i.test(m.content || ''))
      ) {
        continue;
      }
      total += m.content?.length || 0;
      if (m.toolResults) {
        for (const tr of m.toolResults) {
          total += tr.content?.length || 0;
          total += JSON.stringify(tr.args || {}).length;
        }
      }
      if (m.toolCalls) total += JSON.stringify(m.toolCalls).length;
    }
    return Math.ceil(total / 4) + INJECTED_PREFIX_TOKENS;
  }, [messages, modelContextUsed]);

  useEffect(() => {
    if (textareaRef.current) {
      textareaRef.current.style.height = 'auto';
      textareaRef.current.style.height = `${Math.min(textareaRef.current.scrollHeight, 160)}px`;
    }
  }, [text]);

  useEffect(() => {
    if (!modelDropdownOpen) return;
    const handleClick = (e: MouseEvent) => {
      if (modelDropdownRef.current && !modelDropdownRef.current.contains(e.target as Node)) {
        setModelDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClick);
    return () => document.removeEventListener('mousedown', handleClick);
  }, [modelDropdownOpen]);

  useEffect(() => {
    if (!personaDropdownOpen) return;
    const handleClick = (e: MouseEvent) => {
      if (personaDropdownRef.current && !personaDropdownRef.current.contains(e.target as Node)) {
        setPersonaDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClick);
    return () => document.removeEventListener('mousedown', handleClick);
  }, [personaDropdownOpen]);

  useEffect(() => {
    if (!modeDropdownOpen) return;
    const handleClick = (e: MouseEvent) => {
      if (modeDropdownRef.current && !modeDropdownRef.current.contains(e.target as Node)) {
        setModeDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClick);
    return () => document.removeEventListener('mousedown', handleClick);
  }, [modeDropdownOpen]);

  useEffect(() => {
    if (!branchDropdownOpen) return;
    const handleClick = (e: MouseEvent) => {
      if (branchDropdownRef.current && !branchDropdownRef.current.contains(e.target as Node)) {
        setBranchDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClick);
    return () => document.removeEventListener('mousedown', handleClick);
  }, [branchDropdownOpen]);

  const loadBranches = useCallback(async () => {
    if (!workspaceRoot) return;
    setBranchLoading(true);
    setBranchError(null);
    try {
      // `git branch --format` needs git >= 2.36; older git rejects it. Fall
      // back to `branch -vv` (parsed like GitStatusCard) so the dropdown still
      // lists branches instead of silently showing "No branches found".
      let list: string[] = [];
      try {
        const output = await runGitCommand(workspaceRoot, ['branch', '--format=%(refname:short)']);
        list = output.split('\n').map((l) => l.trim()).filter(Boolean);
      } catch {
        const fallback = await runGitCommand(workspaceRoot, ['branch', '-vv']);
        list = parseGitBranch(fallback).branches.map((b) => b.name);
      }
      setBranches(list);
    } catch (err) {
      setBranches([]);
      setBranchError(err instanceof Error ? err.message : String(err));
    } finally {
      setBranchLoading(false);
    }
  }, [workspaceRoot]);

  const switchBranch = useCallback(async (name: string) => {
    if (!workspaceRoot) return;
    setBranchError(null);
    try {
      await runGitCommand(workspaceRoot, ['checkout', name]);
      onBranchChange?.(name);
      setBranchDropdownOpen(false);
    } catch (err) {
      // A checkout that fails (dirty worktree, in-progress merge, …) must not
      // look like a no-op. Keep the dropdown open and surface the git error.
      const message = err instanceof Error ? err.message : String(err);
      setBranchError(message);
    }
  }, [workspaceRoot, onBranchChange]);

  const activePersona = useMemo(
    () => (personas ?? []).find((p) => p.id === activePersonaId) ?? null,
    [personas, activePersonaId],
  );

  const selectedModelDisplayName = (() => {
    if (!selectedModel) return DEFAULT_MODEL;
    if (selectedModel === DEFAULT_MODEL) return DEFAULT_MODEL;
    if (categorizedModels.local.includes(selectedModel)) return selectedModel;
    for (const provider of ['openrouter', 'openai', 'claude', 'ninerouter'] as const) {
      const found = (categorizedModels[provider] ?? []).find((m) => m.id === selectedModel);
      if (found) return found.name || selectedModel;
    }
    return selectedModel || DEFAULT_MODEL;
  })();

  // Invalidate @-mention suggestions when the workspace file tree changes so
  // newly created files appear in autocomplete without a restart.
  const [mentionEpoch, setMentionEpoch] = useState(0);
  useEffect(() => {
    if (!workspaceRoot) return;
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    listen('workspace-changed', () => {
      invalidateMentionCache();
      setMentionResults([]);
      setMentionEpoch((n) => n + 1);
    })
      .then((fn) => {
        if (cancelled) fn();
        else unlisten = fn;
      })
      .catch(() => { /* non-tauri / desktop only */ });
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [workspaceRoot]);

  // @-mention suggestions (files / folders / symbols)
  useEffect(() => {
    if (mentionQuery === null || !workspaceRoot) {
      setMentionResults([]);
      return;
    }
    let cancelled = false;
    const q = mentionQuery.trim();
    (async () => {
      try {
        const suggestions = await fetchMentionSuggestions(q, {
          workspaceRoot,
          globSearch,
          searchCode,
          lspWorkspaceSymbols,
        });
        if (!cancelled) {
          setMentionResults(suggestions);
          setMentionIndex(0);
        }
      } catch {
        if (!cancelled) setMentionResults([]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [mentionQuery, workspaceRoot, mentionEpoch]);

  const applyMention = useCallback(
    (value: string) => {
      const ta = textareaRef.current;
      const caret = ta?.selectionStart ?? text.length;
      const next = insertMention(text, caret, value);
      setText(next);
      setMentionQuery(null);
      setMentionResults([]);
      requestAnimationFrame(() => {
        if (!ta) return;
        const pos = next.indexOf(`@${value} `);
        const end = pos >= 0 ? pos + value.length + 2 : next.length;
        ta.focus();
        ta.setSelectionRange(end, end);
      });
    },
    [text],
  );

  const handleSend = async () => {
    const trimmed = text.trim();
    const sendAttachment = attachment;
    if (!trimmed && !sendAttachment) return;
    // Clear the input synchronously so a double-click / double-Enter cannot
    // re-read the same text and fire a duplicate send. The message is already
    // captured in `trimmed`/`sendAttachment` for the async work below.
    setText('');
    setAttachment(null);

    // Bare /mcp or /skills open the picker (don't send yet).
    if (trimmed === '/mcp' || /^\/mcp\s+$/i.test(trimmed)) {
      setSlashQuery(null);
      setSkillQuery(null);
      setMcpQuery('');
      setMcpIndex(0);
      setText('/mcp ');
      return;
    }
    if (trimmed === '/skills' || /^\/skills\s+$/i.test(trimmed)) {
      setSlashQuery(null);
      setMcpQuery(null);
      setSkillQuery('');
      setSkillIndex(0);
      setText('/skills ');
      return;
    }
    // /mcp manage → full plugins page
    if (/^\/mcp\s+manage\b/i.test(trimmed)) {
      onOpenMcp?.();
      setText('');
      setSlashQuery(null);
      setMcpQuery(null);
      setSkillQuery(null);
      return;
    }

    // /compact goes through the same onSend path as normal messages so the
    // panel always receives it (onCompact alone can no-op if the ref is stale).
    let messageToSend = trimmed;
    if (trimmed === '/compact' || trimmed.startsWith('/compact ')) {
      messageToSend = '/compact';
    } else {
      // /skills "Name" ask  and  /mcp "server" ask — leave as-is for the panel
      // to expand, or expand here so both composer paths stay consistent.
      const skillMatch = trimmed.match(/^\/skills\s+"([^"]+)"\s*(.*)$/is);
      if (skillMatch) {
        const [, skillName, ask] = skillMatch;
        messageToSend = `[Using Skill: ${skillName}]\n\n${ask || 'Apply this skill.'}`;
      }
      const mcpMatch = trimmed.match(/^\/mcp\s+"([^"]+)"\s*(.*)$/is);
      if (mcpMatch) {
        const [, serverName, ask] = mcpMatch;
        messageToSend =
          `[Using MCP: ${serverName}]\n` +
          `Prefer tools from the "${serverName}" MCP server for this request.\n\n` +
          `${ask || 'List available tools from this server and wait for instructions.'}`;
      }
    }

    // A mention-expansion failure must never drop the user's message: fall
    // back to the raw text and log, instead of silently killing the send.
    let expanded = messageToSend;
    if (workspaceRoot) {
      try {
        expanded = await expandMentions(messageToSend, workspaceRoot);
      } catch (err) {
        logFlow('composer', 'mention expansion failed — sending raw text', {
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    onSend(expanded, sendAttachment ?? undefined);
    // Also poke compact path for callers that only wire onCompact.
    if (messageToSend === '/compact') {
      onCompact?.();
    }
    setMentionQuery(null);
    setMentionResults([]);
    setSlashQuery(null);
    setSkillQuery(null);
    setMcpQuery(null);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    // Slash command picker keyboard nav
    if (slashQuery !== null) {
      const slashCommands = slashMenuEntries.filter((cmd) =>
        cmd.id.includes(slashQuery.toLowerCase()) || cmd.label.toLowerCase().includes(slashQuery.toLowerCase()),
      );
      if (slashCommands.length > 0) {
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          setSlashIndex((i) => (i + 1) % slashCommands.length);
          return;
        }
        if (e.key === 'ArrowUp') {
          e.preventDefault();
          setSlashIndex((i) => (i - 1 + slashCommands.length) % slashCommands.length);
          return;
        }
        if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) {
          e.preventDefault();
          applySlashEntry(slashCommands[slashIndex] ?? slashCommands[0]);
          return;
        }
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        setSlashQuery(null);
        return;
      }
    }

    // Skills picker keyboard nav
    if (skillQuery !== null) {
      const filteredSkills = availableSkills.filter(s =>
        (s.name ?? '').toLowerCase().includes(skillQuery.toLowerCase()) ||
        (s.id ?? '').toLowerCase().includes(skillQuery.toLowerCase()),
      );
      
      if (filteredSkills.length > 0) {
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          setSkillIndex((i) => (i + 1) % filteredSkills.length);
          return;
        }
        if (e.key === 'ArrowUp') {
          e.preventDefault();
          setSkillIndex((i) => (i - 1 + filteredSkills.length) % filteredSkills.length);
          return;
        }
        if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) {
          e.preventDefault();
          applySkill(filteredSkills[skillIndex]?.id ?? filteredSkills[0].id);
          return;
        }
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        setSkillQuery(null);
        return;
      }
    }

    // MCP server picker keyboard nav (same UX as skills)
    if (mcpQuery !== null) {
      const q = mcpQuery.toLowerCase();
      const filteredMcps = availableMcps.filter(
        (s) => (s.name ?? '').toLowerCase().includes(q) || (s.transport ?? '').toLowerCase().includes(q),
      );
      if (filteredMcps.length > 0) {
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          setMcpIndex((i) => (i + 1) % filteredMcps.length);
          return;
        }
        if (e.key === 'ArrowUp') {
          e.preventDefault();
          setMcpIndex((i) => (i - 1 + filteredMcps.length) % filteredMcps.length);
          return;
        }
        if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) {
          e.preventDefault();
          applyMcp(filteredMcps[mcpIndex]?.name ?? filteredMcps[0].name);
          return;
        }
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        setMcpQuery(null);
        return;
      }
    }

    if (mentionQuery !== null && mentionResults.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setMentionIndex((i) => (i + 1) % mentionResults.length);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setMentionIndex((i) => (i - 1 + mentionResults.length) % mentionResults.length);
        return;
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        applyMention(mentionResults[mentionIndex]?.value ?? mentionResults[0].value);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        setMentionQuery(null);
        setMentionResults([]);
        return;
      }
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void handleSend();
    }
    // Codex parity: Esc stops a running agent (only when no picker is open —
    // those consume Esc above). Mirrors AgentChatPanel's own textarea behavior.
    if (
      e.key === 'Escape' &&
      isRunning &&
      slashQuery === null &&
      skillQuery === null &&
      mcpQuery === null &&
      mentionQuery === null
    ) {
      e.preventDefault();
      onStop?.();
    }
  };

  const applySlashCommand = (cmd: string) => {
    if (cmd === '/plan' || cmd === '/build' || cmd === '/auto') {
      const newMode = cmd.substring(1) as AgentMode;
      onModeChange(newMode);
      setText('');
      setSlashQuery(null);
      setSkillQuery(null);
      setMcpQuery(null);
      return;
    }
    if (cmd === '/compact') {
      // Fire immediately through the same path as typing /compact + Enter.
      setText('');
      setSlashQuery(null);
      setSkillQuery(null);
      setMcpQuery(null);
      onSend('/compact');
      onCompact?.();
      return;
    }
    if (cmd === '/mcp') {
      setText('/mcp ');
      setSlashQuery(null);
      setSkillQuery(null);
      setMcpQuery('');
      setMcpIndex(0);
      return;
    }

    const ta = textareaRef.current;
    const caret = ta?.selectionStart ?? text.length;
    const before = text.slice(0, caret);
    const after = text.slice(caret);

    const replaced = before.replace(/(^|\s)\/[a-z-]*$/i, '$1' + cmd + ' ');
    const next = replaced + after;

    setText(next);
    setSlashQuery(null);

    if (cmd === '/skills') {
      setSkillQuery('');
      setSkillIndex(0);
      setMcpQuery(null);
    } else {
      setSkillQuery(null);
      setMcpQuery(null);
    }

    requestAnimationFrame(() => {
      if (ta) {
        ta.style.height = 'auto';
        ta.style.height = `${Math.min(ta.scrollHeight, 160)}px`;
        ta.focus();
        const pos = replaced.length;
        ta.setSelectionRange(pos, pos);
      }
    });
  };

  const applySkill = (skillId: string) => {
    const ta = textareaRef.current;
    const caret = ta?.selectionStart ?? text.length;
    const before = text.slice(0, caret);
    const after = text.slice(caret);

    // Replace either an existing `/skills <query>` or a bare trailing slash
    // token (`/`, `/partial`) with the fully-qualified `/skills "<id>" `. The
    // second replace only fires when the first left a bare token behind.
    const replaced = before
      .replace(/\/skills\s+[a-z0-9\s-]*$/i, `/skills "${skillId}" `)
      .replace(/(^|\s)\/[a-z-]*$/i, `$1/skills "${skillId}" `);
    const next = replaced + after;
    
    setText(next);
    setSkillQuery(null);
    
    requestAnimationFrame(() => {
      if (ta) {
        ta.style.height = 'auto';
        ta.style.height = `${Math.min(ta.scrollHeight, 160)}px`;
        ta.focus();
        const pos = replaced.length;
        ta.setSelectionRange(pos, pos);
      }
    });
  };

  const applyMcp = (serverName: string) => {
    const ta = textareaRef.current;
    const caret = ta?.selectionStart ?? text.length;
    const before = text.slice(0, caret);
    const after = text.slice(caret);

    const replaced = before.replace(
      /\/mcp\s+(?:"[^"]*"\s*)?[a-z0-9_.:\-]*$/i,
      `/mcp "${serverName}" `,
    );
    // If replace didn't match (e.g. bare /mcp), force the pattern.
    const next = replaced === before ? `/mcp "${serverName}" ` + after : replaced + after;

    setText(next);
    setMcpQuery(null);

    requestAnimationFrame(() => {
      if (ta) {
        ta.style.height = 'auto';
        ta.style.height = `${Math.min(ta.scrollHeight, 160)}px`;
        ta.focus();
        const pos = next.length - after.length;
        ta.setSelectionRange(pos, pos);
      }
    });
  };

  const handleTextChange = (value: string) => {
    setText(value);
    // NOTE: During onChange, React hasn't re-rendered yet, so
    // textareaRef.current.selectionStart still points at the OLD value.
    // We must use value.length as the caret position for the new text.
    const caret = value.length;
    const trigger = detectMentionTrigger(value, caret);
    setMentionQuery(trigger);

    if (!trigger) {
      const before = value.slice(0, caret);
      // Detect "/skills <query>" pattern (anywhere in the line)
      const matchSkill = before.match(/\/skills\s+([a-z0-9\s-]*)$/i);
      // Detect "/mcp <query>" (not yet quoted)
      const matchMcp = before.match(/\/mcp\s+([a-z0-9_.:\-]*)$/i);
      // Detect "/" or "/partial" at the end of input
      const matchSlash = before.match(/(^|\s)\/([a-z-]*)$/i);
      
      if (matchSkill) {
        setSlashQuery(null);
        setMcpQuery(null);
        setSkillQuery(matchSkill[1].toLowerCase());
        setSkillIndex(0);
      } else if (matchMcp && !before.match(/\/mcp\s+"/i)) {
        setSlashQuery(null);
        setSkillQuery(null);
        setMcpQuery(matchMcp[1].toLowerCase());
        setMcpIndex(0);
      } else if (matchSlash) {
        setSlashQuery(matchSlash[2].toLowerCase());
        setSlashIndex(0);
        setSkillQuery(null);
        setMcpQuery(null);
      } else {
        setSlashQuery(null);
        setSkillQuery(null);
        setMcpQuery(null);
      }
    } else {
      setSlashQuery(null);
      setSkillQuery(null);
      setMcpQuery(null);
    }
  };

  const composerContent = (
    <>
      {/* Main input box — single calm surface; all state lives in the footer row */}
        <div className={`rounded-xl transition-colors duration-150 ${
          variant === 'inline'
            ? 'bg-[#0f161d] border border-white/[0.07] focus-within:border-white/[0.14]'
            : 'bg-[#0f161d]'
        }`}>
          <div className={`relative p-4 pb-2 ${hasMessages ? 'pr-12' : ''}`}>
            <textarea
              ref={textareaRef}
              value={text}
              onChange={(e) => handleTextChange(e.target.value)}
              onKeyDown={handleKeyDown}
              disabled={disabled}
              placeholder={
                placeholder.includes('@')
                  ? placeholder
                  : `${placeholder}  (@ files/folders)`
              }
              rows={1}
              className="w-full bg-transparent text-[14px] text-[#eef3f8] placeholder-[#3e4a59] resize-none outline-none border-none focus:ring-0 min-h-[28px] max-h-[160px] leading-relaxed"
            />
            {/* Slash command picker — minimal, matches app chrome */}
            {slashQuery !== null && (() => {
              const filtered = slashMenuEntries.filter(
                (entry) =>
                  entry.id.includes(slashQuery.toLowerCase()) ||
                  entry.label.toLowerCase().includes(slashQuery.toLowerCase()),
              );
              if (filtered.length === 0) return null;
              return (
                <div className="absolute left-2 bottom-full mb-1.5 w-[260px] bg-[#101820] border border-[rgba(214,228,243,0.08)] rounded-lg shadow-[0_8px_24px_-8px_rgba(0,0,0,0.55)] overflow-hidden z-20 py-0.5 max-h-[260px] overflow-y-auto">
                  {filtered.map((entry, idx) => (
                    <button
                      key={entry.id}
                      type="button"
                      onClick={(e) => {
                        e.preventDefault();
                        applySlashEntry(entry);
                      }}
                      onMouseDown={(e) => {
                        e.preventDefault();
                        applySlashEntry(entry);
                      }}
                      className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 text-left transition-colors ${
                        idx === slashIndex
                          ? 'bg-[rgba(214,228,243,0.06)] text-[#eef3f8]'
                          : 'text-[#8d9cac] hover:bg-[rgba(214,228,243,0.04)] hover:text-[#d6dfe9]'
                      }`}
                    >
                      <span className="font-mono text-[12px]">{entry.id}</span>
                      <span className="text-[10px] text-[#3e4a59] truncate">{entry.label}</span>
                    </button>
                  ))}
                </div>
              );
            })()}

            {/* Skills picker dropdown */}
            {skillQuery !== null && availableSkills.length > 0 && (() => {
              const filteredSkills = availableSkills.filter(s =>
                (s.name ?? '').toLowerCase().includes(skillQuery.toLowerCase()) ||
                (s.id ?? '').toLowerCase().includes(skillQuery.toLowerCase()),
              );
              if (filteredSkills.length === 0) return null;
              return (
                <div className="absolute left-2 bottom-full mb-1 min-w-[240px] max-w-[320px] bg-[#0b1118] border border-[rgba(214,228,243,0.07)] rounded-xl shadow-2xl overflow-hidden z-20 flex flex-col max-h-[200px] overflow-y-auto">
                  {filteredSkills.map((skill, idx) => (
                    <button
                      key={skill.id}
                      type="button"
                      onClick={(e) => { e.preventDefault(); applySkill(skill.id); }}
                      onMouseDown={(e) => { e.preventDefault(); applySkill(skill.id); }}
                      className={`flex items-center gap-3 px-3 py-2 text-left text-[13px] ${
                        idx === skillIndex ? 'bg-[rgba(247,164,29,0.15)] text-[#d6dfe9]' : 'text-[#8d9cac] hover:bg-[rgba(214,228,243,0.05)]'
                      }`}
                    >
                      <div className="flex flex-col overflow-hidden">
                        <span className="font-mono text-[12px] text-[#d6dfe9] leading-tight truncate">{skill.name}</span>
                        <span className="text-[11px] text-[#627181] truncate mt-0.5">{skill.description}</span>
                      </div>
                    </button>
                  ))}
                </div>
              );
            })()}

            {/* MCP server picker — same pattern as skills */}
            {mcpQuery !== null && (() => {
              const q = mcpQuery.toLowerCase();
              const filteredMcps = availableMcps.filter(
                (s) => (s.name ?? '').toLowerCase().includes(q) || (s.transport ?? '').toLowerCase().includes(q),
              );
              return (
                <div className="absolute left-2 bottom-full mb-1 min-w-[260px] max-w-[340px] bg-[#0b1118] border border-[rgba(214,228,243,0.07)] rounded-xl shadow-2xl overflow-hidden z-20 flex flex-col max-h-[220px]">
                  <div className="px-3 py-1.5 border-b border-[rgba(214,228,243,0.06)] flex items-center justify-between">
                    <span className="text-[10px] uppercase tracking-wider text-[#627181] font-semibold">
                      MCP servers
                    </span>
                    <button
                      type="button"
                      className="text-[10px] text-[#f7a41d] hover:underline"
                      onMouseDown={(e) => {
                        e.preventDefault();
                        setMcpQuery(null);
                        setText('');
                        onOpenMcp?.();
                      }}
                    >
                      Manage…
                    </button>
                  </div>
                  <div className="overflow-y-auto max-h-[180px]">
                    {filteredMcps.length === 0 ? (
                      <div className="px-3 py-3 text-[12px] text-[#627181]">
                        {availableMcps.length === 0
                          ? 'No MCP servers configured. Open Manage to add one.'
                          : 'No match — try another name.'}
                      </div>
                    ) : (
                      filteredMcps.map((server, idx) => (
                        <button
                          key={server.name}
                          type="button"
                          onClick={(e) => {
                            e.preventDefault();
                            applyMcp(server.name);
                          }}
                          onMouseDown={(e) => {
                            e.preventDefault();
                            applyMcp(server.name);
                          }}
                          className={`w-full flex items-center gap-3 px-3 py-2 text-left text-[13px] ${
                            idx === mcpIndex
                              ? 'bg-[rgba(247,164,29,0.15)] text-[#d6dfe9]'
                              : 'text-[#8d9cac] hover:bg-[rgba(214,228,243,0.05)]'
                          }`}
                        >
                          <span
                            className={`w-1.5 h-1.5 rounded-full flex-shrink-0 ${
                              server.running ? 'bg-[#5fd3b3]' : 'bg-[#3e4a59]'
                            }`}
                            title={server.running ? 'Running' : 'Stopped'}
                          />
                          <div className="flex flex-col overflow-hidden min-w-0">
                            <span className="font-mono text-[12px] text-[#d6dfe9] leading-tight truncate">
                              {server.name}
                            </span>
                            <span className="text-[11px] text-[#627181] truncate mt-0.5">
                              {server.transport}
                              {server.tool_count > 0 ? ` · ${server.tool_count} tools` : ''}
                              {server.error ? ` · ${server.error}` : ''}
                            </span>
                          </div>
                        </button>
                      ))
                    )}
                  </div>
                </div>
              );
            })()}

            {mentionQuery !== null && mentionResults.length > 0 && (
              <ul
                className="absolute left-3 right-12 bottom-full z-30 mb-1 max-h-48 overflow-y-auto rounded-lg border border-[rgba(214,228,243,0.10)] bg-[#101820] shadow-xl py-1"
                role="listbox"
              >
                {mentionResults.map((s, i) => (
                  <li key={`${s.type}-${s.value}`}>
                    <button
                      type="button"
                      role="option"
                      aria-selected={i === mentionIndex}
                      className={`w-full text-left px-3 py-1.5 text-[12px] flex items-center gap-2 ${
                        i === mentionIndex
                          ? 'bg-[rgba(247,164,29,0.15)] text-[#d6dfe9]'
                          : 'text-[#8d9cac] hover:bg-[rgba(214,228,243,0.05)]'
                      }`}
                      onMouseDown={(ev) => {
                        ev.preventDefault();
                        applyMention(s.value);
                      }}
                    >
                      <span className="text-[10px] uppercase text-[#627181] w-12 flex-shrink-0">
                        {s.type}
                      </span>
                      <span className="font-mono truncate">@{s.value}</span>
                      {s.detail && (
                        <span className="text-[10px] text-[#3e4a59] truncate ml-auto">{s.detail}</span>
                      )}
                    </button>
                  </li>
                ))}
              </ul>
            )}

            {(attachment || attachError) && (
              <div className="mt-2 flex items-center gap-2 flex-wrap">
                {attachment && (
                  <span className="inline-flex items-center gap-1.5 px-2 py-1 rounded-md bg-[rgba(247,164,29,0.10)] text-[#d6dfe9] text-[11px] border border-[rgba(247,164,29,0.25)]">
                    {attachment.dataUrl ? (
                      <img
                        src={attachment.dataUrl}
                        alt={attachment.name}
                        className="w-5 h-5 rounded object-cover flex-shrink-0 border border-[rgba(214,228,243,0.10)]"
                      />
                    ) : (
                    <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.75}>
                      <path strokeLinecap="round" strokeLinejoin="round" d="M15.172 7l-6.586 6.586a2 2 0 102.828 2.828l6.414-6.586a4 4 0 00-5.656-5.656l-6.415 6.585a6 6 0 108.486 8.486L20.5 13" />
                    </svg>
                    )}
                    {attachment.name}
                    <button
                      type="button"
                      onClick={() => setAttachment(null)}
                      className="text-[#8d9cac] hover:text-white transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#f7a41d]"
                      title="Remove attachment"
                      aria-label="Remove attachment"
                    >
                      <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2}>
                        <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                      </svg>
                    </button>
                  </span>
                )}
                {attachError && (
                  <span className="text-[11px] text-[#E07070]">{attachError}</span>
                )}
              </div>
            )}
          </div>

          {/* Context fill — hairline meter across the top of the footer.
              Quieter than the old boxed counter; turns amber near the limit. */}
          <div className="h-px w-full bg-white/[0.04] overflow-hidden" aria-hidden="true">
            <div
              className={`h-full transition-all duration-300 ${
                usedTokens / budget > 0.85 ? 'bg-[#E07070]' : usedTokens / budget > 0.6 ? 'bg-[#e8a05a]' : 'bg-white/[0.14]'
              }`}
              style={{ width: `${Math.min(100, (usedTokens / Math.max(1, budget)) * 100)}%` }}
            />
          </div>

          {/* Footer — single calm bar: add · mode · queue hint · spacer · persona · model · ctx · send */}
          <div className={`flex items-center gap-1 px-2 py-1.5 ${
            variant === 'inline' ? '' : 'border-t border-white/[0.05]'
          }`}>
            <input
              ref={fileInputRef}
              type="file"
              accept={ATTACHMENT_ACCEPT}
              onChange={handleAttach}
              className="hidden"
              tabIndex={-1}
            />
            {/* Attach */}
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={attaching}
              className="w-7 h-7 flex items-center justify-center rounded-md text-neutral-500 hover:text-neutral-200 hover:bg-white/[0.06] transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-white/40 disabled:opacity-40"
              title={attaching ? 'Reading file…' : 'Attach file'}
              aria-label={attaching ? 'Reading file' : 'Attach file'}
            >
              {attaching ? (
                <svg className="w-3.5 h-3.5 animate-spin" fill="none" viewBox="0 0 24 24">
                  <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3" />
                  <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v4a4 4 0 00-4 4H4z" />
                </svg>
              ) : (
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.5}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M12 4v16m8-8H4" />
                </svg>
              )}
            </button>

            {/* Terminal — quiet until active */}
            {onToggleTerminal && (
              <button
                type="button"
                onClick={onToggleTerminal}
                className={`flex items-center justify-center w-7 h-7 rounded-md transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-white/40 ${
                  showTerminal
                    ? 'text-neutral-100 bg-white/[0.08]'
                    : 'text-neutral-500 hover:text-neutral-200 hover:bg-white/[0.06]'
                }`}
                title={showTerminal ? 'Hide terminal' : 'Show terminal'}
                aria-label="Toggle terminal"
              >
                <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.5}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M5 7l4 4-4 4M12 17h7" />
                </svg>
              </button>
            )}

                {/* Access mode — text-only until hover, no orange badge */}
                <div className="relative" ref={modeDropdownRef}>
                  <button
                    type="button"
                    onClick={() => setModeDropdownOpen((o) => !o)}
                    className="flex items-center gap-1 px-2 py-1 text-[11px] text-neutral-400 hover:text-neutral-100 hover:bg-white/[0.06] rounded-md transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-white/40"
                    aria-label="Agent access mode"
                    aria-expanded={modeDropdownOpen}
                    aria-haspopup="listbox"
                    title={agentMode === 'build' ? 'Full access — can read and change workspace files and run commands' : agentMode === 'plan' ? 'Plan only — writes a plan, makes no changes' : 'Autonomous — works through tasks on its own'}
                  >
                    <span>{agentMode === 'auto' ? 'Autonomous' : agentMode === 'build' ? 'Full access' : 'Plan only'}</span>
                    <svg className={`w-2.5 h-2.5 text-neutral-600 transition-transform duration-150 ${modeDropdownOpen ? 'rotate-180' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2}>
                      <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
                    </svg>
                  </button>
                  {modeDropdownOpen && (
                    <div
                      className="absolute left-0 bottom-full mb-1.5 w-52 bg-[#0f161d] border border-white/[0.09] rounded-lg shadow-xl py-1 z-20"
                      role="listbox"
                      aria-label="Agent access modes"
                    >
                      {[
                        { label: 'Full access', value: 'build' as const, desc: 'Can edit files and run commands in this project' },
                        { label: 'Plan only', value: 'plan' as const, desc: 'Writes a plan first — makes no changes' },
                        { label: 'Autonomous', value: 'auto' as const, desc: 'Works through tasks without asking' },
                      ].map(({ label, value, desc }) => (
                        <button
                          key={value}
                          type="button"
                          role="option"
                          aria-selected={agentMode === value}
                          onClick={() => {
                            onModeChange(value);
                            setModeDropdownOpen(false);
                          }}
                          className={`w-full text-left px-3 py-2 hover:bg-white/[0.05] transition-colors ${
                            agentMode === value ? 'bg-white/[0.06]' : ''
                          }`}
                        >
                          <div className={`text-[12px] ${agentMode === value ? 'text-neutral-100 font-medium' : 'text-neutral-300'}`}>{label}</div>
                          <div className="text-[11px] text-neutral-500 mt-0.5 leading-snug">{desc}</div>
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                {/* Queue hint — ZCode-style: typing while running queues instead of interrupting */}
                {isRunning && (
                  <span className="hidden sm:inline-flex items-center gap-1.5 px-2 py-1 text-[11px] text-neutral-400" title="Keep typing — Enter queues a follow-up">
                    <span className="w-1.5 h-1.5 rounded-full bg-neutral-500 animate-pulse" />
                    {queuedCount > 0 ? `${queuedCount} queued` : 'Queue follow-up'}
                  </span>
                )}

                <div className="flex-1" />

                {/* Persona — quiet icon until a persona is active */}
                {onPersonaChange && (
                  <div className="relative" ref={personaDropdownRef}>
                    <button
                      type="button"
                      onClick={() => setPersonaDropdownOpen((open) => !open)}
                      className={`flex items-center gap-1 px-2 py-1 text-[11px] rounded-md transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-white/40 ${
                        activePersona
                          ? 'text-neutral-100 bg-white/[0.07]'
                          : 'text-neutral-500 hover:text-neutral-200 hover:bg-white/[0.06]'
                      }`}
                      aria-expanded={personaDropdownOpen}
                      aria-haspopup="listbox"
                      aria-label="Agent persona"
                      title={activePersona ? `Persona: ${activePersona.name}` : 'Agent persona'}
                    >
                      {activePersona ? (
                        <>
                          <span>{activePersona.emoji}</span>
                          <span className="truncate max-w-[100px]">{activePersona.name}</span>
                        </>
                      ) : (
                        <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.5}>
                          <path strokeLinecap="round" strokeLinejoin="round" d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z" />
                        </svg>
                      )}
                    </button>
                    {personaDropdownOpen && (
                      <div className="absolute right-0 bottom-full mb-1.5 w-60 max-h-72 overflow-auto bg-[#0f161d] border border-white/[0.09] rounded-lg shadow-xl py-1 z-20" role="listbox" aria-label="Agent personas">
                        {/* No-persona option */}
                        <button
                          type="button"
                          onClick={() => {
                            onPersonaChange(null);
                            setPersonaDropdownOpen(false);
                          }}
                          className={`w-full text-left px-3 py-2 text-[11px] transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-white/40 ${
                            !activePersonaId
                              ? 'bg-white/[0.07] text-neutral-100'
                              : 'text-neutral-400 hover:bg-white/[0.05] hover:text-neutral-100'
                          }`}
                          role="option"
                          aria-selected={!activePersonaId}
                        >
                          None (default behavior)
                        </button>
                        {(personas ?? []).map((persona) => (
                          <button
                            key={persona.id}
                            type="button"
                            onClick={() => {
                              onPersonaChange(persona.id);
                              setPersonaDropdownOpen(false);
                            }}
                            className={`w-full text-left px-3 py-2 transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-white/40 ${
                              persona.id === activePersonaId
                                ? 'bg-white/[0.07]'
                                : 'hover:bg-white/[0.05]'
                            }`}
                            role="option"
                            aria-selected={persona.id === activePersonaId}
                          >
                            <span className="block text-[12px] text-neutral-100 truncate">
                              {persona.emoji} {persona.name}
                            </span>
                            {persona.description && (
                              <span className="block text-[11px] text-neutral-500 truncate mt-0.5">{persona.description}</span>
                            )}
                          </button>
                        ))}
                        {onManagePersonas && (
                          <div className="border-t border-white/[0.07] mt-1 pt-1 px-1.5 pb-0.5">
                            <button
                              type="button"
                              onClick={() => {
                                setPersonaDropdownOpen(false);
                                onManagePersonas();
                              }}
                              className="w-full text-left px-2 py-1.5 text-[11px] text-neutral-300 hover:bg-white/[0.05] rounded-md transition-colors"
                            >
                              Manage personas…
                            </button>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}

                {/* Model — accessible name is the current model; the id is the tooltip */}
                <div className="relative" ref={modelDropdownRef}>
                  <button
                    type="button"
                    onClick={() => setModelDropdownOpen((open) => !open)}
                    className="flex items-center gap-1 px-2 py-1 text-[11px] text-neutral-400 hover:text-neutral-100 hover:bg-white/[0.06] rounded-md transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-white/40"
                    aria-expanded={modelDropdownOpen}
                    aria-haspopup="listbox"
                    aria-label={`Model: ${selectedModelDisplayName}`}
                    title={selectedModel || selectedModelDisplayName}
                  >
                    <span className="truncate max-w-[120px]">{selectedModelDisplayName}</span>
                    <svg className={`w-2.5 h-2.5 text-neutral-600 transition-transform duration-150 ${modelDropdownOpen ? 'rotate-180' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2}>
                      <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
                    </svg>
                  </button>
                  {modelDropdownOpen && (
                    <div
                      className="absolute right-0 bottom-full mb-1.5 w-64 max-h-72 overflow-auto bg-[#0f161d] border border-white/[0.09] rounded-lg shadow-xl py-1 z-20"
                      role="listbox"
                      aria-label="Models"
                    >
                      {categorizedModels.local.length === 0 &&
                        (categorizedModels.ninerouter?.length ?? 0) === 0 &&
                        (categorizedModels.openrouter?.length ?? 0) === 0 &&
                        (categorizedModels.openai?.length ?? 0) === 0 &&
                        (categorizedModels.claude?.length ?? 0) === 0 && (
                          <div className="px-3 py-4 text-center">
                            <p className="text-[11px] text-neutral-400 mb-3">Getting your models ready…</p>
                            <button
                              type="button"
                              onClick={() => {
                                setModelDropdownOpen(false);
                                window.dispatchEvent(new CustomEvent('navigate-to-library'));
                              }}
                              className="px-4 py-2 bg-neutral-100 hover:bg-white text-neutral-900 rounded-md text-[11px] font-medium transition-colors"
                            >
                              Browse models
                            </button>
                          </div>
                        )}
                      {categorizedModels.local.length > 0 && (
                        <div className="px-1.5 py-1">
                          <div className="px-2 py-1 text-[10px] font-medium uppercase tracking-[0.08em] text-neutral-500">On this machine</div>
                          {categorizedModels.local.map((model) => (
                            <button
                              key={model}
                              type="button"
                              onClick={() => {
                                onModelChange(model);
                                setModelDropdownOpen(false);
                              }}
                              className={`w-full text-left px-2 py-1.5 text-[12px] rounded-md transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-white/40 ${
                                model === selectedModel
                                  ? 'bg-white/[0.07] text-neutral-100'
                                  : 'text-neutral-400 hover:bg-white/[0.05] hover:text-neutral-100'
                              }`}
                              role="option"
                              aria-selected={model === selectedModel}
                              title={model}
                            >
                              {model}
                            </button>
                          ))}
                        </div>
                      )}
                      {(['ninerouter', 'openrouter', 'openai', 'claude'] as const).map((provider) =>
                        (categorizedModels[provider]?.length ?? 0) > 0 ? (
                          <div key={provider} className="px-1.5 py-1">
                            <div className="px-2 py-1 text-[10px] font-medium uppercase tracking-[0.08em] text-neutral-500">
                              {provider === 'openrouter' ? 'OpenRouter' : provider === 'openai' ? 'OpenAI' : provider === 'claude' ? 'Claude' : '9Router'}
                            </div>
                            {(categorizedModels[provider] ?? []).map((model) => (
                              <button
                                key={model.id}
                                type="button"
                                onClick={() => {
                                  onModelChange(model.id);
                                  setModelDropdownOpen(false);
                                }}
                                className={`w-full text-left px-2 py-1.5 text-[12px] rounded-md transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-white/40 ${
                                  model.id === selectedModel
                                    ? 'bg-white/[0.07] text-neutral-100'
                                    : 'text-neutral-400 hover:bg-white/[0.05] hover:text-neutral-100'
                                }`}
                                role="option"
                                aria-selected={model.id === selectedModel}
                                title={model.id}
                              >
                                <span className="block truncate">{model.name}</span>
                                <span aria-hidden="true" className="block truncate text-[10px] text-neutral-600 font-mono mt-0.5">{model.id}</span>
                              </button>
                            ))}
                          </div>
                        ) : null
                      )}
                    </div>
                  )}
                </div>

                {/* Context — number only, dial on hover */}
                <div className="hidden sm:flex items-center px-1.5 py-1 text-[10px] font-mono text-neutral-500" title={`Context: ≈${usedTokens.toLocaleString()} / ${budget.toLocaleString()} tokens (estimate)`}>
                  ≈{formatTokens(usedTokens)}
                </div>

                {/* Send / Stop */}
                {isRunning ? (
                  <button
                    onClick={onStop}
                    className="w-7 h-7 flex items-center justify-center rounded-full bg-[#E07070] text-white hover:bg-[#c95353] transition-colors shadow-sm"
                    title="Stop agent"
                    aria-label="Stop agent"
                  >
                    <svg className="w-3 h-3" fill="currentColor" viewBox="0 0 24 24">
                      <rect x="6" y="6" width="12" height="12" rx="1.5" />
                    </svg>
                  </button>
                ) : (
                  <button
                    onClick={handleSend}
                    disabled={(!text.trim() && !attachment) || disabled || isRunning}
                    title="Send message"
                    aria-label="Send message"
                    className="w-7 h-7 flex items-center justify-center rounded-full bg-[#f0ede6] text-[#090e14] hover:bg-white disabled:opacity-30 disabled:cursor-not-allowed transition-all shadow-sm font-bold"
                  >
                    <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2.5}>
                      <path strokeLinecap="round" strokeLinejoin="round" d="M5 10l7-7m0 0l7 7m-7-7v18" />
                    </svg>
                  </button>
                )}
          </div>
        </div>

        {/* Context selector chips — Codex-style */}
        {!hasMessages && (
          <div className="flex items-center gap-1.5 mt-2.5 px-0.5">
            {/* Project name is a non-interactive label by design: opening a
                different project is done from the left sidebar, not by clicking
                the composer chip (which previously popped the folder dialog). */}
            <ContextPill
              icon={
                <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.75}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M3 7v10a2 2 0 002 2h14a2 2 0 002-2V9a2 2 0 00-2-2h-6l-2-2H5a2 2 0 00-2 2z" />
                </svg>
              }
              label={projectName}
            />
            <ContextPill
              icon={
                <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.75}>
                  <rect x="2" y="3" width="20" height="14" rx="2" ry="2" />
                  <line x1="8" y1="21" x2="16" y2="21" />
                  <line x1="12" y1="17" x2="12" y2="21" />
                </svg>
              }
              label="Work locally"
            />
            {branchName && (
              <div className="relative" ref={branchDropdownRef}>
                <ContextPill
                  icon={
                    <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.75}>
                    <line x1="6" y1="3" x2="6" y2="15" />
                    <circle cx="18" cy="6" r="3" />
                    <circle cx="6" cy="18" r="3" />
                    <path strokeLinecap="round" strokeLinejoin="round" d="M18 9a9 9 0 01-9 9" />
                  </svg>
                }
                label={branchName}
                onClick={workspaceRoot ? () => {
                  if (!branchDropdownOpen) loadBranches();
                  setBranchDropdownOpen((o) => !o);
                } : onBranchClick}
              />
              {branchDropdownOpen && (
                <div className="absolute left-0 bottom-full mb-1.5 w-56 max-h-64 overflow-y-auto bg-[#0b1118] border border-[rgba(214,228,243,0.10)] rounded-xl shadow-[0_8px_32px_-8px_rgba(0,0,0,0.6)] py-1 z-20 animate-rise-in">
                  {branchLoading ? (
                    <div className="px-3 py-2 text-[11px] text-[#3e4a59]">Loading branches…</div>
                  ) : branchError ? (
                    <div className="px-3 py-2 text-[11px] text-[#E07070] break-words">
                      {branchError}
                    </div>
                  ) : branches.length === 0 ? (
                    <div className="px-3 py-2 text-[11px] text-[#3e4a59]">No branches found</div>
                  ) : (
                    branches.map((b) => (
                      <button
                        key={b}
                        type="button"
                        onClick={() => switchBranch(b)}
                        className={`w-full text-left px-3 py-1.5 text-[11px] transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#f7a41d] ${
                          b === branchName
                            ? 'bg-[rgba(247,164,29,0.10)] text-[#d6dfe9]'
                            : 'text-[#8d9cac] hover:bg-[rgba(214,228,243,0.04)] hover:text-[#d6dfe9]'
                        }`}
                      >
                        {b}
                      </button>
                    ))
                  )}
                </div>
              )}
            </div>
            )}
          </div>
        )}
      </>
  );

  if (variant === 'inline') {
    return (
      <div className="w-full max-w-[680px] mx-auto">
        {composerContent}
      </div>
    );
  }

  return (
    <div className="flex-shrink-0 px-4 py-3 bg-[#0b1118]">
      <div className="max-w-[680px] mx-auto">
        {composerContent}
      </div>
    </div>
  );
}

function ContextPill({ icon, label, onClick }: { icon: React.ReactNode; label: string; onClick?: () => void }) {
  const content = (
    <>
      <span className="text-[#627181]">{icon}</span>
      <span className="truncate max-w-[110px]">{label}</span>
      {onClick && (
        <svg className="w-2.5 h-2.5 text-[#3e4a59]" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M6 9l6 6 6-6" />
        </svg>
      )}
    </>
  );
  if (!onClick) {
    return (
      <div className="flex items-center gap-1 px-2 py-1 rounded-md bg-[rgba(214,228,243,0.03)] text-[11px] text-[#627181] border border-[rgba(214,228,243,0.04)]">
        {content}
      </div>
    );
  }
  return (
    <button
      onClick={onClick}
      className="flex items-center gap-1 px-2 py-1 rounded-md bg-[rgba(214,228,243,0.03)] text-[11px] text-[#627181] border border-[rgba(214,228,243,0.04)] transition-all duration-150 hover:text-[#8d9cac] hover:bg-[rgba(214,228,243,0.06)] hover:border-[rgba(214,228,243,0.08)] cursor-pointer focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#f7a41d]"
    >
      {content}
    </button>
  );
}
