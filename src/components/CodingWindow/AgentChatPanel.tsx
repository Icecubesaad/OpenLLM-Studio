import React, { useState, useRef, useEffect, useCallback, useMemo, forwardRef, useImperativeHandle } from 'react';
import { listen } from '@tauri-apps/api/event';
import { Streamdown } from 'streamdown';
import { BrandMark } from '../brand/BrandMark';
import { ThinkingOrb } from 'thinking-orbs';
import { usePrefersReducedMotion, useDelayedFlag } from '../brand/motion';
import { readAttachmentFile, readImageAttachment, isImageFile, buildImageAttachmentContent, extractImageAttachment, stripImageAttachment, ATTACHMENT_ACCEPT, type ChatAttachment } from '../../lib/attachments';
import {
  resolveAttachmentName,
  stripAttachmentMarker,
} from '../../lib/coding/types';
import { AttachmentCard } from '../MessageBubble';
import {
  readWorkspaceFile,
  writeWorkspaceFile,
  listWorkspaceFiles,
  createAgentSession,
  listAgentSessions,
  getAgentMessages,
  saveAgentMessage,
  renameAgentSession,
  deleteAgentSession,
  mcpStartServer,
  stopAgentGeneration,
} from '../../lib/coding/tauri';
import { loadPermissions, READONLY_DENIED_TOOLS, type TrustLevel } from '../../lib/coding/permissions';
import type { ToolApprovalResult } from '../../lib/coding/approval';
import {
  buildReplayFromAssistant,
  buildEditFromUser,
  buildForkSlice,
  forkMessagesToRows,
  buildForkTitle,
} from '../../lib/coding/sessionFork';
import {
  buildApiChatHistoryWithCompact,
  estimateAgentMessagesTokens,
  estimateMessagesTokens,
  isContextCompactNotice,
  type ApiChatMessage,
} from '../../lib/coding/chatHistory';
import { PLAN_PROMPT, AUTO_CONTINUE_STEPS } from '../../lib/coding/agentConstants';
import { getContextBudget } from '../../lib/coding/contextBudget';
import { compactMessages } from '../../lib/coding/subagents';
import { getSystemPromptForModel } from '../../lib/coding/prompts';
import { withPersonaExtra } from '../../lib/coding/personas';
import { resolveProjectRules } from '../../lib/coding/rules';
import {
  loadAgentSkills,
  formatSkillDefinitions,
  detectImplicitSkillMentions,
  formatImplicitSkillBlock,
  skillMcpServerDependencies,
  type Skill,
} from '../../lib/coding/skills';
import { useAppStore } from '../../store/appStore';
import type { CategorizedModels } from '../../hooks/useCloudModels';
import { ToolExecutor } from '../../lib/coding/toolExecutor';
import { parseToolCallsFromResponse, findBalancedEnd, extractThinkingBlocks } from '../../lib/coding/toolCallParser';
import { buildToolsSystemMessage, buildMcpToolsSystemMessage } from '../../lib/coding/tools';
import { detectProjectContext, buildProjectContextPrompt, type ProjectContext } from '../../lib/coding/projectDetector';
import { captureEnvironment, buildEnvBlock } from '../../lib/coding/environment';
import { globSearch, lspDocumentSymbols, searchCode, lspWorkspaceSymbols } from '../../lib/coding/tauri';
import {
  getOrBuildCodebaseIndex,
  getCachedCodebaseIndex,
  formatCodebaseMap,
  clearCodebaseIndexCache,
} from '../../lib/coding/codebaseIndex';
import { AgentPhase, PHASE_LABELS } from '../../lib/coding/agentState';
import { generatePlan, type AgentPlan } from '../../lib/coding/planner';
import {
  AgentRunner,
  planStateFromTodoItems,
  todosFromAgentMessages,
  classifyGenerationError,
  type PlanState,
  type ApprovalRequestPayload,
  type AgentToolEvent,
} from '../../lib/coding/agentRunner';
import { loadCombinedMemoryBlock, updateMemory } from '../../lib/coding/memory';
import { NINEROUTER_API_KEY } from "../../lib/coding/ninerouterKey";
import {
  getCachedOrLoad,
  clearAgentPrepCache,
  FAST_SKILL_PATTERNS,
  MAX_PINNED_FILE_CHARS,
  MAX_PINNED_FILES,
} from '../../lib/coding/agentPrepCache';
import { logFlow } from '../../lib/coding/tauri';
import {
  detectMentionTrigger,
  insertMention,
  resolveMentions as resolveMentionsAsync,
  fetchMentionSuggestions,
  suggestionLabel,
  type MentionSuggestion,
} from '../../lib/coding/mentions';
import { runSubagent } from '../../lib/coding/subagents';
import type { PendingEdit, AgentMessage, ChatSession, ToolCallResult, ToolResultItem } from '../../lib/coding/types';
import { FileIcon } from '../../lib/coding/fileIcons';
import { DiffViewer } from './DiffViewer';
import { ApprovalDialog, type ApprovalPreview, type ApprovalRequest } from './ApprovalDialog';
import {
  createRewindPoint,
  listRewindPoints,
  rewindToPoint,
  subscribeRewindStore,
  type RewindPoint,
} from '../../lib/coding/rewindStore';
import { truncateAgentSessionMessages } from '../../lib/coding/tauri';
import { ChatSessionTabs } from './ChatSessionTabs';
import { AgentErrorBoundary } from './AgentErrorBoundary';

export type AgentMode = 'plan' | 'build' | 'auto';

/**
 * Instant, deterministic fallback title from the first user message.
 * Compacts the raw text to a short readable phrase (no trailing "...", no raw
 * paste of a long first message) so the sidebar stays clean even before the
 * async LLM title refiner runs.
 */
function compactTitleFallback(input: string): string {
  const trimmed = input.trim().replace(/\s+/g, ' ');
  if (!trimmed) return 'New Chat';
  // Drop a leading "please"/"can you" so the title leads with the task.
  const cleaned = trimmed.replace(/^(please|can you|could you|i want (you )?to|i need (you )?to)\s+/i, '');
  const firstSentence = cleaned.split(/(?<=[.!?])\s/)[0] || cleaned;
  const words = firstSentence.split(' ');
  const short = words.slice(0, 8).join(' ');
  return short.length < firstSentence.length ? short + '…' : short;
}

const MAX_TITLE_WORDS = 6;

/**
 * Asynchronously refine a session title into a compact meaning of the first
 * user message via the hidden `title` subagent. Persists the result to the DB
 * and updates local session state. Best-effort: any failure is swallowed so a
 * missing/invalid API key never blocks the chat.
 */
