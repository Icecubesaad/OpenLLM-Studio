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
import { EngineStrip } from './EngineStrip';
import { BorderBeam } from 'border-beam';
import { usePrefersReducedMotion } from '../brand/motion';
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
  /** Seeds the draft (e.g. a starter prompt). A new `nonce` re-applies the same text. */
  prefill?: { text: string; nonce: number } | null;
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

const DEFAULT_MODEL = 'Choose a model';

export function AgentComposer({
  onSend,
  onStop,
  disabled,
  isRunning,
  placeholder = 'Do anything',
  selectedModel,
  categorizedModels,
  onModelChange,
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
  messages,
  modelContextUsed = null,
  personas,
  activePersonaId = null,
  onPersonaChange,
  onManagePersonas,
  queuedCount = 0,
  prefill = null,
}: AgentComposerProps) {
  const reducedMotion = usePrefersReducedMotion();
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
    if (!prefill) return;
    setText(prefill.text);
    requestAnimationFrame(() => {
      const ta = textareaRef.current;
      if (!ta) return;
      ta.focus();
      ta.setSelectionRange(prefill.text.length, prefill.text.length);
    });
  }, [prefill]);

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
      {/* Main input box — single calm surface; all state lives in the footer row.
          The beam is an overlay sibling, not a wrapper: BorderBeam clips its
          children, which would cut off the slash/mention/model popovers. It runs
          only while the agent runs and is skipped for reduced motion. */}
      <div className="relative">
        <BorderBeam
          size="md"
          colorVariant="sunset"
          strength={0.7}
          active={Boolean(isRunning) && !reducedMotion}
          aria-hidden="true"
          data-testid="composer-beam"
          style={{ position: 'absolute', inset: 0, zIndex: 1, pointerEvents: 'none' }}
        >
          <div className="h-full w-full rounded-[22px]" />
        </BorderBeam>
        <div
          data-testid="agent-composer-box"
          aria-busy={Boolean(isRunning)}
          className={`rounded-[22px] border bg-[linear-gradient(180deg,#262421_0%,#1f1e1b_100%)] shadow-[inset_0_1px_0_rgba(250,249,245,0.06),0_22px_48px_-24px_rgba(0,0,0,0.8)] transition-[border-color,box-shadow] duration-150 ${
            isRunning
              ? 'border-[rgba(193,95,60,0.45)]'
              : 'border-[rgba(250,249,245,0.1)] focus-within:border-[rgba(193,95,60,0.5)] focus-within:shadow-[inset_0_1px_0_rgba(250,249,245,0.06),0_0_0_4px_rgba(193,95,60,0.1),0_22px_48px_-24px_rgba(0,0,0,0.8)]'
          }`}
        >
          <div className="relative px-5 pt-4 pb-2">
            <textarea
              ref={textareaRef}
              value={text}
              onChange={(e) => handleTextChange(e.target.value)}
              onKeyDown={handleKeyDown}
              disabled={disabled}
              placeholder={
                disabled || placeholder.includes('@')
                  ? placeholder
                  : `${placeholder}  (@ files/folders)`
              }
              rows={1}
              className="block w-full bg-transparent text-[15px] text-[#faf9f5] placeholder-[#6c6a64] resize-none outline-none border-none focus:ring-0 focus-visible:shadow-none min-h-[30px] max-h-[200px] leading-relaxed"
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
                <div className="absolute left-3 bottom-full mb-2 w-[300px] bg-[#1f1e1b] border border-[rgba(250,249,245,0.1)] rounded-2xl shadow-[0_18px_44px_-12px_rgba(0,0,0,0.75)] overflow-hidden z-20 p-1.5 max-h-[280px] overflow-y-auto">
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
                      className={`w-full flex items-center justify-between gap-3 rounded-xl px-3 py-2 text-left transition-colors ${
                        idx === slashIndex
                          ? 'bg-[rgba(193,95,60,0.15)] text-[#faf9f5]'
                          : 'text-[#c0bdb6] hover:bg-[rgba(250,249,245,0.06)] hover:text-[#faf9f5]'
                      }`}
                    >
                      <span className="font-mono text-[12.5px]">{entry.id}</span>
                      <span className="text-[11.5px] text-[#a09d96] truncate">{entry.label}</span>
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
                <div className="absolute left-3 bottom-full mb-2 min-w-[260px] max-w-[340px] bg-[#1f1e1b] border border-[rgba(250,249,245,0.1)] rounded-2xl shadow-[0_18px_44px_-12px_rgba(0,0,0,0.75)] overflow-hidden z-20 flex flex-col max-h-[220px] overflow-y-auto p-1.5">
                  {filteredSkills.map((skill, idx) => (
                    <button
                      key={skill.id}
                      type="button"
                      onClick={(e) => { e.preventDefault(); applySkill(skill.id); }}
                      onMouseDown={(e) => { e.preventDefault(); applySkill(skill.id); }}
                      className={`flex items-center gap-3 rounded-xl px-3 py-2 text-left text-[13px] ${
                        idx === skillIndex ? 'bg-[rgba(193,95,60,0.15)] text-[#faf9f5]' : 'text-[#c0bdb6] hover:bg-[rgba(250,249,245,0.06)]'
                      }`}
                    >
                      <div className="flex flex-col overflow-hidden">
                        <span className="font-mono text-[12px] text-[#e8e4dc] leading-tight truncate">{skill.name}</span>
                        <span className="text-[12px] text-[#a09d96] truncate mt-0.5">{skill.description}</span>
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
                <div className="absolute left-3 bottom-full mb-2 min-w-[280px] max-w-[360px] bg-[#1f1e1b] border border-[rgba(250,249,245,0.1)] rounded-2xl shadow-[0_18px_44px_-12px_rgba(0,0,0,0.75)] overflow-hidden z-20 flex flex-col max-h-[240px] p-1.5">
                  <div className="px-3 py-2 flex items-center justify-between">
                    <span className="text-[12px] font-semibold text-[#e8e4dc]">
                      MCP servers
                    </span>
                    <button
                      type="button"
                      className="rounded-md text-[12px] font-medium text-[#D47A5A] hover:text-[#faf9f5]"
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
                      <div className="px-3 py-3 text-[12.5px] text-[#a09d96]">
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
                          className={`w-full flex items-center gap-3 rounded-xl px-3 py-2 text-left text-[13px] ${
                            idx === mcpIndex
                              ? 'bg-[rgba(193,95,60,0.15)] text-[#faf9f5]'
                              : 'text-[#c0bdb6] hover:bg-[rgba(250,249,245,0.06)]'
                          }`}
                        >
                          <span
                            className={`w-1.5 h-1.5 rounded-full flex-shrink-0 ${
                              server.running ? 'bg-[#7ac090]' : 'bg-[#4a4844]'
                            }`}
                            title={server.running ? 'Running' : 'Stopped'}
                          />
                          <div className="flex flex-col overflow-hidden min-w-0">
                            <span className="font-mono text-[12px] text-[#e8e4dc] leading-tight truncate">
                              {server.name}
                            </span>
                            <span className="text-[12px] text-[#a09d96] truncate mt-0.5">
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
                className="absolute left-3 right-12 bottom-full z-30 mb-2 max-h-52 overflow-y-auto rounded-2xl border border-[rgba(250,249,245,0.1)] bg-[#1f1e1b] p-1.5 shadow-[0_18px_44px_-12px_rgba(0,0,0,0.75)]"
                role="listbox"
              >
                {mentionResults.map((s, i) => (
                  <li key={`${s.type}-${s.value}`}>
                    <button
                      type="button"
                      role="option"
                      aria-selected={i === mentionIndex}
                      className={`w-full text-left rounded-xl px-3 py-2 text-[12.5px] flex items-center gap-2 ${
                        i === mentionIndex
                          ? 'bg-[rgba(193,95,60,0.15)] text-[#faf9f5]'
                          : 'text-[#c0bdb6] hover:bg-[rgba(250,249,245,0.06)]'
                      }`}
                      onMouseDown={(ev) => {
                        ev.preventDefault();
                        applyMention(s.value);
                      }}
                    >
                      <span className="text-[11.5px] text-[#a09d96] w-12 flex-shrink-0">
                        {s.type}
                      </span>
                      <span className="font-mono truncate">@{s.value}</span>
                      {s.detail && (
                        <span className="text-[11.5px] text-[#6c6a64] truncate ml-auto">{s.detail}</span>
                      )}
                    </button>
                  </li>
                ))}
              </ul>
            )}

            {(attachment || attachError) && (
              <div className="mt-2 flex items-center gap-2 flex-wrap">
                {attachment && (
                  <span className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-[rgba(193,95,60,0.12)] text-[#faf9f5] text-[12px] border border-[rgba(193,95,60,0.28)]">
                    {attachment.dataUrl ? (
                      <img
                        src={attachment.dataUrl}
                        alt={attachment.name}
                        className="w-5 h-5 rounded object-cover flex-shrink-0 border border-[rgba(250,249,245,0.10)]"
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
                      className="text-[#a09d96] hover:text-white transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#C15F3C]"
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
                  <span className="text-[12px] text-[#e07070]">{attachError}</span>
                )}
              </div>
            )}
          </div>

          {/* Footer — single calm bar: add · mode · queue hint · spacer · persona · model · ctx · send */}
          <div className="flex items-center gap-1.5 px-3 pb-3 pt-1">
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
              className="w-9 h-9 flex items-center justify-center rounded-xl text-[#a09d96] hover:text-[#faf9f5] hover:bg-[rgba(250,249,245,0.08)] transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#C15F3C] disabled:opacity-40"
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
                className={`flex items-center justify-center w-9 h-9 rounded-xl transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#C15F3C] ${
                  showTerminal
                    ? 'text-[#faf9f5] bg-[rgba(250,249,245,0.10)]'
                    : 'text-[#a09d96] hover:text-[#faf9f5] hover:bg-[rgba(250,249,245,0.08)]'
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
                    className="flex items-center gap-1.5 rounded-full bg-[rgba(250,249,245,0.06)] px-3 py-1.5 text-[12.5px] font-medium text-[#c0bdb6] hover:text-[#faf9f5] hover:bg-[rgba(250,249,245,0.1)] transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#C15F3C]"
                    aria-label="Agent access mode"
                    aria-expanded={modeDropdownOpen}
                    aria-haspopup="listbox"
                    title={agentMode === 'build' ? 'Full access — can read and change workspace files and run commands' : agentMode === 'plan' ? 'Plan only — writes a plan, makes no changes' : 'Autonomous — works through tasks on its own'}
                  >
                    <span>{agentMode === 'auto' ? 'Autonomous' : agentMode === 'build' ? 'Full access' : 'Plan only'}</span>
                    <svg className={`w-2.5 h-2.5 text-[#6c6a64] transition-transform duration-150 ${modeDropdownOpen ? 'rotate-180' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2}>
                      <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
                    </svg>
                  </button>
                  {modeDropdownOpen && (
                    <div
                      className="absolute left-0 bottom-full mb-2 w-64 bg-[#1f1e1b] border border-[rgba(250,249,245,0.1)] rounded-2xl shadow-[0_18px_44px_-12px_rgba(0,0,0,0.75)] p-1.5 z-20"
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
                          className={`w-full text-left rounded-xl px-3 py-2.5 hover:bg-[rgba(250,249,245,0.06)] transition-colors ${
                            agentMode === value ? 'bg-[rgba(193,95,60,0.13)]' : ''
                          }`}
                        >
                          <div className={`text-[13px] ${agentMode === value ? 'text-[#faf9f5] font-medium' : 'text-[#e8e4dc]'}`}>{label}</div>
                          <div className="text-[12px] text-[#a09d96] mt-0.5 leading-snug">{desc}</div>
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                {/* Queue hint — ZCode-style: typing while running queues instead of interrupting */}
                {isRunning && (
                  <span className="hidden sm:inline-flex items-center px-2 py-1 text-[12px] text-[#a09d96]" title="Keep typing. Enter queues a follow-up for when this turn ends.">
                    {queuedCount > 0 ? `${queuedCount} queued` : 'Enter queues a follow-up'}
                  </span>
                )}

                <div className="flex-1" />

                {/* Persona — quiet icon until a persona is active */}
                {onPersonaChange && (
                  <div className="relative" ref={personaDropdownRef}>
                    <button
                      type="button"
                      onClick={() => setPersonaDropdownOpen((open) => !open)}
                      className={`flex items-center justify-center gap-1.5 h-9 min-w-9 px-2.5 text-[12.5px] rounded-xl transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#C15F3C] ${
                        activePersona
                          ? 'text-[#faf9f5] bg-[rgba(250,249,245,0.08)]'
                          : 'text-[#a09d96] hover:text-[#faf9f5] hover:bg-[rgba(250,249,245,0.08)]'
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
                        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.5}>
                          <path strokeLinecap="round" strokeLinejoin="round" d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z" />
                        </svg>
                      )}
                    </button>
                    {personaDropdownOpen && (
                      <div className="absolute right-0 bottom-full mb-2 w-72 max-h-80 overflow-auto bg-[#1f1e1b] border border-[rgba(250,249,245,0.1)] rounded-2xl shadow-[0_18px_44px_-12px_rgba(0,0,0,0.75)] p-1.5 z-20" role="listbox" aria-label="Agent personas">
                        {/* No-persona option */}
                        <button
                          type="button"
                          onClick={() => {
                            onPersonaChange(null);
                            setPersonaDropdownOpen(false);
                          }}
                          className={`w-full text-left rounded-xl px-3 py-2 text-[12.5px] transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#C15F3C] ${
                            !activePersonaId
                              ? 'bg-[rgba(193,95,60,0.13)] text-[#faf9f5]'
                              : 'text-[#c0bdb6] hover:bg-[rgba(250,249,245,0.06)] hover:text-[#faf9f5]'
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
                            className={`w-full text-left rounded-xl px-3 py-2 transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#C15F3C] ${
                              persona.id === activePersonaId
                                ? 'bg-[rgba(193,95,60,0.13)]'
                                : 'hover:bg-[rgba(250,249,245,0.06)]'
                            }`}
                            role="option"
                            aria-selected={persona.id === activePersonaId}
                          >
                            <span className="block text-[12.5px] text-[#faf9f5] truncate">
                              {persona.emoji} {persona.name}
                            </span>
                            {persona.description && (
                              <span className="block text-[12px] text-[#a09d96] truncate mt-0.5">{persona.description}</span>
                            )}
                          </button>
                        ))}
                        {onManagePersonas && (
                          <div className="mt-1 border-t border-[rgba(250,249,245,0.08)] pt-1.5">
                            <button
                              type="button"
                              onClick={() => {
                                setPersonaDropdownOpen(false);
                                onManagePersonas();
                              }}
                              className="w-full text-left px-3 py-2 text-[12.5px] text-[#e8e4dc] hover:bg-[rgba(250,249,245,0.06)] rounded-xl transition-colors"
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
                    className="flex items-center gap-1.5 rounded-full bg-[rgba(250,249,245,0.06)] px-3 py-1.5 text-[12.5px] font-medium text-[#c0bdb6] hover:text-[#faf9f5] hover:bg-[rgba(250,249,245,0.1)] transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#C15F3C]"
                    aria-expanded={modelDropdownOpen}
                    aria-haspopup="listbox"
                    aria-label={`Model: ${selectedModelDisplayName}`}
                    title={selectedModel || selectedModelDisplayName}
                  >
                    <span className="truncate max-w-[150px]">{selectedModelDisplayName}</span>
                    <svg className={`w-2.5 h-2.5 text-[#6c6a64] transition-transform duration-150 ${modelDropdownOpen ? 'rotate-180' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2}>
                      <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
                    </svg>
                  </button>
                  {modelDropdownOpen && (
                    <div
                      className="absolute right-0 bottom-full mb-2 w-72 max-h-80 overflow-auto bg-[#1f1e1b] border border-[rgba(250,249,245,0.1)] rounded-2xl shadow-[0_18px_44px_-12px_rgba(0,0,0,0.75)] p-1.5 z-20"
                      role="listbox"
                      aria-label="Models"
                    >
                      {categorizedModels.local.length === 0 &&
                        (categorizedModels.ninerouter?.length ?? 0) === 0 &&
                        (categorizedModels.openrouter?.length ?? 0) === 0 &&
                        (categorizedModels.openai?.length ?? 0) === 0 &&
                        (categorizedModels.claude?.length ?? 0) === 0 && (
                          <div className="px-3 py-4 text-center">
                            <p className="text-[12.5px] text-[#a09d96] mb-3">No models yet. Add one to start working.</p>
                            <button
                              type="button"
                              onClick={() => {
                                setModelDropdownOpen(false);
                                window.dispatchEvent(new CustomEvent('navigate-to-library'));
                              }}
                              className="btn-primary !py-1.5 !text-[12.5px]"
                            >
                              Add a model
                            </button>
                          </div>
                        )}
                      {categorizedModels.local.length > 0 && (
                        <div className="px-1.5 py-1">
                          <div className="px-2 py-1 text-[12px] font-medium text-[#a09d96]">On this machine</div>
                          {categorizedModels.local.map((model) => (
                            <button
                              key={model}
                              type="button"
                              onClick={() => {
                                onModelChange(model);
                                setModelDropdownOpen(false);
                              }}
                              className={`w-full text-left px-3 py-2 text-[12.5px] rounded-xl transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#C15F3C] ${
                                model === selectedModel
                                  ? 'bg-[rgba(193,95,60,0.15)] text-[#faf9f5]'
                                  : 'text-[#a09d96] hover:bg-[rgba(250,249,245,0.06)] hover:text-[#faf9f5]'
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
                            <div className="px-2 py-1 text-[12px] font-medium text-[#a09d96]">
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
                                className={`w-full text-left px-3 py-2 text-[12.5px] rounded-xl transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#C15F3C] ${
                                  model.id === selectedModel
                                    ? 'bg-[rgba(193,95,60,0.15)] text-[#faf9f5]'
                                    : 'text-[#a09d96] hover:bg-[rgba(250,249,245,0.06)] hover:text-[#faf9f5]'
                                }`}
                                role="option"
                                aria-selected={model.id === selectedModel}
                                title={model.id}
                              >
                                <span className="block truncate">{model.name}</span>
                                <span aria-hidden="true" className="block truncate text-[11px] text-[#6c6a64] font-mono mt-0.5">{model.id}</span>
                              </button>
                            ))}
                          </div>
                        ) : null
                      )}
                    </div>
                  )}
                </div>

                {/* Send / Stop */}
                {isRunning ? (
                  <button
                    type="button"
                    onClick={onStop}
                    className="ml-1 flex h-9 items-center gap-2 rounded-full border border-[rgba(224,112,112,0.4)] bg-[rgba(224,112,112,0.1)] px-4 text-[13px] font-medium text-[#f0a0a0] transition-colors hover:bg-[rgba(224,112,112,0.18)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#C15F3C]"
                    title="Stop the agent (Esc)"
                    aria-label="Stop agent"
                  >
                    <svg className="h-2.5 w-2.5" fill="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                      <rect x="5" y="5" width="14" height="14" rx="2" />
                    </svg>
                    Stop
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={handleSend}
                    disabled={(!text.trim() && !attachment) || disabled || isRunning}
                    title="Send message (Enter)"
                    aria-label="Send message"
                    className="ml-1 flex h-9 w-9 items-center justify-center rounded-full bg-[linear-gradient(180deg,#d4724f_0%,#c15f3c_55%,#b05535_100%)] text-[#ffffff] shadow-[inset_0_1px_0_rgba(255,255,255,0.22),0_8px_20px_-8px_rgba(193,95,60,0.8)] transition-[filter,transform] hover:brightness-110 active:scale-95 disabled:cursor-not-allowed disabled:bg-none disabled:bg-[rgba(250,249,245,0.08)] disabled:text-[#6c6a64] disabled:shadow-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#C15F3C]"
                  >
                    <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2.5} aria-hidden="true">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M5 10l7-7m0 0l7 7m-7-7v18" />
                    </svg>
                  </button>
                )}
          </div>
        </div>
      </div>

        {/* Engine strip + branch — the strip is live telemetry for the active model */}
        <div className="mt-3 flex items-center justify-between gap-3 px-2">
          <div className="min-w-0 flex-1">
            <EngineStrip
              modelId={selectedModel}
              isLocal={categorizedModels.local.includes(selectedModel)}
              usedTokens={usedTokens}
              budget={budget}
              running={Boolean(isRunning)}
            />
          </div>
            {branchName && (
              <div className="relative shrink-0" ref={branchDropdownRef}>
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
                expanded={branchDropdownOpen}
                onClick={workspaceRoot ? () => {
                  if (!branchDropdownOpen) loadBranches();
                  setBranchDropdownOpen((o) => !o);
                } : onBranchClick}
              />
              {branchDropdownOpen && (
                <div className="absolute right-0 bottom-full mb-2 w-60 max-h-64 overflow-y-auto bg-[#1f1e1b] border border-[rgba(250,249,245,0.1)] rounded-2xl shadow-[0_18px_44px_-12px_rgba(0,0,0,0.75)] p-1.5 z-20 animate-rise-in">
                  {branchLoading ? (
                    <div className="px-3 py-2 text-[12px] text-[#a09d96]">Loading branches…</div>
                  ) : branchError ? (
                    <div className="px-3 py-2 text-[12px] text-[#e07070] break-words">
                      {branchError}
                    </div>
                  ) : branches.length === 0 ? (
                    <div className="px-3 py-2 text-[12px] text-[#a09d96]">No branches found</div>
                  ) : (
                    branches.map((b) => (
                      <button
                        key={b}
                        type="button"
                        onClick={() => switchBranch(b)}
                        className={`w-full text-left rounded-xl px-3 py-2 font-mono text-[12px] transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#C15F3C] ${
                          b === branchName
                            ? 'bg-[rgba(193,95,60,0.13)] text-[#faf9f5]'
                            : 'text-[#c0bdb6] hover:bg-[rgba(250,249,245,0.06)] hover:text-[#faf9f5]'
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
      </>
  );

  if (variant === 'inline') {
    return (
      <div className="w-full">
        {composerContent}
      </div>
    );
  }

  return (
    <div className="flex-shrink-0 px-6 pb-5 pt-2 bg-[linear-gradient(180deg,transparent,#141413_30%)]">
      <div className="max-w-[820px] mx-auto">
        {composerContent}
      </div>
    </div>
  );
}

function ContextPill({
  icon,
  label,
  onClick,
  expanded,
}: {
  icon: React.ReactNode;
  label: string;
  onClick?: () => void;
  expanded?: boolean;
}) {
  const content = (
    <>
      <span className="text-[#6c6a64]">{icon}</span>
      <span className="truncate max-w-[140px]">{label}</span>
      {onClick && (
        <svg className="w-2.5 h-2.5 text-[#6c6a64]" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2} aria-hidden="true">
          <path strokeLinecap="round" strokeLinejoin="round" d="M6 9l6 6 6-6" />
        </svg>
      )}
    </>
  );
  if (!onClick) {
    return <div className="flex items-center gap-1.5 px-2 py-1 font-mono text-[12px] text-[#a09d96]">{content}</div>;
  }
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={`Branch: ${label}`}
      aria-haspopup="listbox"
      aria-expanded={expanded}
      title="Switch branch"
      className="chip !font-mono !text-[12px] transition-colors hover:!bg-[rgba(250,249,245,0.1)] hover:!text-[#faf9f5] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#C15F3C]"
    >
      {content}
    </button>
  );
}