function regenerateCompactTitle(opts: {
  sessionId: string;
  firstMessage: string;
  modelName: string;
  apiKeys: { openai?: string; claude?: string; openrouter?: string };
  applyTitle: (id: string, title: string) => void;
}) {
  const { sessionId, firstMessage, modelName, apiKeys, applyTitle } = opts;
  void runSubagent({
    agentName: 'title',
    description: 'Generate session title',
    workspaceRoot: '',
    modelName,
    apiKey: (apiKeys.openrouter || apiKeys.claude || apiKeys.openai) ?? undefined,
    modelOverride: modelName,
    // The title agent derives its title from the user's first message; feed it
    // via contextSeed (injected into the system prompt) since runSubagent has no
    // explicit user-message parameter.
    contextSeed: `The user's first message for this session was:\n${firstMessage}`,
  })
    .then((res) => {
      const raw = (res.result || '').trim().replace(/^["']|["']$/g, '');
      const words = raw.split(/\s+/).filter(Boolean);
      const title = words.slice(0, MAX_TITLE_WORDS).join(' ').trim();
      if (title && title.length <= 60) {
        applyTitle(sessionId, title);
        renameAgentSession(sessionId, title).catch(() => {});
      }
    })
    .catch(() => {});
}

export interface AgentChatPanelHandle {
  acceptEdit: (id: string) => Promise<void>;
  rejectEdit: (id: string) => Promise<void>;
  acceptAllEdits: () => Promise<void>;
  rejectAllEdits: () => Promise<void>;
  /** Apply a single hunk of a pending edit (real per-hunk, not whole-file). */
  acceptHunk: (editId: string, hunkIndex: number) => Promise<void>;
  /** Reject a single hunk of a pending edit (real per-hunk, not whole-file). */
  rejectHunk: (editId: string, hunkIndex: number) => Promise<void>;
  sendMessage: (message: string, attachment?: ChatAttachment) => void;
  stop: () => void;
  /** Return the current list of pending edits from the active tool executor. */
  getAllEdits: () => PendingEdit[];
  /** Rewind the active session to a checkpoint: restores files + truncates the conversation. */
  rewindTo: (pointId: string) => Promise<{ success: boolean; error?: string }>;
  /** Manually snapshot the workspace now (Codex-style checkpoint). */
  createCheckpointNow: () => Promise<boolean>;
  /** Current rewind points for the active session (newest first). */
  getRewindPoints: () => RewindPoint[];
  /** Force a re-fetch of the active session's messages from the DB. Used when
   * switching into this tab (which stays mounted) so stale in-memory state is
   * replaced with the latest persisted conversation. */
  refresh: () => void;
  /** Compact the active session transcript (same as /compact). */
  compactContext: () => Promise<void>;
}

interface AgentChatPanelProps {
  workspaceRoot: string;
  categorizedModels: CategorizedModels;
  pendingEdits: PendingEdit[];
  onAcceptEdit: (id: string) => void;
  onRejectEdit: (id: string) => void;
  onEditsUpdate: (edits: PendingEdit[]) => void;
  onFileSelect: (path: string) => void;
  onFileExplorerRefresh: () => void;
  /** Called with (resolvedPath, decodedContentSoFar) as write_file streams */
  onStreamingWrite?: (path: string, content: string) => void;
  /** Called when the write_file tool call finishes executing */
  onStreamingWriteDone?: () => void;
  /** Called when a streamed write preview is denied, skipped, or stopped. */
  onStreamingWriteCancelled?: () => void;
  /** Called when a tool writes or edits a file so the editor can refresh */
  onFileModified?: (path: string) => void;
  /** A4: workspace-relative path of the active editor file (auto-context). */
  activeFilePath?: string | null;
  /** A4: currently-selected text in the editor (auto-context). */
  activeSelection?: string | null;
  /** Minimal mode hides session tabs and chrome for embedding inside AgentTab. */
  minimal?: boolean;
  /** When provided, agent mode is controlled externally. */
  externalAgentMode?: AgentMode;
  /** When provided, the selected model is controlled externally. */
  selectedModel?: string;
  /** Called when the user changes mode from inside the panel. */
  onAgentModeChange?: (mode: AgentMode) => void;
  /** Called when the user changes the model from inside the panel. */
  onModelChange?: (model: string) => void;
  /** Called when the agent starts or stops running. */
  onRunningChange?: (running: boolean) => void;
  /** PM-09: session id currently running (null when idle) for sidebar indicators. */
  onRunningSessionChange?: (sessionId: string | null) => void;
  /** Optional controlled active session id. When provided, session switching is handled externally. */
  activeSessionId?: string | null;
  /** Called when the panel wants to change the active session (controlled or uncontrolled). */
  onActiveSessionChange?: (id: string | null) => void;
  /** Controlled session list. When provided, the panel does not load/create sessions internally. */
  sessions?: ChatSession[];
  /** Called whenever the session list is mutated (create, rename, delete, message activity). */
  onSessionsChange?: (sessions: ChatSession[]) => void;
  /** When true, skip the internal DB load/create on mount. */
  disableInternalSessionLoad?: boolean;
  /** Called when the conversation becomes active (has messages) or returns to empty. */
  onHasMessagesChange?: (hasMessages: boolean) => void;
  /** Called when the user toggles the right inspector panel from the chat header. */
  onToggleRightPanel?: () => void;
  /** Called when a chat card wants to open a specific view in the right sidebar inspector. */
  onOpenInspectorView?: (view: import('../../lib/coding/types').InspectorView) => void;
  /** @deprecated Approval dropdown removed; defaults to auto-approve. Kept for prop compatibility. */
  approvalMode?: 'ask' | 'auto' | 'readonly';
  /** @deprecated Approval dropdown removed. Kept for prop compatibility. */
  onApprovalModeChange?: (mode: 'ask' | 'auto' | 'readonly') => void;
  /** Called when the panel is ready to send (sessions loaded, active session and model selected). */
  onReady?: (ready: boolean) => void;
  /**
   * Reactive hook for the right-side inspector. Fires when the agent runs a
   * terminal command, edits a file, or reads/searches a file (adding it to
   * its context), so the inspector can switch view accordingly. See the UX
   * plan §3 (Right Sidebar Interaction Map).
   */
  onToolEvent?: (event: AgentToolEvent) => void;
  /** Called whenever the agent's workflow phase changes. */
  onPhaseChange?: (phase: AgentPhase) => void;
  /** Called whenever a live plan is generated or cleared. */
  onPlanUpdate?: (plan: PlanState | null) => void;
  /** Skill ids the user has turned OFF; excluded from the agent's skill catalog. */
  disabledSkillIds?: string[];
  /**
   * Extra system-prompt block from the active Agent Persona. Appended to the
   * system prompt on every run path (direct loop and AgentRunner).
   */
  personaSystemExtra?: string;
  /** Absolute file paths pinned as agent context (shown in the Sources panel). */
  contextFiles?: string[];
  /** Called when a message fails to persist to the database (so the UI can surface it). */
  onDbError?: (message: string) => void;
  /** Called when a database session/message load begins or ends, so the parent
   *  can show a unified loading state during chat switches. */
  onSessionLoadChange?: (loading: boolean) => void;
  /**
   * Model-facing context usage for the composer dial (after /compact this drops).
   * Pass null when no compact override — parent should fall back to raw transcript.
   */
  onModelContextUsageChange?: (usedTokens: number | null) => void;
  /** Fired whenever the active session's rewind points change (create/rewind/session switch).
   *  Lets the parent mirror the list into the composer dropdown + inspector. */
  onRewindPointsChange?: (points: RewindPoint[]) => void;
  /** Called when the queued follow-up count changes, so the parent composer
   *  can show the ZCode-style "N queued" hint while the agent is running. */
  onQueuedChange?: (count: number) => void;
}

/** Events surfaced to the parent for inspector reactivity (UX plan §3). */
export type { AgentToolEvent } from '../../lib/coding/agentRunner';

import { parsePlanFromMarkdown } from '../AgentTab/PlanPanel';
import { PlanTodoCard } from './PlanTodoCard';
import { PlanMarkdownCard } from './PlanMarkdownCard';
import {
  Spinner,
  UnifiedToolCard,
  CommandRunCard,
  TurnToolGroup,
  ToolRow,
  isCommandOutputFailed,
} from './ToolCards';
import { SessionTokenBadge } from './SessionTokenBadge';
import {
  acceptHunkIntoBaseline,
  annotateDiffHunks,
  computeLineDiff,
  rejectHunkContent,
} from './DiffViewer';
import { isPlanMarkdownPath, type PlanState as LivePlanState } from '../../lib/coding/agentRunner';

// Mid-file imports above are kept adjacent to UI helpers that use them.

/** Convert a planner plan into a checklist the PlanTodoCard can render. */
function formatPlanForDisplay(plan: AgentPlan): string {
  const title = `# Plan: ${plan.goal}\n`;
  const items = plan.steps
    .map((s) => `${s.number}. [${s.status === 'done' ? 'x' : ' '}] ${s.description}`)
    .join('\n');
  return `${title}${items}`;
}

// Throttle streaming parse to avoid re-parsing full text on every token
const MIN_PARSE_INTERVAL = 50; // ms — skip parse if less time has elapsed
const MIN_PARSE_DELTA = 30; // chars — skip parse if fewer new chars added

/** N6: live token counter + A4: auto-context chips. Sits above the chat input. */

function ContextStatusBar({
  messages,
  modelId,
}: {
  messages: AgentMessage[];
  activeFilePath?: string | null;
  activeSelection?: string | null;
  modelId?: string;
}) {
  const tokens = useMemo(() => {
    let total = 0;
    for (const m of messages) {
      total += (m.content?.length || 0);
      if (m.toolResults) {
        for (const tr of m.toolResults) {
          total += (tr.content?.length || 0);
          total += JSON.stringify(tr.args || {}).length;
        }
      }
      if (m.toolCalls) {
        total += JSON.stringify(m.toolCalls).length;
      }
    }
    return Math.ceil(total / 4);
  }, [messages]);

  const budget = getContextBudget(modelId ?? '');
  const pct = Math.min(100, Math.round((tokens / budget) * 100));
  const danger = pct >= 85;
  const warn = pct >= 70 && !danger;
  const tokenColor = danger ? 'text-[#e07070]' : warn ? 'text-[#d4a843]' : 'text-[#6c6a64]';

  return (
    <div className="w-full mt-1 mb-2 px-1 flex items-center gap-2">
      <div 
        className="h-[2px] flex-1 bg-[rgba(250,249,245,0.05)] rounded-full overflow-hidden" 
        title={`~${tokens.toLocaleString()} / ${budget.toLocaleString()} estimated tokens (chars÷4)`}
      >
        <div 
          className={`h-full ${danger ? 'bg-[#e07070]' : warn ? 'bg-[#d4a843]' : 'bg-[#C15F3C]'}`} 
          style={{ width: `${pct}%` }} 
        />
      </div>
      <span className={`text-[9px] font-mono shrink-0 ${tokenColor}`} title="Estimate: character count ÷ 4">
        ~{tokens.toLocaleString()} / {budget.toLocaleString()}
      </span>
    </div>
  );
}

/** One status line: a dot for short waits, a thinking orb once the wait passes 2s. */
function WaitingIndicator({ label = 'Thinking…' }: { label?: string }) {
  const longWait = useDelayedFlag(true, 2000);
  const reduced = usePrefersReducedMotion();
  return (
    <div
      className="inline-flex items-center gap-2.5 rounded-full bg-[rgba(250,249,245,0.045)] px-3.5 py-2 mt-1 mb-1"
      data-testid="agent-thinking"
      role="status"
    >
      {longWait ? (
        <ThinkingOrb state={label.startsWith('Thinking') ? 'breathing' : 'working'} size={20} theme="dark" paused={reduced} />
      ) : (
        <span className="inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-[#C15F3C] motion-safe:animate-pulse" aria-hidden />
      )}
      <span className="text-[13.5px] text-[#c0bdb6]">{label}</span>
    </div>
  );
}

/** Stable key for deduplicating tool calls while streaming.
 *  write_file content grows token-by-token, so JSON.stringify changes every
 *  time and causes duplicate "Creating..." cards. We key by path/command/query
 *  instead so the SAME file operation maps to ONE card during streaming. */
function getToolDedupKey(call: { tool: string; args: Record<string, unknown> }): string {
  const { tool, args } = call;
  const path = (args.path as string) || (args.file as string) || (args.old_path as string) || '';
  const command = (args.command as string) || '';
  const query = (args.query as string) || '';
  const newPath = (args.new_path as string) || '';

  if (path) {
    if (newPath) return `${tool}:${path}\u2192${newPath}`;
    return `${tool}:${path}`;
  }
  if (command) return `${tool}:${command}`;
  if (query) return `${tool}:${query}`;
  return `${tool}:${JSON.stringify(args)}`;
}

/** Split raw streaming / message text into text segments and tool-call card segments.
 *  Covers: XML tags, fenced blocks, AND bare JSON objects that local models emit. */
/** A fenced code block in chat with a hover-revealed copy button. */

/** Collapsible "💭 Thinking" card for local reasoning-model reasoning blocks
 *  (Qwen3 / DeepSeek-R1 <think>…</think>). Collapsed by default with a
 *  first-line preview; `live` renders the streaming "Thinking…" state with the
 *  in-progress text visible. */
function ThinkingBlock({ text, live }: { text: string; live?: boolean }) {
  const [open, setOpen] = useState(false);
  const trimmed = text.trim();
  const firstLine = (trimmed.split('\n')[0] || '').trim();
  const preview = firstLine.length > 90 ? `${firstLine.slice(0, 90)}…` : firstLine;

  if (!trimmed) return null;

  return (
    <div
      className="mb-3 rounded-2xl bg-[rgba(250,249,245,0.035)] border border-[rgba(250,249,245,0.06)] overflow-hidden"
      data-testid="thinking-block"
    >
      <button
        type="button"
        aria-expanded={open || !!live}
        className="w-full flex items-center gap-2 px-3.5 py-2.5 text-left text-[13px] text-[#a09d96] hover:text-[#e8e4dc] transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#C15F3C]"
        onClick={() => setOpen((o) => !o)}
      >
        <span className="font-medium shrink-0">{live ? 'Thinking…' : 'Thinking'}</span>
        {!open && !live && preview && (
          <span className="truncate text-[#6c6a64]">{preview}</span>
        )}
        <svg
          className={`w-3 h-3 ml-auto shrink-0 transition-transform ${open || live ? 'rotate-90' : ''}`}
          fill="none"
          stroke="currentColor"
          viewBox="0 0 24 24"
          strokeWidth={2}
        >
          <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
        </svg>
      </button>
      {(open || live) && (
        <div className="px-3.5 pb-3 pt-0 text-[12.5px] leading-relaxed text-[#a09d96] whitespace-pre-wrap break-words max-h-56 overflow-y-auto select-text">
          {trimmed}
        </div>
      )}
    </div>
  );
}

/** Strip bare tool-call JSON blocks from plain text.  Uses brace-balancing
 *  (not regex) so it correctly handles nested objects / braces inside file
 *  content strings that local models frequently emit unescaped. */
function stripToolCallsFromText(text: string): string {
  // Match ANY tool name, not just KNOWN_TOOLS, to prevent typos from leaking raw JSON
  const startRegex = /\{\s*"(?:name|tool)"\s*:\s*"([a-zA-Z0-9_-]+)"/;

  const ranges: Array<[number, number]> = [];
  let searchFrom = 0;

  while (true) {
    const slice = text.slice(searchFrom);
    const match = slice.match(startRegex);
    if (!match || match.index === undefined) break;

    const start = searchFrom + match.index;
    const end = findBalancedEnd(text, start);
    if (end !== -1) {
      ranges.push([start, end]);
      searchFrom = end;
    } else {
      searchFrom = start + 1;
    }
  }

  if (ranges.length === 0) return text;

  const pieces: string[] = [];
  let lastEnd = 0;
  for (const [start, end] of ranges) {
    pieces.push(text.slice(lastEnd, start));
    lastEnd = end;
  }
  pieces.push(text.slice(lastEnd));
  return pieces.join('').trim();
}

/** Renders streaming/message content — text as markdown, tool_call segments
 *  as UnifiedToolCard. Since the model outputs tool calls as text JSON
 *  (not structured tool_calls), this is the primary way tool cards appear. */
/** A fenced code block in chat with a hover-revealed copy button. */
function ChatCodeBlock({ language, children }: { language?: string; children: React.ReactNode }) {
  const [copied, setCopied] = useState(false);
  const codeRef = useRef<HTMLElement>(null);

  const handleCopy = async () => {
    const text = codeRef.current?.innerText ?? '';
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // Fallback: select + execCommand for older webviews
      const sel = window.getSelection();
      const range = document.createRange();
      if (codeRef.current) {
        range.selectNodeContents(codeRef.current);
        sel?.removeAllRanges();
        sel?.addRange(range);
        try { document.execCommand('copy'); } catch { /* give up */ }
        sel?.removeAllRanges();
      }
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1500);
  };

  return (
    <div className="group relative my-4 flex flex-col rounded-2xl border border-[rgba(250,249,245,0.08)] bg-[#0e0e0d] overflow-hidden shadow-[0_12px_30px_-18px_rgba(0,0,0,0.8)]">
      <div className="flex items-center justify-between px-4 py-2 bg-[rgba(250,249,245,0.04)]">
        <span className="text-[12px] font-mono text-[#a09d96]">{language || 'code'}</span>
        <button
          onClick={handleCopy}
          title={copied ? 'Copied!' : 'Copy code'}
          className="click-scale flex items-center gap-1.5 px-2.5 py-1 text-[11.5px] font-medium rounded-lg text-[#a09d96] hover:text-[#faf9f5] hover:bg-[rgba(250,249,245,0.08)] transition-all"
        >
          {copied ? (
            <>
              <svg className="w-3 h-3 text-[#7ac090]" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M5 13l4 4L19 7" />
              </svg>
              Copied
            </>
          ) : (
            <>
              <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z" />
              </svg>
              Copy
            </>
          )}
        </button>
      </div>
      <pre className="px-4 py-3.5 overflow-x-auto select-text">
        <code ref={codeRef} className={`text-[#e8e4dc] select-text text-[12.5px] leading-[1.65] ${language ? `language-${language}` : ''}`}>
          {children}
        </code>
      </pre>
    </div>
  );
}

export function MarkdownContent({ content }: { content: string }) {
  return (
    <div className="prose-invert break-words select-text text-[#e8e4dc] text-[15px] leading-[1.7] [&_:not(pre)>code]:text-[#f0c1b0] [&_:not(pre)>code]:text-[13px] [&_:not(pre)>code]:bg-[rgba(250,249,245,0.06)] [&_:not(pre)>code]:border [&_:not(pre)>code]:border-[rgba(250,249,245,0.06)] [&_:not(pre)>code]:px-1.5 [&_:not(pre)>code]:py-0.5 [&_:not(pre)>code]:rounded-md [&_:not(pre)>code]:before:content-[''] [&_:not(pre)>code]:after:content-[''] [&_p]:my-2.5 [&_ul]:my-2.5 [&_ul]:list-disc [&_ul]:pl-6 [&_ul]:marker:text-[#C15F3C] [&_ol]:my-2.5 [&_ol]:list-decimal [&_ol]:pl-6 [&_ol]:marker:text-[#D47A5A] [&_li]:my-1 [&_li]:pl-0.5 [&_h1]:font-display [&_h1]:text-[24px] [&_h1]:font-semibold [&_h1]:mt-5 [&_h1]:mb-2 [&_h2]:font-display [&_h2]:text-[20px] [&_h2]:font-semibold [&_h2]:mt-4 [&_h2]:mb-1.5 [&_h3]:text-[15.5px] [&_h3]:font-semibold [&_h3]:mt-3.5 [&_h3]:mb-1 [&_strong]:text-[#faf9f5] [&_strong]:font-semibold [&_a]:text-[#D47A5A] [&_a]:underline [&_a]:underline-offset-2 [&_a]:decoration-[rgba(212,122,90,0.4)] [&_a]:hover:text-[#f0c1b0] [&_blockquote]:border-l-2 [&_blockquote]:border-[rgba(193,95,60,0.5)] [&_blockquote]:pl-4 [&_blockquote]:text-[#a09d96] [&_blockquote]:italic [&_table]:text-[13px] [&_table]:w-full [&_table]:my-3 [&_th]:bg-[rgba(250,249,245,0.05)] [&_th]:px-3 [&_th]:py-1.5 [&_th]:text-left [&_th]:font-semibold [&_td]:px-3 [&_td]:py-1.5 [&_td]:border [&_td]:border-[rgba(250,249,245,0.08)] [&_th]:border [&_th]:border-[rgba(250,249,245,0.08)]">
      <Streamdown
        components={{
          // Intercept <pre> tags (which wrap block-level code in react-markdown)
          // and render our ChatCodeBlock.
          pre({ children, ...props }: any) {
            let codeElement: React.ReactElement | null = null;
            if (React.isValidElement(children) && children.type === 'code') {
              codeElement = children;
            } else if (Array.isArray(children)) {
              codeElement = children.find(child => React.isValidElement(child) && child.type === 'code') || null;
            }
            
            if (codeElement) {
              const codeProps = codeElement.props as any;
              const match = /language-(\w+)/.exec(codeProps.className || '');
              return <ChatCodeBlock language={match?.[1]}>{codeProps.children}</ChatCodeBlock>;
            }
            // Fallback for other <pre> contents
            return <pre {...props}>{children}</pre>;
          },
          // Inline `code` keeps the default styling defined in the prose classes.
          code({ className, children, ...props }: any) {
            return <code className={className} {...props}>{children}</code>;
          },
        }}
      >
        {content}
      </Streamdown>
    </div>
  );
}

/* ─── File edit summary card (Cursor-style last-turn summary) ─── */
function FileEditSummaryCard({
  edits,
  onUndo,
  onReview,
  onOpenFile,
}: {
  edits: Array<{ path: string; added: number; removed: number; kind?: 'create' | 'edit' }>;
  onUndo?: () => void;
  onReview?: () => void;
  onOpenFile?: (path: string) => void;
}) {
  const [expanded, setExpanded] = useState(true);
  const totalAdded = edits.reduce((sum, e) => sum + e.added, 0);
  const totalRemoved = edits.reduce((sum, e) => sum + e.removed, 0);
  const hiddenCount = Math.max(0, edits.length - 3);
  const createdCount = edits.filter((e) => e.kind === 'create' || (e.removed === 0 && e.added > 0 && e.kind !== 'edit')).length;
  // Prefer explicit kind; fall back to heuristic only when kind missing.
  const created = edits.filter((e) => e.kind === 'create').length;
  const edited = edits.filter((e) => e.kind === 'edit').length;
  const unknown = edits.length - created - edited;
  const title =
    created > 0 && edited === 0 && unknown === 0
      ? `Created ${created} file${created === 1 ? '' : 's'}`
      : edited > 0 && created === 0 && unknown === 0
        ? `Edited ${edited} file${edited === 1 ? '' : 's'}`
        : created > 0 || edited > 0
          ? [
              created > 0 ? `Created ${created}` : null,
              edited > 0 ? `Edited ${edited}` : null,
              unknown > 0 ? `${unknown} other` : null,
            ]
              .filter(Boolean)
              .join(' · ')
          : // No kinds: use create heuristic (added>0, removed=0) else "Changed"
            createdCount === edits.length && createdCount > 0
            ? `Created ${edits.length} file${edits.length === 1 ? '' : 's'}`
            : `Changed ${edits.length} file${edits.length === 1 ? '' : 's'}`;

  return (
    <div className="panel my-4 overflow-hidden max-w-lg">
      <div className="flex items-center justify-between gap-3 px-4 py-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-8 h-8 rounded-[10px] bg-[rgba(193,95,60,0.14)] flex items-center justify-center flex-shrink-0">
            <svg className="w-4 h-4 text-[#D47A5A]" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.75}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
            </svg>
          </div>
          <div className="min-w-0">
            <span className="text-[14px] font-semibold text-[#faf9f5]">{title}</span>
            <span className="text-[12.5px] font-mono ml-2">
              <span className="text-[#7ac090]">+{totalAdded}</span>
              {' '}
              <span className="text-[#e07070]">-{totalRemoved}</span>
            </span>
          </div>
        </div>
        <div className="flex items-center gap-1.5 flex-shrink-0">
          {onUndo && (
            <button
              onClick={onUndo}
              className="btn-ghost !rounded-full !px-3 !py-1.5 !text-[12.5px] !font-medium bg-[rgba(250,249,245,0.05)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#C15F3C]"
              title="Revert these files to before this turn"
            >
              <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M3 10h10a4 4 0 014 4v2M3 10l4-4m-4 4l4 4" />
              </svg>
              Undo
            </button>
          )}
          {onReview && (
            <button
              onClick={onReview}
              className="btn-secondary !rounded-full !px-3.5 !py-1.5 !text-[12.5px] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#C15F3C]"
            >
              Review
            </button>
          )}
        </div>
      </div>

      <div className="mx-2 mb-2 space-y-0.5 rounded-xl bg-[rgba(14,14,13,0.4)] p-1.5">
        {(expanded ? edits : edits.slice(0, 3)).map((edit) => {
          const normalized = edit.path.replace(/\\/g, '/');
          const parts = normalized.split('/');
          const fileName = parts.pop() || normalized;
          const dirPath = parts.length > 0 ? parts.join('/') + '/' : '';
          const ext = fileName.split('.').pop()?.toUpperCase() || 'FILE';

          const fileRow = (
            <>
              <div className="flex items-center gap-1.5 min-w-0 overflow-hidden">
                <span className="px-1.5 py-0.5 rounded-md text-[10px] font-mono font-bold bg-[rgba(193,95,60,0.16)] text-[#f0c1b0] shrink-0">
                  {ext}
                </span>
                <span className="text-[#e8e4dc] font-medium truncate font-mono">{fileName}</span>
                {dirPath && <span className="text-[#a09d96] font-mono text-[11.5px] truncate">{dirPath}</span>}
              </div>
              <span className="text-[12px] font-mono flex-shrink-0 tabular-nums">
                {edit.added > 0 && <span className="text-[#7ac090]">+{edit.added}</span>}
                {edit.removed > 0 && <span className="text-[#e07070] ml-1">-{edit.removed}</span>}
              </span>
            </>
          );

          // Codex-like clickability: each file row opens the file in the editor
          // when an opener is provided; falls back to a static row.
          if (onOpenFile) {
            return (
              <button
                key={edit.path}
                type="button"
                onClick={() => onOpenFile(edit.path)}
                title={`Open ${fileName}`}
                className="w-full flex items-center justify-between py-2 gap-2 text-[13px] text-left rounded-lg px-2.5 hover:bg-[rgba(250,249,245,0.06)] transition-colors cursor-pointer focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#C15F3C]"
              >
                {fileRow}
              </button>
            );
          }
          return (
            <div key={edit.path} className="flex items-center justify-between py-2 px-2.5 gap-2 text-[13px]">
              {fileRow}
            </div>
          );
        })}
        {!expanded && hiddenCount > 0 && (
          <button
            type="button"
            onClick={() => setExpanded(true)}
            className="w-full text-left py-1.5 px-2.5 text-[12px] text-[#a09d96] hover:text-[#faf9f5] transition-colors"
          >
            Show {hiddenCount} more file{hiddenCount !== 1 ? 's' : ''}
          </button>
        )}
        {expanded && edits.length > 3 && (
          <button
            type="button"
            onClick={() => setExpanded(false)}
            className="w-full text-left py-1.5 px-2.5 text-[12px] text-[#a09d96] hover:text-[#faf9f5] transition-colors"
          >
            Show less
          </button>
        )}
      </div>
    </div>
  );
}

/* ─── Zed-inspired feel: add click-scale to interactive elements ─── */

export const AgentChatPanel = forwardRef<AgentChatPanelHandle, AgentChatPanelProps>(function AgentChatPanel({
  workspaceRoot,
  categorizedModels,
  onAcceptEdit,
  onRejectEdit,
  onEditsUpdate,
  onFileSelect,
  onFileExplorerRefresh: onFileExplorerRefreshProp,
  onStreamingWrite,
  onStreamingWriteDone,
  onStreamingWriteCancelled,
  onFileModified,
  pendingEdits,
  activeFilePath: propActiveFilePath,
  activeSelection: propActiveSelection,
  minimal,
  externalAgentMode,
  selectedModel: externalSelectedModel,
  onAgentModeChange,
  onModelChange,
  onRunningChange,
  onRunningSessionChange,
  activeSessionId: controlledActiveSessionId,
  onActiveSessionChange,
  sessions: controlledSessions,
  onSessionsChange,
  disableInternalSessionLoad,
  onHasMessagesChange,
  approvalMode: approvalModeProp,
  onApprovalModeChange: _onApprovalModeChange,
  onReady,
  onToolEvent,
  onPhaseChange,
  onPlanUpdate,
  disabledSkillIds,
  personaSystemExtra,
  contextFiles,
  onDbError,
  onSessionLoadChange,
  onOpenInspectorView,
  onModelContextUsageChange,
  onRewindPointsChange,
  onQueuedChange,
}: AgentChatPanelProps, ref) {
  // Latest rewind-points callback, so the store subscription effect can stay
  // mounted once and still see fresh closures from the parent.
  const onRewindPointsChangeRef = useRef(onRewindPointsChange);
  onRewindPointsChangeRef.current = onRewindPointsChange;
  const streamingWriteStateRef = useRef<{
    active: boolean;
    path: string;
    rawContent: string;
    inContentValue: boolean;
  }>({ active: false, path: '', rawContent: '', inContentValue: false });
  const resetStreamingWriteState = useCallback(() => {
    streamingWriteStateRef.current = { active: false, path: '', rawContent: '', inContentValue: false };
  }, []);
  // Data-testid constants for E2E testing
  const storeActiveFile = useAppStore((s) => s.activeFile);
  const storeSelection = useAppStore((s) => s.editorSelection);
  const optimizationSettings = useAppStore((s) => s.optimizationSettings);
  const recordTurnChanges = useAppStore((s) => s.recordAgentTurnChanges);
  const clearTurnChanges = useAppStore((s) => s.clearAgentTurnChanges);
  const agentTurnChanges = useAppStore((s) => s.agentTurnChanges);
  const setAgentTurnChanges = useAppStore((s) => s.setAgentTurnChanges);
  const activeFilePath = propActiveFilePath ?? storeActiveFile;
  const activeSelection = propActiveSelection ?? storeSelection;

  // Ask-by-default: every risky tool (writes, terminal, deletes, MCP) raises
  // an approval card unless the caller explicitly passes approvalMode='auto'
  // or the user picks Autonomous agent mode. Plan mode still forces read-only.
  const approvalMode: 'ask' | 'auto' | 'readonly' = approvalModeProp ?? 'ask';

  const TEST_IDS = {
    container: 'agent-chat-panel',
    modelSelector: 'agent-model-selector',
    sessionTabs: 'agent-session-tabs',
    newSessionBtn: 'agent-new-session-btn',
    messagesContainer: 'agent-messages',
    messageUser: 'agent-message-user',
    messageAssistant: 'agent-message-assistant',
    toolResultCard: 'agent-tool-result',
    toolExecutionCard: 'agent-tool-executing',
    pendingBar: 'agent-pending-bar',
    pendingFile: 'agent-pending-file',
    acceptAllBtn: 'agent-accept-all-btn',
    rejectAllBtn: 'agent-reject-all-btn',
    autoModeToggle: 'agent-auto-mode-toggle',
    inputField: 'agent-input',
    sendBtn: 'agent-send-btn',
    stopBtn: 'agent-stop-btn',
    thinkingIndicator: 'agent-thinking',
    stepIndicator: 'agent-step',
    jumpToLatest: 'agent-jump-to-latest',
    diffViewer: 'agent-diff-viewer',
    commandApproval: 'agent-command-approval',
    allowBtn: 'agent-allow-btn',
    skipBtn: 'agent-skip-btn',
  } as const;

  // ─── External AI keys ───
  const openRouterApiKey = useAppStore((s) => s.openRouterApiKey);
  const claudeApiKey = useAppStore((s) => s.claudeApiKey);
  const openAiApiKey = useAppStore((s) => s.openAiApiKey);
  // LSP/linter diagnostics toggle for the coding agent (persisted)
  const lspEnabled = useAppStore((s) => s.lspEnabled);
  const setLspEnabled = useAppStore((s) => s.setLspEnabled);
  // P1-3: surfaces the upgrade modal when a Rust gate error fires.
  const setUpgradeBanner = useAppStore((s) => s.setUpgradeBanner);
  // Custom agents loaded from `.openllm/agents/*.md`
  const customAgents = useAppStore((s) => s.customAgents);
  const loadCustomAgents = useAppStore((s) => s.loadCustomAgents);

  // ─── Session management ───
  const [localSessions, setLocalSessions] = useState<ChatSession[]>([]);
  const isControlled = controlledSessions !== undefined;
  const sessions = isControlled ? controlledSessions : localSessions;
  // In controlled mode the parent owns the array reference, but that reference
  // can be stale inside closures. Keep a mutable ref to the latest prop so
  // functional state updates always operate on the current session list.
  const controlledSessionsRef = useRef(controlledSessions);
  controlledSessionsRef.current = controlledSessions;
  // Track when THIS instance initiates a session write via onSessionsChange so
  // the version-bump effect below doesn't invalidate its own cache (feedback loop:
  // setSessions → store version++ → version effect invalidates cache → re-fetch → setSessions).
  const selfInitiatedSessionWriteRef = useRef(false);
  const setSessions = useCallback((value: React.SetStateAction<ChatSession[]>) => {
    if (isControlled) {
      const next = typeof value === 'function'
        ? (value as (prev: ChatSession[]) => ChatSession[])(controlledSessionsRef.current ?? [])
        : value;
      controlledSessionsRef.current = next;
      selfInitiatedSessionWriteRef.current = true;
      onSessionsChange?.(next);
    } else {
      setLocalSessions(value);
    }
  }, [isControlled, onSessionsChange]);
  const [visibleTabIds, setVisibleTabIds] = useState<string[]>([]);
  const [activeSessionIdInternal, setActiveSessionIdInternal] = useState<string>('');
  const isControlledActiveSession = controlledActiveSessionId !== undefined;
  const activeSessionId = isControlledActiveSession ? (controlledActiveSessionId ?? '') : activeSessionIdInternal;
  const activeSessionIdRef = useRef(activeSessionId);
  activeSessionIdRef.current = activeSessionId;
  const setActiveSessionId = useCallback((id: string) => {
    setActiveSessionIdInternal(id);
    onActiveSessionChange?.(id);
  }, [onActiveSessionChange]);
  const [sessionsLoaded, setSessionsLoaded] = useState(false);
  const [agentPhase, setAgentPhase] = useState<AgentPhase>(AgentPhase.explore);
  // Doom-loop / stuck indicator surfaced to the UI
  const [agentStuck] = useState(false);
  // Track temp→DB ID promotions so lookups always resolve during async gaps
  const sessionIdMapRef = useRef<Record<string, string>>({});
  /**
   * /compact must shrink what the *model* sees without deleting the UI transcript.
   * Maps sessionId → compacted API history covering messages[0..cutoff).
   * Newer UI messages after cutoff are still expanded into the API payload.
   */
  const sessionCompactRef = useRef<
    Map<string, { apiOverride: ApiChatMessage[]; cutoffMessageCount: number }>
  >(new Map());
  /** Bumped on compact so the dial re-reads model-facing usage. */
  const [compactEpoch, setCompactEpoch] = useState(0);
  const resolveSessionId = useCallback((id: string): string => {
    return sessionIdMapRef.current[id] || id;
  }, []);
  const activeSession = sessions.find((s) => s.id === resolveSessionId(activeSessionId)) || sessions.find((s) => s.id === activeSessionId) || null;
  const activeMessages = activeSession?.messages ?? [];
  const [isLoadingSession, setIsLoadingSession] = useState(false);

  // Publish model-facing token usage so the composer dial drops after /compact.
  // Must sit AFTER activeMessages is defined (TDZ — const is not hoisted).
  useEffect(() => {
    if (!onModelContextUsageChange) return;
    const sid = resolveSessionId(activeSessionId);
    const compact = sessionCompactRef.current.get(sid);
    if (!compact?.apiOverride?.length) {
      onModelContextUsageChange(null);
      return;
    }
    const api = buildApiChatHistoryWithCompact(activeMessages, {
      apiOverride: compact.apiOverride,
      cutoffMessageCount: compact.cutoffMessageCount,
    });
    onModelContextUsageChange(estimateMessagesTokens(api));
  }, [
    activeSessionId,
    activeMessages,
    compactEpoch,
    resolveSessionId,
    onModelContextUsageChange,
  ]);

  // Records the message ids that already existed when a session became the
  // active one ("backlog"). These are pre-existing history — they must NOT
  // replay the rise-in animation when the chat (re)mounts, which previously
  // caused a little jitter/wave on every session load or switch. Only messages
  // that arrive *live* (user send / assistant stream) are absent from this set,
  // so they still animate in naturally.
  const settledIdsRef = useRef<Record<string, Set<string>>>({});
  // Seed the backlog synchronously during render (before commit) so a session
  // that already has its messages in `sessions` when it activates never mounts
  // them with the animation class. Guarded per-activation so live appends that
  // occur later aren't swept in.
  const seededSessionRef = useRef<string | null>(null);
  const activeResolvedId = resolveSessionId(activeSessionId);
  if (seededSessionRef.current !== activeResolvedId) {
    const sess = sessions.find((s) => s.id === activeResolvedId);
    if (sess) {
      const set = settledIdsRef.current[activeResolvedId] ?? new Set<string>();
      for (const m of sess.messages) set.add(m.id);
      settledIdsRef.current[activeResolvedId] = set;
    }
    seededSessionRef.current = activeResolvedId;
  }
  // Streaming / run flag — declared early because the session-load and
  // showChat effects below read it (TDZ guard).
  const [isStreaming, setIsStreaming] = useState(false);
  // Session currently owning the agent loop (survives tab switches). Declared
  // early for the same reason as isStreaming — read by the showChat effect.
  const [runningSessionId, setRunningSessionId] = useState<string | null>(null);
  const runningSessionIdRef = useRef<string | null>(null);

  // Keep the sidebar's session-specific running indicator alive when the user
  // views another chat. The selected chat's own live UI is gated separately.
  useEffect(() => {
    onRunningSessionChange?.(runningSessionId);
  }, [runningSessionId, onRunningSessionChange]);

  // Mirror the internal session-load flag up to the parent so a unified
  // loading state can be shown across the agentic tab (e.g. during switches).
  const reportSessionLoad = useCallback((loading: boolean) => {
    setIsLoadingSession(loading);
    onSessionLoadChange?.(loading);
  }, [onSessionLoadChange]);

  // Keep the parent chat chrome visible when:
  // - this session has messages
  // - a run is active for this session (even if messages not yet hydrated)
  // - this selected session owns the active run
  // Never flip to "empty welcome" mid-load or mid-generation.
  useEffect(() => {
    const resolved = resolveSessionId(activeSessionId);
    const hasMsgs = activeMessages.length > 0;
    const runActive = isStreaming && !!runningSessionId && (
      runningSessionId === resolved ||
      runningSessionId === activeSessionId ||
      resolveSessionId(runningSessionId) === resolved
    );
    const realSession = Boolean(resolved) && !resolved.startsWith('temp-');
    const showChat = hasMsgs || runActive || (isLoadingSession && realSession);
    onHasMessagesChange?.(showChat);
  }, [
    activeMessages.length,
    activeSessionId,
    isStreaming,
    runningSessionId,
    isLoadingSession,
    onHasMessagesChange,
    resolveSessionId,
  ]);

  useEffect(() => {
    setSessionsLoaded(false);
  }, [workspaceRoot]);

  // Reload custom agents whenever the workspace changes.
  useEffect(() => {
    if (workspaceRoot) {
      loadCustomAgents().catch(() => {});
    }
  }, [workspaceRoot, loadCustomAgents]);

  // Load sessions from DB on mount (or create default). When the parent
  // controls the active session / model, don't clobber its selection.
  useEffect(() => {
    if (sessionsLoaded) return;
    if (isControlled || disableInternalSessionLoad) {
      setSessionsLoaded(true);
      return;
    }
    let cancelled = false;
    const controlledActive = isControlledActiveSession ? controlledActiveSessionId : undefined;
    const controlledModel = externalSelectedModel ?? undefined;
    // Pick a valid model for the session, falling back to the first available model.
    const isValidModel = (modelName?: string) => {
      if (!modelName) return false;
      if (categorizedModels.local.includes(modelName)) return true;
      if (categorizedModels.openrouter.some((m) => m.id === modelName)) return true;
      if (categorizedModels.openai.some((m) => m.id === modelName)) return true;
      if (categorizedModels.claude.some((m) => m.id === modelName)) return true;
      if ((categorizedModels.ninerouter ?? []).some((m) => m.id === modelName)) return true;
      return false;
    };
    const firstModel =
      categorizedModels.local[0] ??
      (categorizedModels.ninerouter ?? [])[0]?.id ??
      categorizedModels.openrouter[0]?.id ??
      categorizedModels.openai[0]?.id ??
      categorizedModels.claude[0]?.id ??
      '';
    const sessionModel = (modelName?: string) =>
      isValidModel(modelName) ? modelName! : firstModel;
    (async () => {
      try {
        const dbSessions = await listAgentSessions(workspaceRoot);
        if (cancelled) return;
        if (dbSessions.length === 0) {
          // No persisted chats yet — use an in-memory temp composer. A real
          // DB session is only created on the first send (lazy materialize).
          const tempId = `temp-${Date.now()}`;
          const model = sessionModel();
          if (cancelled) return;
          setSessions([{
            id: tempId,
            title: 'New Chat',
            messages: [],
            modelName: model,
            createdAt: new Date().toISOString(),
            lastActiveAt: new Date().toISOString(),
          }]);
          if (!controlledActive) setActiveSessionId(tempId);
          setVisibleTabIds([tempId]);
          if (controlledModel === undefined) setSelectedModel(model);
          setSessionsLoaded(true);
          return;
        }
        const loaded: ChatSession[] = [];
        for (const dbSess of dbSessions) {
          const dbMessages = await getAgentMessages(dbSess.id);
          loaded.push({
            id: dbSess.id,
            title: dbSess.title,
            messages: dbMessages.map((m) => {
              // Hydrate structured payloads (toolResults, pendingEdits, editSummary)
              // that we serialize into tool_calls_json on save. Older messages
              // may have null or only `toolCalls` — handle both shapes.
              let extra: Partial<AgentMessage> = {};
              if (m.tool_calls_json) {
                try {
                  const parsed = JSON.parse(m.tool_calls_json);
                  if (parsed && typeof parsed === 'object') {
                    if (Array.isArray(parsed)) {
                      extra = { toolCalls: parsed };
                    } else {
                      extra = {
                        toolCalls: parsed.toolCalls,
                        toolResults: parsed.toolResults,
                        pendingEdits: parsed.pendingEdits,
                        editSummary: parsed.editSummary,
                        fileSnapshots: parsed.fileSnapshots,
                      };
                    }
                  }
                } catch { /* ignore malformed json */ }
              }
              const attachmentName =
                m.attachment_name ?? resolveAttachmentName({ content: m.content });
              return {
                id: m.id,
                role: m.role as 'user' | 'assistant' | 'tool',
                content: m.content,
                createdAt: m.created_at,
                attachmentName,
                ...extra,
              };
            }),
            modelName: dbSess.model_name,
            createdAt: dbSess.created_at,
            lastActiveAt: dbSess.updated_at,
          });
        }
        if (!cancelled) {
          // Always open on a fresh temp composer; history stays in the sidebar.
          const tempId = `temp-${Date.now()}`;
          const initialModel = sessionModel(loaded[0]?.modelName);
          const tempSession: ChatSession = {
            id: tempId,
            title: 'New Chat',
            messages: [],
            modelName: initialModel,
            createdAt: new Date().toISOString(),
            lastActiveAt: new Date().toISOString(),
          };
          const withTemp = [tempSession, ...loaded.map((s) =>
            s.id === loaded[0].id ? { ...s, modelName: initialModel } : s
          )];
          setSessions(withTemp);
          const targetId = controlledActive && loaded.some((s) => s.id === controlledActive)
            ? controlledActive
            : tempId;
          if (!controlledActive) setActiveSessionId(tempId);
          setVisibleTabIds([targetId]);
          if (controlledModel === undefined) setSelectedModel(initialModel);
          setSessionsLoaded(true);
        }
      } catch {
        // Fallback: in-memory only
        if (!cancelled) {
          const fallback: ChatSession = {
            id: `session-${Date.now()}`,
            title: 'New Chat',
            messages: [],
            modelName: sessionModel(),
            createdAt: new Date().toISOString(),
            lastActiveAt: new Date().toISOString(),
          };
          setSessions([fallback]);
          if (!controlledActive) setActiveSessionId(fallback.id);
          setVisibleTabIds([fallback.id]);
          if (controlledModel === undefined) setSelectedModel(fallback.modelName);
          setSessionsLoaded(true);
        }
      }
    })();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workspaceRoot, sessionsLoaded, isControlledActiveSession, controlledActiveSessionId, externalSelectedModel, setActiveSessionId, isControlled, disableInternalSessionLoad]);

  // ─── Per-session state ───
  const [input, setInput] = useState('');
  const [queuedMessages, setQueuedMessages] = useState<string[]>([]);
  // Mirror the queue length to the parent composer for the queue hint.
  // Effect, not render-time call, so a parent setState never fires mid-render.
  useEffect(() => {
    onQueuedChange?.(queuedMessages.length);
  }, [queuedMessages.length, onQueuedChange]);
  useEffect(() => {
    if (!workspaceRoot) return;
    let cancelled = false;
    loadAgentSkills({ workspaceRoot, disabledIds: disabledSkillIds, patterns: FAST_SKILL_PATTERNS })
      .then(skills => {
        if (!cancelled) setAvailableSkills(skills);
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [workspaceRoot, disabledSkillIds]);

  // A3: @-mention picker state
  const [mentionQuery, setMentionQuery] = useState<string | null>(null);
  const [mentionResults, setMentionResults] = useState<MentionSuggestion[]>([]);
  const [mentionIndex, setMentionIndex] = useState(0);

  // A4: Slash command picker state
  const [slashQuery, setSlashQuery] = useState<string | null>(null);
  const [slashIndex, setSlashIndex] = useState(0);

  // A5: Skills picker state
  const [skillQuery, setSkillQuery] = useState<string | null>(null);
  const [skillIndex, setSkillIndex] = useState(0);
  const [availableSkills, setAvailableSkills] = useState<Skill[]>([]);

  // A4b: Slash menu = fixed meta commands + every discovered skill, so users
  // can pick a skill directly from the / menu (Codex-style skill listing).
  const SLASH_MENU_BASE: Array<{ id: string; label: string; skillId?: string }> = [
    { id: '/skills', label: 'Use a specific skill' },
    { id: '/compact', label: 'Compact context window' },
    { id: '/lsp on', label: 'Enable LSP' },
    { id: '/lsp off', label: 'Disable LSP' },
    { id: '/lsp status', label: 'Check LSP status' },
    { id: '/help', label: 'Show help' },
  ];
  const slashMenuEntries = useMemo(() => {
    const skillEntries = availableSkills.map((s) => ({
      id: `/skills ${s.name}`,
      label: s.description || s.id,
      skillId: s.id,
    }));
    return [...SLASH_MENU_BASE, ...skillEntries];
  }, [availableSkills]);
  const inputRefA3 = useRef<HTMLTextAreaElement>(null);
  // Attachment (paperclip) state — ported from ChatInput.tsx to the agentic tab.
  const [attachment, setAttachment] = useState<ChatAttachment | null>(null);
  // Holds an attachment passed in via the imperative sendMessage so the
  // deferred handleSend reads it even if React hasn't re-rendered the
  // handleSend closure yet.
  const pendingAttachmentRef = useRef<ChatAttachment | null>(null);
  // Per-message attachment snapshots for queued follow-ups. The live
  // `attachment`/`pendingAttachmentRef` slots belong to the running turn —
  // without a parallel queue a queued send would steal the live turn's file
  // (or reuse a consumed one). Drained one-per-flush by the auto-send effect.
  const pendingAttachmentQueueRef = useRef<ChatAttachment[]>([]);
  // Last external send fingerprint (message + attachment name + size).
  // Guards the double-invocation path: AgentTab.sendMessage fires on the
  // click AND the readiness-flush effect can re-fire the same text while the
  // first send is still materializing its temp session. Same text within the
  // window is the same user intent — drop the dupe. Size (not timestamp) is
  // the third leg so identical text on a DIFFERENT file still sends; a true
  // intentional resend reuses the same text after the window or with the
  // same content after user confirmation.
  const lastExternalSendRef = useRef<{ key: string; at: number } | null>(null);
  const [attaching, setAttaching] = useState(false);
  const [attachError, setAttachError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  /**
   * Live status while waiting (prep / tools / model turn).
   * User-facing only — never "waiting for model".
   */
  const [prepStatus, setPrepStatus] = useState<string | null>(null);
  const [streamingContent, setStreamingContent] = useState('');
  const [selectedModelInternal, setSelectedModelInternal] = useState('');
  const selectedModel = externalSelectedModel ?? selectedModelInternal;
  const setSelectedModel = useCallback((model: string) => {
    onModelChange?.(model);
    if (externalSelectedModel === undefined) {
      setSelectedModelInternal(model);
    }
  }, [externalSelectedModel, onModelChange]);

  // Local models use Settings → Optimization → Context Length; cloud models use catalog windows.
  const contextBudget = useMemo(
    () => getContextBudget(selectedModel, optimizationSettings?.num_ctx),
    [selectedModel, optimizationSettings?.num_ctx],
  );

  // Track when the panel is actually ready to send: sessions are loaded,
  // a session is active, and a model is selected. A pending message sent
  // before ready (e.g. user clicks the inline composer too early) is queued
  // and flushed once the panel becomes ready.
  const isReady = sessionsLoaded && activeSessionId !== '' && selectedModel !== '';
  useEffect(() => {
    onReady?.(isReady);
  }, [isReady, onReady]);
  const pendingExternalMessageRef = useRef<{ message: string; attachment?: ChatAttachment } | null>(null);

  const [agentModeInternal, setAgentModeInternal] = useState<AgentMode>('build');
  const [modeDropdownOpen, setModeDropdownOpen] = useState(false);
  const [modelDropdownOpen, setModelDropdownOpen] = useState(false);
  const modeDropdownRef = useRef<HTMLDivElement>(null);
  const modelDropdownRef = useRef<HTMLDivElement>(null);

  const selectedModelDisplayName = useMemo(() => {
    if (!selectedModel) return 'Select a model';
    if (categorizedModels.local.includes(selectedModel)) return selectedModel;
    for (const provider of ['openrouter', 'openai', 'claude', 'ninerouter'] as const) {
      const found = categorizedModels[provider]?.find((m) => m.id === selectedModel);
      if (found) return found.name;
    }
    return selectedModel;
  }, [selectedModel, categorizedModels]);

  const agentMode = externalAgentMode ?? agentModeInternal;
  const setAgentMode = useCallback((mode: AgentMode) => {
    onAgentModeChange?.(mode);
    if (externalAgentMode === undefined) {
      setAgentModeInternal(mode);
    }
  }, [externalAgentMode, onAgentModeChange]);


  useEffect(() => {
    onPhaseChange?.(agentPhase);
  }, [agentPhase, onPhaseChange]);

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
    if (!modelDropdownOpen) return;
    const handleClick = (e: MouseEvent) => {
      if (modelDropdownRef.current && !modelDropdownRef.current.contains(e.target as Node)) {
        setModelDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClick);
    return () => document.removeEventListener('mousedown', handleClick);
  }, [modelDropdownOpen]);

  const [latestPlan, setLatestPlan] = useState<string | null>(null);
  /** Live plan/tasks from the runner (todos + plan.md + completed status). */
  const [livePlanState, setLivePlanState] = useState<LivePlanState | null>(null);
  const planNameRef = useRef<string | null>(null);
  const [pendingPlanContent, setPendingPlanContent] = useState<string | null>(null);
  const [planSendPending, setPlanSendPending] = useState(false);
  const [sessionAutoApproveCommands, setSessionAutoApproveCommands] = useState(false);

  // Sync plan mode, trust tier, and permissions whenever access/mode changes.
  // Always reloads permissions so leaving readonly restores write tools.
  // Plan / read-only always win over auto (no silent writes while planning).
  useEffect(() => {
    const _trustLevel: TrustLevel =
      approvalMode === 'readonly' || agentMode === 'plan'
        ? 'low'
        : approvalMode === 'auto' || agentMode === 'auto'
          ? 'high'
          : 'medium';
    for (const exec of Object.values(toolExecutorsRef.current)) {
      exec.setPlanMode(agentMode === 'plan');
      exec.setTrustLevel(_trustLevel);
      loadPermissions(workspaceRoot, _trustLevel).then((perms) => {
        const next = { ...perms };
        if (approvalMode === 'readonly' || agentMode === 'plan') {
          for (const tool of READONLY_DENIED_TOOLS) next[tool] = 'deny';
        }
        exec.setPermissions(next);
      }).catch(() => {});
    }
  }, [agentMode, approvalMode, workspaceRoot]);

  // Prefer structured livePlanState from the runner; fall back to latestPlan markdown.
  // Guarded by lastEmittedPlanRef so we only fire on an actual change — depending
  // on the callback identity would re-fire every render if the parent passes an
  // inline arrow, which loops infinitely (the parent's handler sets state).
  const lastEmittedPlanRef = useRef<string | null>(null);
  useEffect(() => {
    if (livePlanState) {
      const serialized = `live:${JSON.stringify(livePlanState)}`;
      if (lastEmittedPlanRef.current === serialized) return;
      lastEmittedPlanRef.current = serialized;
      onPlanUpdate?.(livePlanState);
      return;
    }
    const serialized = latestPlan ?? null;
    if (lastEmittedPlanRef.current === serialized) return;
    lastEmittedPlanRef.current = serialized;
    onPlanUpdate?.(latestPlan ? parsePlanFromMarkdown(latestPlan) : null);
  }, [latestPlan, livePlanState, onPlanUpdate]);

  const fetchedSessionIdsRef = useRef<Set<string>>(new Set());
  const agentSessionMessagesVersion = useAppStore((s) => s.agentSessionMessagesVersion);

  // Clear the fetched cache when switching projects so we don't accidentally
  // skip fetching a session in the new project that happens to share an ID
  // with a cached session from the old project.
  useEffect(() => {
    fetchedSessionIdsRef.current.clear();
  }, [workspaceRoot]);

  // Monotonic token so a stale (cancelled) fetch can never leave the
  // loading spinner stuck: only the latest effect run may clear it.
  const loadTokenRef = useRef(0);
  // Pagination bookkeeping for the active session.
  // Agent turns produce many tool/assistant messages; a tiny page made history
  // look like "half the chat vanished" when reloading or switching tabs.
  const PAGE_SIZE = 80;
  const hasMoreRef = useRef(false);
  const oldestIdRef = useRef<string | null>(null);
  // Which session the current hasMore/oldestId bookkeeping belongs to.
  const paginationSessionIdRef = useRef<string | null>(null);
  const loadingOlderRef = useRef(false);
  const [sessionLoadError, setSessionLoadError] = useState<string | null>(null);
  const sessionLoadErrorRef = useRef<string | null>(null);
  // Bumped by refresh() so the load effect below re-runs even when we're
  // switching back into a session we've already hydrated in memory (the
  // fetchedSessionIdsRef guard would otherwise skip the re-fetch).
  const [refreshNonce, setRefreshNonce] = useState(0);
  const forceRefreshSessionRef = useRef<string | null>(null);

  // When the shared store's session messages change (other tab wrote), invalidate
  // hydration cache so both editor + agentic panels re-sync from freshest source.
  // Skip if this instance just wrote (self-initiated) — otherwise the version
  // bump from our own setSessions invalidates the cache we just hydrated,
  // causing: setSessions → version++ → cache invalidation → re-fetch → setSessions.
  const lastMessagesVersionRef = useRef(agentSessionMessagesVersion);
  useEffect(() => {
    if (lastMessagesVersionRef.current === agentSessionMessagesVersion) return;
    lastMessagesVersionRef.current = agentSessionMessagesVersion;
    if (selfInitiatedSessionWriteRef.current) {
      selfInitiatedSessionWriteRef.current = false;
      return;
    }
    const resolvedId = activeSessionId ? resolveSessionId(activeSessionId) : null;
    if (resolvedId) fetchedSessionIdsRef.current.delete(resolvedId);
    setRefreshNonce((n) => n + 1);
  }, [agentSessionMessagesVersion, activeSessionId, resolveSessionId]);

  // Load messages for the active session when the activeSessionId changes
  // (or when we first learn about a session after the initial load). This
  // keeps the chat in sync with the DB/source of truth, even when the parent
  // controls the session list.
  // Track previous session so we can clear stale messages on switch
  const prevActiveSessionRef = useRef<string>('');
  useEffect(() => {
    if (!sessionsLoaded || !activeSessionId) return;
    if (!isControlledActiveSession) return;
    const resolvedId = resolveSessionId(activeSessionId);

    // ── Chat-leak fix ──
    // When switching to a different session, immediately clear the OLD
    // session's messages from the in-memory sessions list so they don't
    // render on screen while the new session's messages are being fetched
    // from the database. Without this, the old messages remain visible
    // (and interactable!) for the duration of the async DB call.
    const prevId = prevActiveSessionRef.current;
    if (prevId && prevId !== resolvedId && !prevId.startsWith('temp-')) {
      setSessions((prev) =>
        prev.map((s) =>
          s.id === prevId ? { ...s, messages: [] } : s,
        ),
      );
      // Remove from fetched set so re-selecting the old session later
      // triggers a fresh DB hydration instead of showing empty messages.
      fetchedSessionIdsRef.current.delete(prevId);
    }
    prevActiveSessionRef.current = resolvedId;

    const session = sessions.find((s) => s.id === resolvedId);
    if (resolvedId.startsWith('temp-')) return;
    // During an ACTIVE run on this session, the loop owns the transcript:
    // never overwrite live messages with a DB snapshot mid-stream. The DB
    // write for the in-flight turn lands after the loop settles; hydrating
    // now would wipe the user's just-sent bubble and the streaming reply.
    // (Stuck-"Thinking…" root cause: temp→real promotion + message append
    // re-rendered this effect, the guard below saw 1 in-memory message and
    // returned early on one path but the fetch path on re-runs replaced the
    // live transcript with the pre-send DB snapshot — user bubble vanished,
    // reply committed to a different row, UI showed spinner forever.)
    if (resolveSessionId(activeSessionIdRef.current) === resolvedId && (isStreamingRef.current || sendInFlightRef.current)) {
      logFlow('session', 'hydrate skipped — run active on this session', { sessionId: resolvedId });
      return;
    }
    const forceRefresh = forceRefreshSessionRef.current === resolvedId;
    if (forceRefresh) {
      forceRefreshSessionRef.current = null;
      // Never replace a live transcript while the agent owns this session.
      if (isStreamingRef.current || sendInFlightRef.current) return;
      setSessions((prev) => prev.map((item) =>
        item.id === resolvedId ? { ...item, messages: [] } : item,
      ));
    }
    // Prefer the store's session messages when they already have content —
    // the other tab (editor vs agentic) may have written fresher history via
    // setAgentSessions, and re-fetching would only race with that update.
    if (!forceRefresh && session && session.messages.length > 0) {
      // Already have messages in memory — ensure we land at the bottom of the
      // conversation (not the top). Double rAF so layout for code blocks /
      // images has settled and scrollHeight is accurate. Also report load
      // complete so the parent's unified loading state clears immediately
      // (in-memory switches are instant — no DB fetch occurs here).
      // Only reset pagination bookkeeping if this is a different session than
      // the one we last paginated — otherwise a re-run triggered by a message
      // prepend/append would wipe in-flight pagination state.
      if (paginationSessionIdRef.current !== resolvedId) {
        hasMoreRef.current = false;
        oldestIdRef.current = null;
        paginationSessionIdRef.current = resolvedId;
      }
      // Mark hydrated so we don't immediately re-hit the DB on every version bump
      // when the store already holds a non-empty transcript.
      fetchedSessionIdsRef.current.add(resolvedId);
      reportSessionLoad(false);
      requestAnimationFrame(() => requestAnimationFrame(() => jumpToLatest()));
      return;
    }
    if (fetchedSessionIdsRef.current.has(resolvedId)) {
      // Already hydrated this session from the DB in a prior run. Clear any
      // lingering loading flag (belt-and-suspenders against a stuck spinner)
      // and bail — a re-fetch is unnecessary.
      reportSessionLoad(false);
      return;
    }

    const token = ++loadTokenRef.current;
    hasMoreRef.current = false;
    oldestIdRef.current = null;
    setSessionLoadError(null);
    sessionLoadErrorRef.current = null;
    let cancelled = false;
    reportSessionLoad(true);
    (async () => {
      try {
        // Fetch only the most recent page so a long history doesn't block
        // the switch or balloon memory. Older messages load on scroll-up.
        const dbMessages = await getAgentMessages(resolvedId, { limit: PAGE_SIZE });
        if (cancelled) return;
        const hydrated: AgentMessage[] = dbMessages.map((m) => {
          let extra: Partial<AgentMessage> = {};
          if (m.tool_calls_json) {
            try {
              const parsed = JSON.parse(m.tool_calls_json);
              if (parsed && typeof parsed === 'object') {
                if (Array.isArray(parsed)) {
                  extra = { toolCalls: parsed };
                } else {
                  extra = {
                    toolCalls: parsed.toolCalls,
                    toolResults: parsed.toolResults,
                    pendingEdits: parsed.pendingEdits,
                    editSummary: parsed.editSummary,
                    fileSnapshots: parsed.fileSnapshots,
                  };
                }
              }
            } catch { /* ignore malformed json */ }
          }
          return {
            id: m.id,
            role: m.role as 'user' | 'assistant' | 'tool',
            content: m.content,
            createdAt: m.created_at,
            attachmentName:
              m.attachment_name ?? resolveAttachmentName({ content: m.content }),
            ...extra,
          };
        });
        if (hydrated.length === 0) {
          // Empty session — remember it so we don't refetch, but keep the
          // loading flag cleared.
          fetchedSessionIdsRef.current.add(resolvedId);
          setSessions((prev) => {
            if (prev.some((s) => s.id === resolvedId)) return prev;
            return [
              {
                id: resolvedId,
                title: 'New Chat',
                messages: [],
                modelName: selectedModel,
                createdAt: new Date().toISOString(),
                lastActiveAt: new Date().toISOString(),
              },
              ...prev,
            ];
          });
          return;
        }
        // A full page implies there may be older messages to load on scroll-up.
        hasMoreRef.current = hydrated.length >= PAGE_SIZE;
        oldestIdRef.current = hydrated[0].id;
        paginationSessionIdRef.current = resolvedId;
        fetchedSessionIdsRef.current.add(resolvedId);
        // These hydrated messages are pre-existing history — record them as
        // settled so they mount without the rise-in animation (no jitter).
        const settled = settledIdsRef.current[resolvedId] ?? new Set<string>();
        for (const m of hydrated) settled.add(m.id);
        settledIdsRef.current[resolvedId] = settled;
        setSessions((prev) => {
          const exists = prev.some((s) => s.id === resolvedId);
          if (exists) {
            return prev.map((s) =>
              s.id === resolvedId
                ? { ...s, messages: hydrated, lastActiveAt: new Date().toISOString() }
                : s,
            );
          } else {
            return [
              {
                id: resolvedId,
                title: 'New Chat',
                messages: hydrated,
                modelName: selectedModel,
                createdAt: new Date().toISOString(),
                lastActiveAt: new Date().toISOString(),
              },
              ...prev,
            ];
          }
        });
        // Scroll to the bottom once the hydrated messages have painted. Use a
        // triple rAF: one for React commit, then two for layout (code blocks,
        // images) to settle so scrollHeight is accurate — otherwise we land
        // near the top of a tall conversation.
        requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => jumpToLatest())));
      } catch (e) {
        // Surface the real error with a retry affordance instead of
        // silently leaving the chat empty (and the spinner stuck).
        const message = e instanceof Error ? e.message : String(e);
        console.error('[AgentChatPanel] loadMessages failed:', message);
        if (cancelled) return;
        sessionLoadErrorRef.current = message;
        setSessionLoadError(message);
        onDbError?.(`Failed to load conversation: ${message}`);
      } finally {
        // Only the most recent effect run may clear the flag — a stale,
        // cancelled fetch must never strand (or prematurely clear) it.
        if (token === loadTokenRef.current) reportSessionLoad(false);
      }
    })();
    return () => { cancelled = true; };
  }, [activeSessionId, sessionsLoaded, isControlledActiveSession, resolveSessionId, sessions, isControlled, refreshNonce]);

  // Load an older page of messages (preceding oldestIdRef) and prepend it,
  // preserving the user's scroll position so the view doesn't jump.
  const loadOlderMessages = useCallback(async () => {
    if (loadingOlderRef.current || !hasMoreRef.current || !oldestIdRef.current) return;
    const resolvedId = resolveSessionId(activeSessionId);
    if (!resolvedId || resolvedId.startsWith('temp-')) return;
    loadingOlderRef.current = true;
    const container = messagesContainerRef.current;
    const prevScrollHeight = container?.scrollHeight ?? 0;
    const prevScrollTop = container?.scrollTop ?? 0;
    try {
      const older = await getAgentMessages(resolvedId, {
        limit: PAGE_SIZE,
        beforeId: oldestIdRef.current,
      });
      if (older.length === 0) {
        hasMoreRef.current = false;
        return;
      }
      const hydrated: AgentMessage[] = older.map((m) => {
        let extra: Partial<AgentMessage> = {};
        if (m.tool_calls_json) {
          try {
            const parsed = JSON.parse(m.tool_calls_json);
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
              extra = {
                toolCalls: parsed.toolCalls,
                toolResults: parsed.toolResults,
                pendingEdits: parsed.pendingEdits,
                editSummary: parsed.editSummary,
                fileSnapshots: parsed.fileSnapshots,
              };
            }
          } catch { /* ignore malformed json */ }
        }
        return {
          id: m.id,
          role: m.role as 'user' | 'assistant' | 'tool',
          content: m.content,
          createdAt: m.created_at,
          attachmentName:
            m.attachment_name ?? resolveAttachmentName({ content: m.content }),
          ...extra,
        };
      });
      hasMoreRef.current = older.length >= PAGE_SIZE;
      oldestIdRef.current = hydrated[0].id;
      paginationSessionIdRef.current = resolvedId;
      setSessions((prev) => prev.map((s) =>
        s.id === resolvedId
          ? { ...s, messages: [...hydrated, ...s.messages] }
          : s,
      ));
      // After React paints the prepended rows, restore the viewport so the
      // user stays anchored on the message they were reading.
      requestAnimationFrame(() => {
        if (!messagesContainerRef.current) return;
        const delta = messagesContainerRef.current.scrollHeight - prevScrollHeight;
        messagesContainerRef.current.scrollTop = prevScrollTop + delta;
      });
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      console.error('[AgentChatPanel] loadOlderMessages failed:', message);
      hasMoreRef.current = false;
    } finally {
      loadingOlderRef.current = false;
    }
  }, [activeSessionId, resolveSessionId, setSessions, selectedModel]);

  // Auto-send next queued message when streaming finishes
  useEffect(() => {
    // Never flush while a Stop is armed (Stop intentionally leaves the queue
    // parked) or while a send is already claimed — otherwise the flush races
    // an in-flight materialization and re-creates the double-DB-session bug.
    if (!isStreaming && !stopRequestedRef.current && queuedMessages.length > 0 && !runLockRef.current && !sendInFlightRef.current) {
      const nextMsg = queuedMessages[0];
      setQueuedMessages((prev) => prev.slice(1));
      // Drain the matching attachment snapshot (if any) into the live slot so
      // the flushed turn carries its own file, not the current composer's.
      const nextAttachment = pendingAttachmentQueueRef.current.shift();
      if (nextAttachment) {
        setAttachment(nextAttachment);
        pendingAttachmentRef.current = nextAttachment;
      }
      setInput(nextMsg);
      const timer = setTimeout(() => { handleSendRef.current?.(); }, 50);
      return () => clearTimeout(timer);
    }
  }, [isStreaming, queuedMessages]);
  const [showDiff, setShowDiff] = useState<string | null>(null);
  const [agentStep, setAgentStep] = useState(0);
  const [showAcceptMenu, setShowAcceptMenu] = useState(false);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const messagesContainerRef = useRef<HTMLDivElement>(null);
  // Sticky-bottom scrolling: only auto-scroll while the user is at/near the
  // bottom of the chat. If they scroll up to read earlier content, we stop
  // forcing scroll on every new token and instead show a "jump to latest"
  // affordance. This is what the tester complained about — being unable to
  // scroll up while a long response was streaming.
  const isAtBottomRef = useRef(true);
  const [isAtBottom, setIsAtBottom] = useState(true);
  const streamSeqRef = useRef<number>(0);
  const stopRequestedRef = useRef(false);
  const isStreamingRef = useRef(false);
  const streamingContentRef = useRef('');
  /** Tokens that arrived before isStreamingRef was true (should be rare after P0). */
  const earlyTokenBufferRef = useRef('');
  /** Throttle React paints for streaming text (ref still updates every token). */
  const streamPaintTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Tracks whether we've shown a placeholder card for an in-flight tool call
  // so raw JSON doesn't flash on screen before parseToolCallsFromResponse
  // can assemble the complete object.
  const pendingToolPlaceholderRef = useRef(false);
  // Phase 2: Prevent concurrent agent loops.
  // NOTE: this is a ref (not state) on purpose — both AgentChatPanel mounts
  // (AgentTab + editor side pane) must NOT share it, and the double-invoked
  // send path (AgentTab.sendMessage timer + readiness flush) must see the
  // claim synchronously. Each mount owns its own guard.
  const runLockRef = useRef<Promise<unknown> | null>(null);
  // Sync in-flight flag: set the moment a send claims the run, cleared only
  // when the loop settles. Unlike isStreaming state (async), this is visible
  // to a second send arriving in the same tick — the actual double-send fix.
  const sendInFlightRef = useRef(false);

  const flushStreamingPaint = useCallback(() => {
    if (streamPaintTimerRef.current) {
      clearTimeout(streamPaintTimerRef.current);
      streamPaintTimerRef.current = null;
    }
    setStreamingContent(streamingContentRef.current);
  }, []);

  const scheduleStreamingPaint = useCallback(() => {
    // Paint every animation frame for smooth cloud + local streaming (avoid bulk jumps).
    if (streamPaintTimerRef.current) return;
    streamPaintTimerRef.current = setTimeout(() => {
      streamPaintTimerRef.current = null;
      setStreamingContent(streamingContentRef.current);
    }, 16);
  }, []);

  // Track which edits we've already processed via executor so we don't
  // double-apply when CodingWindow fires accept/reject callbacks.
  const processedEditIdsRef = useRef<Set<string>>(new Set());

  // Clear processed edit IDs when switching sessions to avoid cross-session collisions
  useEffect(() => {
    processedEditIdsRef.current.clear();
  }, [activeSessionId]);

  useEffect(() => {
    if (!showAcceptMenu) return;
    const handleWindowClick = () => setShowAcceptMenu(false);
    window.addEventListener('click', handleWindowClick);
    return () => window.removeEventListener('click', handleWindowClick);
  }, [showAcceptMenu]);

  // Watch pendingEdits prop for status changes coming from CodingWindow's
  // DiffViewer (main editor). When the user clicks Accept/Reject there,
  // CodingWindow updates local state — this effect sees the change and
  // calls the executor to actually write/revert the file.
  useEffect(() => {
    const executor = getToolExecutor(activeSessionId);
    const currentIds = new Set(pendingEdits.map((e) => e.id));
    // Clean up IDs for edits that have left the pending list
    for (const id of processedEditIdsRef.current) {
      if (!currentIds.has(id)) processedEditIdsRef.current.delete(id);
    }
    for (const edit of pendingEdits) {
      if (edit.status === 'accepted' && !processedEditIdsRef.current.has(edit.id)) {
        processedEditIdsRef.current.add(edit.id);
        executor.acceptEdit(edit.id).then(({ lintIssues }) => {
          onEditsUpdate(executor.getPendingEdits());
          onFileModified?.(edit.path);
          if (lintIssues && lintIssues.length > 0) {
            const lintMsg = lintIssues
              .map((i) => `${i.severity}: ${i.path}${i.line ? `:${i.line}` : ''} — ${i.message}`)
              .join('\n');
            const lintNotif: AgentMessage = {
              id: `lint-${Date.now()}`,
              role: 'assistant',
              content: `Lint issues detected after accepting edit:\n${lintMsg}\n\nYou can ask me to fix these issues.`,
              createdAt: new Date().toISOString(),
            };
            updateSessionMessages(activeSessionId, (prev) => [...prev, lintNotif]);
            dbSaveMessage(activeSessionId, lintNotif);
          }
        });
      } else if (edit.status === 'rejected' && !processedEditIdsRef.current.has(edit.id)) {
        processedEditIdsRef.current.add(edit.id);
        executor.rejectEdit(edit.id).then((success) => {
          if (success) {
            onEditsUpdate(executor.getPendingEdits());
            onFileModified?.(edit.path);
          }
        });
      }
    }
  }, [pendingEdits, activeSessionId, onEditsUpdate, onFileModified]);

  // ─── File tree cache ───
  // Built once per workspace open and invalidated when the file explorer
  // refreshes. Avoids a full 2-level directory walk on every message send.
  const fileTreeCacheRef = useRef<{ workspaceRoot: string; tree: string } | null>(null);

  // Rebuild the file tree cache eagerly — extracted so it can be called
  // both on refresh and during send without duplication.
  const rebuildFileTreeCache = useCallback(async () => {
    try {
      const rootNodes = await listWorkspaceFiles(workspaceRoot, workspaceRoot);
      const treeLines: string[] = [];
      for (const node of rootNodes) {
        if (node.name.startsWith('.') && node.name !== '.env') continue;
        if (node.name === 'node_modules' || node.name === 'target' || node.name === 'dist' || node.name === 'build') continue;
        const prefix = node.type === 'directory' ? '\uD83D\uDCC1' : '\uD83D\uDCC4';
        treeLines.push(`${prefix} ${node.name}`);
        if (node.type === 'directory') {
          try {
            const childPath = node.path || node.name;
            const children = await listWorkspaceFiles(childPath, workspaceRoot);
            for (const child of children.slice(0, 20)) {
              if (child.name.startsWith('.')) continue;
              const childPrefix = child.type === 'directory' ? '\uD83D\uDCC1' : '\uD83D\uDCC4';
              treeLines.push(`  ${childPrefix} ${child.name}`);
            }
            if (children.length > 20) treeLines.push(`  ... +${children.length - 20} more`);
          } catch { /* permission error, skip */ }
        }
      }
      const tree = treeLines.length > 0
        ? '\n\nFile tree:\n' + treeLines.join('\n')
        : '\n\nThis workspace is EMPTY — no files found (greenfield). Acknowledge empty/greenfield in your first reply. SKIP list_directory/glob/read_file exploration. Ask only critical product decisions if needed, then write_file (or plan.md in plan mode). Do NOT invent "explore existing stack" todos.';
      fileTreeCacheRef.current = { workspaceRoot, tree };
    } catch { /* ignore */ }
  }, [workspaceRoot]);

  // Wrap the prop so every refresh also busts AND eagerly rebuilds the cache.
  const onFileExplorerRefresh = useCallback(() => {
    fileTreeCacheRef.current = null;
    void rebuildFileTreeCache();
    onFileExplorerRefreshProp();
  }, [onFileExplorerRefreshProp, rebuildFileTreeCache]);

  // ─── Live tool execution display ───
  const [executingTools, setExecutingTools] = useState<Array<{ id: string; streamIndex?: number; name: string; args: Record<string, unknown>; status: 'pending' | 'executing' | 'completed' | 'failed'; output?: string; elapsedSecs?: number }>>([]);

  // Keep a ref to the latest onToolEvent so the watcher effect below doesn't
  // need to re-subscribe whenever the parent's callback identity changes.
  const onToolEventRef = useRef(onToolEvent);
  onToolEventRef.current = onToolEvent;
  // Track which tool-execution ids we've already reported so each command /
  // edit / read only fires one inspector event per run.
  const reportedToolIdsRef = useRef<Set<string>>(new Set());

  // Surface tool activity to the inspector (UX plan §3). We watch
  // `executingTools` for transitions to 'completed'/'failed' and classify by
  // tool name: run_command → command view, write/edit tools → review view,
  // read/search tools → context-file tracking. This requires no backend
  // changes and stays in sync with whatever the runner actually executed.
  useEffect(() => {
    for (const t of executingTools) {
      if (t.status !== 'completed' && t.status !== 'failed') continue;
      if (reportedToolIdsRef.current.has(t.id)) continue;
      reportedToolIdsRef.current.add(t.id);
      const cb = onToolEventRef.current;
      if (!cb) continue;
      const args = t.args || {};
      if (t.name === 'run_command') {
        const command = typeof args.command === 'string' ? args.command : '';
        const output = typeof t.output === 'string' ? t.output : '';
        cb({ type: 'command', command, output });
      } else if (t.name === 'write_file' || t.name === 'edit_file' || t.name === 'apply_patch' || t.name === 'batch_patch') {
        const path = typeof args.path === 'string' ? args.path : '';
        if (path) {
          const numberArg = (key: string): number => {
            const value = args[key];
            return typeof value === 'number' && Number.isFinite(value) ? value : 0;
          };
          cb({
            type: 'edit',
            path,
            added: numberArg('__diffAdded'),
            removed: numberArg('__diffRemoved'),
          });
        }
      } else if (t.name === 'read_file' || t.name === 'search_code') {
        const rawPath = typeof args.path === 'string' ? args.path : (typeof args.file === 'string' ? args.file : '');
        if (rawPath) cb({ type: 'contextFile', path: rawPath });
      }
    }
  }, [executingTools]);

  // ─── Command approval queue ───
  const [pendingApproval, setPendingApproval] = useState<{ request: ApprovalRequest; toolCallId: string } | null>(null);
  const approvalQueueRef = useRef<Array<{
    resolve: (approved: ToolApprovalResult) => void;
    request: ApprovalRequest;
    toolCallId: string;
    generation: number;
    sessionId: string;
  }>>([]);
  const abortControllerRef = useRef<AbortController | null>(null);
  // A run remains the owner of its lock, controller, approvals, and process
  // capability until its promise settles. Stop may invalidate callbacks, but
  // it must not release ownership early and let a second run overlap it.
  const runOwnerRef = useRef<{
    generation: number;
    sessionId: string;
    workspaceRoot: string;
    controller: AbortController;
    invalidated: boolean;
  } | null>(null);
  const activeGenerationRequestIdRef = useRef<string | null>(null);
  // Per-session prefix allowlist: when the user clicks "Allow prefix", all
  // future commands starting with that prefix are auto-approved.
  const sessionPrefixAllowlistRef = useRef<Set<string>>(new Set());
  const approvalSessionKeyRef = useRef<string | null>(null);

  // "Allow for session" lasts for the selected chat. Canonicalizing through
  // resolveSessionId avoids clearing it when a draft is promoted to a DB row.
  useEffect(() => {
    const sessionKey = activeSessionId ? resolveSessionId(activeSessionId) : null;
    const previousKey = approvalSessionKeyRef.current;
    if (previousKey !== null && sessionKey !== previousKey) {
      sessionPrefixAllowlistRef.current.clear();
      setSessionAutoApproveCommands(false);
      for (const entry of approvalQueueRef.current) entry.resolve('skip');
      approvalQueueRef.current = [];
      setPendingApproval(null);
    }
    approvalSessionKeyRef.current = sessionKey;
  }, [activeSessionId, resolveSessionId]);

  const buildApprovalPreview = useCallback((payload: ApprovalRequestPayload): ApprovalPreview | undefined => {
    const args = payload.args;
    const path = typeof args.path === 'string'
      ? args.path
      : typeof args.file === 'string'
        ? args.file
        : undefined;
    const stringArg = (...keys: string[]): string | undefined => {
      for (const key of keys) {
        if (typeof args[key] === 'string') return args[key] as string;
      }
      return undefined;
    };

    if (payload.toolName === 'write_file') {
      return {
        kind: 'content',
        path,
        content: stringArg('content') ?? '',
      };
    }
    if (payload.toolName === 'edit_file') {
      return {
        kind: 'replacement',
        path,
        before: stringArg('search') ?? '',
        after: stringArg('replace', 'replacement') ?? '',
      };
    }
    if (payload.toolName === 'apply_patch' || payload.toolName === 'batch_patch') {
      const patch = stringArg('patch', 'diff', 'content');
      const patches = args.patches;
      return {
        kind: 'patch',
        path,
        patch: patch ?? (patches === undefined ? '' : JSON.stringify(patches, null, 2)),
      };
    }
    return undefined;
  }, []);

  // Enqueue an approval request from the runner and render the first one.
  const enqueueApprovalRequest = useCallback((
    payload: ApprovalRequestPayload,
    generation = runGenerationRef.current,
  ): Promise<ToolApprovalResult> => {
    return new Promise((resolve) => {
      // A permission request can finish after Stop or after a newer run has
      // taken over. Never create a promise the stopped runner can wait on.
      if (stopRequestedRef.current || generation !== runGenerationRef.current) {
        resolve('skip');
        return;
      }
      if (sessionAutoApproveCommands) {
        resolve({ approved: true, scope: 'session' });
        return;
      }
      // Check prefix allowlist — if the command's prefix was previously
      // approved, auto-approve without showing the dialog.
      const cmdStr = payload.command;
      const cleaned = cmdStr.replace(/^__[A-Z]+__/, '').trim();
      const tokens = cleaned.split(/\s+/);
      let prefix = tokens[0] || '';
      if (tokens[0] === 'npx' || tokens[0] === 'node' || tokens[0] === 'python' || tokens[0] === 'python3') {
        prefix = tokens.slice(0, 2).join(' ');
      }
      if (prefix && sessionPrefixAllowlistRef.current.has(prefix)) {
        resolve({ approved: true, scope: 'prefix' });
        return;
      }
      const request: ApprovalRequest = {
        id: `approval-${Date.now()}-${Math.random().toString(36).slice(2)}`,
        tier:
          payload.toolName === 'delete_path' || payload.toolName === 'rename_path'
            ? 'dangerous'
            : 'workspace-write',
        title:
          payload.command.startsWith('__DELETE__')
            ? `Delete ${String(payload.args.path ?? 'path')}`
            : payload.command.startsWith('__RENAME__')
            ? `Rename ${String(payload.args.old_path ?? 'path')} → ${String(payload.args.new_path ?? 'path')}`
            : ['write_file', 'edit_file', 'apply_patch', 'batch_patch', 'create_directory'].includes(payload.toolName)
            ? `Approve ${payload.toolName.replace(/_/g, ' ')}`
            : `Run command: ${payload.command}`,
        description:
          ['write_file', 'edit_file', 'apply_patch', 'batch_patch', 'create_directory'].includes(payload.toolName)
            ? `The proposed workspace change is staged for review. Nothing has been written yet. Path: ${String(payload.args.path ?? payload.args.file ?? payload.args.old_path ?? 'workspace')}.`
            : `The agent wants to execute ${payload.toolName}.`,
        command: payload.command,
        displayCommand: ['write_file', 'edit_file', 'apply_patch', 'batch_patch', 'create_directory'].includes(payload.toolName)
          ? `${payload.toolName.replace(/_/g, ' ')} ${String(payload.args.path ?? payload.args.file ?? payload.args.old_path ?? 'workspace')}`
          : undefined,
        preview: buildApprovalPreview(payload),
      };
      const entry = {
        resolve,
        request,
        toolCallId: payload.toolCallId,
        generation,
        sessionId: resolveSessionId(activeSessionIdRef.current),
      };
      const wasEmpty = approvalQueueRef.current.length === 0;
      approvalQueueRef.current.push(entry);
      if (wasEmpty) {
        setPendingApproval({ request, toolCallId: payload.toolCallId });
      }
    });
  }, [buildApprovalPreview, resolveSessionId, sessionAutoApproveCommands]);

  // Resolve the current approval and show the next queued request, if any.
  const resolveApproval = useCallback((resolution: 'allow' | 'allow-prefix' | 'allow-session' | 'deny' | 'skip') => {
    const entry = approvalQueueRef.current.shift();
    if (!entry) return;

    // Handle prefix allowlist
    if (resolution === 'allow-prefix' && entry.request.command) {
      const cleaned = entry.request.command.replace(/^__[A-Z]+__/, '').trim();
      const tokens = cleaned.split(/\s+/);
      let prefix = tokens[0] || '';
      if (tokens[0] === 'npx' || tokens[0] === 'node' || tokens[0] === 'python' || tokens[0] === 'python3') {
        prefix = tokens.slice(0, 2).join(' ');
      }
      if (prefix) sessionPrefixAllowlistRef.current.add(prefix);
    }

    // Handle session-wide auto-approve
    if (resolution === 'allow-session') {
      setSessionAutoApproveCommands(true);
    }

    // Preserve the selected scope so MCP replays can use a native one-shot
    // capability rather than silently creating a durable permission.
    if (resolution === 'skip') {
      entry.resolve('skip');
    } else if (resolution === 'deny') {
      entry.resolve(false);
    } else {
      entry.resolve({
        approved: true,
        scope: resolution === 'allow-prefix'
          ? 'prefix'
          : resolution === 'allow-session'
            ? 'session'
            : 'once',
      });
    }

    if (resolution === 'skip' || resolution === 'deny') {
      onStreamingWriteCancelled?.();
      resetStreamingWriteState();
    }

    const next = approvalQueueRef.current[0] ?? null;
    setPendingApproval(next ? { request: next.request, toolCallId: next.toolCallId } : null);
  }, [onStreamingWriteCancelled, resetStreamingWriteState, setSessionAutoApproveCommands]);

  // Ref to latest handleSend so Build from Plan can auto-submit
  const handleSendRef = useRef<(msg?: string) => Promise<void>>();
  const handleStopRef = useRef<() => void | Promise<void>>(() => {});

  // ─── Rewind (Codex-style session checkpoints) ───
  const rewindToRef = useRef<(id: string) => Promise<{ success: boolean; error?: string }>>(
    async () => ({ success: false, error: 'Rewind not ready yet.' }),
  );
  const createCheckpointNowRef = useRef<() => Promise<boolean>>(async () => false);
  const [rewindPoints, setRewindPoints] = useState<RewindPoint[]>([]);
  const [rewindNotice, setRewindNotice] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);

  const hasActiveWorkspaceRun = useCallback(() => {
    const owner = runOwnerRef.current;
    return Boolean(
      owner &&
      owner.workspaceRoot === workspaceRoot &&
      !owner.invalidated &&
      !owner.controller.signal.aborted &&
      (sendInFlightRef.current || runLockRef.current || isStreamingRef.current),
    );
  }, [workspaceRoot]);

  // Keep the dropdown + inspector in sync with the store for the active session.
  useEffect(() => {
    const refresh = () => {
      const sid = activeSessionIdRef.current ? resolveSessionId(activeSessionIdRef.current) : null;
      const points = sid ? listRewindPoints(sid) : [];
      setRewindPoints(points);
      onRewindPointsChangeRef.current?.(points);
    };
    refresh();
    return subscribeRewindStore(refresh);
  }, [resolveSessionId]);

  // Auto-dismiss the rewind notice.
  useEffect(() => {
    if (!rewindNotice) return;
    const t = window.setTimeout(() => setRewindNotice(null), 5000);
    return () => window.clearTimeout(t);
  }, [rewindNotice]);

  /** Rewind the active session to a rewind point: halt the run, restore the
   *  working tree, truncate the conversation (memory + DB), clear live state. */
  const rewindTo = useCallback(
    async (pointId: string): Promise<{ success: boolean; error?: string }> => {
      const sessionId = activeSessionIdRef.current ? resolveSessionId(activeSessionIdRef.current) : null;
      if (!sessionId || !workspaceRoot) {
        return { success: false, error: 'No active session or workspace.' };
      }
      if (hasActiveWorkspaceRun()) {
        const error = 'Stop the active agent before rewinding or creating a checkpoint.';
        setRewindNotice({ tone: 'error', text: error });
        return { success: false, error };
      }

      const result = await rewindToPoint(workspaceRoot, sessionId, pointId);
      if (!result.success || !result.point) {
        setRewindNotice({ tone: 'error', text: result.error ?? 'Rewind failed.' });
        return { success: false, error: result.error };
      }

      const keepCount = result.point.messageIndex;
      // Truncate the conversation in memory to before the rewound turn.
      setSessions((prev) =>
        prev.map((s) =>
          s.id === sessionId
            ? { ...s, messages: s.messages.slice(0, keepCount), lastActiveAt: new Date().toISOString() }
            : s,
        ),
      );
      // Clear live-run UI state.
      setStreamingContent('');
      setExecutingTools([]);
      setLatestPlan(null);
      clearTurnChanges();
      // Persist the truncation so a reload does not resurrect rewound turns.
      truncateAgentSessionMessages(sessionId, keepCount).catch(() => {});
      setRewindNotice({ tone: 'ok', text: `Rewound to "${result.point.label}" — files and conversation restored.` });
      onFileExplorerRefreshProp?.();
      onEditsUpdate?.([]);
      return { success: true };
    },
    [workspaceRoot, resolveSessionId, setSessions, clearTurnChanges, onFileExplorerRefreshProp, onEditsUpdate, hasActiveWorkspaceRun],
  );
  rewindToRef.current = rewindTo;

  /** Manual snapshot (Codex `checkpoint`). Returns false when unavailable (non-git). */
  const createCheckpointNow = useCallback(async (): Promise<boolean> => {
    const sessionId = activeSessionIdRef.current ? resolveSessionId(activeSessionIdRef.current) : null;
    if (!sessionId || !workspaceRoot) return false;
    if (hasActiveWorkspaceRun()) {
      setRewindNotice({ tone: 'error', text: 'Stop the active agent before creating a checkpoint.' });
      return false;
    }
    const active = sessions.find((s) => s.id === sessionId);
    const point = await createRewindPoint(
      workspaceRoot,
      sessionId,
      active?.messages.length ?? 0,
      'Manual checkpoint',
    );
    if (point) {
      setRewindNotice({ tone: 'ok', text: 'Checkpoint created.' });
      return true;
    }
    setRewindNotice({ tone: 'error', text: 'Checkpoint failed — requires a git workspace.' });
    return false;
  }, [resolveSessionId, workspaceRoot, sessions, hasActiveWorkspaceRun]);
  createCheckpointNowRef.current = createCheckpointNow;

  /** Rewind the active session to the turn that started at `messageIndex`.
   *  Powers the per-message rewind button on each user bubble (Codex-style).
   *  The button is always present; when no snapshot exists for the turn it
   *  explains why instead of silently doing nothing. */
  const handleRewindToMessage = useCallback(
    (messageIndex: number) => {
      const point = rewindPoints.find((p) => p.messageIndex === messageIndex);
      if (!point) {
        logFlow('rewind', 'rewind requested but NO snapshot for message', { messageIndex });
        setRewindNotice({
          tone: 'error',
          text: 'Rewind unavailable for this message — snapshots are created per turn when the workspace is a git repo (see console [flow:rewind] for details).',
        });
        return;
      }
      logFlow('rewind', 'rewind requested', { messageIndex, pointId: point.id });
      const ok = window.confirm(
        `Rewind to before this message? Your files and the conversation will be restored to that point.\n\n"${point.label}"`,
      );
      if (!ok) return;
      void rewindTo(point.id);
    },
    [rewindPoints, rewindTo],
  );

  /** Re-run from an assistant message ("Replay"): truncate the conversation
   *  back to the user prompt that preceded it (memory + DB, files restored
   *  when a checkpoint exists) and resubmit that original prompt. */
  const handleReRunFromAssistant = useCallback(
    async (assistantIndex: number) => {
      const sessionId = activeSessionIdRef.current ? resolveSessionId(activeSessionIdRef.current) : null;
      const session = sessionId ? sessions.find((s) => s.id === sessionId) : null;
      const payload = session ? buildReplayFromAssistant(session.messages, assistantIndex) : null;
      if (!sessionId || !workspaceRoot || !payload || !payload.prompt.trim()) {
        setRewindNotice({ tone: 'error', text: 'No earlier prompt found to re-run.' });
        return;
      }
      if (hasActiveWorkspaceRun()) {
        setRewindNotice({ tone: 'error', text: 'Stop the active agent before re-running from a message.' });
        return;
      }
      const ok = window.confirm(
        `Re-run from here? Messages after this point will be removed and the original prompt will be sent again.\n\n"${stripAttachmentMarker(payload.prompt).slice(0, 120)}"`,
      );
      if (!ok) return;

      // Prefer the full rewind path when a checkpoint covers this turn — it
      // also restores the working tree. Otherwise just truncate messages.
      const point = rewindPoints.find((p) => p.messageIndex === payload.keepCount);
      if (point) {
        const result = await rewindTo(point.id);
        if (!result.success) return;
      } else {
        agentRunnerRef.current?.stop();
        try { handleStopRef.current?.(); } catch { /* best effort */ }
        abortControllerRef.current?.abort();
        runGenerationRef.current += 1;
        isStreamingRef.current = false;
        setIsStreaming(false);
        setPrepStatus(null);
        setStreamingContent('');
        setExecutingTools([]);
        setLatestPlan(null);
        clearTurnChanges();
        setSessions((prev) =>
          prev.map((s) =>
            s.id === sessionId
              ? { ...s, messages: s.messages.slice(0, payload.keepCount), lastActiveAt: new Date().toISOString() }
              : s,
          ),
        );
        const preRunMessages = session?.messages ?? [];
        truncateAgentSessionMessages(sessionId, payload.keepCount).catch(() => {
          // A failed DB write must not leave the UI showing a shorter history
          // than the database holds — restore and surface the failure.
          setSessions((prev) =>
            prev.map((s) => (s.id === sessionId ? { ...s, messages: preRunMessages } : s)),
          );
          setRewindNotice({ tone: 'error', text: 'Failed to trim history in the database — original messages were restored.' });
        });
      }
      setRewindNotice({ tone: 'ok', text: 'Re-running from this point…' });
      // Defer so React commits the truncated state before the send flow reads it.
      setTimeout(() => handleSendRef.current?.(payload.prompt), 0);
    },
    [activeSessionIdRef, resolveSessionId, sessions, workspaceRoot, rewindPoints, rewindTo, setSessions, clearTurnChanges, hasActiveWorkspaceRun],
  );

  /** Edit a previous user message (Codex parity): truncate the session at
   *  that message (memory + DB — the old branch is gone immediately), load
   *  its text into the composer, and focus the composer so the user edits
   *  and re-sends. */
  const handleEditUserMessage = useCallback(
    (userIndex: number) => {
      const sessionId = activeSessionIdRef.current ? resolveSessionId(activeSessionIdRef.current) : null;
      const session = sessionId ? sessions.find((s) => s.id === sessionId) : null;
      const payload = session ? buildEditFromUser(session.messages, userIndex) : null;
      if (!sessionId || !payload || !stripAttachmentMarker(payload.prompt).trim()) {
        setRewindNotice({ tone: 'error', text: 'Nothing editable in this message.' });
        return;
      }
      if (hasActiveWorkspaceRun()) {
        setRewindNotice({ tone: 'error', text: 'Stop the active agent before editing a message.' });
        return;
      }
      const droppedCount = session ? session.messages.length - payload.keepCount : 0;
      if (droppedCount > 0) {
        const ok = window.confirm(
          `Edit this message? The ${droppedCount} later message${droppedCount === 1 ? '' : 's'} will be permanently removed from this chat and the database.`,
        );
        if (!ok) return;
      }
      if (typeof agentRunnerRef.current?.stop === 'function') {
        agentRunnerRef.current.stop();
      }
      try { handleStopRef.current?.(); } catch { /* best effort */ }
      abortControllerRef.current?.abort();
      runGenerationRef.current += 1;
      isStreamingRef.current = false;
      setIsStreaming(false);
      setPrepStatus(null);
      setStreamingContent('');
      setExecutingTools([]);
      setLatestPlan(null);
      clearTurnChanges();
      setSessions((prev) =>
        prev.map((s) =>
          s.id === sessionId
            ? { ...s, messages: s.messages.slice(0, payload.keepCount), lastActiveAt: new Date().toISOString() }
            : s,
        ),
      );
      const preTruncateMessages = session?.messages ?? [];
      truncateAgentSessionMessages(sessionId, payload.keepCount).catch(() => {
        setSessions((prev) =>
          prev.map((s) =>
            s.id === sessionId ? { ...s, messages: preTruncateMessages } : s,
          ),
        );
        setRewindNotice({ tone: 'error', text: 'Failed to remove later messages from the database — history was restored. The edited text is in the composer.' });
      });
      setInput(stripAttachmentMarker(payload.prompt));
      setRewindNotice({ tone: 'ok', text: 'Editing this message — later replies were removed. Update the text and send.' });
      // Defer so React commits the truncated state before the composer focuses.
      setTimeout(() => inputRefA3.current?.focus(), 0);
    },
    [activeSessionIdRef, resolveSessionId, sessions, setSessions, clearTurnChanges, hasActiveWorkspaceRun],
  );

  /** Fork from an assistant message: copy the transcript up to and including
   *  it into a NEW session (same workspace/model), leaving the original
   *  untouched, then switch to the fork. */
  const handleForkFromAssistant = useCallback(
    async (assistantIndex: number) => {
      const sessionId = activeSessionIdRef.current ? resolveSessionId(activeSessionIdRef.current) : null;
      const session = sessionId ? sessions.find((s) => s.id === sessionId) : null;
      if (!sessionId || !workspaceRoot || !session) return;
      const slice = buildForkSlice(session.messages, assistantIndex);
      if (slice.length === 0) return;
      const ok = window.confirm(
        `Fork from here? A new chat will be created with the conversation up to this message — this chat stays untouched.`,
      );
      if (!ok) return;
      try {
        const created = await createAgentSession(
          buildForkTitle(session.title),
          session.modelName || selectedModel,
          workspaceRoot,
        );
        for (const row of forkMessagesToRows(slice)) {
          await saveAgentMessage(created.id, row.role, row.content, row.toolCallsJson, {
            id: row.id,
            createdAt: row.createdAt,
            attachmentName: row.attachmentName ?? null,
          });
        }
        setSessions((prev) => [
          {
            id: created.id,
            title: created.title,
            messages: slice,
            modelName: session.modelName || selectedModel,
            createdAt: created.created_at,
            lastActiveAt: new Date().toISOString(),
          },
          ...prev,
        ]);
        setActiveSessionId(created.id);
        setRewindNotice({ tone: 'ok', text: `Forked to "${created.title}".` });
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        console.error('[AgentChatPanel] fork failed:', message);
        setRewindNotice({ tone: 'error', text: `Fork failed: ${message}` });
      }
    },
    [activeSessionIdRef, resolveSessionId, sessions, workspaceRoot, selectedModel, setSessions, setActiveSessionId],
  );
  /** Bumped on every stop so late tokens/tools from a killed run are ignored. */
  const runGenerationRef = useRef(0);
  const agentRunnerRef = useRef<InstanceType<typeof AgentRunner> | null>(null);
  // Parsed structured plan from plan mode, used by Build/Auto execution.
  const currentPlanRef = useRef<AgentPlan | null>(null);
  // Unmount must free a claimed send: without this a remount inherits a stuck
  // sendInFlightRef/runLock and parks every later send in the queue forever.
  // (Refs are per-mount so a stale in-flight loop keeps running; this only
  // releases THIS mount's guards.)
  useEffect(() => {
    return () => {
      // Do not release an in-flight owner on unmount. The runner still owns
      // its workspace lease and will release it from the settled promise.
      // Invalidate UI callbacks while preserving the owner identity.
      runGenerationRef.current += 1;
      if (runOwnerRef.current) runOwnerRef.current.invalidated = true;
      runOwnerRef.current?.controller.abort();
      if (typeof agentRunnerRef.current?.stop === 'function') {
        agentRunnerRef.current.stop();
      }
      if (activeGenerationRequestIdRef.current) {
        void stopAgentGeneration(activeGenerationRequestIdRef.current).catch(() => {});
      }
      activeGenerationRequestIdRef.current = null;
    };
  }, []);

  // ─── Tool executors per session (keyed by session ID) ───
  const toolExecutorsRef = useRef<Record<string, ToolExecutor>>({});

  const resolveTrustLevel = useCallback((): TrustLevel => {
    // Plan / read-only always win (no mutations while planning).
    if (approvalMode === 'readonly' || agentMode === 'plan') return 'low';
    // Auto-approve or agent Auto mode: full tool access without prompts.
    if (approvalMode === 'auto' || agentMode === 'auto') return 'high';
    // Default: ask for risky tools (build + ask access).
    return 'medium';
  }, [approvalMode, agentMode]);

  const applyAccessPermissions = useCallback(async (
    executor: ToolExecutor,
    trust: TrustLevel,
  ) => {
    try {
      const perms = await loadPermissions(workspaceRoot, trust);
      const next = { ...perms };
      if (approvalMode === 'readonly' || agentMode === 'plan') {
        for (const tool of READONLY_DENIED_TOOLS) next[tool] = 'deny';
      }
      executor.setPermissions(next);
    } catch {
      /* permissions file may not exist yet — trust defaults still apply */
    }
  }, [workspaceRoot, approvalMode, agentMode]);

  const getToolExecutor = useCallback((sessionId: string): ToolExecutor => {
    const _trustLevel = resolveTrustLevel();
    if (!toolExecutorsRef.current[sessionId]) {
      const executor = new ToolExecutor(workspaceRoot, selectedModel);
      executor.setSessionId(sessionId);
      executor.setCustomAgents(customAgents);
      executor.setRuntimeCtx(optimizationSettings?.num_ctx ?? undefined);
      executor.setTrustLevel(_trustLevel);
      executor.setPlanMode(agentMode === 'plan');
      void applyAccessPermissions(executor, _trustLevel);
      toolExecutorsRef.current[sessionId] = executor;
    } else {
      // Keep custom agents in sync when definitions change
      toolExecutorsRef.current[sessionId].setCustomAgents(customAgents);
      toolExecutorsRef.current[sessionId].setRuntimeCtx(optimizationSettings?.num_ctx ?? undefined);
      // Keep model name in sync so §4.3 truncation picks the right cap
      toolExecutorsRef.current[sessionId].setModelName(selectedModel);
      // Keep trust tier + permissions in sync when access/agent mode changes
      toolExecutorsRef.current[sessionId].setTrustLevel(_trustLevel);
      toolExecutorsRef.current[sessionId].setPlanMode(agentMode === 'plan');
      void applyAccessPermissions(toolExecutorsRef.current[sessionId], _trustLevel);
    }
    // Forward API key so subagent `task` tool works with cloud models
    const ninerouterIds = new Set((categorizedModels.ninerouter ?? []).map((m) => m.id));
    const detectProvider = (modelId: string | null | undefined): string => {
      if (!modelId) return 'openrouter';
      if (ninerouterIds.has(modelId)) return 'ninerouter';
      if (modelId.includes('/')) return 'openrouter';
      if (modelId.startsWith('claude') || modelId.startsWith('anthropic/')) return 'claude';
      if (modelId.startsWith('gpt-') || modelId.startsWith('o1-') || modelId.startsWith('o3-')) return 'openai';
      return 'openrouter';
    };
    const prov = detectProvider(selectedModel);
    const resolvedKey = prov === 'openai' ? (openAiApiKey ?? null)
      : prov === 'claude' ? (claudeApiKey ?? null)
      : (openRouterApiKey ?? null);
    toolExecutorsRef.current[sessionId].setApiKey(resolvedKey);
    // Sync abort signal so subagents can be cancelled
    toolExecutorsRef.current[sessionId].setAbortSignal(abortControllerRef.current?.signal ?? null);
    // Keep LSP diagnostics toggle in sync with the store
    toolExecutorsRef.current[sessionId].setLspEnabled(lspEnabled);
    return toolExecutorsRef.current[sessionId];
  }, [workspaceRoot, selectedModel, openRouterApiKey, claudeApiKey, openAiApiKey, customAgents, resolveTrustLevel, applyAccessPermissions, agentMode, lspEnabled, optimizationSettings?.num_ctx]);

  // Reset executors, compact overrides, prep caches, and plan/todo UI when the
  // workspace changes so a previous project's checklist never sticks.
  useEffect(() => {
    const owner = runOwnerRef.current;
    if (owner && owner.workspaceRoot !== workspaceRoot) {
      owner.invalidated = true;
      owner.controller.abort();
      runGenerationRef.current += 1;
      if (typeof agentRunnerRef.current?.stop === 'function') {
        agentRunnerRef.current.stop();
      }
      if (activeGenerationRequestIdRef.current) {
        void stopAgentGeneration(activeGenerationRequestIdRef.current).catch(() => {});
      }
      activeGenerationRequestIdRef.current = null;
      for (const entry of approvalQueueRef.current) entry.resolve('skip');
      approvalQueueRef.current = [];
      runOwnerRef.current = null;
      runLockRef.current = null;
      sendInFlightRef.current = false;
      stopRequestedRef.current = false;
      isStreamingRef.current = false;
      setIsStreaming(false);
      setPrepStatus(null);
      setStreamingContent('');
      streamingContentRef.current = '';
      earlyTokenBufferRef.current = '';
      setExecutingTools([]);
      setPendingApproval(null);
      runningSessionIdRef.current = null;
      setRunningSessionId(null);
      onStreamingWriteCancelled?.();
    }
    toolExecutorsRef.current = {};
    sessionCompactRef.current.clear();
    setCompactEpoch((n) => n + 1);
    fileTreeCacheRef.current = null;
    clearCodebaseIndexCache();
    clearAgentPrepCache();
    onModelContextUsageChange?.(null);
    setLivePlanState(null);
    setLatestPlan(null);
    planNameRef.current = null;
    currentPlanRef.current = null;
    onPlanUpdate?.(null);
    fetchedSessionIdsRef.current.clear();
    // Reset per-session approval state so prefix allowlists from a previous
    // session don't auto-approve commands in a new one.
    sessionPrefixAllowlistRef.current.clear();
    setSessionAutoApproveCommands(false);
    // Resolve, rather than drop, approval promises from the previous workspace
    // so a runner waiting on one can finish its stop/teardown path.
    for (const entry of approvalQueueRef.current) entry.resolve('skip');
    approvalQueueRef.current = [];
    setPendingApproval(null);
  }, [workspaceRoot, onModelContextUsageChange, onPlanUpdate, onStreamingWriteCancelled]);

  const toolExecutor = getToolExecutor(activeSessionId);
  // Ref so accept/reject-all (and imperative handle) never use a stale executor.
  const toolExecutorRef = useRef(toolExecutor);
  toolExecutorRef.current = toolExecutor;

  // Session switch: todos are strict to THIS chat — clear previous chat state and
  // rehydrate only from the active session transcript (never workspace task files).
  const sessionsForTodosRef = useRef(sessions);
  sessionsForTodosRef.current = sessions;
  // Fingerprint so we rehydrate when messages finish loading for this session.
  const activeTodoFingerprint = useMemo(() => {
    const resolvedId = resolveSessionId(activeSessionId);
    const session = sessions.find((s) => s.id === resolvedId || s.id === activeSessionId);
    const items = todosFromAgentMessages(session?.messages ?? []);
    return `${resolvedId}|${items.join('\n')}`;
  }, [activeSessionId, sessions, resolveSessionId]);

  useEffect(() => {
    hasManuallyScrolledRef.current = false;
    isAtBottomRef.current = true;
    setIsAtBottom(true);

    const resolvedId = resolveSessionId(activeSessionId);
    const session = sessionsForTodosRef.current.find(
      (s) => s.id === resolvedId || s.id === activeSessionId,
    );
    const msgs = session?.messages ?? [];

    setLatestPlan(null);
    planNameRef.current = null;
    currentPlanRef.current = null;
    // Clear immediately so we never paint the previous chat's todos for a frame.
    setLivePlanState(null);
    onPlanUpdate?.(null);

    const todoItems = todosFromAgentMessages(msgs);
    if (todoItems.length > 0) {
      // Hydrate as active tasks for THIS chat only — never mark completed just
      // because every checkbox is [x] from a plan-mode draft.
      const next = planStateFromTodoItems(todoItems, { goal: 'Tasks', status: 'active' });
      setLivePlanState(next);
      getToolExecutor(resolvedId || activeSessionId).setTodos(todoItems);
    } else if (msgs.length > 0) {
      // Only clear todos when we KNOW messages are loaded but have no
      // todowrite calls. Don't clear when msgs is empty (still loading
      // from DB) — that causes a brief flash of no todos.
      getToolExecutor(resolvedId || activeSessionId).setTodos([]);
    }

    // Optional: attach plan document when THIS chat wrote/mentioned a plan file.
    // Prefer .openllm/plans/*; never invent todos from disk checklists.
    let cancelled = false;
    (async () => {
      try {
        const chatPlanPath = (() => {
          for (const m of msgs) {
            for (const tr of m.toolResults || []) {
              if (
                (tr.toolName === 'write_file' || tr.toolName === 'edit_file' || tr.toolName === 'read_file') &&
                isPlanMarkdownPath(String(tr.args?.path || ''))
              ) {
                return String(tr.args?.path || '');
              }
            }
            if (m.content && /\.openllm\/plans\/[^\s`'"]+\.md/i.test(m.content)) {
              const match = m.content.match(/\.openllm\/plans\/[^\s`'"]+\.md/i);
              if (match) return match[0];
            }
            if (m.content && /plan\.md/i.test(m.content)) return 'plan.md';
          }
          return null;
        })();
        if (!chatPlanPath) return;

        // Try the exact path first, then .openllm/plans rewrite, then legacy plan.md.
        const candidates = [
          chatPlanPath,
          chatPlanPath.replace(/\\/g, '/').includes('.openllm/plans/')
            ? null
            : `.openllm/plans/${chatPlanPath.split(/[\\/]/).pop()}`,
          chatPlanPath === 'plan.md' ? null : 'plan.md',
        ].filter(Boolean) as string[];

        let content: string | null = null;
        for (const p of candidates) {
          try {
            content = await readWorkspaceFile(p, workspaceRoot);
            if (content) break;
          } catch { /* try next */ }
        }
        if (cancelled || !content) return;
        const titleMatch = content.match(/^# (.+)$/m);
        const planTitle = titleMatch ? titleMatch[1].trim() : 'Untitled Plan';
        currentPlanRef.current = generatePlan(planTitle, content);
        setLatestPlan(content);
        planNameRef.current = planTitle;
        setLivePlanState((prev) => ({
          goal: prev?.goal ?? planTitle,
          steps: prev?.steps ?? [],
          documentContent: content!,
          status: prev?.status ?? 'active',
        }));
      } catch {
        // No plan for this chat.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [activeSessionId, workspaceRoot, resolveSessionId, getToolExecutor, activeTodoFingerprint, onPlanUpdate]);

  // Expose accept/reject/accept-all/reject-all handlers so CodingWindow's
  // PendingEditsList and DiffViewer can drive file writes through the
  // ToolExecutor (otherwise edits only get marked in React state and never
  // touch disk).
  useImperativeHandle(ref, () => ({
    acceptEdit: async (id: string) => {
      if (processedEditIdsRef.current.has(id)) return;
      processedEditIdsRef.current.add(id);
      const exec = toolExecutorRef.current;
      const edit = exec.getPendingEdits().find((e) => e.id === id);
      if (!edit) return;
      const { success } = await exec.acceptEdit(id);
      if (success) {
        onAcceptEdit(id);
        onFileModified?.(edit.path);
        onFileExplorerRefreshProp();
      }
    },
    rejectEdit: async (id: string) => {
      if (processedEditIdsRef.current.has(id)) return;
      processedEditIdsRef.current.add(id);
      const exec = toolExecutorRef.current;
      const edit = exec.getPendingEdits().find((e) => e.id === id);
      if (!edit) return;
      const success = await exec.rejectEdit(id);
      if (success) {
        onRejectEdit(id);
        updateMemory(workspaceRoot, { content: `User rejected edit for ${edit.path}: ${edit.description || edit.proposed}`, tags: ['rejected-edit'] }).catch(() => {});
        onFileExplorerRefreshProp();
      }
    },
    acceptAllEdits: async () => {
      const exec = toolExecutorRef.current;
      const paths = exec.getPendingEdits().map((e) => e.path);
      await exec.acceptAllPending();
      onEditsUpdate(exec.getPendingEdits());
      for (const p of paths) onFileModified?.(p);
      onFileExplorerRefreshProp();
    },
    rejectAllEdits: async () => {
      const exec = toolExecutorRef.current;
      const rejectedEdits = exec.getPendingEdits();
      const paths = rejectedEdits.map((e) => e.path);
      await exec.rejectAllPending();
      onEditsUpdate(exec.getPendingEdits());
      if (rejectedEdits.length > 0) {
        const summary = rejectedEdits.map((e) => `- ${e.path}: ${e.description || e.proposed}`).join('\n');
        updateMemory(workspaceRoot, { content: `User rejected all pending edits:\n${summary}`, tags: ['rejected-edit'] }).catch(() => {});
      }
      for (const p of paths) onFileModified?.(p);
      onFileExplorerRefreshProp();
    },
    // UX-08: real per-hunk apply (legacy CodingWindow PendingEditsPanel).
    acceptHunk: async (editId: string, hunkIndex: number) => {
      const exec = toolExecutorRef.current;
      const countRemaining = (original: string, proposed: string) => {
        const rows = annotateDiffHunks(computeLineDiff(original, proposed));
        return rows.reduce((max, r) => Math.max(max, r.hunkIndex), -1) + 1;
      };
      const ok = await exec.acceptHunk(editId, hunkIndex, acceptHunkIntoBaseline, countRemaining);
      if (ok) {
        onEditsUpdate(exec.getPendingEdits());
        const edit = exec.getAllEdits().find((e) => e.id === editId);
        if (edit) onFileModified?.(edit.path);
        else onAcceptEdit(editId);
      }
    },
    rejectHunk: async (editId: string, hunkIndex: number) => {
      const exec = toolExecutorRef.current;
      const before = exec.getAllEdits().find((e) => e.id === editId);
      const countRemaining = (original: string, proposed: string) => {
        const rows = annotateDiffHunks(computeLineDiff(original, proposed));
        return rows.reduce((max, r) => Math.max(max, r.hunkIndex), -1) + 1;
      };
      const ok = await exec.rejectHunk(editId, hunkIndex, rejectHunkContent, countRemaining);
      if (ok) {
        onEditsUpdate(exec.getPendingEdits());
        if (before) {
          onFileModified?.(before.path);
          onFileExplorerRefreshProp();
        }
        if (!exec.getAllEdits().some((e) => e.id === editId)) {
          onRejectEdit(editId);
        }
      }
    },
    sendMessage: (message: string, attachment?: ChatAttachment) => {
      if (!message.trim() && !attachment) return;
      logFlow('send', 'bridge sendMessage called', {
        len: message.trim().length,
        head: message.trim().slice(0, 80),
        hasAttachment: Boolean(attachment),
        ready: isReady,
        sessionsLoaded,
        activeSessionId: activeSessionId || null,
        model: selectedModel || null,
      });
      // Drop duplicate invocations of the same send: the composer clears its
      // input synchronously, but the imperative bridge (setTimeout + readiness
      // flush) can deliver the same text twice within a tick. Fingerprint =
      // text + attachment name + size: the same message text on a DIFFERENT
      // file still sends; only a byte-identical re-fire inside the window is
      // a bridge dupe. An intentional user resend lands after the window (or
      // via the panel input, which bypasses this guard entirely).
      const now = Date.now();
      const key = `${message.trim()}::${attachment?.name ?? ''}::${attachment?.text?.length ?? attachment?.dataUrl?.length ?? ''}`;
      const last = lastExternalSendRef.current;
      if (last && last.key === key && now - last.at < 1500) return;
      lastExternalSendRef.current = { key, at: now };
      // Seed an attachment passed in from an external composer (e.g. the
      // agentic tab's AgentComposer) so the send flow treats it like a
      // paperclip selection made in this panel. Stash it in a ref so the
      // deferred handleSend (below) reads the fresh value even if React
      // hasn't re-rendered the handleSend closure yet — otherwise the
      // attachment (and the PDF text) is silently dropped on the agentic tab.
      if (attachment) {
        setAttachment(attachment);
        pendingAttachmentRef.current = attachment;
      }
      // If the panel isn't ready yet (sessions still loading, no model, etc.)
      // queue the message and send it as soon as ready. This prevents the
      // inline composer from silently dropping early clicks (and attachments).
      // Logged: a message parked here with no flush line means isReady never
      // flipped — check sessionsLoaded / activeSessionId / selectedModel above.
      if (!isReady) {
        logFlow('send', 'bridge parked (not ready)', {
          sessionsLoaded,
          activeSessionId: activeSessionId || null,
          model: selectedModel || null,
        });
        pendingExternalMessageRef.current = {
          message: message.trim(),
          attachment: attachment ?? undefined,
        };
        return;
      }
      setInput(message);
      // Defer to the next tick so React has applied the input state before
      // handleSend reads it. handleSendRef is kept in sync at the top of each
      // handleSend invocation, so this works after the first send.
      setTimeout(() => {
        handleSendRef.current?.(message);
      }, 0);
    },
    stop: () => {
      // Prefer the latest handleStop closure; never no-op if stop was never
      // pressed before (old code only assigned the ref inside handleStop).
      void handleStopRef.current?.();
    },
    getAllEdits: () => toolExecutorRef.current.getPendingEdits(),
    rewindTo: (pointId: string) => rewindToRef.current(pointId),
    createCheckpointNow: () => createCheckpointNowRef.current(),
    getRewindPoints: () => {
      const sid = activeSessionIdRef.current ? resolveSessionId(activeSessionIdRef.current) : null;
      return sid ? listRewindPoints(sid) : [];
    },
    refresh: () => {
      // Forget that we've already hydrated the active session so the load
      // effect re-fetches the latest from the DB. If no session is active yet,
      // just bump the nonce (the effect no-ops until one is set).
      const resolvedId = activeSessionIdRef.current ? resolveSessionId(activeSessionIdRef.current) : null;
      if (resolvedId && !isStreamingRef.current && !sendInFlightRef.current) {
        forceRefreshSessionRef.current = resolvedId;
        fetchedSessionIdsRef.current.delete(resolvedId);
        setSessionLoadError(null);
        sessionLoadErrorRef.current = null;
      }
      setRefreshNonce((n) => n + 1);
    },
    compactContext: async () => {
      // Same path as typing /compact in the panel composer.
      handleSendRef.current?.('/compact');
    },
  }), [onAcceptEdit, onRejectEdit, onEditsUpdate, onFileModified, onFileExplorerRefreshProp, workspaceRoot, isReady, resolveSessionId]);

  // Flush any message that arrived before the panel was ready. This must live
  // after useImperativeHandle so it can call the latest handleSend closure.
  useEffect(() => {
    if (isReady && pendingExternalMessageRef.current) {
      const pending = pendingExternalMessageRef.current;
      pendingExternalMessageRef.current = null;
      logFlow('send', 'bridge flushing parked message', { len: pending.message.length });
      if (pending.attachment) {
        setAttachment(pending.attachment);
        pendingAttachmentRef.current = pending.attachment;
      }
      setInput(pending.message);
      setTimeout(() => {
        handleSendRef.current?.(pending.message);
      }, 0);
    }
  }, [isReady]);

  // ─── Streaming tool-call detection for local text-based models ───
  // Local models that don't emit structured tool_calls via SSE still output
  // raw JSON like {"name":"write_file","arguments":{...}}. We detect these
  // as tokens arrive so the UI shows "Creating..." cards DURING streaming
  // (matching OpenRouter's chat-tool-delta behavior) instead of only after.
  // Throttle incremental parse to avoid re-parsing the full text on every token
  const lastStreamParseTimeRef = useRef(0);
  const lastStreamParsedLengthRef = useRef(0);

  // ─── Streaming listener (always active; buffers early tokens if needed) ───
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    const setup = async () => {
      unlisten = await listen<{ content: string; seq?: number; stream_id?: string }>('agent-token', (event) => {
        const { content, seq, stream_id } = event.payload;
        const owner = runOwnerRef.current;
        const activeSession = resolveSessionId(activeSessionIdRef.current);
        if (owner) {
          if (
            owner.workspaceRoot !== workspaceRoot ||
            owner.invalidated ||
            owner.controller.signal.aborted ||
            resolveSessionId(owner.sessionId) !== activeSession
          ) return;
        } else if (sendInFlightRef.current || runningSessionIdRef.current) {
          return;
        }
        if (stream_id && stream_id !== activeSessionIdRef.current) return;
        if (!content) return;
        // Receiving any token proves the model is alive: clear the status pill
        // unconditionally, before the dedupe gate, so a dropped duplicate can
        // never leave "Thinking…" pinned on screen.
        setPrepStatus(null);
        if (seq !== undefined) {
          // The backend restarts `seq` at 1 for every model call (each agent
          // step is its own invoke), so seq === 1 marks a new stream and the
          // dedupe counter must reset with it. Without this reset, a step that
          // emits fewer tokens than the previous step's max `seq` has every one
          // of its tokens dropped as "stale" — the stream goes blank and the
          // status pill only clears when the whole turn returns.
          if (seq === 1) streamSeqRef.current = 0;
          if (seq <= streamSeqRef.current) return;
          streamSeqRef.current = seq;
        }
        // Accept tokens during prep or active stream; flush any early buffer once.
        if (!isStreamingRef.current) {
          isStreamingRef.current = true;
          setIsStreaming(true);
        }
        if (earlyTokenBufferRef.current) {
          streamingContentRef.current =
            earlyTokenBufferRef.current + streamingContentRef.current;
          earlyTokenBufferRef.current = '';
        }
        streamingContentRef.current += content;
        setPrepStatus(null);
        scheduleStreamingPaint();

        const fullText = streamingContentRef.current;

        // ─── Early tool-call-start detection ───
        // Show a placeholder card as soon as the model starts emitting a JSON
        // object that looks like a tool call, so raw `{` text doesn't flash.
        if (!pendingToolPlaceholderRef.current) {
          const hasToolCallStart = /{\s*"/.test(fullText) && /"name"\s*:/.test(fullText);
          if (hasToolCallStart) {
            pendingToolPlaceholderRef.current = true;
            setExecutingTools((prev) => {
              if (prev.some((t) => t.id === 'pending-tool')) return prev;
              return [...prev, { id: 'pending-tool', name: '__pending__', args: {}, status: 'pending' as const }];
            });
          }
        }

        // ─── Live streaming tool-call detection (text-based local models) ───
        // Detect bare JSON tool calls as they stream in so we can show cards
        // immediately instead of waiting for the full response to finish.
        // Uses the same parser as post-stream recovery so it handles nested
        // braces and escaped characters correctly.
        // Throttled: only re-parse if enough new text or time has passed.
        const now = Date.now();
        const textDelta = fullText.length - lastStreamParsedLengthRef.current;
        const timeDelta = now - lastStreamParseTimeRef.current;
        let detectedCalls: ReturnType<typeof parseToolCallsFromResponse> = [];
        if (textDelta >= MIN_PARSE_DELTA || timeDelta >= MIN_PARSE_INTERVAL) {
          lastStreamParseTimeRef.current = now;
          lastStreamParsedLengthRef.current = fullText.length;
          detectedCalls = parseToolCallsFromResponse(fullText);
        }
        for (let i = 0; i < detectedCalls.length; i++) {
          const call = detectedCalls[i];
          const rawJson = JSON.stringify(call);
          const slotId = `stream-tool-local-${i}`;
          setExecutingTools((prev) => {
            const existing = prev.find((t) => t.id === slotId);
            if (existing) {
              return prev.map((t) => t.id === slotId ? { ...t, name: call.tool, args: { ...call.args, __raw: rawJson } } : t);
            }
            // Replace placeholder with real parsed call
            const withoutPlaceholder = prev.filter((t) => t.id !== 'pending-tool');
            return [...withoutPlaceholder, { id: slotId, streamIndex: i, name: call.tool, args: { ...call.args, __raw: rawJson }, status: 'pending' as const }];
          });
        }

        // ─── Live streaming write detection ───
        // Parse write_file path + content incrementally from the token stream
        // so the editor shows the file being written in real-time.
        const ws = streamingWriteStateRef.current;

        if (!ws.active) {
          // Look for write_file tool call starting — detect the path first
          const pathMatch = fullText.match(
            /["']name["']\s*:\s*["']write_file["'][\s\S]*?["']path["']\s*:\s*["']([^"']+)["']/
          );
          if (pathMatch) {
            ws.active = true;
            ws.path = pathMatch[1];
            ws.rawContent = '';
            ws.inContentValue = false;
          }
        }

        if (ws.active && !ws.inContentValue) {
          // Look for the start of the "content": "..." value
          const contentKeyIdx = fullText.indexOf('"content"');
          if (contentKeyIdx !== -1) {
            // Find the opening quote of the value after "content":
            const afterKey = fullText.slice(contentKeyIdx + '"content"'.length);
            const colonQuoteMatch = afterKey.match(/^\s*:\s*"/);
            if (colonQuoteMatch) {
              ws.inContentValue = true;
              // rawContent starts after the opening quote
              const valueStart = contentKeyIdx + '"content"'.length + colonQuoteMatch[0].length;
              ws.rawContent = fullText.slice(valueStart);
            }
          }
        } else if (ws.active && ws.inContentValue) {
          // Accumulate: rawContent is everything after the opening quote of "content"
          // Re-derive from fullText each time (simpler than incremental tracking)
          const contentKeyIdx = fullText.indexOf('"content"');
          if (contentKeyIdx !== -1) {
            const afterKey = fullText.slice(contentKeyIdx + '"content"'.length);
            const colonQuoteMatch = afterKey.match(/^\s*:\s*"/);
            if (colonQuoteMatch) {
              const valueStart = contentKeyIdx + '"content"'.length + colonQuoteMatch[0].length;
              ws.rawContent = fullText.slice(valueStart);
            }
          }
        }

        // If we have a path and some raw content, decode and push to editor
        if (ws.active && ws.inContentValue && ws.path && ws.rawContent && onStreamingWrite) {
          // Strip any trailing closing characters that aren't part of the content
          // (e.g. `"` that closes the JSON string, or `}` closing the object).
          // We do a best-effort unescape of what we have so far.
          let raw = ws.rawContent;
          // Remove trailing unescaped quote (end of JSON string) if present
          const trailingQuoteIdx = raw.search(/(?<!\\)"/);
          if (trailingQuoteIdx !== -1) {
            raw = raw.slice(0, trailingQuoteIdx);
          }
          if (raw.length > 0) {
            const decoded = raw
              .replace(/\\n/g, '\n')
              .replace(/\\r/g, '\r')
              .replace(/\\t/g, '\t')
              .replace(/\\"/g, '"')
              .replace(/\\\\/g, '\\');
            onStreamingWrite(ws.path, decoded);
          }
        }
      });
    };
    setup();
    return () => { if (unlisten) unlisten(); };
  }, [onStreamingWrite, resolveSessionId, workspaceRoot]);

  // ─── Live tool-call delta listener ───
  // The runtime emits `chat-tool-delta` events as the model streams tool
  // calls (incrementally building up the function name and JSON arguments).
  // We surface them as pending cards in `executingTools` so the UI shows
  // what the agent is about to do BEFORE the full call is parsed and run.
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    const setup = async () => {
      unlisten = await listen<{
        index: number;
        id?: string | null;
        name?: string | null;
        arguments_delta?: string | null;
        stream_id?: string;
      }>('chat-tool-delta', (event) => {
        const { index, id, name, arguments_delta, stream_id } = event.payload;
        const owner = runOwnerRef.current;
        const activeSession = resolveSessionId(activeSessionIdRef.current);
        if (owner) {
          if (
            owner.workspaceRoot !== workspaceRoot ||
            owner.invalidated ||
            owner.controller.signal.aborted ||
            resolveSessionId(owner.sessionId) !== activeSession
          ) return;
        } else if (sendInFlightRef.current || runningSessionIdRef.current) {
          return;
        }
        if (stream_id && stream_id !== activeSessionIdRef.current) return;
        if (!isStreamingRef.current) {
          isStreamingRef.current = true;
          setIsStreaming(true);
        }
        setPrepStatus(null);
        const slotId = id || `tool-stream-${index}`;
        setExecutingTools((prev) => {
          const existing = prev.find((t) => t.id === id || t.streamIndex === index || (!id && t.id === `tool-stream-${index}`));
          if (existing) {
            // Accumulate streamed argument fragments and try to parse JSON
            const prevArgsRaw = (existing.args.__raw as string | undefined) || '';
            const newArgsRaw = arguments_delta ? prevArgsRaw + arguments_delta : prevArgsRaw;
            let parsedArgs: Record<string, unknown> = { __raw: newArgsRaw };
            try {
              const parsed = JSON.parse(newArgsRaw);
              if (parsed && typeof parsed === 'object') {
                parsedArgs = { ...parsed, __raw: newArgsRaw };
                // Live line estimates for write/edit while args are complete JSON
                if (typeof parsed.content === 'string') {
                  parsedArgs.__diffAdded = (parsed.content as string).split('\n').length;
                  parsedArgs.__diffRemoved = 0;
                }
              }
            } catch {
              // Only promote path/command once the JSON string is closed (") so
              // partial fragments like "c:" never become the label.
              const partialArgs: Record<string, unknown> = { __raw: newArgsRaw };
              const pathMatch = newArgsRaw.match(/"path"\s*:\s*"((?:[^"\\]|\\.)*)"/);
              if (pathMatch) partialArgs.path = pathMatch[1].replace(/\\"/g, '"').replace(/\\\\/g, '\\');
              const cmdMatch = newArgsRaw.match(/"command"\s*:\s*"((?:[^"\\]|\\.)*)"/);
              if (cmdMatch) partialArgs.command = cmdMatch[1];
              const queryMatch = newArgsRaw.match(/"query"\s*:\s*"((?:[^"\\]|\\.)*)"/);
              if (queryMatch) partialArgs.query = queryMatch[1];
              // Live +N for write_file content still streaming (unclosed string OK)
              const contentMatch = newArgsRaw.match(/"content"\s*:\s*"((?:[^"\\]|\\.)*)/);
              if (contentMatch) {
                const rawContent = contentMatch[1];
                const newlines = (rawContent.match(/\\n/g) || []).length;
                partialArgs.__diffAdded = newlines + (rawContent.length > 0 ? 1 : 0);
                partialArgs.__diffRemoved = 0;
              }
              parsedArgs = partialArgs;
            }
            return prev.map((t) =>
              t === existing
                ? { ...t, id: id || t.id, name: name || t.name, args: parsedArgs }
                : t,
            );
          }
          return [
            ...prev,
            {
              id: slotId,
              streamIndex: index,
              name: name || 'tool',
              args: { __raw: arguments_delta || '' },
              status: 'pending' as const,
            },
          ];
        });
      });
    };
    setup();
    return () => {
      if (unlisten) unlisten();
      if (streamPaintTimerRef.current) {
        clearTimeout(streamPaintTimerRef.current);
        streamPaintTimerRef.current = null;
      }
    };
  }, [scheduleStreamingPaint, onStreamingWrite, resolveSessionId, workspaceRoot]);

  // Tracks whether the user has ever manually scrolled up. Prevents the
  // jump-to-latest button from showing at the start of a conversation when
  // content simply overflows the viewport before any manual scroll.
  const hasManuallyScrolledRef = useRef(false);

  // Flag to distinguish programmatic scroll from user scroll.
  // Prevents the scroll listener from flipping isAtBottomRef while we
  // auto-scroll, which causes the "acts up when I slide while generating" bug.
  const isProgrammaticScroll = useRef(false);
  const userScrollTimeRef = useRef(0);

  // Sticky-bottom auto-scroll: only auto-scroll if the user was already at
  // the bottom of the chat and hasn't manually scrolled in the last 150ms.
  // Uses direct scrollTop instead of scrollIntoView to avoid fighting the
  // browser during active user scroll gestures (touchpad, mouse wheel).
  useEffect(() => {
    if (!isAtBottomRef.current) return;
    if (Date.now() - userScrollTimeRef.current < 150) return;
    const container = messagesContainerRef.current;
    if (!container) return;
    isProgrammaticScroll.current = true;
    container.scrollTop = container.scrollHeight - container.clientHeight;
    isProgrammaticScroll.current = false;
  }, [activeMessages, streamingContent, executingTools, latestPlan, agentStep]);

  // Track whether the user is at/near the bottom of the message list.
  // Threshold: within 80px of the bottom counts as "at bottom".
  // Ignores scroll events triggered by the auto-scroll effect above.
  useEffect(() => {
    const container = messagesContainerRef.current;
    if (!container) return;
    const onScroll = () => {
      if (isProgrammaticScroll.current) return;
      const distanceFromBottom = container.scrollHeight - container.scrollTop - container.clientHeight;
      const atBottom = distanceFromBottom < 80;
      isAtBottomRef.current = atBottom;
      setIsAtBottom(atBottom);
      userScrollTimeRef.current = Date.now();
      if (!atBottom) hasManuallyScrolledRef.current = true;
      // Near the top of a long history → load the previous page of older
      // messages (if any remain), preserving the current scroll anchor.
      if (container.scrollTop < 80 && hasMoreRef.current && !loadingOlderRef.current && !sessionLoadErrorRef.current) {
        void loadOlderMessages();
      }
    };
    container.addEventListener('scroll', onScroll, { passive: true });
    return () => container.removeEventListener('scroll', onScroll);
  }, [sessionsLoaded, loadOlderMessages]);

  const jumpToLatest = useCallback(() => {
    isAtBottomRef.current = true;
    setIsAtBottom(true);
    const container = messagesContainerRef.current;
    if (container) {
      isProgrammaticScroll.current = true;
      container.scrollTop = container.scrollHeight - container.clientHeight;
      isProgrammaticScroll.current = false;
    }
    userScrollTimeRef.current = 0;
  }, []);

  // Update model when categorized models change
  const allModelIds = useMemo(() => {
    const ids: string[] = [];
    for (const m of categorizedModels.local) ids.push(m);
    for (const m of categorizedModels.openrouter) ids.push(m.id);
    for (const m of categorizedModels.openai) ids.push(m.id);
    for (const m of categorizedModels.claude) ids.push(m.id);
    // 9router models must be part of the valid-selection universe, otherwise
    // the session-load fallback below overrides a user's 9router pick.
    for (const m of (categorizedModels.ninerouter ?? [])) ids.push(m.id);
    return ids;
  }, [categorizedModels]);
  const prevPanelModelIdsRef = useRef<string>('');
  useEffect(() => {
    const joined = allModelIds.join(',');
    if (joined === prevPanelModelIdsRef.current) return;
    prevPanelModelIdsRef.current = joined;
    if (allModelIds.length > 0 && !selectedModel) {
      setSelectedModel(allModelIds[0]);
    }
  }, [allModelIds, selectedModel]);

  // Ctrl+Shift+N for new session
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key === 'N') {
        e.preventDefault();
        createNewSession();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // ─── Session helpers ───
  const updateSessionMessages = useCallback((sessionId: string, updater: (prev: AgentMessage[]) => AgentMessage[]) => {
    setSessions((prev) =>
      prev.map((s) =>
        s.id === sessionId
          ? { ...s, messages: updater(s.messages), lastActiveAt: new Date().toISOString() }
          : s
      )
    );
  }, [setSessions]);

  // Fire-and-forget DB persistence for a single message.
  // We pack any structured payloads (toolCalls, toolResults, pendingEdits,
  // editSummary) into the existing tool_calls_json column so reloads can
  // restore the chat exactly as it was — including which files were proposed
  // for edit, the per-tool result cards, and the diff summary chips.
  // Client message id is always supplied so upserts are idempotent.
  const dbSaveMessage = useCallback(async (sessionId: string, msg: AgentMessage) => {
    try {
      // Self-heal stale ids: a save racing the temp→real promotion can still
      // carry the temp id. Resolve it through the same map the send flow
      // maintains. A still-unresolved temp id has NO database row yet — its
      // messages are persisted by the materialization step, so persisting
      // here would only produce a confusing "session does not exist" error.
      const resolvedId = resolveSessionId(sessionId);
      if (resolvedId.startsWith('temp-')) return;
      const hasStructured =
        msg.toolCalls || msg.toolResults || msg.pendingEdits || msg.editSummary || msg.fileSnapshots;
      const toolCallsJson = hasStructured
        ? JSON.stringify({
            toolCalls: msg.toolCalls,
            toolResults: msg.toolResults,
            pendingEdits: msg.pendingEdits,
            editSummary: msg.editSummary,
            fileSnapshots: msg.fileSnapshots,
          })
        : undefined;
      await saveAgentMessage(resolvedId, msg.role, msg.content, toolCallsJson, {
        id: msg.id,
        createdAt: msg.createdAt,
        attachmentName: msg.attachmentName ?? null,
      });
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      console.error('[AgentChatPanel] dbSaveMessage failed:', message, { sessionId });
      onDbError?.(message);
    }
  }, [onDbError, resolveSessionId]);

  // Append an assistant error message, but collapse consecutive identical
  // errors into the previous one. Provider 429s used to spam the transcript
  // when every retry/queued send surfaced the same failure verbatim.
  const pushAssistantError = useCallback((sessionId: string, content: string) => {
    const message: AgentMessage = {
      id: `msg-${Date.now()}-error`,
      role: 'assistant',
      content,
      createdAt: new Date().toISOString(),
    };
    updateSessionMessages(sessionId, (prev) => {
      const last = prev[prev.length - 1];
      if (last?.role === 'assistant' && last.content === content) {
        const repeatCount = Number(last.id.split('-rep-')[1] ?? 1) + 1;
        return prev.map((m, i) =>
          i === prev.length - 1
            ? { ...m, id: `msg-${Date.now()}-error-rep-${repeatCount}` }
            : m,
        );
      }
      return [...prev, message];
    });
    dbSaveMessage(sessionId, message);
  }, [dbSaveMessage, updateSessionMessages]);

  const persistStoppedPartial = useCallback((sessionId: string) => {
    const partial = streamingContentRef.current.trim();
    if (!partial) return false;

    const stoppedMessage: AgentMessage = {
      id: `msg-${Date.now()}-stopped`,
      role: 'assistant',
      content: `${streamingContentRef.current}\n\n_Generation stopped._`,
      createdAt: new Date().toISOString(),
    };
    updateSessionMessages(sessionId, (prev) => [...prev, stoppedMessage]);
    dbSaveMessage(sessionId, stoppedMessage);
    return true;
  }, [dbSaveMessage, updateSessionMessages]);

  const createNewSession = useCallback(() => {
    // 1. Only 1 empty chat at a time — check visible tabs only so hidden
    //    sessions from closed tabs don't block creation.
    const existingEmpty = sessions.find(s => s.messages.length === 0 && visibleTabIds.includes(s.id));
    if (existingEmpty) {
      setActiveSessionId(existingEmpty.id);
      return;
    }

    const tempId = `temp-${Date.now()}`;
    const newSession: ChatSession = {
      id: tempId,
      title: 'New Chat',
      messages: [],
      modelName: selectedModel,
      createdAt: new Date().toISOString(),
      lastActiveAt: new Date().toISOString(),
    };
    setSessions((prev) => [...prev, newSession]);
    setVisibleTabIds((prev) => [...prev, tempId]);
    setActiveSessionId(tempId);
    setInput('');
    setShowDiff(null);
  }, [sessions, selectedModel, visibleTabIds]);

  const handleSelectSession = useCallback((id: string) => {
    // Resolve any temp→DB ID mappings
    const resolvedId = resolveSessionId(id);
    setVisibleTabIds(prev => prev.includes(resolvedId) ? prev : [...prev, resolvedId]);
    setActiveSessionId(resolvedId);
  }, [resolveSessionId]);

  const handleCloseTab = useCallback((id: string) => {
    const resolvedId = resolveSessionId(id);
    // If closing a temp (un-persisted) session, remove it entirely
    if (resolvedId.startsWith('temp-')) {
      setSessions(prev => prev.filter(s => s.id !== resolvedId));
      delete toolExecutorsRef.current[resolvedId];
    }
    setVisibleTabIds(prev => {
      const next = prev.filter(tabId => tabId !== resolvedId);
      if (activeSessionId === resolvedId || resolveSessionId(activeSessionId) === resolvedId) {
        if (next.length > 0) {
          setActiveSessionId(next[next.length - 1]);
        } else {
          // All tabs closed — create a fresh empty session
          const freshId = `temp-${Date.now()}`;
          const fresh: ChatSession = {
            id: freshId,
            title: 'New Chat',
            messages: [],
            modelName: selectedModel,
            createdAt: new Date().toISOString(),
            lastActiveAt: new Date().toISOString(),
          };
          setSessions(prev => [...prev, fresh]);
          setActiveSessionId(freshId);
          return [freshId];
        }
      }
      return next;
    });
    // Reset streaming/diff state when switching away
    setShowDiff(null);
  }, [activeSessionId, selectedModel, resolveSessionId]);

  const deleteSession = useCallback(async (id: string) => {
    if (!id.startsWith('temp-')) {
      try { await deleteAgentSession(id); } catch { /* ignore DB errors */ }
    }
    sessionCompactRef.current.delete(id);
    setSessions((prev) => {
      const filtered = prev.filter((s) => s.id !== id);
      if (filtered.length === 0) {
        const fallbackId = `session-${Date.now()}`;
        const fallback: ChatSession = {
          id: fallbackId,
          title: 'New Chat',
          messages: [],
          modelName: selectedModel,
          createdAt: new Date().toISOString(),
          lastActiveAt: new Date().toISOString(),
        };
        setActiveSessionId(fallbackId);
        setVisibleTabIds([fallbackId]);
        return [fallback];
      }
      
      const nextVisible = visibleTabIds.filter(tid => tid !== id);
      setVisibleTabIds(nextVisible);
      if (activeSessionId === id) {
        if (nextVisible.length > 0) {
          setActiveSessionId(nextVisible[nextVisible.length - 1]);
        } else {
          setActiveSessionId(filtered[filtered.length - 1].id);
          setVisibleTabIds([filtered[filtered.length - 1].id]);
        }
      }
      return filtered;
    });
    delete toolExecutorsRef.current[id];
  }, [activeSessionId, selectedModel, visibleTabIds]);

  const renameSession = useCallback(async (id: string, title: string) => {
    setSessions((prev) => prev.map((s) => s.id === id ? { ...s, title } : s));
    try {
      await renameAgentSession(id, title);
    } catch {
      // Best-effort: UI already updated, DB may retry next time
    }
  }, []);

  // Keep parent-facing tool/plan callbacks stable for the runner without
  // re-creating the loop when the parent re-renders.
  const onToolEventParentRef = useRef(onToolEvent);
  onToolEventParentRef.current = onToolEvent;
  const onPlanUpdateParentRef = useRef(onPlanUpdate);
  onPlanUpdateParentRef.current = onPlanUpdate;

  // ─── Core agent loop ───
  const runAgentLoop = useCallback(async (
    sessionId: string,
    initialMessages: { role: 'user' | 'assistant' | 'system' | 'tool'; content: string; tool_call_id?: string; tool_calls?: ToolCallResult[] }[],
    _currentMessages: AgentMessage[],
  ): Promise<void> => {
    const executor = getToolExecutor(sessionId);
    const claimedOwner = runOwnerRef.current;
    const owner = claimedOwner &&
      claimedOwner.workspaceRoot === workspaceRoot &&
      (claimedOwner.sessionId === sessionId || resolveSessionId(claimedOwner.sessionId) === resolveSessionId(sessionId))
      ? claimedOwner
      : {
          generation: ++runGenerationRef.current,
          sessionId,
          workspaceRoot,
          controller: new AbortController(),
          invalidated: false,
        };
    const generation = owner.generation;
    const controller = owner.controller;
    if (runOwnerRef.current !== owner) {
      runOwnerRef.current = owner;
    }
    if (owner.invalidated || controller.signal.aborted || runGenerationRef.current !== generation) {
      return;
    }
    owner.sessionId = sessionId;
    abortControllerRef.current = controller;
    streamingWriteStateRef.current = { active: false, path: '', rawContent: '', inContentValue: false };
    runningSessionIdRef.current = sessionId;
    setRunningSessionId(sessionId);
    logFlow('run', 'runAgentLoop start', { sessionId, generation, model: selectedModel, agentMode });
    // Accumulate assistant prose across multi-step runs so earlier step text
    // is not wiped when the next step starts streaming.
    const runProseChunks: string[] = [];

    // Bind the executor to this run's signal. The signal is never replaced
    // while the run is draining, so foreground tools cannot outlive Stop.
    executor.setAbortSignal(controller.signal);

    const ninerouterIds = new Set((categorizedModels.ninerouter ?? []).map((m) => m.id));
    // Host knows the provider from the model catalog — overrides heuristics
    // so 9router-catalog models route to the local proxy, not openrouter.ai.
    // The proxy key is the user's own 9router key: prefer the OpenRouter key
    // slot (Settings → OpenRouter API key doubles as the 9router Bearer token),
    // falling back to the build-time default only when the user set nothing.
    const ninerouterKey = openRouterApiKey || NINEROUTER_API_KEY;
    const runnerProvider = ninerouterIds.has(selectedModel) ? 'ninerouter' : undefined;
    const runner = new AgentRunner({
      modelName: selectedModel,
      workspaceRoot,
      agentMode,
      sessionId,
      provider: runnerProvider,
      apiKeys: {
        openai: openAiApiKey || undefined,
        claude: claudeApiKey || undefined,
        openrouter: ninerouterKey,
      },
      abortSignal: controller.signal,
      // L1: allow long-horizon runs to auto-continue past the per-segment
      // ceiling (bounded by the Rust-side 300-step hard cap).
      autoContinueSteps: AUTO_CONTINUE_STEPS,
      // Honor composer approval mode: auto skips all interactive prompts.
      autoApproveCommands: sessionAutoApproveCommands || approvalMode === 'auto' || agentMode === 'auto',
      contextBudget,
      executor,
      systemPromptExtra: personaSystemExtra,
      callbacks: {
        onMessage: (message) => {
          if (runGenerationRef.current !== generation) return;
          // During an active run, assistant *text* is shown live via the
          // streaming bubble — don't also drop a separate per-step text bubble.
          // This keeps the chat as one coherent response instead of fragmented
          // "Step N" snippets the user shouldn't see. Tool results, edits, and
          // plan cards still persist immediately. The final text is committed
          // as a single message when the run ends (see run/stop handlers).
          const isLiveAssistantText =
            message.role === 'assistant' &&
            !message.toolResults?.length &&
            !message.pendingEdits?.length &&
            !message.editSummary &&
            !message.fileSnapshots?.length &&
            isStreamingRef.current;
          if (isLiveAssistantText) {
            if (message.content.trim()) {
              streamingContentRef.current = message.content;
              setPrepStatus(null);
              scheduleStreamingPaint();
            }
            return;
          }
          // Record turn edits for Review (Undo only — no accept gate).
          if (message.fileSnapshots?.length) {
            recordTurnChanges(
              message.fileSnapshots.map((s) => ({
                id: `snap-${s.path}-${Date.now()}`,
                path: s.path,
                original: s.original ?? '',
                proposed: s.proposed ?? '',
                description: 'Agent edit',
                kind: (s.original ? 'edit' : 'create') as 'edit' | 'create',
                addedLines: s.added ?? 0,
                removedLines: s.removed ?? 0,
                editCount: 1,
                status: 'accepted' as const,
              })),
            );
          } else if (message.pendingEdits?.length) {
            recordTurnChanges(message.pendingEdits.map((e) => ({ ...e, status: 'accepted' as const })));
          }
          updateSessionMessages(sessionId, (prev) => [...prev, message]);
          dbSaveMessage(sessionId, message);
          // Historical tool cards now own the display — drop live duplicates.
          if (message.toolResults?.length) {
            setExecutingTools([]);
          }
          // Since we persisted the text as part of this tool message, clear the
          // streaming content so it doesn't get duplicated in runProseChunks.
          if (message.content) {
            streamingContentRef.current = '';
            setStreamingContent('');
          }
        },
        // UX-03: accumulate real/estimated tokens so SessionTokenBadge is not stuck at 0.
        onUsage: ({ promptTokens, completionTokens }) => {
          if (runGenerationRef.current !== generation) return;
          const delta = Math.max(0, promptTokens) + Math.max(0, completionTokens);
          if (delta <= 0) return;
          setSessions((prev) =>
            prev.map((s) =>
              s.id === sessionId
                ? { ...s, cumulativeTokens: (s.cumulativeTokens ?? 0) + delta }
                : s,
            ),
          );
        },
        onStep: (step) => {
          if (runGenerationRef.current !== generation) return;
          // Preserve prior step prose before clearing the live bubble.
          const prior = streamingContentRef.current.trim();
          if (prior) runProseChunks.push(prior);
          setAgentStep(step);
          streamingContentRef.current = '';
          setStreamingContent('');
        },
        onPhase: (phase) => {
          if (runGenerationRef.current !== generation) return;
          setAgentPhase(phase);
        },
        onStreaming: (streaming, content) => {
          if (runGenerationRef.current !== generation) return;
          // Never re-arm streaming UI after Stop invalidated this generation.
          if (stopRequestedRef.current) return;
          isStreamingRef.current = streaming;
          setIsStreaming(streaming);
          if (streaming) {
            // Clear status pill once real tokens arrive.
            if (content && content.trim()) {
              setPrepStatus(null);
            }
            // Prefer longer streamed text; avoid wiping panel listener content with ''.
            if (content && content.length >= streamingContentRef.current.length) {
              streamingContentRef.current = content;
              scheduleStreamingPaint();
            }
          }
        },
        onStatus: (status) => {
          if (runGenerationRef.current !== generation) return;
          if (stopRequestedRef.current) return;
          setPrepStatus(status);
        },
        onToolDelta: (tools) => {
          if (runGenerationRef.current !== generation) return;
          if (stopRequestedRef.current) return;
          setPrepStatus(null);
          // Merge so live command output / elapsed time survive tool-list refreshes.
          // Empty delta means "step tools finished" — keep completed cards until the
          // assistant message with toolResults lands (avoids command card flash-away).
          setExecutingTools((prev) => {
            if (tools.length === 0) {
              return prev.map((t) =>
                t.status === 'pending' || t.status === 'executing'
                  ? { ...t, status: 'completed' as const }
                  : t,
              );
            }
            const prevById = new Map(prev.map((t) => [t.id, t]));
            return tools.map((t) => {
              const prior = prevById.get(t.id);
              const fromResult =
                typeof (t as { result?: string }).result === 'string'
                  ? (t as { result?: string }).result
                  : undefined;
              const output = prior?.output || fromResult;
              let status = t.status;
              if (
                status === 'completed' &&
                (t.tool === 'run_command' || t.tool === 'run_tests') &&
                isCommandOutputFailed(output)
              ) {
                status = 'failed';
              }
              return {
                id: t.id,
                name: t.tool,
                args: t.args,
                status,
                output,
                elapsedSecs: prior?.elapsedSecs,
              };
            });
          });
        },
        onCommandOutput: (chunk, _isStderr, toolCallId) => {
          if (runGenerationRef.current !== generation) return;
          setExecutingTools((prev) => {
            if (prev.length === 0) return prev;
            let idx = -1;
            if (toolCallId) {
              idx = prev.findIndex(
                (t) =>
                  t.id === toolCallId &&
                  (t.name === 'run_command' || t.name === 'run_tests'),
              );
            }
            if (idx < 0) {
              for (let i = prev.length - 1; i >= 0; i--) {
                const t = prev[i];
                if (
                  (t.name === 'run_command' || t.name === 'run_tests') &&
                  (t.status === 'executing' || t.status === 'pending')
                ) {
                  idx = i;
                  break;
                }
              }
            }
            if (idx < 0) return prev;
            const next = prev.slice();
            const cur = next[idx];
            next[idx] = {
              ...cur,
              status: cur.status === 'pending' ? 'executing' : cur.status,
              output: (cur.output || '') + chunk,
            };
            return next;
          });
        },
        onCommandStatus: (elapsedSecs, toolCallId) => {
          if (runGenerationRef.current !== generation) return;
          setExecutingTools((prev) => {
            if (prev.length === 0) return prev;
            let idx = -1;
            if (toolCallId) {
              idx = prev.findIndex(
                (t) =>
                  t.id === toolCallId &&
                  (t.name === 'run_command' || t.name === 'run_tests'),
              );
            }
            if (idx < 0) {
              for (let i = prev.length - 1; i >= 0; i--) {
                const t = prev[i];
                if (
                  (t.name === 'run_command' || t.name === 'run_tests') &&
                  (t.status === 'executing' || t.status === 'pending')
                ) {
                  idx = i;
                  break;
                }
              }
            }
            if (idx < 0) return prev;
            const next = prev.slice();
            next[idx] = {
              ...next[idx],
              status: next[idx].status === 'pending' ? 'executing' : next[idx].status,
              elapsedSecs,
            };
            return next;
          });
        },
        // Primary inspector path: durable events from the runner (not the
        // pending-only onToolDelta list).
        onToolEvent: (event) => {
          if (runGenerationRef.current !== generation) return;
          onToolEventParentRef.current?.(event);
        },
        onPlanChange: (plan) => {
          if (runGenerationRef.current !== generation) return;
          setLivePlanState(plan);
          if (plan?.documentContent) {
            setLatestPlan(plan.documentContent);
            const titleMatch = plan.documentContent.match(/^#\s+(.+)$/m);
            if (titleMatch) planNameRef.current = titleMatch[1].trim();
          } else if (plan) {
            setLatestPlan(formatPlanForDisplay({
              goal: plan.goal || 'Tasks',
              steps: plan.steps.map((s, i) => ({
                number: i + 1,
                description: s.description,
                status: s.done ? 'done' as const : 'pending' as const,
              })),
            } as AgentPlan));
          }
          onPlanUpdateParentRef.current?.(plan);
        },
        onEditsUpdate: (edits) => {
          if (runGenerationRef.current !== generation) return;
          onEditsUpdate(edits);
        },
        onFileModified: (path) => {
          if (runGenerationRef.current !== generation) return;
          onFileModified?.(path);
        },
        onFileExplorerRefresh: () => {
          if (runGenerationRef.current !== generation) return;
          onFileExplorerRefresh();
        },
        onStreamingWriteDone: () => {
          if (runGenerationRef.current !== generation) return;
          onStreamingWriteDone?.();
        },
        onNeedsApproval: (payload) => {
          if (runGenerationRef.current !== generation || stopRequestedRef.current) {
            return Promise.resolve<'skip'>('skip');
          }
          return enqueueApprovalRequest(payload, generation);
        },
        onStop: (reason) => {
          if (reason === 'user_stop') persistStoppedPartial(sessionId);
        },
        onGenerationStart: (requestId) => {
          if (runGenerationRef.current === generation) {
            activeGenerationRequestIdRef.current = requestId;
          }
        },
        onGenerationEnd: (requestId) => {
          if (activeGenerationRequestIdRef.current === requestId) {
            activeGenerationRequestIdRef.current = null;
          }
        },
      },
      listenAgentToken: (onToken) => {
        let cancelled = false;
        let unlistenFn: (() => void) | undefined;
        void listen<{ content: string; seq?: number; stream_id?: string }>('agent-token', (event) => {
          if (cancelled || runGenerationRef.current !== generation) return;
          const { content, seq, stream_id } = event.payload;
          // Ignore tokens from other sessions/runs when the backend tags them.
          if (stream_id && stream_id !== sessionId) return;
          if (!content) return;
          // Same liveness rule as the always-on listener: any token clears the
          // status pill, and seq === 1 resets the dedupe counter because the
          // backend restarts `seq` per model call (one invoke per agent step).
          setPrepStatus(null);
          if (seq !== undefined) {
            if (seq === 1) streamSeqRef.current = 0;
            if (seq <= streamSeqRef.current) return;
            streamSeqRef.current = seq;
          }
          onToken(content);
        }).then((fn) => {
          if (cancelled) fn();
          else unlistenFn = fn;
        });
        return () => {
          cancelled = true;
          unlistenFn?.();
        };
      },
    });

    agentRunnerRef.current = runner;
    try {
      await runner.run(initialMessages);
    } finally {
      if (agentRunnerRef.current === runner) {
        agentRunnerRef.current = null;
      }
    }

    // A newer run (or stop) took over — do not clobber its UI / messages.
    if (runGenerationRef.current !== generation) {
      return;
    }

    // A write preview may have been streamed before a tool was denied, skipped,
    // or failed. It is never an editor buffer and must not survive the run.
    onStreamingWriteCancelled?.();
    streamingWriteStateRef.current = { active: false, path: '', rawContent: '', inContentValue: false };
    const wasStopped = stopRequestedRef.current;
    flushStreamingPaint();
    setAgentStep(0);
    setExecutingTools([]);
    stopRequestedRef.current = false;
    isStreamingRef.current = false;
    setIsStreaming(false);
    setPrepStatus(null);
    runningSessionIdRef.current = null;
    setRunningSessionId(null);
    // Commit ALL assistant prose from this run (every step), not only the last.
    // Skip if the user stopped — persistStoppedPartial already wrote a partial.
    const lastChunk = streamingContentRef.current.trim();
    if (lastChunk) runProseChunks.push(lastChunk);
    const finalText = runProseChunks.join('\n\n').trim();
    if (finalText && !wasStopped) {
      const finalMessage: AgentMessage = {
        id: `msg-${Date.now()}-final`,
        role: 'assistant',
        content: finalText,
        createdAt: new Date().toISOString(),
      };
      updateSessionMessages(sessionId, (prev) => [...prev, finalMessage]);
      dbSaveMessage(sessionId, finalMessage);
    }
    streamingContentRef.current = '';
    setStreamingContent('');

  }, [selectedModel, agentMode, getToolExecutor, updateSessionMessages, onEditsUpdate, dbSaveMessage, onFileExplorerRefresh, persistStoppedPartial, onStreamingWriteDone, onStreamingWriteCancelled, onFileModified, sessionAutoApproveCommands, approvalMode, contextBudget, enqueueApprovalRequest, scheduleStreamingPaint, flushStreamingPaint, openAiApiKey, claudeApiKey, openRouterApiKey, workspaceRoot, recordTurnChanges, resolveSessionId]);

  // ─── A3: @-mention picker ───
  // Detect a trailing "@..." token in the input and fetch matching files,
  // folders and symbols. The dropdown is rendered just above the textarea.
  useEffect(() => {
    if (mentionQuery === null) return;
    let cancelled = false;
    const q = mentionQuery.trim();
    (async () => {
      try {
        const suggestions = await fetchMentionSuggestions(q, {
          workspaceRoot,
          globSearch,
          searchCode,
          lspWorkspaceSymbols,
          activeFilePath,
        });
        if (cancelled) return;
        setMentionResults(suggestions);
        setMentionIndex(0);
      } catch {
        if (!cancelled) setMentionResults([]);
      }
    })();
    return () => { cancelled = true; };
  }, [mentionQuery, workspaceRoot, activeFilePath]);

  const handleInputChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const val = e.target.value;
    setInput(val);
    // Use the length of the new value as the caret.
    // Reading selectionStart during onChange often yields 0 for the first typed char.
    const caret = val.length;
    const trigger = detectMentionTrigger(val, caret);
    setMentionQuery(trigger);

    if (!trigger) {
      const before = val.slice(0, caret);
      // Detect "/skills <query>" pattern
      const matchSkill = before.match(/\/skills\s+([a-z0-9\s-]*)$/i);
      // Detect "/" or "/partial" at end of input (optionally preceded by whitespace or start-of-string)
      const matchSlash = before.match(/(^|\s)\/([a-z-]*)$/i);
      
      if (matchSkill) {
        setSlashQuery(null);
        setSkillQuery(matchSkill[1].toLowerCase());
        setSkillIndex(0);
      } else if (matchSlash) {
        setSlashQuery(matchSlash[2].toLowerCase());
        setSlashIndex(0);
        setSkillQuery(null);
      } else {
        setSlashQuery(null);
        setSkillQuery(null);
      }
    } else {
      setSlashQuery(null);
      setSkillQuery(null);
    }
  };

  const insertMentionAtCaret = (value: string) => {
    const ta = inputRefA3.current;
    const caret = ta?.selectionStart || input.length;
    const next = insertMention(input, caret, value);
    setInput(next);
    setMentionQuery(null);
    setMentionResults([]);
    requestAnimationFrame(() => {
      if (ta) {
        ta.style.height = 'auto';
        ta.style.height = Math.min(ta.scrollHeight, 140) + 'px';
        ta.focus();
        const pos = next.indexOf(`@${value} `) + value.length + 2;
        ta.setSelectionRange(pos, pos);
      }
    });
  };

  const insertSlashCommandAtCaret = (cmd: string) => {
    const ta = inputRefA3.current;
    if (!ta) return;
    const caret = ta.selectionStart || input.length;
    const before = input.slice(0, caret);
    const after = input.slice(caret);
    
    const replaced = before.replace(/(^|\s)\/[a-z-]*$/i, '$1' + cmd + ' ');
    const next = replaced + after;
    
    setInput(next);
    setSlashQuery(null);
    
    if (cmd === '/skills') {
      setSkillQuery('');
      setSkillIndex(0);
    } else {
      setSkillQuery(null);
    }

    requestAnimationFrame(() => {
      ta.style.height = 'auto';
      ta.style.height = Math.min(ta.scrollHeight, 140) + 'px';
      ta.focus();
      const pos = replaced.length;
      ta.setSelectionRange(pos, pos);
    });
  };

  const insertSkillAtCaret = (skillId: string) => {
    const ta = inputRefA3.current;
    if (!ta) return;
    const caret = ta.selectionStart || input.length;
    const before = input.slice(0, caret);
    const after = input.slice(caret);
    
    const replaced = before
      .replace(/\/skills\s+[a-z0-9\s-]*$/i, `/skills "${skillId}" `)
      .replace(/(^|\s)\/[a-z-]*$/i, `$1/skills "${skillId}" `);
    const next = replaced + after;
    
    setInput(next);
    setSkillQuery(null);
    
    requestAnimationFrame(() => {
      ta.style.height = 'auto';
      ta.style.height = Math.min(ta.scrollHeight, 140) + 'px';
      ta.focus();
      const pos = replaced.length;
      ta.setSelectionRange(pos, pos);
    });
  };

  /** Resolve @file, @folder/ and @symbol mentions to attached file blocks. */
  const resolveMentions = useCallback(
    async (text: string): Promise<string> => {
      return resolveMentionsAsync(text, {
        workspaceRoot,
        readFile: readWorkspaceFile,
        globSearch,
        searchCode,
      });
    },
    [workspaceRoot]
  );

  // ─── Attachment (paperclip) handler ───
  // Parses a selected document via the Rust backend and stages it as an
  // attachment; the parsed text is later injected as a system message in
  // handleSend (mirrors ChatInput / AgentComposer).
  const handleAttach = useCallback(async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setAttaching(true);
    setAttachError(null);
    try {
      // Images bypass the Rust document parser — they become base64 data URLs.
      const att = isImageFile(file) ? await readImageAttachment(file) : await readAttachmentFile(file);
      setAttachment(att);
      pendingAttachmentRef.current = att;
      if (att.text.startsWith('[Attachment "') && att.text.includes('cannot extract text')) {
        setAttachError(`Cannot extract text from ${file.name} — the model will be told it is unreadable.`);
      } else if (att.text.startsWith('[Attachment "') && (att.text.includes('failed to read') || att.text.includes('no extractable text'))) {
        setAttachError(`Limited read of ${file.name} — a note will still be sent to the model.`);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setAttachError(`Error reading ${file.name}: ${msg}`);
    } finally {
      setAttaching(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  }, []);

  // ─── Send handler ───
  const handleSend = useCallback(async (overrideMessage?: string) => {
    handleSendRef.current = handleSend; // keep ref in sync for Build from Plan

    // Local timeout helper — declared at the top of the send so BOTH the DB
    // materialize and the prep pack below can cap hung invokes. Awaiting a
    // never-resolving Tauri command used to pin "Preparing context…" forever.
    const withTimeout = <T,>(promise: Promise<T>, ms: number, label: string): Promise<T> =>
      new Promise<T>((resolve, reject) => {
        const t = window.setTimeout(
          () => reject(new Error(`${label} timed out after ${Math.round(ms / 1000)}s`)),
          ms,
        );
        promise.then(
          (value) => { window.clearTimeout(t); resolve(value); },
          (error) => { window.clearTimeout(t); reject(error); },
        );
      });

    // Resolve the effective attachment. An external composer (agentic top-tab)
    // delivers it via sendMessage -> pendingAttachmentRef, which may not have
    // been committed to state yet when this deferred call runs. Prefer the ref
    // so the file content (e.g. a PDF) is never dropped.
    const effectiveAttachment = pendingAttachmentRef.current ?? attachment;
    pendingAttachmentRef.current = null;

    // Clear plan state FIRST — before any guard checks — so the plan card
    // never reappears regardless of whether the message gets queued or sent.
    setLatestPlan(null);
    planNameRef.current = null;

    let messageToSend = overrideMessage ?? input;
    let trimmedInput = (messageToSend || '').trim();

    // Slash commands must work even when a tool approval is pending or the model
    // selector is empty — they never start a generation. Only need a session.
    if (trimmedInput.startsWith('/') && activeSessionId) {
      // /skills "Name" … and /mcp "server" … are reformatted and sent to the model.
      if (trimmedInput.startsWith('/skills "') || trimmedInput.startsWith('/mcp "')) {
        const skillMatch = trimmedInput.match(/^\/skills\s+"([^"]+)"\s*(.*)$/si);
        if (skillMatch) {
          const [, skillName, restOfPrompt] = skillMatch;
          messageToSend = `[Using Skill: ${skillName}]\n\n${restOfPrompt || 'Apply this skill.'}`;
          trimmedInput = messageToSend.trim();
          // fall through to normal send
        } else {
          const mcpMatch = trimmedInput.match(/^\/mcp\s+"([^"]+)"\s*(.*)$/si);
          if (mcpMatch) {
            const [, serverName, restOfPrompt] = mcpMatch;
            messageToSend =
              `[Using MCP: ${serverName}]\n` +
              `Prefer tools from the "${serverName}" MCP server for this request.\n\n` +
              `${restOfPrompt || 'List available tools from this server and wait for instructions.'}`;
            trimmedInput = messageToSend.trim();
          }
        }
      }

      if (trimmedInput.startsWith('/')) {
        const lcCmd = trimmedInput.split(/\s+/, 1)[0].toLowerCase();
        const arg = trimmedInput.split(/\s+/)[1]?.toLowerCase();
        let feedbackText = '';
        let newState: boolean | null = null;
        if (lcCmd === '/lsp' || lcCmd === '/lint') {
          if (arg === 'on') {
            newState = true;
            feedbackText = '✅ LSP/linter diagnostics enabled. Errors and warnings will appear after every edit.';
          } else if (arg === 'off') {
            newState = false;
            feedbackText = '⛔ LSP/linter diagnostics disabled. Tool results will no longer include lint output.';
          } else if (arg === 'status') {
            feedbackText = `LSP/linter diagnostics are currently ${lspEnabled ? 'enabled' : 'disabled'}. Use /lsp on or /lsp off to change.`;
          } else if (!arg) {
            newState = !lspEnabled;
            feedbackText = `🔁 LSP/linter diagnostics ${newState ? 'enabled' : 'disabled'} (toggled).`;
          } else {
            feedbackText = `Unknown /lsp argument: "${arg}". Usage: /lsp [on|off|status]`;
          }
        } else if (lcCmd === '/compact') {
          const sid = resolveSessionId(activeSessionId);
          const session =
            sessions.find((s) => s.id === sid || s.id === activeSessionId) ||
            null;
          const history = session?.messages ?? [];
          const baseHistory = history.filter((m) => !isContextCompactNotice(m));
          const priorCompact = sessionCompactRef.current.get(sid);
          const apiMsgs = buildApiChatHistoryWithCompact(baseHistory, {
            apiOverride: priorCompact?.apiOverride,
            cutoffMessageCount: priorCompact
              ? Math.min(priorCompact.cutoffMessageCount, baseHistory.length)
              : null,
          });
          if (apiMsgs.length < 2 && baseHistory.length < 4) {
            feedbackText =
              'Not enough messages to compact yet. Keep chatting, then try /compact again.';
          } else {
            const beforeTokens = estimateMessagesTokens(apiMsgs);
            try {
              const compacted = await compactMessages(
                apiMsgs,
                selectedModel || undefined,
              );
              const afterTokens = estimateMessagesTokens(compacted);
              if (afterTokens >= beforeTokens * 0.95 && priorCompact) {
                feedbackText =
                  `Already compacted (~${beforeTokens.toLocaleString()} tokens for the model, budget ${contextBudget.toLocaleString()}). ` +
                  `Composer dial shows model context. UI history stays on purpose.`;
                onModelContextUsageChange?.(beforeTokens);
              } else {
                // Never wipe the transcript — only append a status notice.
                const cutoff = baseHistory.length;
                sessionCompactRef.current.set(sid, {
                  apiOverride: compacted as ApiChatMessage[],
                  cutoffMessageCount: cutoff,
                });
                setCompactEpoch((n) => n + 1);
                const notice: AgentMessage = {
                  id: `msg-${Date.now()}-compact-notice`,
                  role: 'assistant',
                  content:
                    `Context compacted for the model: ~${beforeTokens.toLocaleString()} → ~${afterTokens.toLocaleString()} tokens (budget ${contextBudget.toLocaleString()}). ` +
                    `Composer dial now uses model context (~${afterTokens.toLocaleString()}). Chat history stays visible.`,
                  createdAt: new Date().toISOString(),
                };
                updateSessionMessages(sid, (prev) => [
                  ...prev.filter((m) => !isContextCompactNotice(m)),
                  notice,
                ]);
                dbSaveMessage(sid, notice);
                onModelContextUsageChange?.(afterTokens);
                setInput('');
                const ta = inputRefA3.current;
                if (ta) {
                  ta.style.height = 'auto';
                }
                return;
              }
            } catch (err) {
              feedbackText = `Compaction failed: ${err instanceof Error ? err.message : String(err)}`;
            }
          }
        } else if (lcCmd === '/help') {
          feedbackText =
            'Available commands:\n  /compact — shrink model context (dial drops; chat history stays)\n  /mcp — pick an MCP server (like /skills)\n  /skills — pick a skill\n  /lsp [on|off|status] — linter diagnostics\n  /help — this help';
        } else if (lcCmd === '/mcp' || lcCmd === '/skills' || lcCmd === '/plan' || lcCmd === '/build' || lcCmd === '/auto') {
          // Incomplete composer pickers / mode switches — ignore if they leak here.
          feedbackText = '';
        } else {
          feedbackText = `Unknown command: ${lcCmd}. Try /help.`;
        }

        // Swallow pure meta slash commands. /skills "x" and /mcp "x" already
        // rewrote trimmedInput to [Using …] and fall through to normal send.
        if (trimmedInput.startsWith('/')) {
          const sid = resolveSessionId(activeSessionId);
          if (feedbackText) {
            const slashMsg: AgentMessage = {
              id: `msg-${Date.now()}-slash`,
              role: 'assistant',
              content: feedbackText,
              createdAt: new Date().toISOString(),
            };
            if (newState !== null) setLspEnabled(newState);
            updateSessionMessages(sid, (prev) => [...prev, slashMsg]);
            dbSaveMessage(sid, slashMsg);
          } else if (newState !== null) {
            setLspEnabled(newState);
          }
          setInput('');
          const ta = inputRefA3.current;
          if (ta) {
            ta.style.height = 'auto';
          }
          return;
        }
      }
    }

    if (!activeSession || !activeSessionId || (!messageToSend.trim() && !effectiveAttachment) || !!pendingApproval || !selectedModel) {
      // NEVER drop a send silently — a stale approval dialog or empty model
      // used to swallow the message with zero feedback. Log which guard fired.
      logFlow('send', 'BLOCKED — send guard failed', {
        hasSession: !!activeSession,
        hasSessionId: !!activeSessionId,
        hasText: !!messageToSend.trim() || !!effectiveAttachment,
        pendingApproval: !!pendingApproval,
        selectedModel: selectedModel || null,
      });
      return;
    }

    // Claim the run synchronously — BEFORE any await — so a second send
    // arriving in the same tick (double-click, AgentTab timer + flush race)
    // sees the claim and queues instead of starting a duplicate loop.
    // The old check read isStreaming state, which commits async and was still
    // false for the second call.
    // Logged with the active model: a send claimed on model '' or a stale
    // model means the guard below (or the model fetch) is the hang, not prep.
    logFlow('send', 'claim check', {
      inFlight: sendInFlightRef.current,
      stopArmed: stopRequestedRef.current,
      model: selectedModel || null,
      sessionId: activeSessionId || null,
    });
    // A stopped run still owns the workspace until its promise settles. Queue
    // the next message instead of starting a second run against the same tree.
    if (sendInFlightRef.current) {
      logFlow('send', 'queued while run active', { sessionId: activeSessionId });
      setQueuedMessages((prev) => {
        const text = messageToSend.trim();
        // Queue carries plain follow-up text only — attachments queue as
        // send-time snapshots (see pendingAttachmentQueueRef) so a later file
        // pick can't leak into the wrong turn. Cap at 10: exact text dupes
        // drop, anything beyond the cap drops the OLDEST (FIFO) with a log —
        // silently growing the array strands sends behind a stale backlog.
        // Keep the attachment queue aligned: snapshotting one slot per enqueued
        // text only works when the two queues stay the same length (plus the
        // live-turn placeholder), so drop/trim both queues together.
        if (text && prev.includes(text)) return prev;
        const next = [...prev.slice(-9), text];
        if (prev.length >= 10) {
          logFlow('send', 'queue overflow — dropped oldest queued message', { sessionId: activeSessionId, dropped: next[0]?.slice(0, 80) });
          if (effectiveAttachment) {
            pendingAttachmentQueueRef.current.shift();
          } else if (pendingAttachmentQueueRef.current.length > next.length) {
            pendingAttachmentQueueRef.current = pendingAttachmentQueueRef.current.slice(-next.length);
          }
        } else if (pendingAttachmentQueueRef.current.length > next.length) {
          pendingAttachmentQueueRef.current = pendingAttachmentQueueRef.current.slice(-next.length);
        }
        return next;
      });
      if (effectiveAttachment) {
        if (pendingAttachmentQueueRef.current.length < 10) {
          pendingAttachmentQueueRef.current.push(effectiveAttachment);
          logFlow('send', 'attachment snapshotted for queued message', { sessionId: activeSessionId, name: effectiveAttachment.name });
        } else {
          logFlow('send', 'attachment dropped with queue overflow', { sessionId: activeSessionId, name: effectiveAttachment.name });
        }
      }
      setInput('');
      const ta = inputRefA3.current;
      if (ta) { ta.style.height = 'auto'; }
      return;
    }
    sendInFlightRef.current = true;
    // Claimed: this is the line that proves handleSend actually started work.
    // If it appears with no later model/tool line, the hang is INSIDE this
    // function (mentions → DB → prep), not in the model loop.
    logFlow('send', 'send claimed', {
      sessionId: activeSessionId,
      model: selectedModel,
      len: messageToSend.length,
      head: messageToSend.slice(0, 80),
    });
    // Stale lock / streaming flags from a previous run — free them so send works.
    runLockRef.current = null;
    stopRequestedRef.current = false;
    isStreamingRef.current = false;
    if (isStreaming) setIsStreaming(false);
    setPrepStatus(null);

    let targetSessionId = resolveSessionId(activeSessionId);
    let localMessages = activeMessages;
    // Own the whole send, including DB/session materialization and context
    // preparation. The runner may be created much later, so ownership cannot
    // begin inside runAgentLoop without leaving an un-cancellable prep window.
    const generation = ++runGenerationRef.current;
    const controller = new AbortController();
    const owner = {
      generation,
      sessionId: targetSessionId,
      workspaceRoot,
      controller,
      invalidated: false,
    };
    runOwnerRef.current = owner;
    abortControllerRef.current = controller;
    stopRequestedRef.current = false;
    const isOwnerCurrent = () => (
      runOwnerRef.current === owner &&
      runGenerationRef.current === generation &&
      !owner.invalidated &&
      !controller.signal.aborted &&
      !stopRequestedRef.current
    );
    const releaseUnstartedOwner = () => {
      if (runOwnerRef.current !== owner) return;
      runOwnerRef.current = null;
      if (runLockRef.current === null) {
        sendInFlightRef.current = false;
      }
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = new AbortController();
      }
    };
    // Rewind checkpoint index: the message count BEFORE this turn's user
    // message is appended — rewinding restores the conversation to this point.
    const rewindMessageIndex = localMessages.length;

    const isImageAttach = effectiveAttachment?.kind === 'image' && !!effectiveAttachment.dataUrl;
    const userMessage: AgentMessage = {
      id: `msg-${Date.now()}`,
      role: 'user',
      content: isImageAttach
        ? // Marker + HTML-comment data URL persist through the DB content column;
          // both are stripped for display and before model-facing API history.
          buildImageAttachmentContent(
            effectiveAttachment.name,
            effectiveAttachment.dataUrl!,
            messageToSend,
          )
        : effectiveAttachment
          ? `[Attached: ${effectiveAttachment.name}]\n\n${messageToSend}`
          : messageToSend,
      attachmentName: effectiveAttachment?.name,
      createdAt: new Date().toISOString(),
    };
    // Optimistic echo: paint the user bubble before ANY await (mention resolve,
    // title compact, DB create). The controlled parent owns sessions — mirror
    // locally first via the same functional update, then confirm via DB below.
    // A temp id always exists here; promotion swaps it for the real id after.
    updateSessionMessages(targetSessionId, (prev) => [...prev, userMessage]);

    // P0: show streaming UI immediately so prep never looks like a dead hang.
    isStreamingRef.current = true;
    setIsStreaming(true);
    setPrepStatus('Preparing context…');
    streamingContentRef.current = '';
    earlyTokenBufferRef.current = '';
    streamSeqRef.current = 0;
    setStreamingContent('');
    setExecutingTools([]);
    pendingToolPlaceholderRef.current = false;
    // Re-arm auto-scroll for a fresh run so the chat follows generation
    // instead of staying pinned where the user last scrolled.
    hasManuallyScrolledRef.current = false;
    isAtBottomRef.current = true;
    userScrollTimeRef.current = 0;

    // Remember correction-like user messages for future context.
    const lowerInput = messageToSend.trim().toLowerCase();
    const correctionPrefixes = ['no', 'wrong', 'incorrect', 'fix', 'actually', "don't", 'do not'];
    if (correctionPrefixes.some((prefix) => lowerInput.startsWith(prefix))) {
      updateMemory(workspaceRoot, { content: `User correction: ${messageToSend}`, tags: ['user-correction'] }).catch(() => {});
    }
    // A3: resolve @-mentions to attached file blocks before sending.
    // Fast path: no @-mention means zero awaits — the common "hi" case must
    // never touch SQLite/git/network before the first model call.
    // Slow path is capped: a hung readFile/glob must degrade to raw text,
    // never pin "Preparing context…" with no log line after this one.
    logFlow('send', 'resolving mentions', { sessionId: targetSessionId ?? activeSessionId, len: messageToSend.length });
    let currentInput: string;
    if (!messageToSend.includes('@')) {
      currentInput = messageToSend;
      logFlow('send', 'mentions skipped (no @)', { len: currentInput.length });
    } else {
      try {
        currentInput = await withTimeout(
          resolveMentions(messageToSend),
          10_000,
          'Mention expansion',
        );
        logFlow('send', 'mentions resolved', { expandedLen: currentInput.length });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        logFlow('send', 'mentions DEGRADED — sending raw text', { error: msg });
        currentInput = messageToSend;
      }
    }
    if (!isOwnerCurrent()) {
      releaseUnstartedOwner();
      return;
    }
    if (pendingPlanContent) {
      currentInput = currentInput + `\n\n<approved_plan>\n${pendingPlanContent}\n</approved_plan>`;
      setPendingPlanContent(null);
    }
    // Inject a staged file attachment as a dedicated system message (mirrors
    // ChatInterface's approach) so the agent receives the parsed file content
    // in context. The user bubble keeps the `[Attached: NAME]` marker.
    let attachedSystemBlock: string | null = null;
    if (effectiveAttachment) {
      if (isImageAttach) {
        // Never ship a multi-MB base64 blob into model context. Tell the model
        // an image exists; local GGUF models can't see images regardless.
        attachedSystemBlock =
          `The user attached an image named "${effectiveAttachment.name}". ` +
          `The image itself is not included in this context (vision models only) — ` +
          `acknowledge the attachment and respond to the user's message.`;
      } else {
      const body = effectiveAttachment.text;
      // Notes from the parser already explain unreadable formats; don't wrap
      // them as if they were full file contents.
      attachedSystemBlock = body.startsWith('[Attachment "')
        ? `The user attached a file named "${effectiveAttachment.name}".\n${body}`
        : `The user has attached a file: "${effectiveAttachment.name}". Here is its full content:\n\n\`\`\`\n${body}\n\`\`\``;
      }
      setAttachment(null);
      pendingAttachmentRef.current = null;
    }
    // PM-06: capture the draft before clearing so a failed session create can restore it.
    const draftToRestore = currentInput;
    setInput('');
    {
      const ta = inputRefA3.current;
      if (ta) { ta.style.height = 'auto'; }
    }
    setMentionQuery(null);
    setMentionResults([]);
    // New user turn starts a fresh review log (previous turn was already applied/undoable).
    clearTurnChanges();

    // Instant fallback title from the first user message (kept readable but not
    // just the raw first message — compacted to a short, trimmed phrase).
    const autoTitle = compactTitleFallback(currentInput);

    // Lazy create DB session for draft composers (temp-* ids). Real row is only
    // written on first send — same path for controlled (AgentTab) and editor.
    if (targetSessionId.startsWith('temp-')) {
      const oldTempId = targetSessionId;
      logFlow('session', 'materializing temp session', { tempId: oldTempId, title: autoTitle });
      try {
        // DB create must never hang the send: SQLite "db is locked" under
        // watcher + scan traffic used to stall here forever with the bubble
        // already echoed and prep never starting. 15s cap, then visible error.
        const dbSession = await withTimeout(
          createAgentSession(autoTitle, selectedModel, workspaceRoot),
          15_000,
          'Creating chat session',
        );
        if (!isOwnerCurrent()) {
          releaseUnstartedOwner();
          return;
        }
        const newId = dbSession.id;
        logFlow('session', 'temp session materialized', { tempId: oldTempId, realId: newId });

        // Track mapping so any in-flight references to the temp ID still resolve
        sessionIdMapRef.current[oldTempId] = newId;
        owner.sessionId = newId;

        // Do the ID swap and title in ONE state update. The user message was
        // already echoed optimistically above — do NOT append it again here,
        // or the bubble renders twice. Just rename temp → real.
        setSessions(prev => {
          // Remove any orphaned temp sessions (no messages, not the one being promoted)
          const cleaned = prev.filter(s => !(s.id.startsWith('temp-') && s.id !== oldTempId && s.messages.length === 0));
          let found = false;
          const next = cleaned.map(s => {
            if (s.id === oldTempId) {
              found = true;
              // Keep messages as-is: the optimistic echo already appended
              // userMessage. Only swap the id + title.
              const alreadyHas = s.messages.some((m) => m.id === userMessage.id);
              return { ...s, id: newId, title: autoTitle, messages: alreadyHas ? s.messages : [...s.messages, userMessage], lastActiveAt: new Date().toISOString() };
            }
            return s;
          });
          if (!found) {
            return [...cleaned, {
              id: newId,
              title: autoTitle,
              messages: [userMessage],
              modelName: selectedModel,
              createdAt: new Date().toISOString(),
              lastActiveAt: new Date().toISOString()
            }];
          }
          return next;
        });
        setVisibleTabIds(prev => prev.map(id => id === oldTempId ? newId : id));
        setActiveSessionId(newId);
        targetSessionId = newId;

        // Persist title to DB (fire-and-forget, UI is already updated)
        renameAgentSession(newId, autoTitle).catch(() => {});
        // Refine the title into a compacted meaning via the hidden `title` agent.
        regenerateCompactTitle({
          sessionId: newId,
          firstMessage: currentInput,
          modelName: selectedModel,
          apiKeys: { openai: openAiApiKey || undefined, claude: claudeApiKey || undefined, openrouter: openRouterApiKey || NINEROUTER_API_KEY },
          applyTitle: (id, title) => setSessions(prev => prev.map(s => s.id === id ? { ...s, title } : s)),
        });
        // In controlled mode AgentTab persists via onSessionsChange; still
        // save here so attachment_name is not dropped if the parent path lags.
        dbSaveMessage(newId, userMessage);
      } catch (err) {
        if (!isOwnerCurrent()) {
          releaseUnstartedOwner();
          return;
        }
        const message = err instanceof Error ? err.message : String(err);
        // Roll back the optimistic echo: the DB row was never created, so the
        // bubble must not linger on a temp id that will never materialize.
        // Keep it simple — remove by message id on the temp session.
        setSessions(prev => prev.map(s => s.id === oldTempId ? { ...s, messages: s.messages.filter((m) => m.id !== userMessage.id) } : s));
        // P1-3: a license gate error (only possible when the backend enforces)
        // must surface the upgrade modal, not a scary "failed to create chat
        // session" toast.
        const { isLicenseGateError, detectGateFeature } = await import('../../lib/licenseGate');
        if (isLicenseGateError(message)) {
          setUpgradeBanner(detectGateFeature(message));
          // Restore the typed text so the user can retry after upgrading.
          setInput(draftToRestore);
          sendInFlightRef.current = false;
          if (runOwnerRef.current === owner) runOwnerRef.current = null;
          isStreamingRef.current = false;
          setIsStreaming(false);
          setPrepStatus(null);
          return;
        }
        console.error('Failed to create db session', err);
        onDbError?.(`Failed to create chat session: ${message}`);
        // Restore the typed text so the user can retry without retyping.
        setInput(draftToRestore);
        sendInFlightRef.current = false;
        if (runOwnerRef.current === owner) runOwnerRef.current = null;
        isStreamingRef.current = false;
        setIsStreaming(false);
        setPrepStatus(null);
        return;
      }
    } else {
      // Auto-title existing sessions on their first message
      const session = sessions.find(s => s.id === targetSessionId);
      if (session && session.messages.length === 0 && session.title === 'New Chat') {
        setSessions(prev => prev.map(s => s.id === targetSessionId ? { ...s, title: autoTitle } : s));
        renameAgentSession(targetSessionId, autoTitle).catch(() => {});
        // Refine the title into a compacted meaning via the hidden `title` agent.
        regenerateCompactTitle({
          sessionId: targetSessionId,
          firstMessage: currentInput,
          modelName: selectedModel,
          apiKeys: { openai: openAiApiKey || undefined, claude: claudeApiKey || undefined, openrouter: openRouterApiKey || NINEROUTER_API_KEY },
          applyTitle: (id, title) => setSessions(prev => prev.map(s => s.id === id ? { ...s, title } : s)),
        });
      }
      // Non-temp path: the optimistic echo above already appended. Only append
      // if a concurrent update dropped it (idempotent by message id).
      setSessions(prev => prev.map(s => {
        if (s.id !== targetSessionId) return s;
        if (s.messages.some((m) => m.id === userMessage.id)) return s;
        return { ...s, messages: [...s.messages, userMessage], lastActiveAt: new Date().toISOString() };
      }));
      dbSaveMessage(targetSessionId, userMessage);
    }

    if (!isOwnerCurrent()) {
      releaseUnstartedOwner();
      return;
    }

    // ─── Rewind checkpoint (Codex-style): snapshot the workspace at the start
    // of this turn so the user can rewind to it later. Fire-and-forget — a
    // slow git stash must never block the run. No-ops when checkpoints are
    // unavailable (non-git workspace in the Tauri runtime).
    if (targetSessionId && !targetSessionId.startsWith('temp-')) {
      void createRewindPoint(
        workspaceRoot,
        targetSessionId,
        rewindMessageIndex,
        compactTitleFallback(currentInput),
      ).catch(() => {});
    }

    // ─── Parallel prep (P1): cache + Promise.all so we don't serial-wait ───
    const fileTreeStr = fileTreeCacheRef.current?.workspaceRoot === workspaceRoot
      ? fileTreeCacheRef.current.tree
      : '';

    // Codebase index: warm cache only on the hot path; build in background if cold.
    let codebaseMapStr = '';
    const cachedIndex = getCachedCodebaseIndex(workspaceRoot);
    if (cachedIndex) {
      codebaseMapStr = formatCodebaseMap(cachedIndex);
    } else {
      void getOrBuildCodebaseIndex(workspaceRoot, {
        globSearch,
        lspDocumentSymbols,
      }).catch(() => {});
    }

    const pinnedFiles = (contextFiles && contextFiles.length > 0 ? contextFiles : [])
      .slice(0, MAX_PINNED_FILES);

    const prepStartedAt = Date.now();
    logFlow('prep', 'assembling context', { sessionId: targetSessionId, pinnedFiles: pinnedFiles.length });

    // Prep must never be able to stick on "Preparing context…" forever. Three
    // guards: (1) EVERY leg degrades to a safe default on failure; (2) the pack
    // runs under a hard timeout so a hung invoke still recovers with a visible
    // error; (3) a staged prep-status ticker narrates progress so a slow-but-
    // alive run never looks dead (Codex-style liveness).
    // (withTimeout is declared at the top of handleSend — shared with the DB
    // materialize above.)
    // Staged liveness: while prep runs, rotate honest status labels so the UI
    // shows movement even when every leg is slow (e.g. cold OneDrive git).
    // Cleared the moment prep settles (success, fail, or stop-during-prep).
    const prepStageLabels = [
      'Preparing context…',
      'Reading project files…',
      'Loading memory & rules…',
      'Warming up the model…',
    ];
    let prepStageIdx = 0;
    const prepTicker = window.setInterval(() => {
      if (stopRequestedRef.current) return;
      prepStageIdx = Math.min(prepStageIdx + 1, prepStageLabels.length - 1);
      setPrepStatus(prepStageLabels[prepStageIdx]);
    }, 4000);
    const clearPrepTicker = () => window.clearInterval(prepTicker);

    // Per-leg timeout: ONE slow/hung leg (OneDrive git, recursive file
    // listing, pinned-file read) must degrade to its safe default instead of
    // stalling the whole pack. Every leg is logged start→finish so a slow run
    // can be traced to the exact leg from the [flow:prep] console lines.
    const PREP_LEG_TIMEOUT_MS = 8_000;
    const runLeg = <T,>(label: string, promise: Promise<T>, fallback: T): Promise<T> => {
      const startedAt = Date.now();
      logFlow('prep', `leg ${label} start`, { sessionId: targetSessionId });
      return withTimeout(promise, PREP_LEG_TIMEOUT_MS, `prep:${label}`)
        .then((value) => {
          logFlow('prep', `leg ${label} ok`, { tookMs: Date.now() - startedAt });
          return value;
        })
        .catch((err) => {
          const msg = err instanceof Error ? err.message : String(err);
          logFlow('prep', `leg ${label} DEGRADED`, { tookMs: Date.now() - startedAt, error: msg });
          return fallback;
        });
    };

    const prepPromise = Promise.all([
      runLeg(
        'projectContext',
        getCachedOrLoad('projectContext', workspaceRoot, () => detectProjectContext(workspaceRoot)),
        undefined as ProjectContext | undefined,
      ),
      runLeg(
        'memory',
        // Combined memory block: merges the user-edited markdown (.openllm/
        // memory.md) with the agent's knowledge graph (.openllm/memory.json) so
        // the injected block reflects what the agent's memory_store tools write.
        getCachedOrLoad('memory', workspaceRoot, () => loadCombinedMemoryBlock(workspaceRoot)),
        '',
      ),
      runLeg(
        'rules',
        getCachedOrLoad('rules', workspaceRoot, () => resolveProjectRules(workspaceRoot)),
        {
          workspaceRules: '',
          globalRules: '',
          truncated: false,
          tokenBudget: 4000,
          safetyPolicy: { boundaries: [], untrustedSources: [], requireApprovalFor: [] },
        } as Awaited<ReturnType<typeof resolveProjectRules>>,
      ),
      runLeg(
        'skills',
        getCachedOrLoad('skills', workspaceRoot, () =>
          loadAgentSkills({
            workspaceRoot,
            disabledIds: disabledSkillIds,
            patterns: FAST_SKILL_PATTERNS,
          }),
        ),
        [] as Awaited<ReturnType<typeof loadAgentSkills>>,
      ),
      runLeg(
        'env',
        getCachedOrLoad('env', workspaceRoot, () => captureEnvironment(workspaceRoot)),
        null,
      ),
      runLeg('mcp', buildMcpToolsSystemMessage(workspaceRoot), ''),
      runLeg(
        'pinnedFiles',
        Promise.all(
          pinnedFiles.map(async (filePath) => {
            // Support absolute paths (file picker) and workspace-relative pins.
            const relPath = (() => {
              const norm = filePath.replace(/\\/g, '/');
              const root = workspaceRoot.replace(/\\/g, '/').replace(/\/+$/, '');
              if (norm.toLowerCase().startsWith(root.toLowerCase() + '/')) {
                return norm.slice(root.length + 1);
              }
              return filePath;
            })();
            try {
              let content = await readWorkspaceFile(relPath, workspaceRoot);
              if (content.length > MAX_PINNED_FILE_CHARS) {
                content = content.slice(0, MAX_PINNED_FILE_CHARS) + '\n... (truncated)';
              }
              return `<context_file path="${relPath}">\n${content}\n</context_file>`;
            } catch {
              // Retry absolute path as-is if relative strip failed.
              try {
                let content = await readWorkspaceFile(filePath, workspaceRoot);
                if (content.length > MAX_PINNED_FILE_CHARS) {
                  content = content.slice(0, MAX_PINNED_FILE_CHARS) + '\n... (truncated)';
                }
                return `<context_file path="${filePath}">\n${content}\n</context_file>`;
              } catch {
                return `<context_file path="${filePath}" error="unreadable" />`;
              }
            }
          }),
        ),
        [] as string[],
      ),
    ]);
    // Backstop only — each leg self-bounds at PREP_LEG_TIMEOUT_MS, so a truly
    // hung backend cannot hold the pack beyond that. This is a safety net for
    // defects in the leg plumbing itself.
    const PREP_TIMEOUT_MS = 30_000;
    let prepPack: Awaited<typeof prepPromise>;
    try {
      prepPack = await withTimeout(prepPromise, PREP_TIMEOUT_MS, 'Context preparation');
      clearPrepTicker();
    } catch (err) {
      if (!isOwnerCurrent()) {
        clearPrepTicker();
        releaseUnstartedOwner();
        return;
      }
      // Surface + fully reset instead of hanging on "Preparing context…".
      clearPrepTicker();
      const prepErr = err instanceof Error ? err.message : String(err);
      logFlow('prep', 'PREP FAILED — aborting send', { sessionId: targetSessionId, error: prepErr, tookMs: Date.now() - prepStartedAt });
      releaseUnstartedOwner();
      runLockRef.current = null;
      sendInFlightRef.current = false;
      stopRequestedRef.current = false;
      isStreamingRef.current = false;
      setIsStreaming(false);
      setPrepStatus(null);
      setExecutingTools([]);
      runningSessionIdRef.current = null;
      setRunningSessionId(null);
      onRunningChange?.(false);
      onRunningSessionChange?.(null);
      pushAssistantError(targetSessionId, `Failed to prepare context: ${prepErr}`);
      return;
    }
    if (!isOwnerCurrent()) {
      clearPrepTicker();
      releaseUnstartedOwner();
      return;
    }
    const [
      projectContext,
      projectMemory,
      projectRules,
      skills,
      env,
      mcpSystemMessage,
      pinnedParts,
    ] = prepPack;
    logFlow('prep', 'context ready', { sessionId: targetSessionId, tookMs: Date.now() - prepStartedAt });

    // User hit Stop during prep — do not start the agent loop.
    if (stopRequestedRef.current) {
      clearPrepTicker();
      releaseUnstartedOwner();
      sendInFlightRef.current = false;
      isStreamingRef.current = false;
      setIsStreaming(false);
      setPrepStatus(null);
      setExecutingTools([]);
      runningSessionIdRef.current = null;
      setRunningSessionId(null);
      return;
    }

    const projectContextStr = projectContext ? buildProjectContextPrompt(projectContext) : '';
    const projectMemoryStr = projectMemory;

    const rulesSections: string[] = [];
    if (projectRules.workspaceRules.trim()) {
      rulesSections.push(`## Project Instructions\n${projectRules.workspaceRules.trim()}`);
    }
    if (projectRules.globalRules.trim()) {
      rulesSections.push(`## Global User Instructions\n${projectRules.globalRules.trim()}`);
    }
    let rulesBlock = '<project_rules>';
    if (rulesSections.length > 0) {
      rulesBlock += '\n\n' + rulesSections.join('\n\n');
    }
    rulesBlock += '\n</project_rules>';
    if (projectRules.truncated) {
      rulesBlock += '\n\nNote: project rules were truncated to fit the token budget.';
    }

    const contextFilesBlock = pinnedParts.length > 0
      ? [
          '<pinned_context_files>',
          'These files were explicitly pinned by the user as primary context for this project.',
          'Treat them as ground truth for the task. Read them carefully BEFORE exploring other files.',
          'Do NOT re-read them with read_file unless they may have changed on disk.',
          '',
          ...pinnedParts,
          '</pinned_context_files>',
        ].join('\n')
      : '';

    // loadAgentSkills already applied disabledIds; re-filter in case cache was stale.
    const enabledSkills = (disabledSkillIds && disabledSkillIds.length > 0)
      ? skills.filter((s) => !disabledSkillIds.includes(s.id))
      : skills;
    // Register on `targetSessionId`, NOT `activeSessionId`. On the first send of
    // a draft chat the temp id was already swapped for the real DB id above, but
    // `activeSessionId` is a render-closure value and still holds the temp id.
    // Using it registered the skills on a ToolExecutor that is never run, so the
    // `skill` tool saw zero skills for the first message of every new chat.
    getToolExecutor(targetSessionId).setAvailableSkills(enabledSkills);
    const skillCatalog = formatSkillDefinitions(enabledSkills);

    const envBlock = env ? '\n\n' + buildEnvBlock(env) : '';

    // Put pinned context early (right after workspace root) so the model sees it
    // before long file trees / maps that can push it out of the attention window.
    const workspaceInfo = [
      `Current workspace: ${workspaceRoot}`,
      envBlock,
      contextFilesBlock,
      projectContextStr,
      fileTreeStr,
      codebaseMapStr,
      projectMemoryStr,
      rulesBlock,
      skillCatalog,
    ]
      .filter((part) => typeof part === 'string' && part.trim().length > 0)
      .join('\n\n');

    // A4: Auto-inject active file + selection into the user message so the
    // model has immediate context without spending a read_file turn.
    let autoContextSuffix = '';
    if (activeFilePath || (activeSelection && activeSelection.trim())) {
      const parts: string[] = [];
      if (activeFilePath) parts.push(`<current_file>${activeFilePath}</current_file>`);
      if (activeSelection && activeSelection.trim()) {
        const sel = activeSelection.length > 4000
          ? activeSelection.slice(0, 4000) + '\n... (truncated)'
          : activeSelection;
        parts.push(`<selection>\n${sel}\n</selection>`);
      }
      autoContextSuffix = '\n\n' + parts.join('\n');
    }

    // Implicit invocation (Codex parity): when the user names a skill in plain
    // text, inject its full content so the model follows it without needing to
    // call the `skill` tool. Detection honors allow-implicit-invocation and the
    // explicit /skills "<id>" path (which already injects).
    const mentionedSkills = detectImplicitSkillMentions(messageToSend, enabledSkills);
    const implicitBlock = formatImplicitSkillBlock(mentionedSkills);
    if (implicitBlock) {
      autoContextSuffix = (autoContextSuffix ? autoContextSuffix + '\n\n' : '\n\n') + implicitBlock;
    }

    // Skill → MCP dependencies (Codex parity): a skill may declare the MCP
    // servers it needs (`dependencies.tools` with type/transport mcp). Resolve
    // every skill this turn invokes (explicit /skills "…" plus implicit
    // mentions) and auto-start those servers. mcpStartServer is idempotent
    // (returns Ok when already running), so unconditional starts are cheap.
    const invokedSkills = [...mentionedSkills];
    const explicitSkillMatch = /^\[Using Skill: ([^\]]+)\]/i.exec(messageToSend);
    if (explicitSkillMatch) {
      const skillName = explicitSkillMatch[1].trim();
      const matched =
        enabledSkills.find((s) => s.name === skillName) ??
        enabledSkills.find((s) => s.id === skillName);
      if (matched) invokedSkills.push(matched);
    }
    for (const serverName of skillMcpServerDependencies(invokedSkills)) {
      mcpStartServer(serverName, workspaceRoot).catch((err) => {
        logFlow('skill', 'failed to auto-start MCP dependency', {
          server: serverName,
          error: err instanceof Error ? err.message : String(err),
        });
      });
    }

    // ─── Small model fix: merge system messages and omit verbose tool text ───
    // Small models (3B/7B) parrot natural-language tool descriptions from
    // buildToolsSystemMessage() instead of calling tools. Rely on the native
    // 'tools' field (llama-server formats them via the chat template) and
    // the frontend text-recovery parsers instead. Large models keep the
    // original separate-system-message behaviour completely unchanged.
    const isPlanMode = agentMode === 'plan';
    const basePrompt = withPersonaExtra(
      isPlanMode ? PLAN_PROMPT : getSystemPromptForModel(selectedModel),
      personaSystemExtra,
    );

    // Rebuild prior turns with full tool structure so multi-turn follow-ups
    // keep tool results (not just cleaned assistant text). If the user ran
    // /compact, older turns are summarized for the model only — UI stays full.
    const compactState = sessionCompactRef.current.get(targetSessionId);
    const priorHistory = buildApiChatHistoryWithCompact(localMessages, {
      apiOverride: compactState?.apiOverride,
      cutoffMessageCount: compactState?.cutoffMessageCount,
    });

    const chatMessages: {
      role: 'user' | 'assistant' | 'system' | 'tool';
      content: string;
      tool_call_id?: string;
      tool_calls?: ToolCallResult[];
    }[] = [
      { role: 'system' as const, content: basePrompt },
      ...(isPlanMode ? [] : [{ role: 'system' as const, content: buildToolsSystemMessage(workspaceRoot) + mcpSystemMessage } as const]),
      { role: 'system' as const, content: workspaceInfo },
      ...(attachedSystemBlock ? [{ role: 'system' as const, content: attachedSystemBlock } as const] : []),
      ...priorHistory,
      { role: 'user' as const, content: currentInput + autoContextSuffix },
    ];

    // Re-check Stop after building messages (prep can take seconds).
    if (!isOwnerCurrent()) {
      releaseUnstartedOwner();
      sendInFlightRef.current = false;
      isStreamingRef.current = false;
      setIsStreaming(false);
      setPrepStatus(null);
      setExecutingTools([]);
      runningSessionIdRef.current = null;
      setRunningSessionId(null);
      return;
    }

    // Tag this run's background processes so Stop can terminate them all.
    const runId = (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function')
      ? crypto.randomUUID()
      : `run-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const startExec = toolExecutorsRef.current[targetSessionId];
    if (startExec) startExec.setRunId(runId);
    // Immediate feedback until first token / tool card.
    setPrepStatus('Thinking…');
    setAgentPhase(AgentPhase.explore);
    const sendToLoopStart = Date.now();
    const loopPromise = runAgentLoop(targetSessionId, chatMessages, localMessages);
    const runGeneration = runGenerationRef.current;
    const runOwner = runOwnerRef.current;
    runLockRef.current = loopPromise;
    // Timed + fully specified: model, provider-relevant key presence, sizes.
    // Never log the key value itself — presence + length only.
    logFlow('send', 'agent run started', {
      sessionId: targetSessionId,
      model: selectedModel,
      agentMode,
      keyPresent: Boolean(openRouterApiKey),
      promptMsgs: chatMessages.length,
      promptChars: chatMessages.reduce((n, m) => n + (m.content?.length ?? 0), 0),
    });
    try {
      await loopPromise;
      logFlow('send', 'agent run completed', { sessionId: targetSessionId, tookMs: Date.now() - sendToLoopStart });
    } catch (err) {
      // runAgentLoop can reject before the runner's own error handling (e.g.
      // executor setup). That must never be silent — surface + log it.
      const runErr = err instanceof Error ? err.message : String(err);
      logFlow('run', 'runAgentLoop REJECTED', { error: runErr });
      try {
        pushAssistantError(targetSessionId, `Error: ${classifyGenerationError(runErr)}`);
      } catch {
        // best effort — never throw out of the catch
      }
    } finally {
      // Only the run that claimed these resources may release them. In
      // particular, a stale rejected promise must not clear a newer run's
      // lock, controller, running session, or process capability.
      const ownsRun = runOwnerRef.current?.generation === runGeneration;
      if (ownsRun) {
        runOwnerRef.current = null;
        if (runLockRef.current === loopPromise) runLockRef.current = null;
        sendInFlightRef.current = false;
        if (startExec) startExec.setRunId(null);
        stopRequestedRef.current = false;
        isStreamingRef.current = false;
        setIsStreaming(false);
        setPrepStatus(null);
        setAgentStep(0);
        runningSessionIdRef.current = null;
        setRunningSessionId(null);
        onRunningChange?.(false);
        onRunningSessionChange?.(null);
        // A fresh signal is created only after the old promise has settled.
        abortControllerRef.current = new AbortController();
      }
    }

    // Stop/unmount invalidated this run. Do not inspect plans or otherwise
    // perform post-run work after the old run has drained.
    if (runOwner?.invalidated) return;

    // Plan mode: load the plan the agent wrote under .openllm/plans/.
    if (agentMode === 'plan') {
      let planContent: string | null = null;

      // Scan .openllm/plans/ for plan markdown files written this run.
      try {
        const planDirFiles = await listWorkspaceFiles('.openllm/plans', workspaceRoot);
        const planFiles = planDirFiles
          .filter((f: { type?: string; name?: string; path?: string }) =>
            f.type !== 'directory' &&
            f.name &&
            f.name.toLowerCase().endsWith('.md')
          )
          .map((f: { name?: string; path?: string }) => f.path || `.openllm/plans/${f.name}`);
        for (const pf of planFiles.reverse()) {
          try {
            const content = await readWorkspaceFile(pf, workspaceRoot);
            if (content) { planContent = content; break; }
          } catch { /* skip */ }
        }
      } catch { /* plans dir missing */ }

      // Legacy fallback: root plan.md (older sessions).
      if (!planContent) {
        try {
          const content = await readWorkspaceFile('plan.md', workspaceRoot);
          if (content) planContent = content;
        } catch { /* doesn't exist */ }
      }

      if (planContent) {
        const titleMatch = planContent.match(/^# (.+)$/m);
        const planTitle = titleMatch ? titleMatch[1].trim() : 'Untitled Plan';
        const parsedPlan = generatePlan(planTitle, planContent);
        currentPlanRef.current = parsedPlan;
        setLatestPlan(formatPlanForDisplay(parsedPlan));
        planNameRef.current = planTitle;
      }
    }
  }, [activeSession, activeSessionId, activeMessages, input, attachment, isStreaming, pendingApproval, selectedModel, agentMode, workspaceRoot, sessions, updateSessionMessages, resolveSessionId, runAgentLoop, dbSaveMessage, activeFilePath, activeSelection, resolveMentions, isControlled, contextFiles, disabledSkillIds, getToolExecutor, contextBudget, lspEnabled, setLspEnabled, clearTurnChanges, onRunningChange, onRunningSessionChange]);

  // Keep the imperative ref pointed at the latest handleSend closure so
  // external callers (AgentComposer in AgentTab, CodingWindow, etc.) can
  // submit messages before the user has ever interacted with the panel's
  // own input. Without this, handleSendRef.current is undefined on first
  // use and external sends silently fail.
  useEffect(() => {
    handleSendRef.current = handleSend;
  }, [handleSend]);

  // Fire the send after agentMode switch and input are committed
  useEffect(() => {
    if (planSendPending && agentMode === 'build' && input && !isStreaming) {
      setPlanSendPending(false);
      const timer = setTimeout(() => {
        handleSendRef.current?.();
      }, 100);
      return () => clearTimeout(timer);
    }
  }, [planSendPending, agentMode, input, isStreaming]);

  const handleStop = useCallback(async () => {
    // Invalidate any in-flight generation immediately so late tokens/tools
    // cannot re-arm the streaming UI after the user pressed Stop.
    runGenerationRef.current += 1;
    stopRequestedRef.current = true;
    isStreamingRef.current = false;
    const owner = runOwnerRef.current;
    if (owner) owner.invalidated = true;

    // 1) Stop the runner loop (between tools / next model turn).
    try {
      agentRunnerRef.current?.stop();
    } catch { /* ignore */ }

    // 1a) Auto-resolve any pending approval dialog so the loop can exit.
    //     Without this, the agent loop is blocked at `await onNeedsApproval()`
    //     and Stop appears to do nothing.
    if (approvalQueueRef.current.length > 0) {
      resolveApproval('skip');
    }

    // 2) Abort the in-flight codingAgentChat + any tools watching the signal.
    // Keep the aborted controller until the run fully drains — do NOT replace
    // it yet or mid-flight work can re-bind a fresh non-aborted signal.
    const abortedController = owner?.controller ?? abortControllerRef.current;
    const generationRequestId = activeGenerationRequestIdRef.current;
    abortedController?.abort();
    activeGenerationRequestIdRef.current = null;
    onStreamingWriteCancelled?.();
    // P4: cancel the generation server-side too (llama-server / cloud stream)
    // so Stop doesn't just drop the frontend promise while Rust keeps burning
    // tokens. Best-effort — the stream may already have finished.
    if (generationRequestId) {
      void stopAgentGeneration(generationRequestId).catch(() => {});
    }
    const stopSessionId =
      runningSessionIdRef.current || resolveSessionId(activeSessionId);
    // Capture and persist the visible partial before the stop cleanup clears
    // streamingContentRef. The runner callback may arrive after that cleanup.
    if (stopSessionId) persistStoppedPartial(stopSessionId);
    if (stopSessionId) {
      const stopExec = toolExecutorsRef.current[stopSessionId];
      // Force executor to see aborted signal for any remaining tool starts.
      if (stopExec && abortedController) {
        stopExec.setAbortSignal(abortedController.signal);
      }
    }

    // 3) Clear ALL run UI immediately — no leftover spinners / Stop button.
    setIsStreaming(false);
    setPrepStatus(null);
    flushStreamingPaint();
    streamingContentRef.current = '';
    streamingWriteStateRef.current = { active: false, path: '', rawContent: '', inContentValue: false };
    earlyTokenBufferRef.current = '';
    setStreamingContent('');
    streamSeqRef.current = 0;
    setAgentStep(0);
    // Mark in-flight tools failed (keep history cards) — never leave "executing".
    setExecutingTools((prev) =>
      prev.map((t) =>
        t.status === 'pending' || t.status === 'executing'
          ? {
              ...t,
              status: 'failed' as const,
              output: `${t.output ? `${t.output}\n` : ''}[Stopped by user]`,
            }
          : t,
      ),
    );
    setAgentPhase(AgentPhase.explore);
    runningSessionIdRef.current = null;
    setRunningSessionId(null);
    // Parent (AgentTab) Stop button is driven by onRunningChange/onRunningSessionChange.
    onRunningChange?.(false);
    onRunningSessionChange?.(null);

    // 4) Kill background processes owned by the run.
    if (stopSessionId) {
      const stopExec = toolExecutorsRef.current[stopSessionId];
      if (stopExec) {
        stopExec.killOwnedProcesses().then((killed) => {
          if (killed > 0) {
            console.log(`[agent] Stop: terminated ${killed} owned background process${killed === 1 ? '' : 'es'}.`);
          }
        }).catch((err) => {
          console.warn('[agent] Stop: failed to kill owned processes:', err);
        });
      }
    }

    // 5) Deny pending approvals so the loop cannot resume tools.
    if (approvalQueueRef.current.length > 0) {
      for (const entry of approvalQueueRef.current) {
        entry.resolve(false);
      }
      approvalQueueRef.current = [];
      setPendingApproval(null);
    }

    const lock = runLockRef.current;
    const settle = () => {
      if (stopSessionId) {
        const exec = toolExecutorsRef.current[stopSessionId];
        if (exec) {
          exec.rollbackStep().then((reverted) => {
            if (reverted > 0) {
              onEditsUpdate(exec.getPendingEdits());
              onFileExplorerRefresh();
            }
          }).catch(() => {});
        }
        persistStoppedPartial(stopSessionId);
      }
      if (runLockRef.current === lock) {
        runLockRef.current = null;
      }
      if (runOwnerRef.current === owner) {
        runOwnerRef.current = null;
      }
      sendInFlightRef.current = false;
      // Fresh controller only AFTER the old run has drained.
      if (!abortControllerRef.current || abortControllerRef.current.signal.aborted) {
        abortControllerRef.current = new AbortController();
      }
      // Final UI sweep in case a late callback slipped through.
      isStreamingRef.current = false;
      setIsStreaming(false);
      setPrepStatus(null);
      setAgentStep(0);
      runningSessionIdRef.current = null;
      setRunningSessionId(null);
      onRunningChange?.(false);
      onRunningSessionChange?.(null);
      setExecutingTools((prev) =>
        prev.map((t) =>
          t.status === 'pending' || t.status === 'executing'
            ? { ...t, status: 'failed' as const, output: `${t.output ? `${t.output}\n` : ''}[Stopped by user]` }
            : t,
        ),
      );
    };

    if (lock) {
      // Wait for the loop to exit, but never leave the UI stuck if it hangs.
      lock.catch(() => {}).then(settle);
    } else {
      settle();
    }

    // Do NOT auto-flush the queue after stop — that felt like "generation
    // restarted". User can re-send explicitly.
  }, [activeSessionId, persistStoppedPartial, onEditsUpdate, onFileExplorerRefresh, flushStreamingPaint, resolveSessionId, onRunningChange, onRunningSessionChange, onStreamingWriteCancelled]);

  // Keep imperative stop() always bound to the latest handleStop.
  useEffect(() => {
    handleStopRef.current = handleStop;
  }, [handleStop]);

  const activeDiffEdit = useMemo(() => {
    if (!showDiff) return undefined;
    return toolExecutor.getAllEdits().find((e) => e.id === showDiff);
  }, [showDiff, toolExecutor]);

  const pendingEditsList = toolExecutor.getPendingEdits();

  const handleRejectAllEdits = useCallback(async () => {
    const exec = toolExecutorRef.current;
    const rejectedEdits = exec.getPendingEdits();
    const rejectedPaths = rejectedEdits.map((edit) => edit.path);
    await exec.rejectAllPending();
    onEditsUpdate(exec.getPendingEdits());
    // Also undo anything already recorded for this turn (auto-applied files).
    const turn = agentTurnChanges;
    if (turn.length > 0 && workspaceRoot) {
      for (const edit of turn) {
        try {
          await writeWorkspaceFile(edit.path, edit.original, workspaceRoot);
          onFileModified?.(edit.path);
        } catch { /* best effort */ }
      }
      clearTurnChanges();
    }
    if (rejectedEdits.length > 0) {
      const summary = rejectedEdits.map((edit) => `- ${edit.path}: ${edit.description || edit.proposed}`).join('\n');
      updateMemory(workspaceRoot, { content: `User rejected all pending edits:\n${summary}`, tags: ['rejected-edit'] }).catch(() => {});
    }
    for (const path of rejectedPaths) {
      onFileModified?.(path);
    }
    onFileExplorerRefresh();
    setShowAcceptMenu(false);
    setShowDiff(null);
  }, [onEditsUpdate, onFileModified, onFileExplorerRefresh, workspaceRoot, clearTurnChanges, agentTurnChanges]);

  /** Restore files from a specific assistant message's snapshots (per-turn revert). */
  const revertMessageFiles = useCallback(
    async (msg: AgentMessage) => {
      const snaps = msg.fileSnapshots;
      if (!snaps?.length || !workspaceRoot) {
        // Fallback: undo current turn log if message has no snapshots
        await handleRejectAllEdits();
        return;
      }
      for (const snap of snaps) {
        try {
          await writeWorkspaceFile(snap.path, snap.original ?? '', workspaceRoot);
          onFileModified?.(snap.path);
        } catch (err) {
          console.warn('[agent] revert file failed', snap.path, err);
        }
      }
      // Drop matching paths from shared turn log
      setAgentTurnChanges((prev) =>
        prev.filter(
          (e) => !snaps.some((s) => s.path.replace(/\\/g, '/').toLowerCase() === e.path.replace(/\\/g, '/').toLowerCase()),
        ),
      );
      onEditsUpdate(toolExecutorRef.current.getPendingEdits());
      onFileExplorerRefresh();
      onOpenInspectorView?.({ type: 'review' });
    },
    [workspaceRoot, handleRejectAllEdits, onFileModified, onEditsUpdate, onFileExplorerRefresh, onOpenInspectorView, setAgentTurnChanges],
  );

  const handleOpenToolFile = useCallback((path: string, args: Record<string, unknown> = {}) => {
    // Subagent tool cards route to the subagents inspector view (not a file).
    const isSubagentTool =
      typeof args.agent === 'string' ||
      typeof args.tasks === 'string' ||
      typeof args.subagentId === 'string' ||
      typeof args.__raw === 'string' && (
        args.__raw.includes('"agent"') ||
        args.__raw.includes('"tasks"') ||
        args.__raw.includes('"subagentId"')
      );
    if (isSubagentTool) {
      onOpenInspectorView?.({ type: 'subagents' });
      return;
    }
    // Resolve the best file path (tool cards pass path in args or as the first arg).
    const filePath =
      (typeof args.path === 'string' && args.path) ||
      (typeof args.file === 'string' && args.file) ||
      path;
    const pendingEditId = typeof args.__pendingEditId === 'string' ? String(args.__pendingEditId) : null;

    if (pendingEditId) {
      setShowDiff(pendingEditId);
      // openInspectorView opens the right sidebar when wired from AgentTab
      onOpenInspectorView?.({ type: 'diff', editId: pendingEditId, path: filePath });
      return;
    }

    // Match against current turn / pending edits for a rich side-by-side diff
    const turn = agentTurnChanges;
    const match =
      turn.find((e) => e.id === path || e.path === filePath) ||
      toolExecutorRef.current.getAllEdits?.().find((e) => e.path === filePath || e.id === path);
    if (match) {
      setShowDiff(match.id);
      onOpenInspectorView?.({
        type: 'diff',
        path: match.path,
        oldText: match.original ?? '',
        newText: match.proposed ?? '',
      });
      onFileSelect(match.path);
      return;
    }

    if (filePath) {
      onFileSelect(filePath);
      onOpenInspectorView?.({ type: 'file', path: filePath });
    }
  }, [onFileSelect, onOpenInspectorView]);

  // Files are written immediately (status: accepted) — never gate on Accept/Reject.
  // Record turn changes for Review/Undo only. Hide the legacy pending bar always.
  const prevPendingCountRef = useRef(0);
  useEffect(() => {
    const exec = toolExecutorRef.current;
    const allRecent = exec.getAllEdits().filter((e) => e.status === 'accepted' || e.status === 'pending');
    if (allRecent.length > prevPendingCountRef.current && allRecent.length > 0) {
      recordTurnChanges(allRecent.map((e) => ({ ...e, status: 'accepted' as const })));
      // Clear any leftover pending markers without user action.
      if (pendingEditsList.length > 0) {
        const paths = pendingEditsList.map((e) => e.path);
        void exec.acceptAllPending().then(() => {
          onEditsUpdate(exec.getPendingEdits());
          for (const p of paths) onFileModified?.(p);
          onFileExplorerRefresh();
        });
      }
      setShowDiff(null);
    }
    if (pendingEditsList.length === 0) {
      setShowAcceptMenu(false);
    }
    prevPendingCountRef.current = allRecent.length;
  }, [pendingEditsList, onEditsUpdate, onFileModified, onFileExplorerRefresh, recordTurnChanges]);
  const attachedMentions = Array.from(new Set(Array.from(input.matchAll(/@([^\s"'<>|]+)/g)).map(m => m[1]).filter(p => p.length > 1)));

  /** Id of the most recent completed todowrite in the transcript (live card only). */
  const lastTodoToolCallId = useMemo(() => {
    let lastId: string | null = null;
    for (const msg of activeMessages) {
      if (!msg.toolResults) continue;
      for (const tr of msg.toolResults) {
        if (tr.toolName === 'todowrite') lastId = tr.toolCallId;
      }
    }
    return lastId;
  }, [activeMessages]);

  /** Paint live stream/tools only when the active session owns the run. */
  const showLiveRunUi = useMemo(() => {
    if (!isStreaming && !runningSessionId) return false;
    const resolved = resolveSessionId(activeSessionId);
    if (!runningSessionId) return isStreaming;
    return (
      runningSessionId === resolved ||
      runningSessionId === activeSessionId ||
      resolveSessionId(runningSessionId) === resolved
    );
  }, [isStreaming, runningSessionId, activeSessionId, resolveSessionId]);

  useEffect(() => {
    onRunningChange?.(showLiveRunUi);
  }, [showLiveRunUi, onRunningChange]);

  // Memoize tool filtering/dedup to avoid re-running the IIFE on every render
  const uniqueExecutingTools = useMemo(() => {
    // Tool cards are transient run state. They must not appear in a newly
    // selected session while the previous session continues in the background.
    const realTools = (showLiveRunUi ? executingTools : []).filter(
      (t) => t.name !== 'tool' && t.name !== 'attempt_completion',
    );
    const seenKeys = new Set<string>();
    return realTools.filter((t) => {
      const key = getToolDedupKey({ tool: t.name, args: t.args });
      if (seenKeys.has(key)) return false;
      seenKeys.add(key);
      return true;
    });
  }, [executingTools, showLiveRunUi]);

  return (
    <AgentErrorBoundary>
    <div className="flex-1 flex flex-col min-h-0 h-full bg-[#141413] relative overflow-hidden">
      {!sessionsLoaded ? (
        <div className="flex-1 flex items-center justify-center">
          <BrandMark size={40} spinning title="Loading sessions" />
        </div>
      ) : (
      <>


      {/* Session tabs — hidden in minimal Agent tab mode because the AgentTab shell owns the sidebar. */}
      {!minimal && (
        <div className="shrink-0">
          <ChatSessionTabs
            sessions={sessions}
            visibleTabIds={visibleTabIds}
            activeSessionId={activeSessionId}
            onSelectSession={handleSelectSession}
            onCreateSession={createNewSession}
            onCloseTab={handleCloseTab}
            onDeleteSession={deleteSession}
            onRenameSession={renameSession}
            onPinSession={(id, pinned) => {
              setSessions((prev) => prev.map((s) => s.id === id ? { ...s, pinned } : s));
            }}
            isStreaming={showLiveRunUi}
            streamingSessionIds={
              isStreaming && runningSessionId
                ? new Set([runningSessionId])
                : undefined
            }
          />
        </div>
      )}

      {/* Rewind lives on the per-message button — no toolbar in the composer. */}
      {rewindNotice && !minimal && (
        <div className="flex items-center gap-2 px-3 py-1.5 border-b border-[rgba(250,249,245,0.06)] bg-[#141413]">
          <span
            className={`text-[11px] ${
              rewindNotice.tone === 'ok' ? 'text-[#7ac090]' : 'text-[#e07070]'
            }`}
          >
            {rewindNotice.text}
          </span>
        </div>
      )}

      {/* Diff viewer overlay */}
      {activeDiffEdit && (
        <div
          className="absolute inset-0 z-10 bg-[#141413] flex flex-col animate-rise-in"
          tabIndex={-1}
          onKeyDown={(e) => { if (e.key === 'Escape') setShowDiff(null); }}
        >
          <div className="flex items-center justify-between px-3 py-2 border-b border-[rgba(250,249,245,0.07)] bg-[#1a1a18]">
            <span className="text-xs text-[#e8e4dc]">
              {activeDiffEdit.path.split(/[\\/]/).pop()} — {activeDiffEdit.description}
            </span>
            <button
              onClick={() => setShowDiff(null)}
              className="click-scale p-1.5 bg-[#252320] hover:bg-[#2c2a26] rounded-lg text-[#b1ada1] hover:text-white transition-all"
            >
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>
          </div>
          <div className="flex-1 min-h-0">
            <DiffViewer oldText={activeDiffEdit.original} newText={activeDiffEdit.proposed} />
          </div>
        </div>
      )}

      {/* Messages */}
      <div ref={messagesContainerRef} data-testid={TEST_IDS.messagesContainer} className="flex-1 overflow-y-auto overflow-x-hidden px-6 pb-6 pt-8 space-y-7 relative min-w-0" style={{ overflowAnchor: 'auto' }}>
        {sessionLoadError ? (
          <div className="flex-1 flex items-center justify-center min-h-[200px]">
            <div className="flex flex-col items-center gap-3 text-center max-w-sm px-4">
              <div className="w-10 h-10 rounded-full bg-[rgba(224,112,112,0.12)] flex items-center justify-center text-[#e07070]">
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v4m0 4h.01M10.29 3.86l-8.48 14.7A1 1 0 002.71 20h18.58a1 1 0 00.86-1.44l-8.48-14.7a1 1 0 00-1.74 0z" />
                </svg>
              </div>
              <p className="text-[15px] font-semibold text-[#faf9f5]">Couldn&apos;t load this conversation</p>
              <p className="max-w-[420px] text-[13px] text-[#a09d96] break-words">{sessionLoadError}</p>
              <button
                onClick={() => {
                  // Re-run the load effect by toggling the error + bumping the
                  // fetched-set so a fresh fetch is allowed.
                  setSessionLoadError(null);
                  sessionLoadErrorRef.current = null;
                  fetchedSessionIdsRef.current.delete(resolveSessionId(activeSessionId));
                  setSessions((prev) => prev.filter((s) => s.id !== resolveSessionId(activeSessionId)));
                }}
                className="btn-primary mt-1 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#C15F3C]"
              >
                Retry
              </button>
            </div>
          </div>
        ) : isLoadingSession ? (
          <div className="flex-1 flex items-center justify-center min-h-[200px]">
            <div className="flex flex-col items-center gap-3 text-[#6c6a64]">
              <div className="w-6 h-6 border-2 border-[#C15F3C] border-t-transparent rounded-full motion-safe:animate-spin" />
              <p className="text-[13px] text-[#a09d96]">Loading conversation…</p>
            </div>
          </div>
        ) : activeMessages.length === 0 && !showLiveRunUi ? (
          <div className="flex-1 flex flex-col items-start justify-center min-h-[200px]">
            <h2 className="font-display text-[30px] font-semibold tracking-[-0.02em] text-[#faf9f5] select-none">New task</h2>
            <p className="mt-2 max-w-[460px] text-[14.5px] leading-relaxed text-[#a09d96]">
              Describe what you want done below. This draft is saved once you send your first message.
            </p>
          </div>
        ) : null}

        {activeMessages.map((msg, index) => {
          // Live messages (sent/streamed after the session is active) animate
          // in; pre-existing backlog stays static so loading a chat doesn't
          // jitter as every bubble replays the rise-in animation at once.
          const isSettled = settledIdsRef.current[activeResolvedId]?.has(msg.id);
          const isLiveTurn = isStreaming && index === activeMessages.length - 1;
          // Turn duration for the Codex-style header: from the nearest
          // preceding user message to this one.
          let turnDurationMs: number | null = null;
          for (let i = index - 1; i >= 0; i--) {
            if (activeMessages[i].role === 'user') {
              const t0 = Date.parse(activeMessages[i].createdAt);
              const t1 = Date.parse(msg.createdAt);
              if (Number.isFinite(t0) && Number.isFinite(t1) && t1 > t0) turnDurationMs = t1 - t0;
              break;
            }
          }
          const attachmentLabel = resolveAttachmentName(msg);
          // Image attachments: pull the persisted data URL out of the content
          // markers so the transcript can render the actual image.
          const attachedImage = msg.role === 'user' ? extractImageAttachment(msg.content) : {};
          const attachedImageDataUrl = attachedImage.dataUrl;
          const userBody = stripImageAttachment(stripAttachmentMarker(msg.content)) || (attachmentLabel ? '' : msg.content);
          return (
          <div key={msg.id} data-testid={msg.role === 'user' ? TEST_IDS.messageUser : TEST_IDS.messageAssistant} className={isSettled ? '' : 'animate-rise-in'}>
            {msg.role === 'user' ? (
              <div className="flex justify-end mb-0.5 group items-center gap-0.5">
                {(() => {
                  const point = rewindPoints.find((p) => p.messageIndex === index);
                  return (
                    <button
                      type="button"
                      aria-label="Rewind to before this message"
                      title={
                        point
                          ? `Rewind to before this message — files and conversation restored to "${point.label}"`
                          : 'Rewind unavailable — no snapshot exists for this message (needs a git workspace)'
                      }
                      // Always visible — the user asked for the rewind button
                      // attached to EVERY message, not hidden behind hover.
                      className="flex h-8 w-8 items-center justify-center rounded-lg text-[#a09d96] opacity-50 hover:opacity-100 hover:text-[#faf9f5] hover:bg-[rgba(250,249,245,0.07)] transition-colors focus-visible:opacity-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#C15F3C]"
                      onClick={() => handleRewindToMessage(index)}
                    >
                      <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2}>
                        <path strokeLinecap="round" strokeLinejoin="round" d="M3 12a9 9 0 109-9 9.75 9.75 0 00-6.74 2.74L3 8" />
                        <path strokeLinecap="round" strokeLinejoin="round" d="M3 3v5h5" />
                      </svg>
                    </button>
                  );
                })()}
                <button
                      type="button"
                      aria-label="Edit and re-run this message"
                      title="Edit this message — later replies are removed and you can send a corrected version"
                      className="flex h-8 w-8 items-center justify-center rounded-lg text-[#a09d96] hover:text-[#faf9f5] hover:bg-[rgba(250,249,245,0.07)] transition-colors opacity-0 group-hover:opacity-100 focus-visible:opacity-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#C15F3C]"
                      onClick={() => handleEditUserMessage(index)}
                    >
                      <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2}>
                        <path strokeLinecap="round" strokeLinejoin="round" d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" />
                      </svg>
                    </button>
                    <div className="flex flex-col items-end max-w-[78%]">
                  {attachedImageDataUrl ? (
                    <>
                      <img
                        src={attachedImageDataUrl}
                        alt={attachmentLabel || 'Attached image'}
                        className="mb-2 max-w-sm rounded-2xl border border-[rgba(250,249,245,0.10)] shadow-md cursor-zoom-in"
                        onClick={() => {
                          // Full-size preview in a new inspector-style window/tab.
                          const w = window.open();
                          if (w) {
                            w.document.write(
                              `<title>${attachmentLabel || 'Image'}</title><body style="margin:0;background:#1a1a18;display:flex;align-items:center;justify-content:center;min-height:100vh"><img src="${attachedImageDataUrl}" style="max-width:100%;max-height:100vh" /></body>`,
                            );
                            w.document.close();
                          }
                        }}
                      />
                      <span
                        className="chip mb-2"
                        title="Local GGUF models cannot see images — only vision models receive image content"
                      >
                        Image attached (vision models only)
                      </span>
                    </>
                  ) : attachmentLabel && (
                    <div className="mb-1.5">
                      <AttachmentCard name={attachmentLabel} />
                    </div>
                  )}
                  {userBody ? (
                    <div className="max-w-full rounded-[20px] rounded-br-lg border border-[rgba(193,95,60,0.24)] bg-[linear-gradient(180deg,rgba(193,95,60,0.18)_0%,rgba(193,95,60,0.1)_100%)] px-[18px] py-3 text-[#faf9f5] text-[15px] leading-[1.6] shadow-[0_10px_26px_-16px_rgba(193,95,60,0.6)] select-text whitespace-pre-wrap break-words">
                      {userBody}
                    </div>
                  ) : null}
                </div>
              </div>
            ) : msg.role === 'tool' ? (
              <div data-testid={TEST_IDS.toolResultCard} className="text-[12px] text-[#a09d96] px-3 py-2 bg-[rgba(250,249,245,0.04)] rounded-xl border border-[rgba(250,249,245,0.06)]">
                <span className="font-medium text-[#b1ada1]">Tool result:</span> {msg.content.slice(0, 200)}{msg.content.length > 200 ? '…' : ''}
              </div>
            ) : (
              <div className="group relative">
                {msg.content && (() => {
                  // Reasoning blocks stay INSIDE msg.content on save; strip
                  // only at render time so history keeps the model's reasoning.
                  const { thinking, cleaned } = extractThinkingBlocks(msg.content);
                  return (
                  <div className="text-[#e8e4dc] text-[15px] leading-[1.7] select-text">
                    {thinking && <ThinkingBlock text={thinking} />}
                    {cleaned && (
                    <MarkdownContent content={stripToolCallsFromText(cleaned)} />
                    )}
                    {msg.content.startsWith('Error:') && !isStreaming && (() => {
                      const authIssue = /401|unauthorized|api key|invalid.*key/i.test(msg.content);
                      const networkIssue = /network|fetch failed|ECONN|timeout|timed out|daemon/i.test(msg.content);
                      const modelIssue = /no model|model.*not|unknown model|select an available model/i.test(msg.content);
                      const rateIssue = /rate.?limit|429|quota/i.test(msg.content);
                      const hint = authIssue
                        ? 'The API key was rejected. Check it in Settings.'
                        : networkIssue
                          ? 'Could not reach the model. Check your connection, or that the local model server is running.'
                          : modelIssue
                            ? 'That model is not available. Pick another model or add one.'
                            : rateIssue
                              ? 'The provider is limiting requests. Wait a moment, then retry.'
                              : 'The model stopped before finishing. Retry, or try a different model.';
                      const linkBtn = 'click-scale px-3.5 py-1.5 text-[12.5px] font-medium rounded-full border border-[rgba(250,249,245,0.14)] text-[#e8e4dc] hover:bg-[rgba(250,249,245,0.07)] transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#C15F3C]';
                      return (
                      <div className="mt-3 flex flex-wrap items-center gap-2.5 rounded-2xl border border-[rgba(224,112,112,0.25)] bg-[rgba(224,112,112,0.07)] px-4 py-3" role="alert">
                        <span className="text-[13px] text-[#f0a0a0]">{hint}</span>
                        {authIssue && (
                          <button type="button" className={linkBtn} onClick={() => window.dispatchEvent(new CustomEvent('navigate-to-settings'))}>
                            Open settings
                          </button>
                        )}
                        {modelIssue && (
                          <button type="button" className={linkBtn} onClick={() => window.dispatchEvent(new CustomEvent('navigate-to-library'))}>
                            Add a model
                          </button>
                        )}
                        <button
                          type="button"
                          aria-label="Retry last message"
                          className="click-scale px-3.5 py-1.5 text-[12.5px] font-medium rounded-full bg-[#C15F3C] hover:bg-[#A84E2F] text-[#ffffff] transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#C15F3C]"
                          onClick={() => {
                            // Re-send the previous user message if present.
                            const sess = sessions.find((s) => s.id === resolveSessionId(activeSessionId));
                            const msgs = sess?.messages ?? [];
                            const idx = msgs.findIndex((m) => m.id === msg.id);
                            let priorUser: string | undefined;
                            for (let i = idx - 1; i >= 0; i--) {
                              if (msgs[i].role === 'user') {
                                priorUser = stripAttachmentMarker(msgs[i].content || '');
                                break;
                              }
                            }
                            if (priorUser?.trim()) {
                              void handleSend(priorUser);
                            }
                          }}
                        >
                          Retry
                        </button>
                      </div>
                      );
                    })()}
                  </div>
                  );
                })()}
                {(() => {
                  const trs = msg.toolResults ?? [];
                  if (trs.length === 0) return null;
                  const isPlanDoc = (tr: ToolResultItem) =>
                    tr.toolName === 'write_file' && isPlanMarkdownPath(String(tr.args?.path || ''));
                  const isWidget = (tr: ToolResultItem) => tr.toolName === 'todowrite' || isPlanDoc(tr);
                  const widgets = trs.filter((tr) => tr.toolName === 'todowrite' || isPlanDoc(tr));
                  const work = trs.filter((tr) => !isWidget(tr) && !(
                    (tr.toolName === 'write_file' || tr.toolName === 'edit_file' || tr.toolName === 'apply_patch' || tr.toolName === 'batch_patch') &&
                    (msg.editSummary?.length || msg.fileSnapshots?.length || msg.pendingEdits?.length)
                  ));
                  const renderWidget = (tr: ToolResultItem) => {
                    if (tr.toolName === 'todowrite') {
                      return lastTodoToolCallId && tr.toolCallId !== lastTodoToolCallId ? (
                        <div key={tr.toolCallId} className="text-[12px] text-[#a09d96] px-1 py-0.5">Todos updated</div>
                      ) : (
                        <PlanTodoCard
                          key={tr.toolCallId}
                          rawArgs={tr.args || {}}
                          status="completed"
                          resultContent={tr.content}
                          onClick={() => onOpenInspectorView?.({ type: 'tasks' })}
                        />
                      );
                    }
                    return (
                      <PlanMarkdownCard
                        key={tr.toolCallId}
                        content={String(tr.args?.content || '') || livePlanState?.documentContent || tr.content}
                        status={livePlanState?.status}
                        onClick={() => onOpenInspectorView?.({ type: 'plan' })}
                      />
                    );
                  };
                  return (
                    <>
                      {widgets.map(renderWidget)}
                      {work.length > 0 && (
                        <TurnToolGroup
                          count={work.length}
                          live={isLiveTurn && index === activeMessages.length - 1}
                          durationMs={turnDurationMs}
                          failedCount={work.filter((tr) => isCommandOutputFailed(tr.content) || /^\s*Error\b/.test(tr.content || '')).length}
                        >
                          {work.map((tr) =>
                            tr.toolName === 'run_command' || tr.toolName === 'run_tests' ? (
                              <ToolRow
                                key={tr.toolCallId}
                                toolName={tr.toolName}
                                args={tr.args || {}}
                                status={isCommandOutputFailed(tr.content) ? 'failed' : 'completed'}
                                resultContent={tr.content}
                                onOpenFile={handleOpenToolFile}
                              />
                            ) : (
                              <ToolRow
                                key={tr.toolCallId}
                                toolName={tr.toolName}
                                args={tr.args || {}}
                                status="completed"
                                resultContent={tr.content}
                                onOpenFile={handleOpenToolFile}
                              />
                            )
                          )}
                        </TurnToolGroup>
                      )}
                    </>
                  );
                })()}
                {/* Consolidated edit summary card — rendered AFTER all tool results
                    so it appears at the end of the response as a single summary. */}
                {(() => {
                  // Plan documents render as PlanMarkdownCard only — never as
                  // "Created N files" cards. Code edits show once at end of turn.
                  const edits = (
                    msg.fileSnapshots?.map((e) => ({
                      path: e.path,
                      added: e.added ?? 0,
                      removed: e.removed ?? 0,
                      kind: (e.kind ??
                        (!e.original || e.original.length === 0
                          ? 'create'
                          : 'edit')) as 'create' | 'edit',
                    })) ??
                    msg.pendingEdits?.map((e) => ({
                      path: e.path,
                      added: e.addedLines,
                      removed: e.removedLines,
                      kind: e.kind,
                    })) ??
                    msg.editSummary?.map((e) => ({
                      path: e.path,
                      added: e.added,
                      removed: e.removed,
                      kind: (e.kind ??
                        (e.removed === 0 && e.added > 0 ? 'create' : 'edit')) as 'create' | 'edit',
                    })) ??
                    []
                  ).filter((e) => !isPlanMarkdownPath(e.path));
                  if (edits.length === 0) return null;

                  // Deduplicate: if ANY later message has an editSummary/fileSnapshots,
                  // skip this one so only the final card renders (Codex style).
                  for (let j = index + 1; j < activeMessages.length; j++) {
                    const later = activeMessages[j];
                    if (
                      later.fileSnapshots?.length ||
                      later.editSummary?.length ||
                      later.pendingEdits?.length
                    ) {
                      return null;
                    }
                  }

                  return (
                    <FileEditSummaryCard
                      edits={edits}
                      onReview={() => {
                        const snaps = (msg.fileSnapshots?.length
                          ? msg.fileSnapshots
                          : (msg.pendingEdits ?? []).map((e) => ({
                              path: e.path,
                              original: e.original ?? '',
                              proposed: e.proposed ?? '',
                              added: e.addedLines,
                              removed: e.removedLines,
                              kind: e.kind,
                            }))
                        ).filter((s) => !isPlanMarkdownPath(s.path));
                        if (snaps.length > 0) {
                          recordTurnChanges(
                            snaps.map((s, i) => ({
                              id: `review-${msg.id}-${i}-${s.path}`,
                              path: s.path,
                              original: s.original ?? '',
                              proposed: ('proposed' in s ? s.proposed : '') ?? '',
                              description: 'Agent edit',
                              kind: (s.kind ??
                                (!s.original || s.original.length === 0
                                  ? 'create'
                                  : 'edit')) as 'create' | 'edit',
                              addedLines: s.added ?? 0,
                              removedLines: s.removed ?? 0,
                              editCount: 1,
                              status: 'accepted' as const,
                            })),
                          );
                        }
                        onOpenInspectorView?.({ type: 'review' });
                      }}
                      onUndo={() => {
                        void revertMessageFiles(msg);
                      }}
                      onOpenFile={(path) => {
                        if (onFileSelect) {
                          onFileSelect(path);
                        } else {
                          onOpenInspectorView?.({ type: 'file', path });
                        }
                      }}
                    />
                  );
                })()}
                <div className="absolute -top-3 right-0 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity flex items-center gap-0.5 rounded-xl border border-[rgba(250,249,245,0.09)] bg-[#1f1e1b] p-1 shadow-[0_8px_20px_-8px_rgba(0,0,0,0.7)]">
                  <button
                    className="flex h-7 w-7 items-center justify-center rounded-lg hover:bg-[rgba(250,249,245,0.08)] text-[#a09d96] hover:text-[#faf9f5] transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#C15F3C]"
                    title="Re-run from here — truncates after this reply and resends the original prompt"
                    aria-label="Re-run from here"
                    onClick={() => void handleReRunFromAssistant(index)}
                  >
                    <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.75}>
                      <path strokeLinecap="round" strokeLinejoin="round" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
                    </svg>
                  </button>
                  <button
                    className="flex h-7 w-7 items-center justify-center rounded-lg hover:bg-[rgba(250,249,245,0.08)] text-[#a09d96] hover:text-[#faf9f5] transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#C15F3C]"
                    title="Fork from here — copies the conversation up to this reply into a new chat"
                    aria-label="Fork from here"
                    onClick={() => void handleForkFromAssistant(index)}
                  >
                    <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.75}>
                      <path strokeLinecap="round" strokeLinejoin="round" d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z" />
                    </svg>
                  </button>
                  <button
                    className="flex h-7 w-7 items-center justify-center rounded-lg hover:bg-[rgba(250,249,245,0.08)] text-[#a09d96] hover:text-[#faf9f5] transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#C15F3C]"
                    title="Copy"
                    onClick={() => navigator.clipboard.writeText(msg.content).catch(() => {})}
                  >
                    <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.75}>
                      <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
                      <path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1" />
                    </svg>
                  </button>
                </div>
              </div>
            )}

          </div>
        );
        })}


        {/* Live stream — one loader max while waiting; prose once tokens arrive. */}
        {showLiveRunUi && isStreaming && (
          <div className="space-y-1" data-testid="agent-streaming">
            {streamingContent ? (() => {
              // Live reasoning: an unclosed <think> during streaming shows as
              // a "Thinking…" card; closed blocks render as normal cards.
              const { thinking, cleaned, liveThinking } = extractThinkingBlocks(streamingContent);
              const live = liveThinking ?? (thinking && !cleaned ? '' : null);
              return (
                <div className="text-[#e8e4dc] text-[15px] leading-[1.7] select-text">
                  {thinking && !live && <ThinkingBlock text={thinking} />}
                  {live !== null && <ThinkingBlock text={live} live />}
                  {cleaned && (
                    <MarkdownContent content={stripToolCallsFromText(cleaned)} />
                  )}
                </div>
              );
            })() : executingTools.length === 0 ? (
              <div data-testid={TEST_IDS.thinkingIndicator}>
                <WaitingIndicator
                  label={
                    agentStuck
                      ? 'Stuck — recovering…'
                      : prepStatus || PHASE_LABELS[agentPhase] || 'Thinking…'
                  }
                />
              </div>
            ) : null}
          </div>
        )}

        {/* Waiting before isStreaming is fully armed (prep only). */}
        {showLiveRunUi && !isStreaming && !!prepStatus && (
          <div data-testid={TEST_IDS.stepIndicator}>
            <WaitingIndicator label={prepStatus} />
          </div>
        )}

        {/* Live tools — keep visible after stop so CommandRunCard does not vanish. */}
        {(showLiveRunUi || uniqueExecutingTools.length > 0) && uniqueExecutingTools.length > 0 && (
          <div className="space-y-2" data-testid="agent-executing-tools">
            {uniqueExecutingTools.map((tool) => (
                <div key={tool.id} data-testid={TEST_IDS.toolExecutionCard}>
                  {tool.name === '__pending__' ? (
                  <div className="flex items-center gap-2.5 px-4 py-2.5 bg-[rgba(250,249,245,0.045)] border border-[rgba(250,249,245,0.08)] rounded-2xl">
                    <Spinner className="w-3.5 h-3.5 text-[#C15F3C]" />
                    <span className="text-[12.5px] text-[#a09d96]">Preparing tool call…</span>
                  </div>
                ) : tool.name === 'run_command' || tool.name === 'run_tests' ? (
                  <CommandRunCard
                    command={String(tool.args.command || (tool.name === 'run_tests' ? 'run_tests' : '') || '')}
                    workspaceRoot={workspaceRoot}
                    status={
                      tool.status === 'completed' && isCommandOutputFailed(tool.output)
                        ? 'failed'
                        : tool.status
                    }
                    output={tool.output}
                    elapsedSecs={tool.elapsedSecs}
                    isPendingApproval={!!pendingApproval && !pendingApproval.request.command?.startsWith('__') && tool.status === 'pending' && String(tool.args.command || '') === pendingApproval.request.command}
                    onSelect={() => handleOpenToolFile(String(tool.args.command || ''), tool.args)}
                  />
                ) : tool.name === 'todowrite' ? (
                  <PlanTodoCard
                    rawArgs={tool.args}
                    // Live card: prefer args from the in-flight tool; fall back to
                    // livePlanState only while executing (same tool turn).
                    items={
                      tool.status === 'pending' || tool.status === 'executing'
                        ? livePlanState?.steps?.length
                          ? livePlanState.steps.map(
                              (s) => `[${s.done ? 'x' : ' '}] ${s.description}`,
                            )
                          : undefined
                        : undefined
                    }
                    status={tool.status}
                    onClick={() => onOpenInspectorView?.({ type: 'tasks' })}
                  />
                ) : (
                  <UnifiedToolCard toolName={tool.name} args={tool.args} status={tool.status} onOpenFile={handleOpenToolFile} onSelect={handleOpenToolFile} />
                )}
                </div>
              ))}
            </div>
          )}

        {/* Pending approval card */}
        {pendingApproval && (
          <div className="space-y-2" data-testid={TEST_IDS.commandApproval}>
            <ApprovalDialog
              request={pendingApproval.request}
              onResolve={(resolution) => resolveApproval(resolution)}
            />
          </div>
        )}

        <div ref={messagesEndRef} />

        {/* Jump-to-latest pill — appears only when the user has scrolled up
            from the bottom while content is being added. Clicking re-arms
            sticky-bottom scrolling so subsequent tokens follow the latest.
            Hidden at conversation start before any manual scroll. */}
        {!isAtBottom && hasManuallyScrolledRef.current && (
          <div className="sticky bottom-6 z-10 flex justify-center pointer-events-none">
            <button
              data-testid={TEST_IDS.jumpToLatest}
              onClick={jumpToLatest}
              className="click-scale pointer-events-auto inline-flex items-center gap-2 px-4 py-2 rounded-full bg-[#1f1e1b]/95 backdrop-blur-sm border border-[#C15F3C]/40 text-[12.5px] font-medium text-[#faf9f5] hover:border-[#C15F3C] hover:bg-[#252320] transition-all shadow-lg shadow-black/50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#C15F3C]"
              title="Jump to latest"
            >
              <svg className="w-3.5 h-3.5 text-[#D47A5A]" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M19 14l-7 7m0 0l-7-7m7 7V3" />
              </svg>
              <span>Jump to latest</span>
            </button>
          </div>
        )}
      </div>

      {/* Pending Accept/Reject bar removed — files write immediately (Codex style).
          Review/Undo live on the end-of-turn file card and Review inspector. */}

      {/* Input — hidden in minimal mode so AgentComposer owns input. */}
      <div className={`px-3 py-3 bg-[#141413] border-t border-[rgba(250,249,245,0.04)] shrink-0 ${minimal ? 'hidden' : ''}`} hidden={minimal}>
        {/* N6 token counter + session spend badge (spend only for metered cloud models) */}
        <SessionTokenBadge
          session={sessions.find((s) => s.id === resolveSessionId(activeSessionId))}
          contextTokens={estimateAgentMessagesTokens(activeMessages)}
          metered={!categorizedModels.local.includes(selectedModel)}
        />
        <ContextStatusBar
          messages={activeMessages}
          activeFilePath={activeFilePath}
          activeSelection={activeSelection}
          modelId={selectedModel}
        />
        {/* A4: Slash command picker dropdown */}
        {slashQuery !== null && (
          <div className="absolute left-2 bottom-full mb-1 min-w-[240px] max-w-[340px] bg-[#141413] border border-[rgba(250,249,245,0.07)] rounded-xl shadow-2xl overflow-hidden z-20 flex flex-col max-h-[240px]">
            {slashMenuEntries.filter(
              (entry) =>
                entry.id.includes(slashQuery.toLowerCase()) ||
                entry.label.toLowerCase().includes(slashQuery.toLowerCase()),
            ).map((entry, idx) => (
              <button
                key={entry.id}
                type="button"
                onClick={(e) => {
                  e.preventDefault();
                  if (entry.skillId) {
                    insertSkillAtCaret(entry.skillId);
                  } else {
                    insertSlashCommandAtCaret(entry.id);
                  }
                }}
                onMouseDown={(e) => {
                  e.preventDefault();
                  if (entry.skillId) {
                    insertSkillAtCaret(entry.skillId);
                  } else {
                    insertSlashCommandAtCaret(entry.id);
                  }
                }}
                className={`flex items-center gap-3 px-3 py-2 text-left text-[13px] ${
                  idx === slashIndex ? 'bg-[rgba(193,95,60,0.15)] text-[#e8e4dc]' : 'text-[#a09d96] hover:bg-[rgba(250,249,245,0.05)]'
                }`}
              >
                <div className="flex flex-col overflow-hidden">
                  <span className="font-mono text-[12px] text-[#e8e4dc] leading-tight truncate">{entry.id}</span>
                  <span className="text-[11px] text-[#6c6a64] truncate mt-0.5">{entry.label}</span>
                </div>
              </button>
            ))}
          </div>
        )}

        {/* A5: Skills picker dropdown */}
        {skillQuery !== null && availableSkills.length > 0 && (() => {
          const filteredSkills = availableSkills.filter(s =>
            (s.name ?? '').toLowerCase().includes(skillQuery.toLowerCase()) ||
            (s.id ?? '').toLowerCase().includes(skillQuery.toLowerCase()),
          );
          if (filteredSkills.length === 0) return null;
          return (
            <div className="absolute left-2 bottom-full mb-1 min-w-[240px] max-w-[320px] bg-[#141413] border border-[rgba(250,249,245,0.07)] rounded-xl shadow-2xl overflow-hidden z-20 flex flex-col max-h-[200px] overflow-y-auto">
              {filteredSkills.map((skill, idx) => (
                  <button
                    key={skill.id}
                    type="button"
                    onClick={(e) => { e.preventDefault(); insertSkillAtCaret(skill.id); }}
                    onMouseDown={(e) => { e.preventDefault(); insertSkillAtCaret(skill.id); }}
                    className={`flex items-center gap-3 px-3 py-2 text-left text-[13px] ${
                      idx === skillIndex ? 'bg-[rgba(193,95,60,0.15)] text-[#e8e4dc]' : 'text-[#a09d96] hover:bg-[rgba(250,249,245,0.05)]'
                    }`}
                  >
                    <div className="flex flex-col overflow-hidden">
                      <span className="font-mono text-[12px] text-[#e8e4dc] leading-tight truncate">{skill.name}</span>
                      <span className="text-[11px] text-[#6c6a64] truncate mt-0.5">{skill.description}</span>
                    </div>
                  </button>
              ))}
            </div>
          );
        })()}

        {/* A3: @-mention picker dropdown */}
        {mentionQuery !== null && mentionResults.length > 0 && (
          <div className="mb-2 max-h-[180px] overflow-y-auto rounded-lg border border-[#2A303A] bg-[#11161D] shadow-lg">
            {mentionResults.map((suggestion, idx) => (
              <button
                key={`${suggestion.type}:${suggestion.value}`}
                type="button"
                onMouseDown={(e) => { e.preventDefault(); insertMentionAtCaret(suggestion.value); }}
                className={`click-scale w-full text-left px-3 py-1.5 text-[12px] font-mono truncate transition-colors ${
                  idx === mentionIndex ? 'bg-[#1F2A3A] text-[#F2D7CB]' : 'text-[#b1ada1] hover:bg-[#1A2028]'
                }`}
              >
                <span className="text-[#C15F3C]">@</span>
                {suggestionLabel(suggestion)}
                {suggestion.type !== 'file' && (
                  <span className="ml-2 text-[11px] text-[#6c6a64]">{suggestion.type}</span>
                )}
              </button>
            ))}
          </div>
        )}
        <div className="flex flex-col gap-2 relative">
          {/* Message queue chips — show queued messages during streaming */}
          {queuedMessages.length > 0 && (
            <div className="flex flex-wrap gap-1.5 px-1 animate-in fade-in slide-in-from-bottom-1">
              {queuedMessages.map((msg, idx) => (
                <span key={idx} className="px-2.5 py-1 bg-[#1f1e1b] border border-[#C15F3C]/30 text-[#e8e4dc] rounded-lg text-[11px] flex items-center gap-2 shadow-sm group">
                  <svg className="w-3 h-3 text-[#C15F3C] flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
                  </svg>
                  <span className="truncate max-w-[200px]">{msg.length > 40 ? msg.slice(0, 40) + '…' : msg}</span>
                  <span className="text-[9px] text-[#6c6a64] font-mono">#{idx + 1}</span>
                  <button
                    onClick={() => setQueuedMessages((prev) => prev.filter((_, i) => i !== idx))}
                    className="text-[#6c6a64] hover:text-[#e07070] transition-colors flex-shrink-0"
                    title="Remove from queue"
                  >
                    <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                    </svg>
                  </button>
                </span>
              ))}
            </div>
          )}
          {attachedMentions.length > 0 && (
            <div className="flex flex-wrap gap-1.5 px-1 animate-in fade-in slide-in-from-bottom-1">
              {attachedMentions.map(path => (
                <span key={path} className="px-2 py-1 bg-[#1f1e1b] border border-[#C15F3C]/20 text-[#C15F3C] rounded-md text-[10px] font-mono flex items-center gap-1.5 shadow-sm">
                  <FileIcon name={path.split(/[\\/]/).pop() || ''} size={10} />
                  {path.split(/[\\/]/).pop()}
                </span>
              ))}
            </div>
          )}
          {attachment && (
            <div className="mb-2 relative group inline-block px-1">
              <div className="bg-[#1f1e1b] rounded-lg p-2 pr-8 flex items-center gap-3 max-w-[280px] border border-[rgba(250,249,245,0.06)]">
                {(() => {
                  // Image attachments show a real thumbnail; documents keep
                  // the extension badge.
                  if (attachment.dataUrl) {
                    return (
                      <img
                        src={attachment.dataUrl}
                        alt={attachment.name}
                        className="w-9 h-9 rounded-md object-cover flex-shrink-0 border border-[rgba(250,249,245,0.10)]"
                      />
                    );
                  }
                  const ext = attachment.name.split('.').pop()?.toLowerCase() ?? '';
                  const label = ext.toUpperCase().slice(0, 4) || 'FILE';
                  return (
                    <div className="w-9 h-9 rounded-md bg-[#252320] flex flex-col items-center justify-center flex-shrink-0">
                      <span className="text-[9px] font-bold text-[#e8e4dc] leading-none">{label}</span>
                    </div>
                  );
                })()}
                <div className="flex flex-col min-w-0">
                  <span className="text-[12px] text-[#e8e4dc] truncate font-medium">
                    {attachment.name}
                  </span>
                  <span className="text-[10px] text-[#a09d96]">Attached document</span>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setAttachment(null)}
                className="absolute -top-1.5 -right-1.5 w-5 h-5 rounded-full bg-[#444] hover:bg-[#555] text-white flex items-center justify-center text-xs leading-none transition-colors"
                title="Remove attachment"
              >
                ×
              </button>
            </div>
          )}
          {attachError && (
            <div className="mb-2 px-1 text-[11px] text-[#e07070]">
              {attachError}
            </div>
          )}
          <div className="flex flex-col bg-[#1a1918] border border-[rgba(250,249,245,0.06)] rounded-2xl transition-all duration-200 focus-within:border-[rgba(250,249,245,0.15)] shadow-sm">
            <div className="flex items-end gap-2 p-3 pb-2 relative">
              <div className="flex-1 relative">
                <textarea
                  data-testid={TEST_IDS.inputField}
                  ref={inputRefA3}
                  value={input}
                  onChange={handleInputChange}
                  onKeyDown={(e) => {
                    // Slash command picker keyboard nav
                    if (slashQuery !== null) {
                      const slashCommands = slashMenuEntries.filter(
                        (entry) =>
                          entry.id.includes(slashQuery.toLowerCase()) ||
                          entry.label.toLowerCase().includes(slashQuery.toLowerCase()),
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
                          const entry = slashCommands[slashIndex] ?? slashCommands[0];
                          if (entry?.skillId) {
                            insertSkillAtCaret(entry.skillId);
                          } else {
                            insertSlashCommandAtCaret(entry.id);
                          }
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
                          insertSkillAtCaret(filteredSkills[skillIndex].id);
                          return;
                        }
                      }
                      if (e.key === 'Escape') {
                        e.preventDefault();
                        setSkillQuery(null);
                        return;
                      }
                    }

                    // A3: keyboard nav for mention picker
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
                      if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) {
                        e.preventDefault();
                        insertMentionAtCaret(mentionResults[mentionIndex].value);
                        return;
                      }
                      if (e.key === 'Escape') {
                        e.preventDefault();
                        setMentionQuery(null);
                        return;
                      }
                    }
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault();
                      handleSend();
                    }
                    // Codex parity: Esc stops a running agent (only when no
                    // picker is open — those consume Esc above).
                    if (e.key === 'Escape' && showLiveRunUi && slashQuery === null && mentionQuery === null && skillQuery === null) {
                      e.preventDefault();
                      void handleStop();
                    }
                  }}
                  placeholder={allModelIds.length === 0 ? 'No models available' : showLiveRunUi ? 'Queue a message (agent is working)...' : 'Ask the agent... (@ files/folders/symbols, Shift+Enter for new line)'}
                  disabled={!!pendingApproval || allModelIds.length === 0}
                  rows={1}
                  className="flex-1 bg-transparent text-[13px] text-[#faf9f5] placeholder-[#6c6a64] resize-none outline-none border-none focus:ring-0 min-h-[32px] max-h-[140px] leading-relaxed w-full p-0"
                  onInput={(e) => {
                    const target = e.target as HTMLTextAreaElement;
                    target.style.height = 'auto';
                    target.style.height = Math.min(target.scrollHeight, 140) + 'px';
                  }}
                />
              </div>
              {(() => {
                // Show Send when user has typed a message (queuing) or when not running.
                // Show Stop only when running with empty input.
                const showSend = !showLiveRunUi || input.trim();
                if (!showSend) {
                  return (
                    <button
                      data-testid={TEST_IDS.stopBtn}
                      onClick={handleStop}
                      className="w-8 h-8 flex items-center justify-center rounded-xl bg-[#1a1a18] border border-[rgba(250,249,245,0.15)] text-[#e8e4dc] hover:bg-[#252320] transition-all duration-150 focus:outline-none shadow-sm ml-2 mb-0.5 flex-shrink-0"
                      title="Stop"
                    >
                      <svg className="w-3 h-3" fill="currentColor" viewBox="0 0 24 24">
                        <rect x="6" y="6" width="12" height="12" rx="1" />
                      </svg>
                    </button>
                  );
                }
                return (
                  <button
                    data-testid={TEST_IDS.sendBtn}
                    onClick={() => handleSend()}
                    disabled={(!input.trim() && !attachment) || allModelIds.length === 0}
                    className="w-8 h-8 flex items-center justify-center rounded-xl bg-[#C15F3C] text-[#ffffff] hover:bg-[#A84E2F] disabled:opacity-30 disabled:cursor-not-allowed transition-all duration-150 focus:outline-none disabled:shadow-none shadow-[0_0_12px_rgba(193,95,60,0.2)] ml-2 mb-0.5 flex-shrink-0"
                    title={showLiveRunUi ? 'Queue message' : 'Send'}
                  >
                    <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2.5}>
                      <path strokeLinecap="round" strokeLinejoin="round" d="M5 12h14M12 5l7 7-7 7" />
                    </svg>
                  </button>
                );
              })()}
            </div>

            {/* Controls row — mode and model (approval is auto by default) */}
            <div className="flex items-center justify-between px-3 py-2 border-t border-[rgba(250,249,245,0.04)]">
              {/* Left controls */}
              <div className="flex items-center gap-1">
                <div className="relative" ref={modeDropdownRef}>
                  <button
                    type="button"
                    onClick={() => setModeDropdownOpen((o) => !o)}
                    className="flex items-center gap-1 px-2 py-1 text-[11px] text-[#6c6a64] hover:text-[#a09d96] hover:bg-[rgba(250,249,245,0.04)] rounded-md transition-all duration-150 focus:outline-none"
                    aria-expanded={modeDropdownOpen}
                    aria-haspopup="listbox"
                  >
                    <span className="capitalize">{agentMode}</span>
                    <svg className={`w-3 h-3 transition-transform duration-150 ${modeDropdownOpen ? 'rotate-180' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.75}>
                      <path strokeLinecap="round" strokeLinejoin="round" d="M6 9l6 6 6-6" />
                    </svg>
                  </button>
                  {modeDropdownOpen && (
                    <div className="absolute left-0 bottom-full mb-1.5 w-40 bg-[#1a1a18] border border-[rgba(250,249,245,0.10)] rounded-xl shadow-[0_8px_32px_-8px_rgba(0,0,0,0.6)] py-1 z-20 animate-rise-in">
                      {[
                        { label: 'Plan', value: 'plan' as const, desc: 'Generate a step-by-step plan' },
                        { label: 'Build', value: 'build' as const, desc: 'Execute tasks with tools' },
                        { label: 'Auto', value: 'auto' as const, desc: 'Run autonomously' },
                      ].map(({ label, value, desc }) => (
                        <button
                          key={value}
                          type="button"
                          onClick={() => {
                            setAgentMode(value);
                            setModeDropdownOpen(false);
                          }}
                          className={`w-full text-left px-3 py-2 hover:bg-[rgba(250,249,245,0.04)] transition-colors focus:outline-none ${
                            agentMode === value ? 'bg-[rgba(193,95,60,0.08)]' : ''
                          }`}
                        >
                          <div className={`text-[12px] ${agentMode === value ? 'text-[#C15F3C]' : 'text-[#e8e4dc]'}`}>{label}</div>
                          <div className="text-[10px] text-[#6c6a64] mt-0.5">{desc}</div>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              {/* File mutations always use the explicit approval flow. */}
              <div className="flex items-center gap-1.5">
                <span
                  className="px-2 py-1 rounded-md text-[10px] font-medium text-[#a09d96]"
                  title="File changes are shown for review before they are written"
                >
                  Approval required
                </span>
                <div className="w-[1px] h-3 bg-[rgba(250,249,245,0.1)] mx-0.5" />
                <input
                  ref={fileInputRef}
                  type="file"
                  accept={ATTACHMENT_ACCEPT}
                  onChange={handleAttach}
                  className="hidden"
                  tabIndex={-1}
                />
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={attaching}
                  className={`w-7 h-7 flex items-center justify-center rounded-md transition-all duration-150 focus:outline-none flex-shrink-0 ${attaching ? 'opacity-40 pointer-events-none' : 'text-[#a09d96] hover:text-[#e8e4dc] hover:bg-[rgba(250,249,245,0.04)]'}`}
                  title={attaching ? 'Reading file…' : 'Attach file'}
                >
                  {attaching ? (
                    <svg className="w-3.5 h-3.5 animate-spin" fill="none" viewBox="0 0 24 24">
                      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3" />
                      <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v4a4 4 0 00-4 4H4z" />
                    </svg>
                  ) : (
                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.75}>
                      <path strokeLinecap="round" strokeLinejoin="round" d="M21.44 11.05l-9.19 9.19a5.002 5.002 0 01-7.07-7.07l9.19-9.19a3.333 3.333 0 014.71 4.71l-9.2 9.19a1.667 1.667 0 01-2.36-2.36l8.49-8.48" />
                    </svg>
                  )}
                </button>
                <div className="relative" ref={modelDropdownRef}>
                  <button
                    type="button"
                    onClick={() => setModelDropdownOpen((open) => !open)}
                    className="flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-[#a09d96] hover:text-[#e8e4dc] hover:bg-[rgba(250,249,245,0.04)] rounded-md transition-all duration-150 focus:outline-none"
                    aria-expanded={modelDropdownOpen}
                    aria-haspopup="listbox"
                  >
                    <span className="truncate max-w-[120px]">{selectedModelDisplayName}</span>
                    <svg className={`w-3 h-3 text-[#6c6a64] transition-transform duration-150 ${modelDropdownOpen ? 'rotate-180' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.75}>
                      <path strokeLinecap="round" strokeLinejoin="round" d="M6 9l6 6 6-6" />
                    </svg>
                  </button>
                  {modelDropdownOpen && (
                    <div className="absolute right-0 bottom-full mb-1.5 w-56 max-h-72 overflow-auto bg-[#141413] border border-[rgba(250,249,245,0.10)] rounded-xl shadow-[0_8px_32px_-8px_rgba(0,0,0,0.6)] py-1 z-20 animate-rise-in">
                      {categorizedModels.local.length > 0 && (
                        <div className="px-1.5 py-1">
                          <div className="px-2 py-1 text-[11px] font-medium text-[#6c6a64]">Local</div>
                          {categorizedModels.local.map((model) => (
                            <button
                              key={model}
                              type="button"
                              onClick={() => {
                                setSelectedModel(model);
                                setModelDropdownOpen(false);
                              }}
                              className={`w-full text-left px-2 py-1.5 text-[11px] rounded-lg transition-colors focus:outline-none ${
                                model === selectedModel
                                  ? 'bg-[rgba(193,95,60,0.12)] text-[#e8e4dc]'
                                  : 'text-[#a09d96] hover:bg-[rgba(250,249,245,0.04)] hover:text-[#e8e4dc]'
                              }`}
                            >
                              {model}
                            </button>
                          ))}
                        </div>
                      )}
                      {(['ninerouter', 'openrouter', 'openai', 'claude'] as const).map((provider) =>
                        (categorizedModels[provider]?.length ?? 0) > 0 ? (
                          <div key={provider} className="px-1.5 py-1">
                            <div className="px-2 py-1 text-[11px] font-medium text-[#6c6a64]">
                              {provider === 'openrouter' ? 'OpenRouter' : provider === 'openai' ? 'OpenAI' : provider === 'claude' ? 'Claude' : '9Router'}
                            </div>
                            {(categorizedModels[provider] ?? []).map((model) => (
                              <button
                                key={model.id}
                                type="button"
                                onClick={() => {
                                  setSelectedModel(model.id);
                                  setModelDropdownOpen(false);
                                }}
                                className={`w-full text-left px-2 py-1.5 text-[11px] rounded-lg transition-colors focus:outline-none ${
                                  model.id === selectedModel
                                    ? 'bg-[rgba(193,95,60,0.12)] text-[#e8e4dc]'
                                    : 'text-[#a09d96] hover:bg-[rgba(250,249,245,0.04)] hover:text-[#e8e4dc]'
                                }`}
                              >
                                {model.name}
                              </button>
                            ))}
                          </div>
                        ) : null
                      )}
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
      </>
      )}
    </div>
    </AgentErrorBoundary>
  );
  });
