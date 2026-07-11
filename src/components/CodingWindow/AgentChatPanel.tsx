import React, { useState, useRef, useEffect, useCallback, useMemo, forwardRef, useImperativeHandle } from 'react';
import { listen } from '@tauri-apps/api/event';
import { Streamdown } from 'streamdown';
import { stopChatGeneration } from '../../lib/tauri';
import { readAttachmentFile, ATTACHMENT_ACCEPT, type ChatAttachment } from '../../lib/attachments';
import {
  resolveAttachmentName,
  stripAttachmentMarker,
} from '../../lib/coding/types';
import { AttachmentCard } from '../MessageBubble';
import {
  readWorkspaceFile,
  listWorkspaceFiles,
  createAgentSession,
  listAgentSessions,
  getAgentMessages,
  saveAgentMessage,
  renameAgentSession,
  deleteAgentSession,
} from '../../lib/coding/tauri';
import { loadPermissions, READONLY_DENIED_TOOLS, type TrustLevel } from '../../lib/coding/permissions';
import { buildApiChatHistory } from '../../lib/coding/chatHistory';
import { PLAN_PROMPT } from '../../lib/coding/agentConstants';
import { getContextBudget } from '../../lib/coding/contextBudget';
import { getSystemPromptForModel } from '../../lib/coding/prompts';
import { resolveProjectRules } from '../../lib/coding/rules';
import { discoverSkills, formatSkillDefinitions } from '../../lib/coding/skills';
import { useAppStore } from '../../store/appStore';
import type { CategorizedModels } from '../../hooks/useCloudModels';
import { ToolExecutor } from '../../lib/coding/toolExecutor';
import { parseToolCallsFromResponse, findBalancedEnd } from '../../lib/coding/toolCallParser';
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
import { generatePlan, executePlan, type AgentPlan } from '../../lib/coding/planner';
import type { PlanState, ApprovalRequestPayload, AgentToolEvent } from '../../lib/coding/agentRunner';
import { loadMemory, updateMemory, formatMemoryBlock, type AgentMemory } from '../../lib/coding/memory';
import {
  getCachedOrLoad,
  clearAgentPrepCache,
  FAST_SKILL_PATTERNS,
  MAX_PINNED_FILE_CHARS,
  MAX_PINNED_FILES,
} from '../../lib/coding/agentPrepCache';
import {
  detectMentionTrigger,
  insertMention,
  resolveMentions as resolveMentionsAsync,
  fetchMentionSuggestions,
  suggestionLabel,
  type MentionSuggestion,
} from '../../lib/coding/mentions';
import { runVerifyFixLoop } from '../../lib/coding/verifyFixLoop';
import { AgentRunner } from '../../lib/coding/agentRunner';
import { runSubagent } from '../../lib/coding/subagents';
import type { PendingEdit, AgentMessage, ChatSession, ToolCallResult } from '../../lib/coding/types';
import { FileIcon } from '../../lib/coding/fileIcons';
import { DiffViewer } from './DiffViewer';
import { PendingEditsPanel } from './PendingEditsPanel';
import { ApprovalDialog, type ApprovalRequest } from './ApprovalDialog';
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
  sendMessage: (message: string, attachment?: ChatAttachment) => void;
  stop: () => void;
  /** Run the verify-fix loop after a batch of edits. */
  runVerifyFixLoop: () => Promise<{ success: boolean; finalSummary: string }>;
  /** Return the current list of pending edits from the active tool executor. */
  getAllEdits: () => PendingEdit[];
  /** Force a re-fetch of the active session's messages from the DB. Used when
   * switching into this tab (which stays mounted) so stale in-memory state is
   * replaced with the latest persisted conversation. */
  refresh: () => void;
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
  /** User-controlled approval mode: 'ask' (default), 'auto' (skip dialogs), 'readonly' (block writes). */
  approvalMode?: 'ask' | 'auto' | 'readonly';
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
  /** Absolute file paths pinned as agent context (shown in the Sources panel). */
  contextFiles?: string[];
  /** Called when a message fails to persist to the database (so the UI can surface it). */
  onDbError?: (message: string) => void;
  /** Called when a database session/message load begins or ends, so the parent
   *  can show a unified loading state during chat switches. */
  onSessionLoadChange?: (loading: boolean) => void;
}

/** Events surfaced to the parent for inspector reactivity (UX plan §3). */
export type { AgentToolEvent } from '../../lib/coding/agentRunner';

import { parsePlanFromMarkdown } from '../AgentTab/PlanPanel';
import { PlanTodoCard } from './PlanTodoCard';
import { PlanMarkdownCard } from './PlanMarkdownCard';
import { Spinner, UnifiedToolCard, CommandRunCard } from './ToolCards';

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
  const tokenColor = danger ? 'text-[#E07070]' : warn ? 'text-[#D4A843]' : 'text-[#6c6a64]';

  return (
    <div className="w-full mt-1 mb-2 px-1 flex items-center gap-2">
      <div 
        className="h-[2px] flex-1 bg-[rgba(250,249,245,0.05)] rounded-full overflow-hidden" 
        title={`${tokens.toLocaleString()} / ${budget.toLocaleString()} tokens`}
      >
        <div 
          className={`h-full ${danger ? 'bg-[#E07070]' : warn ? 'bg-[#D4A843]' : 'bg-[#C15F3C]'}`} 
          style={{ width: `${pct}%` }} 
        />
      </div>
      <span className={`text-[9px] font-mono shrink-0 ${tokenColor}`}>
        {tokens.toLocaleString()} / {budget.toLocaleString()}
      </span>
    </div>
  );
}

const THINKING_WORDS = ['Thinking...', 'Analyzing...', 'Generating...', 'Formulating...'];

function ThinkingIndicator() {
  const [wordIndex, setWordIndex] = useState(0);

  useEffect(() => {
    const interval = setInterval(() => {
      setWordIndex((i) => (i + 1) % THINKING_WORDS.length);
    }, 1500);
    return () => clearInterval(interval);
  }, []);

  return (
    <div className="flex items-center gap-2.5 px-3 py-1.5 rounded-full bg-[rgba(250,249,245,0.03)] border border-[rgba(250,249,245,0.06)] w-fit backdrop-blur-sm shadow-sm mb-2 mt-1 transition-all duration-300 ease-in-out overflow-hidden min-w-[120px]">
      <div className="relative flex items-center justify-center w-3 h-3 flex-shrink-0">
        <span className="absolute inline-flex h-full w-full rounded-full bg-[#C15F3C] opacity-40 animate-ping"></span>
        <span className="relative inline-flex rounded-full h-1.5 w-1.5 bg-[#C15F3C]"></span>
      </div>
      <span className="text-[12px] text-[#e8e4dc] font-medium tracking-wide animate-pulse">
        {THINKING_WORDS[wordIndex]}
      </span>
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
    <div className="group relative my-3 flex flex-col rounded-lg border border-[rgba(250,249,245,0.10)] bg-[#141413] overflow-hidden shadow-sm">
      <div className="flex items-center justify-between px-3 py-1.5 bg-[#1a1a18] border-b border-[rgba(250,249,245,0.06)]">
        <span className="text-[11px] font-mono text-[#a09d96]">{language || 'code'}</span>
        <button
          onClick={handleCopy}
          title={copied ? 'Copied!' : 'Copy code'}
          className="click-scale flex items-center gap-1.5 px-2 py-0.5 text-[10px] font-medium rounded text-[#a09d96] hover:text-[#faf9f5] hover:bg-[rgba(250,249,245,0.06)] transition-all"
        >
          {copied ? (
            <>
              <svg className="w-3 h-3 text-[#7AC090]" fill="none" stroke="currentColor" viewBox="0 0 24 24">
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
      <pre className="p-3 overflow-x-auto select-text">
        <code ref={codeRef} className={`text-[#e8e4dc] select-text text-[12px] ${language ? `language-${language}` : ''}`}>
          {children}
        </code>
      </pre>
    </div>
  );
}

export function MarkdownContent({ content }: { content: string }) {
  return (
    <div className="prose-invert break-words select-text text-[#e8e4dc] text-[13px] leading-[1.55] [&_:not(pre)>code]:text-[#c9c2ad] [&_:not(pre)>code]:text-[12px] [&_:not(pre)>code]:bg-[rgba(250,249,245,0.03)] [&_:not(pre)>code]:border [&_:not(pre)>code]:border-[rgba(250,249,245,0.04)] [&_:not(pre)>code]:px-1 [&_:not(pre)>code]:py-0.5 [&_:not(pre)>code]:rounded [&_:not(pre)>code]:before:content-[''] [&_:not(pre)>code]:after:content-[''] [&_p]:my-1 [&_ul]:my-1 [&_ul]:list-disc [&_ul]:pl-5 [&_ol]:my-1 [&_ol]:list-decimal [&_ol]:pl-5 [&_li]:my-0.5 [&_li]:pl-0.5 [&_h1]:text-[14px] [&_h1]:font-semibold [&_h1]:mt-3 [&_h1]:mb-1 [&_h2]:text-[13px] [&_h2]:font-semibold [&_h2]:mt-2.5 [&_h2]:mb-1 [&_h3]:text-[13px] [&_h3]:font-medium [&_h3]:mt-2 [&_h3]:mb-0.5 [&_strong]:text-[#faf9f5] [&_strong]:font-semibold [&_a]:text-[#4F86E5] [&_a]:hover:underline [&_blockquote]:border-l-2 [&_blockquote]:border-[rgba(250,249,245,0.2)] [&_blockquote]:pl-3 [&_blockquote]:text-[#a09d96] [&_blockquote]:italic [&_table]:text-[12px] [&_table]:w-full [&_table]:my-1.5 [&_th]:bg-[rgba(250,249,245,0.04)] [&_th]:px-2 [&_th]:py-1 [&_th]:text-left [&_th]:font-semibold [&_td]:px-2 [&_td]:py-1 [&_td]:border [&_td]:border-[rgba(250,249,245,0.08)] [&_th]:border [&_th]:border-[rgba(250,249,245,0.08)]">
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

/* ─── File edit summary card ─── */
function FileEditSummaryCard({
  edits,
  onUndo,
  onReview,
}: {
  edits: Array<{ path: string; added: number; removed: number }>;
  onUndo?: () => void;
  onReview?: () => void;
}) {
  const [expanded, setExpanded] = useState(true);
  const totalAdded = edits.reduce((sum, e) => sum + e.added, 0);
  const totalRemoved = edits.reduce((sum, e) => sum + e.removed, 0);
  const visibleEdits = edits.slice(0, 3);
  const hiddenCount = Math.max(0, edits.length - visibleEdits.length);

  return (
    <div className="my-3 rounded-xl border border-[rgba(250,249,245,0.08)] bg-[#1a1a18] overflow-hidden">
      <div className="flex items-center justify-between px-3 py-2.5 border-b border-[rgba(250,249,245,0.06)]">
        <div className="flex items-center gap-2.5">
          <svg className="w-4 h-4 text-[#8a8a8a]" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.75}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M14.7 6.3a1 1 0 000 1.4l1.6 1.6a1 1 0 001.4 0l3.77-3.77a6 6 0 01-7.94 7.94l-6.91 6.91a2.12 2.12 0 01-3-3l6.91-6.91a6 6 0 017.94-7.94l-3.76 3.76z" />
          </svg>
          <span className="text-[13px] font-medium text-[#faf9f5]">Edited {edits.length} files</span>
          <span className="text-[12px] font-mono">
            <span className="text-[#7AC090]">+{totalAdded}</span>
            {' '}
            <span className="text-[#E07070]">-{totalRemoved}</span>
          </span>
        </div>
        <div className="flex items-center gap-2">
          {onUndo && (
            <button
              onClick={onUndo}
              className="px-2.5 py-1 text-[11px] font-medium rounded-lg bg-[rgba(250,249,245,0.06)] text-[#a09d96] hover:text-[#faf9f5] hover:bg-[rgba(250,249,245,0.10)] transition-colors"
            >
              Undo
            </button>
          )}
          {onReview && (
            <button
              onClick={onReview}
              className="px-2.5 py-1 text-[11px] font-medium rounded-lg bg-[#C15F3C] text-white hover:bg-[#A84E2F] transition-colors"
            >
              Review
            </button>
          )}
        </div>
      </div>

      {expanded && (
        <div className="px-3 py-2">
          {visibleEdits.map((edit) => {
            const fileName = edit.path.split(/[\\/]/).pop() || edit.path;
            return (
              <div key={edit.path} className="flex items-center justify-between py-1.5">
                <span className="text-[12px] text-[#a09d96] truncate flex-1" title={edit.path}>
                  {fileName}
                </span>
                <span className="text-[12px] font-mono flex-shrink-0">
                  <span className="text-[#7AC090]">+{edit.added}</span>
                  {' '}
                  <span className="text-[#E07070]">-{edit.removed}</span>
                </span>
              </div>
            );
          })}
          {hiddenCount > 0 && (
            <button
              onClick={() => setExpanded(false)}
              className="w-full text-left py-1.5 text-[11px] text-[#8a8a8a] hover:text-[#faf9f5] transition-colors"
            >
              Show {hiddenCount} more file{hiddenCount !== 1 ? 's' : ''}
            </button>
          )}
        </div>
      )}

      {!expanded && (
        <button
          onClick={() => setExpanded(true)}
          className="w-full text-left px-3 py-2 text-[11px] text-[#8a8a8a] hover:text-[#faf9f5] transition-colors"
        >
          Show all {edits.length} files
        </button>
      )}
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
  activeSessionId: controlledActiveSessionId,
  onActiveSessionChange,
  sessions: controlledSessions,
  onSessionsChange,
  disableInternalSessionLoad,
  onHasMessagesChange,
  approvalMode,
  onReady,
  onToolEvent,
  onPhaseChange,
  onPlanUpdate,
  disabledSkillIds,
  contextFiles,
  onDbError,
  onSessionLoadChange,
  onOpenInspectorView,
}: AgentChatPanelProps, ref) {
  // Data-testid constants for E2E testing
  const storeActiveFile = useAppStore((s) => s.activeFile);
  const storeSelection = useAppStore((s) => s.editorSelection);
  const activeFilePath = propActiveFilePath ?? storeActiveFile;
  const activeSelection = propActiveSelection ?? storeSelection;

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
  const setSessions = useCallback((value: React.SetStateAction<ChatSession[]>) => {
    if (isControlled) {
      const next = typeof value === 'function'
        ? (value as (prev: ChatSession[]) => ChatSession[])(controlledSessionsRef.current ?? [])
        : value;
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
  const resolveSessionId = useCallback((id: string): string => {
    return sessionIdMapRef.current[id] || id;
  }, []);
  const activeSession = sessions.find((s) => s.id === resolveSessionId(activeSessionId)) || sessions.find((s) => s.id === activeSessionId) || null;
  const activeMessages = activeSession?.messages ?? [];
  const [isLoadingSession, setIsLoadingSession] = useState(false);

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
  // Mirror the internal session-load flag up to the parent so a unified
  // loading state can be shown across the agentic tab (e.g. during switches).
  const reportSessionLoad = useCallback((loading: boolean) => {
    setIsLoadingSession(loading);
    onSessionLoadChange?.(loading);
  }, [onSessionLoadChange]);

  useEffect(() => {
    onHasMessagesChange?.(activeMessages.length > 0);
  }, [activeMessages.length, onHasMessagesChange]);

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
      return false;
    };
    const firstModel =
      categorizedModels.local[0] ??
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
  // A3: @-mention picker state
  const [mentionQuery, setMentionQuery] = useState<string | null>(null);
  const [mentionResults, setMentionResults] = useState<MentionSuggestion[]>([]);
  const [mentionIndex, setMentionIndex] = useState(0);
  const inputRefA3 = useRef<HTMLTextAreaElement>(null);
  // Attachment (paperclip) state — ported from ChatInput.tsx to the agentic tab.
  const [attachment, setAttachment] = useState<ChatAttachment | null>(null);
  // Holds an attachment passed in via the imperative sendMessage so the
  // deferred handleSend reads it even if React hasn't re-rendered the
  // handleSend closure yet.
  const pendingAttachmentRef = useRef<ChatAttachment | null>(null);
  const [attaching, setAttaching] = useState(false);
  const [attachError, setAttachError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [isStreaming, setIsStreaming] = useState(false);
  /** 'preparing' = context build before model; null once model tokens/tools start. */
  const [prepStatus, setPrepStatus] = useState<'preparing' | null>(null);
  const [streamingContent, setStreamingContent] = useState('');
  const [selectedModelInternal, setSelectedModelInternal] = useState('');
  const selectedModel = externalSelectedModel ?? selectedModelInternal;
  const setSelectedModel = useCallback((model: string) => {
    onModelChange?.(model);
    if (externalSelectedModel === undefined) {
      setSelectedModelInternal(model);
    }
  }, [externalSelectedModel, onModelChange]);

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
    for (const provider of ['openrouter', 'openai', 'claude'] as const) {
      const found = categorizedModels[provider].find((m) => m.id === selectedModel);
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
    onRunningChange?.(isStreaming);
  }, [isStreaming, onRunningChange]);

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
  const planNameRef = useRef<string | null>(null);
  const [pendingPlanContent, setPendingPlanContent] = useState<string | null>(null);
  const [planSendPending, setPlanSendPending] = useState(false);
  const [autoConfirmed, setAutoConfirmed] = useState(false);
  const [autoAcceptEdits, setAutoAcceptEdits] = useState(false);
  const [sessionAutoApproveCommands, setSessionAutoApproveCommands] = useState(false);

  // Keep auto-approve in sync with the composer approval mode so "Auto-approve"
  // actually skips interactive prompts (not only trust-level defaults).
  useEffect(() => {
    if (approvalMode === 'auto') {
      setSessionAutoApproveCommands(true);
    } else if (approvalMode === 'ask' || approvalMode === 'readonly') {
      setSessionAutoApproveCommands(false);
    }
  }, [approvalMode]);

  // Sync plan mode and trust tier to all tool executors when mode/approval changes.
  useEffect(() => {
    const _trustLevel: TrustLevel =
      approvalMode === 'auto' ? 'high'
        : approvalMode === 'readonly' ? 'low'
          : approvalMode === 'ask' ? 'medium'
            : agentMode === 'plan' ? 'low' : agentMode === 'build' ? 'medium' : 'high';
    for (const exec of Object.values(toolExecutorsRef.current)) {
      exec.setPlanMode(agentMode === 'plan');
      exec.setTrustLevel(_trustLevel);
      if (approvalMode === 'readonly') {
        loadPermissions(workspaceRoot, _trustLevel).then((perms) => {
          const locked = { ...perms };
          for (const tool of READONLY_DENIED_TOOLS) locked[tool] = 'deny';
          exec.setPermissions(locked);
        }).catch(() => {});
      }
    }
  }, [agentMode, approvalMode, workspaceRoot]);

  // Keep executePlan import alive; replace raw plan injection with step-by-step
  // execution once the executor callback can run agent turns.
  useEffect(() => {
    void executePlan;
  }, []);

  // Clear or reload plan state when switching sessions
  useEffect(() => {
    let mounted = true;
    currentPlanRef.current = null;
    // Reset scroll state so the "jump to latest" pill doesn't appear immediately
    // in a fresh chat just because the user had scrolled up in a previous session.
    hasManuallyScrolledRef.current = false;
    isAtBottomRef.current = true;
    setIsAtBottom(true);
    
    // Attempt to load workspace plan.md so it persists across session switches
    (async () => {
      try {
        const content = await readWorkspaceFile('plan.md', workspaceRoot);
        if (mounted && content) {
          const titleMatch = content.match(/^# (.+)$/m);
          const planTitle = titleMatch ? titleMatch[1].trim() : 'Untitled Plan';
          const parsedPlan = generatePlan(planTitle, content);
          currentPlanRef.current = parsedPlan;
          setLatestPlan(formatPlanForDisplay(parsedPlan));
          planNameRef.current = planTitle;
        } else if (mounted) {
          setLatestPlan(null);
          planNameRef.current = null;
        }
      } catch {
        if (mounted) {
          setLatestPlan(null);
          planNameRef.current = null;
        }
      }
    })();

    return () => { mounted = false; };
  }, [activeSessionId, workspaceRoot]);

  // Emit parsed live plan to the parent inspector whenever a plan is generated.
  // Guarded by lastEmittedPlanRef so we only fire on an actual change — depending
  // on the callback identity would re-fire every render if the parent passes an
  // inline arrow, which loops infinitely (the parent's handler sets state).
  const lastEmittedPlanRef = useRef<string | null>(null);
  useEffect(() => {
    const serialized = latestPlan ?? null;
    if (lastEmittedPlanRef.current === serialized) return;
    lastEmittedPlanRef.current = serialized;
    onPlanUpdate?.(latestPlan ? parsePlanFromMarkdown(latestPlan) : null);
  }, [latestPlan, onPlanUpdate]);

  const fetchedSessionIdsRef = useRef<Set<string>>(new Set());
  // Monotonic token so a stale (cancelled) fetch can never leave the
  // loading spinner stuck: only the latest effect run may clear it.
  const loadTokenRef = useRef(0);
  // Pagination bookkeeping for the active session.
  const PAGE_SIZE = 10;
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

  // Load messages for the active session when the activeSessionId changes
  // (or when we first learn about a session after the initial load). This
  // keeps the chat in sync with the DB/source of truth, even when the parent
  // controls the session list.
  useEffect(() => {
    if (!sessionsLoaded || !activeSessionId) return;
    if (!isControlledActiveSession) return;
    const resolvedId = resolveSessionId(activeSessionId);
    const session = sessions.find((s) => s.id === resolvedId);
    if (resolvedId.startsWith('temp-')) return;
    if (session && session.messages.length > 0) {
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
    if (!isStreaming && queuedMessages.length > 0 && !runLockRef.current) {
      const nextMsg = queuedMessages[0];
      setQueuedMessages((prev) => prev.slice(1));
      setInput(nextMsg);
      const timer = setTimeout(() => { handleSendRef.current?.(); }, 50);
      return () => clearTimeout(timer);
    }
  }, [isStreaming, queuedMessages]);
  const [showDiff, setShowDiff] = useState<string | null>(null);
  const [agentStep, setAgentStep] = useState(0);
  const [showPendingBar, setShowPendingBar] = useState(false);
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
  // Phase 2: Prevent concurrent agent loops
  const runLockRef = useRef<Promise<unknown> | null>(null);

  const flushStreamingPaint = useCallback(() => {
    if (streamPaintTimerRef.current) {
      clearTimeout(streamPaintTimerRef.current);
      streamPaintTimerRef.current = null;
    }
    setStreamingContent(streamingContentRef.current);
  }, []);

  const scheduleStreamingPaint = useCallback(() => {
    if (streamPaintTimerRef.current) return;
    streamPaintTimerRef.current = setTimeout(() => {
      streamPaintTimerRef.current = null;
      setStreamingContent(streamingContentRef.current);
    }, 40);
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
        : '\n\nThis workspace is EMPTY — no files found. Use write_file to create new files. Do NOT try to read_file or edit_file, as there are no existing files.';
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
        if (path) cb({ type: 'edit', path });
      } else if (t.name === 'read_file' || t.name === 'search_code') {
        const rawPath = typeof args.path === 'string' ? args.path : (typeof args.file === 'string' ? args.file : '');
        if (rawPath) cb({ type: 'contextFile', path: rawPath });
      }
    }
  }, [executingTools]);

  // ─── Command approval queue ───
  const [pendingApproval, setPendingApproval] = useState<{ request: ApprovalRequest; toolCallId: string } | null>(null);
  const approvalQueueRef = useRef<Array<{ resolve: (approved: boolean) => void; request: ApprovalRequest; toolCallId: string }>>([]);
  const abortControllerRef = useRef<AbortController | null>(null);

  // Enqueue an approval request from the runner and render the first one.
  const enqueueApprovalRequest = useCallback((payload: ApprovalRequestPayload): Promise<boolean> => {
    return new Promise((resolve) => {
      if (sessionAutoApproveCommands) {
        resolve(true);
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
            : `Run command: ${payload.command}`,
        description: `The agent wants to execute ${payload.toolName}.`,
        command: payload.command,
      };
      const entry = { resolve, request, toolCallId: payload.toolCallId };
      const wasEmpty = approvalQueueRef.current.length === 0;
      approvalQueueRef.current.push(entry);
      if (wasEmpty) {
        setPendingApproval({ request, toolCallId: payload.toolCallId });
      }
    });
  }, [sessionAutoApproveCommands]);

  // Resolve the current approval and show the next queued request, if any.
  const resolveApproval = useCallback((approved: boolean) => {
    const entry = approvalQueueRef.current.shift();
    if (entry) {
      entry.resolve(approved);
    }
    const next = approvalQueueRef.current[0] ?? null;
    setPendingApproval(next ? { request: next.request, toolCallId: next.toolCallId } : null);
  }, []);

  // Ref to latest handleSend so Build from Plan can auto-submit
  const handleSendRef = useRef<(msg?: string) => Promise<void>>();
  const handleStopRef = useRef<() => Promise<void>>();
  // Parsed structured plan from plan mode, used by Build/Auto execution.
  const currentPlanRef = useRef<AgentPlan | null>(null);

  // ─── Tool executors per session (keyed by session ID) ───
  const toolExecutorsRef = useRef<Record<string, ToolExecutor>>({});

  const resolveTrustLevel = useCallback((): TrustLevel => {
    // Composer approval mode always wins when provided.
    if (approvalMode === 'auto') return 'high';
    if (approvalMode === 'readonly') return 'low';
    if (approvalMode === 'ask') return 'medium';
    // Fall back to agent mode mapping when no explicit approval mode.
    return agentMode === 'plan' ? 'low' : agentMode === 'build' ? 'medium' : 'high';
  }, [approvalMode, agentMode]);

  const getToolExecutor = useCallback((sessionId: string): ToolExecutor => {
    const _trustLevel = resolveTrustLevel();
    if (!toolExecutorsRef.current[sessionId]) {
      const executor = new ToolExecutor(workspaceRoot, selectedModel);
      executor.setSessionId(sessionId);
      executor.setCustomAgents(customAgents);
      executor.setTrustLevel(_trustLevel);
      // Load persisted permission overrides from .openllm/permissions.json
      loadPermissions(workspaceRoot, _trustLevel).then((perms) => {
        if (perms && Object.keys(perms).length > 0) {
          // Readonly mode hard-denies mutations even if the project file is looser.
          if (approvalMode === 'readonly') {
            const locked = { ...perms };
            for (const tool of READONLY_DENIED_TOOLS) locked[tool] = 'deny';
            executor.setPermissions(locked);
          } else {
            executor.setPermissions(perms);
          }
        }
      }).catch(() => { /* file may not exist yet */ });
      toolExecutorsRef.current[sessionId] = executor;
    } else {
      // Keep custom agents in sync when definitions change
      toolExecutorsRef.current[sessionId].setCustomAgents(customAgents);
      // Keep model name in sync so §4.3 truncation picks the right cap
      toolExecutorsRef.current[sessionId].setModelName(selectedModel);
      // Keep trust tier in sync when approval mode OR agent mode changes
      toolExecutorsRef.current[sessionId].setTrustLevel(_trustLevel);
      if (approvalMode === 'readonly') {
        const current = toolExecutorsRef.current[sessionId];
        // Re-apply deny overlay without waiting for disk reload.
        loadPermissions(workspaceRoot, _trustLevel).then((perms) => {
          const locked = { ...perms };
          for (const tool of READONLY_DENIED_TOOLS) locked[tool] = 'deny';
          current.setPermissions(locked);
        }).catch(() => {});
      }
    }
    // Forward API key so subagent `task` tool works with cloud models
    const detectProvider = (modelId: string): string => {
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
  }, [workspaceRoot, selectedModel, openRouterApiKey, claudeApiKey, openAiApiKey, customAgents, resolveTrustLevel, approvalMode, lspEnabled]);

  // Reset executors and file tree cache when workspace changes
  useEffect(() => {
    toolExecutorsRef.current = {};
    fileTreeCacheRef.current = null;
    clearCodebaseIndexCache();
    clearAgentPrepCache();
  }, [workspaceRoot]);

  const toolExecutor = getToolExecutor(activeSessionId);

  // Expose accept/reject/accept-all/reject-all handlers so CodingWindow's
  // PendingEditsList and DiffViewer can drive file writes through the
  // ToolExecutor (otherwise edits only get marked in React state and never
  // touch disk).
  useImperativeHandle(ref, () => ({
    acceptEdit: async (id: string) => {
      if (processedEditIdsRef.current.has(id)) return;
      processedEditIdsRef.current.add(id);
      const edit = toolExecutor.getPendingEdits().find((e) => e.id === id);
      if (!edit) return;
      const { success } = await toolExecutor.acceptEdit(id);
      if (success) {
        onAcceptEdit(id);
        onFileModified?.(edit.path);
        onFileExplorerRefreshProp();
      }
    },
    rejectEdit: async (id: string) => {
      if (processedEditIdsRef.current.has(id)) return;
      processedEditIdsRef.current.add(id);
      const edit = toolExecutor.getPendingEdits().find((e) => e.id === id);
      if (!edit) return;
      const success = await toolExecutor.rejectEdit(id);
      if (success) {
        onRejectEdit(id);
        updateMemory(workspaceRoot, { content: `User rejected edit for ${edit.path}: ${edit.description || edit.proposed}`, tags: ['rejected-edit'] }).catch(() => {});
        onFileExplorerRefreshProp();
      }
    },
    acceptAllEdits: async () => {
      const paths = toolExecutor.getPendingEdits().map((e) => e.path);
      await toolExecutor.acceptAllPending();
      onEditsUpdate(toolExecutor.getPendingEdits());
      for (const p of paths) onFileModified?.(p);
      onFileExplorerRefreshProp();
    },
    rejectAllEdits: async () => {
      const rejectedEdits = toolExecutor.getPendingEdits();
      const paths = rejectedEdits.map((e) => e.path);
      await toolExecutor.rejectAllPending();
      onEditsUpdate(toolExecutor.getPendingEdits());
      if (rejectedEdits.length > 0) {
        const summary = rejectedEdits.map((e) => `- ${e.path}: ${e.description || e.proposed}`).join('\n');
        updateMemory(workspaceRoot, { content: `User rejected all pending edits:\n${summary}`, tags: ['rejected-edit'] }).catch(() => {});
      }
      for (const p of paths) onFileModified?.(p);
      onFileExplorerRefreshProp();
    },
    runVerifyFixLoop: async () => {
      if (!workspaceRoot) return { success: false, finalSummary: 'No workspace open.' };
      const result = await runVerifyFixLoop(
        { workspaceRoot, maxIterations: 3 },
        async () => false,
      );
      return { success: result.success, finalSummary: result.finalSummary };
    },
    sendMessage: (message: string, attachment?: ChatAttachment) => {
      if (!message.trim() && !attachment) return;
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
      if (!isReady) {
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
        if (handleSendRef.current) {
          handleSendRef.current(message);
        } else {
          // Fallback: trigger the native submit flow via the form button.
          const btn = document.querySelector('[data-testid="agent-send-btn"]') as HTMLButtonElement | null;
          btn?.click();
        }
      }, 0);
    },
    stop: () => {
      handleStopRef.current?.();
    },
    getAllEdits: () => toolExecutor.getPendingEdits(),
    refresh: () => {
      // Forget that we've already hydrated the active session so the load
      // effect re-fetches the latest from the DB. If no session is active yet,
      // just bump the nonce (the effect no-ops until one is set).
      const resolvedId = activeSessionIdRef.current ? resolveSessionId(activeSessionIdRef.current) : null;
      if (resolvedId) fetchedSessionIdsRef.current.delete(resolvedId);
      setRefreshNonce((n) => n + 1);
    },
  }), [toolExecutor, onAcceptEdit, onRejectEdit, onEditsUpdate, onFileModified, onFileExplorerRefreshProp, activeSessionId, selectedModel, isReady]);

  // Flush any message that arrived before the panel was ready. This must live
  // after useImperativeHandle so it can call the latest handleSend closure.
  useEffect(() => {
    if (isReady && pendingExternalMessageRef.current) {
      const pending = pendingExternalMessageRef.current;
      pendingExternalMessageRef.current = null;
      if (pending.attachment) {
        setAttachment(pending.attachment);
        pendingAttachmentRef.current = pending.attachment;
      }
      setInput(pending.message);
      setTimeout(() => {
        if (handleSendRef.current) {
          handleSendRef.current(pending.message);
        } else {
          const btn = document.querySelector('[data-testid="agent-send-btn"]') as HTMLButtonElement | null;
          btn?.click();
        }
      }, 0);
    }
  }, [isReady]);

  // ─── Streaming write tracking ───
  // As tokens arrive, we scan for a write_file tool call and extract the
  // content field incrementally so the editor can show it live.
  const streamingWriteStateRef = useRef<{
    active: boolean;
    path: string;
    rawContent: string; // accumulated raw (JSON-escaped) content string
    inContentValue: boolean; // true once we've passed `"content":"`
  }>({ active: false, path: '', rawContent: '', inContentValue: false });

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
        if (stream_id && stream_id !== activeSessionIdRef.current) return;
        if (!content) return;
        if (seq !== undefined) {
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
  }, [onStreamingWrite]);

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
              }
            } catch {
              // Try to extract path with regex for nicer UI while streaming
              const partialArgs: Record<string, unknown> = { __raw: newArgsRaw };
              const pathMatch = newArgsRaw.match(/"path"\s*:\s*"([^"\\]*)/);
              if (pathMatch) partialArgs.path = pathMatch[1];
              const cmdMatch = newArgsRaw.match(/"command"\s*:\s*"([^"\\]*)/);
              if (cmdMatch) partialArgs.command = cmdMatch[1];
              const queryMatch = newArgsRaw.match(/"query"\s*:\s*"([^"\\]*)/);
              if (queryMatch) partialArgs.query = queryMatch[1];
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
  }, [scheduleStreamingPaint, onStreamingWrite]);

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
    return ids;
  }, [categorizedModels]);
  useEffect(() => {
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
    if (isControlled) return;
    try {
      const hasStructured =
        msg.toolCalls || msg.toolResults || msg.pendingEdits || msg.editSummary;
      const toolCallsJson = hasStructured
        ? JSON.stringify({
            toolCalls: msg.toolCalls,
            toolResults: msg.toolResults,
            pendingEdits: msg.pendingEdits,
            editSummary: msg.editSummary,
          })
        : undefined;
      await saveAgentMessage(sessionId, msg.role, msg.content, toolCallsJson, {
        id: msg.id,
        createdAt: msg.createdAt,
        attachmentName: msg.attachmentName ?? null,
      });
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      console.error('[AgentChatPanel] dbSaveMessage failed:', message);
      onDbError?.(message);
    }
  }, [isControlled, onDbError]);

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
    if (!id.startsWith('temp-') && !isControlled) {
      try { await deleteAgentSession(id); } catch { /* ignore DB errors */ }
    }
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
  }, [activeSessionId, selectedModel, visibleTabIds, isControlled]);

  const renameSession = useCallback(async (id: string, title: string) => {
    setSessions((prev) => prev.map((s) => s.id === id ? { ...s, title } : s));
    if (isControlled) return;
    try {
      await renameAgentSession(id, title);
    } catch {
      // Best-effort: UI already updated, DB may retry next time
    }
  }, [isControlled]);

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

    const runner = new AgentRunner({
      modelName: selectedModel,
      workspaceRoot,
      agentMode,
      sessionId,
      apiKeys: {
        openai: openAiApiKey || undefined,
        claude: claudeApiKey || undefined,
        openrouter: openRouterApiKey || undefined,
      },
      abortSignal: abortControllerRef.current?.signal,
      // Honor composer approval mode: auto skips all interactive prompts.
      autoApproveCommands: sessionAutoApproveCommands || approvalMode === 'auto',
      executor,
      callbacks: {
        onMessage: (message) => {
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
            isStreamingRef.current;
          if (isLiveAssistantText) return;
          updateSessionMessages(sessionId, (prev) => [...prev, message]);
          dbSaveMessage(sessionId, message);
        },
        onStep: (step) => {
          setAgentStep(step);
          // Reset the live streaming bubble at the start of each step so the
          // previous step's text doesn't linger at the bottom of the chat while
          // the next step's thinking happens above it.
          streamingContentRef.current = '';
          setStreamingContent('');
        },
        onPhase: (phase) => setAgentPhase(phase),
        onStreaming: (streaming, content) => {
          isStreamingRef.current = streaming;
          setIsStreaming(streaming);
          if (streaming) {
            setPrepStatus(null);
            // Prefer longer streamed text; avoid wiping panel listener content with ''.
            if (content && content.length >= streamingContentRef.current.length) {
              streamingContentRef.current = content;
              scheduleStreamingPaint();
            }
          }
        },
        onToolDelta: (tools) => {
          setPrepStatus(null);
          setExecutingTools(
            tools.map((t) => ({
              id: t.id,
              name: t.tool,
              args: t.args,
              status: t.status,
            })),
          );
        },
        // Primary inspector path: durable events from the runner (not the
        // pending-only onToolDelta list).
        onToolEvent: (event) => {
          onToolEventParentRef.current?.(event);
        },
        onPlanChange: (plan) => {
          onPlanUpdateParentRef.current?.(plan);
        },
        onEditsUpdate: (edits) => onEditsUpdate(edits),
        onFileModified: (path) => onFileModified?.(path),
        onFileExplorerRefresh: () => onFileExplorerRefresh(),
        onStreamingWriteDone: () => onStreamingWriteDone?.(),
        onNeedsApproval: enqueueApprovalRequest,
        onStop: () => persistStoppedPartial(sessionId),
      },
      listenAgentToken: (onToken) => {
        let cancelled = false;
        let unlistenFn: (() => void) | undefined;
        void listen<{ content: string; seq?: number }>('agent-token', (event) => {
          if (cancelled) return;
          const { content, seq } = event.payload;
          if (!content) return;
          if (seq !== undefined) {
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

    await runner.run(initialMessages);

    flushStreamingPaint();
    setAgentStep(0);
    setExecutingTools([]);
    stopRequestedRef.current = false;
    isStreamingRef.current = false;
    setIsStreaming(false);
    setPrepStatus(null);
    // Commit the final assistant text as a single coherent message (per-step
    // text was shown live via the streaming bubble and not persisted mid-run).
    const finalText = streamingContentRef.current.trim();
    if (finalText) {
      const finalMessage: AgentMessage = {
        id: `msg-${Date.now()}-final`,
        role: 'assistant',
        content: streamingContentRef.current,
        createdAt: new Date().toISOString(),
      };
      updateSessionMessages(sessionId, (prev) => [...prev, finalMessage]);
      dbSaveMessage(sessionId, finalMessage);
    }
    streamingContentRef.current = '';
    setStreamingContent('');

  }, [selectedModel, agentMode, getToolExecutor, updateSessionMessages, onEditsUpdate, dbSaveMessage, onFileExplorerRefresh, persistStoppedPartial, onStreamingWriteDone, onFileModified, sessionAutoApproveCommands, approvalMode, enqueueApprovalRequest, scheduleStreamingPaint, flushStreamingPaint]);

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
    const caret = e.target.selectionStart || val.length;
    const trigger = detectMentionTrigger(val, caret);
    setMentionQuery(trigger);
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
      const att = await readAttachmentFile(file);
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

    const messageToSend = overrideMessage ?? input;

    if (!activeSession || !activeSessionId || (!messageToSend.trim() && !effectiveAttachment) || !!pendingApproval || !selectedModel) return;

    // ─── Slash commands (e.g. /lsp, /help) ───
    // Intercept at the top so slash input never reaches the model. Feedback is
    // posted to the active session and persisted like any assistant message.
    const trimmedInput = messageToSend.trim();
    if (trimmedInput.startsWith('/')) {
      const lcCmd = trimmedInput.split(/\s+/, 1)[0].toLowerCase();
      const arg = trimmedInput.split(/\s+/)[1]?.toLowerCase();
      let handled = false;
      let feedbackText = '';
      let newState: boolean | null = null;
      if (lcCmd === '/lsp' || lcCmd === '/lint') {
        handled = true;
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
      } else if (lcCmd === '/help') {
        handled = true;
        feedbackText = 'Available commands:\n  /lsp [on|off|status] — toggle post-edit linter diagnostics\n  /help — show this help';
      }
      const sid = resolveSessionId(activeSessionId);
      const slashMsg: AgentMessage = {
        id: `msg-${Date.now()}-slash`,
        role: 'assistant',
        content: handled ? feedbackText : `Unknown command: ${lcCmd}. Try /help.`,
        createdAt: new Date().toISOString(),
      };
      if (handled && newState !== null) setLspEnabled(newState);
      updateSessionMessages(sid, (prev) => [...prev, slashMsg]);
      dbSaveMessage(sid, slashMsg);
      setInput('');
      const ta = inputRefA3.current;
      if (ta) { ta.style.height = 'auto'; }
      return;
    }

    // Queue message if agent is currently streaming
    if (isStreaming) {
      setQueuedMessages((prev) => [...prev, messageToSend.trim()]);
      setInput('');
      const ta = inputRefA3.current;
      if (ta) { ta.style.height = 'auto'; }
      return;
    }

    // Phase 2: Prevent concurrent agent loops via run lock
    if (runLockRef.current) return;

    // P0: show streaming UI immediately so prep never looks like a dead hang.
    isStreamingRef.current = true;
    setIsStreaming(true);
    setPrepStatus('preparing');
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

    // Reset session auto-approve on a new user request
    setSessionAutoApproveCommands(false);

    let targetSessionId = resolveSessionId(activeSessionId);
    let localMessages = activeMessages;

    const userMessage: AgentMessage = {
      id: `msg-${Date.now()}`,
      role: 'user',
      content: effectiveAttachment ? `[Attached: ${effectiveAttachment.name}]\n\n${messageToSend}` : messageToSend,
      attachmentName: effectiveAttachment?.name,
      createdAt: new Date().toISOString(),
    };
    // Remember correction-like user messages for future context.
    const lowerInput = messageToSend.trim().toLowerCase();
    const correctionPrefixes = ['no', 'wrong', 'incorrect', 'fix', 'actually', "don't", 'do not'];
    if (correctionPrefixes.some((prefix) => lowerInput.startsWith(prefix))) {
      updateMemory(workspaceRoot, { content: `User correction: ${messageToSend}`, tags: ['user-correction'] }).catch(() => {});
    }
    // A3: resolve @-mentions to attached file blocks before sending.
    let currentInput = await resolveMentions(messageToSend);
    if (pendingPlanContent) {
      currentInput = currentInput + `\n\n<approved_plan>\n${pendingPlanContent}\n</approved_plan>`;
      setPendingPlanContent(null);
    }
    // Inject a staged file attachment as a dedicated system message (mirrors
    // ChatInterface's approach) so the agent receives the parsed file content
    // in context. The user bubble keeps the `[Attached: NAME]` marker.
    let attachedSystemBlock: string | null = null;
    if (effectiveAttachment) {
      const body = effectiveAttachment.text;
      // Notes from the parser already explain unreadable formats; don't wrap
      // them as if they were full file contents.
      attachedSystemBlock = body.startsWith('[Attachment "')
        ? `The user attached a file named "${effectiveAttachment.name}".\n${body}`
        : `The user has attached a file: "${effectiveAttachment.name}". Here is its full content:\n\n\`\`\`\n${body}\n\`\`\``;
      setAttachment(null);
      pendingAttachmentRef.current = null;
    }
    setInput('');
    {
      const ta = inputRefA3.current;
      if (ta) { ta.style.height = 'auto'; }
    }
    setMentionQuery(null);
    setMentionResults([]);
    stopRequestedRef.current = false;
    abortControllerRef.current = new AbortController();

    // Instant fallback title from the first user message (kept readable but not
    // just the raw first message — compacted to a short, trimmed phrase).
    const autoTitle = compactTitleFallback(currentInput);

    // Lazy create DB session for draft composers (temp-* ids). Real row is only
    // written on first send — same path for controlled (AgentTab) and editor.
    if (targetSessionId.startsWith('temp-')) {
      try {
        const dbSession = await createAgentSession(autoTitle, selectedModel, workspaceRoot);
        const newId = dbSession.id;
        const oldTempId = targetSessionId;

        // Track mapping so any in-flight references to the temp ID still resolve
        sessionIdMapRef.current[oldTempId] = newId;

        // Do the ID swap, title, and message insertion in ONE state update
        setSessions(prev => {
          // Remove any orphaned temp sessions (no messages, not the one being promoted)
          const cleaned = prev.filter(s => !(s.id.startsWith('temp-') && s.messages.length === 0 && s.id !== oldTempId));
          let found = false;
          const next = cleaned.map(s => {
            if (s.id === oldTempId) {
              found = true;
              return { ...s, id: newId, title: autoTitle, messages: [...s.messages, userMessage], lastActiveAt: new Date().toISOString() };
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
          apiKeys: { openai: openAiApiKey || undefined, claude: claudeApiKey || undefined, openrouter: openRouterApiKey || undefined },
          applyTitle: (id, title) => setSessions(prev => prev.map(s => s.id === id ? { ...s, title } : s)),
        });
        // In controlled mode AgentTab persists via onSessionsChange; still
        // save here so attachment_name is not dropped if the parent path lags.
        dbSaveMessage(newId, userMessage);
      } catch (err) {
        console.error('Failed to create db session', err);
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
        if (!isControlled) renameAgentSession(targetSessionId, autoTitle).catch(() => {});
        // Refine the title into a compacted meaning via the hidden `title` agent.
        regenerateCompactTitle({
          sessionId: targetSessionId,
          firstMessage: currentInput,
          modelName: selectedModel,
          apiKeys: { openai: openAiApiKey || undefined, claude: claudeApiKey || undefined, openrouter: openRouterApiKey || undefined },
          applyTitle: (id, title) => setSessions(prev => prev.map(s => s.id === id ? { ...s, title } : s)),
        });
      }
      updateSessionMessages(targetSessionId, (prev) => [...prev, userMessage]);
      dbSaveMessage(targetSessionId, userMessage);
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

    const [
      projectContext,
      projectMemory,
      projectRules,
      skills,
      env,
      mcpSystemMessage,
      pinnedParts,
    ] = await Promise.all([
      getCachedOrLoad('projectContext', workspaceRoot, () => detectProjectContext(workspaceRoot))
        .catch(() => undefined as ProjectContext | undefined),
      getCachedOrLoad('memory', workspaceRoot, () => loadMemory(workspaceRoot))
        .catch(() => ({ entries: [] } as AgentMemory)),
      getCachedOrLoad('rules', workspaceRoot, () => resolveProjectRules(workspaceRoot)),
      getCachedOrLoad('skills', workspaceRoot, () =>
        discoverSkills({ workspaceRoot, patterns: FAST_SKILL_PATTERNS }),
      ).catch(() => [] as Awaited<ReturnType<typeof discoverSkills>>),
      getCachedOrLoad('env', workspaceRoot, () => captureEnvironment(workspaceRoot))
        .catch(() => null),
      buildMcpToolsSystemMessage(),
      Promise.all(
        pinnedFiles.map(async (filePath) => {
          try {
            let content = await readWorkspaceFile(filePath, workspaceRoot);
            if (content.length > MAX_PINNED_FILE_CHARS) {
              content = content.slice(0, MAX_PINNED_FILE_CHARS) + '\n... (truncated)';
            }
            return `<context_file path="${filePath}">\n${content}\n</context_file>`;
          } catch {
            return `<context_file path="${filePath}" error="unreadable" />`;
          }
        }),
      ),
    ]);

    const projectContextStr = projectContext ? buildProjectContextPrompt(projectContext) : '';
    const projectMemoryStr = formatMemoryBlock(projectMemory);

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
      ? `<pinned_context_files>\n${pinnedParts.join('\n\n')}\n</pinned_context_files>`
      : '';

    const enabledSkills = (disabledSkillIds && disabledSkillIds.length > 0)
      ? skills.filter((s) => !disabledSkillIds.includes(s.id))
      : skills;
    getToolExecutor(activeSessionId).setAvailableSkills(enabledSkills);
    const skillCatalog = formatSkillDefinitions(enabledSkills);

    const envBlock = env ? '\n\n' + buildEnvBlock(env) : '';

    const workspaceInfo = `Current workspace: ${workspaceRoot}${envBlock}${projectContextStr ? '\n' + projectContextStr : ''}${fileTreeStr}${codebaseMapStr ? '\n\n' + codebaseMapStr : ''}${projectMemoryStr ? '\n\n' + projectMemoryStr : ''}${rulesBlock ? '\n\n' + rulesBlock : ''}${contextFilesBlock ? '\n\n' + contextFilesBlock : ''}${skillCatalog ? '\n\n' + skillCatalog : ''}`;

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

    // ─── Small model fix: merge system messages and omit verbose tool text ───
    // Small models (3B/7B) parrot natural-language tool descriptions from
    // buildToolsSystemMessage() instead of calling tools. Rely on the native
    // 'tools' field (llama-server formats them via the chat template) and
    // the frontend text-recovery parsers instead. Large models keep the
    // original separate-system-message behaviour completely unchanged.
    const isPlanMode = agentMode === 'plan';
    const basePrompt = isPlanMode ? PLAN_PROMPT : getSystemPromptForModel(selectedModel);

    // Rebuild prior turns with full tool structure so multi-turn follow-ups
    // keep tool results (not just cleaned assistant text).
    const priorHistory = buildApiChatHistory(localMessages);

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

    // Tag this run's background processes so Stop can terminate them all.
    const runId = (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function')
      ? crypto.randomUUID()
      : `run-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const startExec = toolExecutorsRef.current[targetSessionId];
    if (startExec) startExec.setRunId(runId);
    // Reset phase state machine for the new run; leave "preparing" until model/tools start.
    setAgentPhase(AgentPhase.explore);
    const loopPromise = runAgentLoop(targetSessionId, chatMessages, localMessages);
    runLockRef.current = loopPromise;
    try {
      await loopPromise;
    } finally {
      runLockRef.current = null;
      if (startExec) startExec.setRunId(null);
    }

    // Plan mode: read the plan file the agent wrote, extract title + todos
    // The agent typically writes to plan.md, but may also use names like
    // plan-frontend.md, optimization-plan.md, etc.
    if (agentMode === 'plan') {
      let planContent: string | null = null;

      // Strategy 1: check plan.md first (most common)
      try {
        const content = await readWorkspaceFile('plan.md', workspaceRoot);
        if (content) planContent = content;
      } catch { /* doesn't exist */ }

      // Strategy 2: scan workspace root for any *plan*.md file
      if (!planContent) {
        try {
          const rootFiles = await listWorkspaceFiles(workspaceRoot, workspaceRoot);
          const planFiles = rootFiles
            .filter((f: { is_dir?: boolean; name?: string }) =>
              !f.is_dir &&
              f.name &&
              f.name.toLowerCase().includes('plan') &&
              f.name.endsWith('.md')
            )
            .map((f: { name?: string }) => f.name as string);
          // Try to read the first matching plan file
          for (const pf of planFiles) {
            try {
              const content = await readWorkspaceFile(pf, workspaceRoot);
              if (content) { planContent = content; break; }
            } catch { /* skip */ }
          }
        } catch { /* listing failed */ }
      }

      if (planContent) {
        const titleMatch = planContent.match(/^# (.+)$/m);
        const planTitle = titleMatch ? titleMatch[1].trim() : 'Untitled Plan';
        const parsedPlan = generatePlan(planTitle, planContent);
        currentPlanRef.current = parsedPlan;
        // Render the structured plan for the UI checklist.
        setLatestPlan(formatPlanForDisplay(parsedPlan));
        planNameRef.current = planTitle;
      }
    }
  }, [activeSession, activeSessionId, activeMessages, input, attachment, isStreaming, pendingApproval, selectedModel, agentMode, workspaceRoot, sessions, updateSessionMessages, resolveSessionId, runAgentLoop, dbSaveMessage, activeFilePath, activeSelection, resolveMentions, isControlled, contextFiles, disabledSkillIds, getToolExecutor]);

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
    handleStopRef.current = handleStop;
    stopRequestedRef.current = true;
    isStreamingRef.current = false;
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    setIsStreaming(false);
    setPrepStatus(null);
    flushStreamingPaint();
    streamingContentRef.current = '';
    earlyTokenBufferRef.current = '';
    setStreamingContent('');
    streamSeqRef.current = 0;
    setAgentStep(0);
    setExecutingTools([]);
    setAgentPhase(AgentPhase.explore);
    // Kill all background processes owned by the current run BEFORE resetting
    // state, so the kill request goes out even if the abort tears the loop down.
    if (activeSessionId) {
      const stopExec = toolExecutorsRef.current[activeSessionId];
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
    // Clear plan state so the plan card doesn't reappear after stop
    setLatestPlan(null);
    planNameRef.current = null;
    if (approvalQueueRef.current.length > 0) {
      for (const entry of approvalQueueRef.current) {
        entry.resolve(false);
      }
      approvalQueueRef.current = [];
      setPendingApproval(null);
    }
    stopChatGeneration().catch(() => {});
    if (runLockRef.current) {
      runLockRef.current.catch(() => {}).then(() => {
        if (activeSessionId) {
          const exec = toolExecutorsRef.current[activeSessionId];
          if (exec) {
            exec.rollbackStep().then((reverted) => {
              if (reverted > 0) {
                onEditsUpdate(exec.getPendingEdits());
                onFileExplorerRefresh();
              }
            }).catch(() => {});
          }
          persistStoppedPartial(activeSessionId);
        }
      });
      runLockRef.current = null;
    } else if (activeSessionId) {
      persistStoppedPartial(activeSessionId);
    }

    // Flush queued messages — send the first one after a brief delay
    // to let the stop request settle.
    if (queuedMessages.length > 0) {
      const nextMsg = queuedMessages[0];
      setQueuedMessages((prev) => prev.slice(1));
      setInput(nextMsg);
      setTimeout(() => { handleSendRef.current?.(); }, 200);
    }
  }, [activeSessionId, persistStoppedPartial, onEditsUpdate, onFileExplorerRefresh, queuedMessages, flushStreamingPaint]);

  const handleAcceptEdit = useCallback(
    (id: string) => {
      onAcceptEdit(id);
      setShowDiff(null);
      setShowAcceptMenu(false);
    },
    [onAcceptEdit]
  );

  const handleRejectEdit = useCallback(
    (id: string) => {
      onRejectEdit(id);
      setShowDiff(null);
      setShowAcceptMenu(false);
    },
    [onRejectEdit]
  );

  // Hunk-level accept/reject stubs: for now treat a hunk action as a whole-edit
  // action. Partial application is out of scope for this step.
  const handleAcceptHunk = useCallback(
    (editId: string, _hunkIndex: number) => {
      onAcceptEdit(editId);
      setShowAcceptMenu(false);
    },
    [onAcceptEdit]
  );

  const handleRejectHunk = useCallback(
    (editId: string, _hunkIndex: number) => {
      onRejectEdit(editId);
      setShowAcceptMenu(false);
    },
    [onRejectEdit]
  );

  const activeDiffEdit = useMemo(() => {
    if (!showDiff) return undefined;
    return toolExecutor.getAllEdits().find((e) => e.id === showDiff);
  }, [showDiff, toolExecutor]);

  const pendingEditsList = toolExecutor.getPendingEdits();
  const activePendingIndex = pendingEditsList.findIndex((edit) => edit.id === showDiff);

  const handleAcceptAllEdits = useCallback(async () => {
    const acceptedPaths = pendingEditsList.map((edit) => edit.path);
    await toolExecutor.acceptAllPending();
    onEditsUpdate(toolExecutor.getPendingEdits());
    for (const path of acceptedPaths) {
      onFileModified?.(path);
    }
    onFileExplorerRefresh();
    setShowAcceptMenu(false);
    setShowDiff(null);
  }, [pendingEditsList, toolExecutor, onEditsUpdate, onFileModified, onFileExplorerRefresh]);

  const handleRejectAllEdits = useCallback(async () => {
    const rejectedEdits = pendingEditsList;
    const rejectedPaths = rejectedEdits.map((edit) => edit.path);
    await toolExecutor.rejectAllPending();
    onEditsUpdate(toolExecutor.getPendingEdits());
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
  }, [pendingEditsList, toolExecutor, onEditsUpdate, onFileModified, onFileExplorerRefresh]);

  const handleOpenToolFile = useCallback((path: string, args: Record<string, unknown>) => {
    onFileSelect(path);
    const pendingEditId = typeof args.__pendingEditId === 'string' ? String(args.__pendingEditId) : null;
    if (pendingEditId) {
      setShowDiff(pendingEditId);
    }
  }, [onFileSelect]);

  // Show pending bar if new edits arrive
  const prevPendingCountRef = useRef(0);
  useEffect(() => {
    if (pendingEditsList.length > prevPendingCountRef.current && pendingEditsList.length > 0) {
      if (agentMode === 'auto' || ((autoAcceptEdits || sessionAutoApproveCommands) && agentMode === 'build')) {
        const paths = pendingEditsList.map(e => e.path);
        toolExecutor.acceptAllPending().then(() => {
          onEditsUpdate(toolExecutor.getPendingEdits());
          for (const p of paths) onFileModified?.(p);
          onFileExplorerRefresh();
          setShowDiff(null);
        });
      } else {
        setShowPendingBar(true);
      }
    }
    if (pendingEditsList.length === 0) {
      setShowPendingBar(false);
      setShowAcceptMenu(false);
    }
    prevPendingCountRef.current = pendingEditsList.length;
  }, [pendingEditsList, autoAcceptEdits, sessionAutoApproveCommands, agentMode, toolExecutor, onEditsUpdate, onFileModified, onFileExplorerRefresh]);
  const attachedMentions = Array.from(new Set(Array.from(input.matchAll(/@([^\s"'<>|]+)/g)).map(m => m[1]).filter(p => p.length > 1)));

  // Memoize tool filtering/dedup to avoid re-running the IIFE on every render
  const uniqueExecutingTools = useMemo(() => {
    const realTools = executingTools.filter((t) => t.name !== 'tool' && t.name !== 'attempt_completion');
    const seenKeys = new Set<string>();
    return realTools.filter((t) => {
      const key = getToolDedupKey({ tool: t.name, args: t.args });
      if (seenKeys.has(key)) return false;
      seenKeys.add(key);
      return true;
    });
  }, [executingTools]);

  return (
    <AgentErrorBoundary>
    <div className="flex flex-col h-full bg-[#141413] relative overflow-hidden">
      {!sessionsLoaded ? (
        <div className="flex-1 flex items-center justify-center">
          <img src="/animation-logo.gif" alt="Loading" className="w-16 h-16 object-contain" />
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
            isStreaming={isStreaming}
            streamingSessionIds={isStreaming && activeSessionId ? new Set([activeSessionId]) : undefined}
          />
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
              className="click-scale p-1.5 bg-[#252320] hover:bg-[#2c2a26] rounded-lg text-[#B1ADA1] hover:text-white transition-all"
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
      <div ref={messagesContainerRef} data-testid={TEST_IDS.messagesContainer} className="flex-1 overflow-y-auto overflow-x-hidden px-4 pb-4 pt-14 space-y-6 relative bg-[#141413] min-w-0" style={{ overflowAnchor: 'auto' }}>
        {sessionLoadError ? (
          <div className="flex-1 flex items-center justify-center min-h-[200px]">
            <div className="flex flex-col items-center gap-3 text-center max-w-sm px-4">
              <div className="w-8 h-8 rounded-full bg-[#3a1f1a] flex items-center justify-center text-[#C15F3C]">
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v4m0 4h.01M10.29 3.86l-8.48 14.7A1 1 0 002.71 20h18.58a1 1 0 00.86-1.44l-8.48-14.7a1 1 0 00-1.74 0z" />
                </svg>
              </div>
              <p className="text-sm text-[#d8d3ca]">Couldn&apos;t load this conversation</p>
              <p className="text-[12px] text-[#6c6a64] break-words">{sessionLoadError}</p>
              <button
                onClick={() => {
                  // Re-run the load effect by toggling the error + bumping the
                  // fetched-set so a fresh fetch is allowed.
                  setSessionLoadError(null);
                  sessionLoadErrorRef.current = null;
                  fetchedSessionIdsRef.current.delete(resolveSessionId(activeSessionId));
                  setSessions((prev) => prev.filter((s) => s.id !== resolveSessionId(activeSessionId)));
                }}
                className="click-scale mt-1 px-3 py-1.5 rounded-lg bg-[#C15F3C] hover:bg-[#d06b46] text-white text-[13px] transition-all"
              >
                Retry
              </button>
            </div>
          </div>
        ) : isLoadingSession ? (
          <div className="flex-1 flex items-center justify-center min-h-[200px]">
            <div className="flex flex-col items-center gap-3 text-[#6c6a64]">
              <div className="w-6 h-6 border-2 border-[#C15F3C] border-t-transparent rounded-full animate-spin" />
              <p className="text-sm">Loading conversation…</p>
            </div>
          </div>
        ) : activeMessages.length === 0 && !isStreaming ? (
          <div className="flex-1 flex flex-col items-center justify-center min-h-[200px] px-6">
            <h2 className="font-display text-[clamp(36px,5vw,52px)] text-center text-[#e8e4dc] leading-[0.95] tracking-[-0.035em] mb-3 select-none" style={{ fontWeight: 400 }}>
              OPENLLM
              <br />
              <span className="text-[#C15F3C]">STUDIO</span>
            </h2>
            <p className="text-center text-[13px] text-[#6c6a64] max-w-[360px] leading-relaxed">
              Type a task to start. This draft is not saved until you send a message.
            </p>
          </div>
        ) : null}

        {activeMessages.map((msg) => {
          // Live messages (sent/streamed after the session is active) animate
          // in; pre-existing backlog stays static so loading a chat doesn't
          // jitter as every bubble replays the rise-in animation at once.
          const isSettled = settledIdsRef.current[activeResolvedId]?.has(msg.id);
          const attachmentLabel = resolveAttachmentName(msg);
          const userBody = stripAttachmentMarker(msg.content) || (attachmentLabel ? '' : msg.content);
          return (
          <div key={msg.id} data-testid={msg.role === 'user' ? TEST_IDS.messageUser : TEST_IDS.messageAssistant} className={isSettled ? '' : 'animate-rise-in'}>
            {msg.role === 'user' ? (
              <div className="flex justify-end mb-0.5">
                <div className="flex flex-col items-end max-w-[85%]">
                  {attachmentLabel && (
                    <div className="mb-1.5">
                      <AttachmentCard name={attachmentLabel} />
                    </div>
                  )}
                  {userBody ? (
                    <div className="max-w-full rounded-2xl rounded-br-sm px-3.5 py-2 bg-[#C15F3C] text-white text-[13px] leading-relaxed select-text whitespace-pre-wrap break-words shadow-[0_8px_22px_-8px_rgba(193,95,60,0.55)]">
                      {userBody}
                    </div>
                  ) : null}
                </div>
              </div>
            ) : msg.role === 'tool' ? (
              <div data-testid={TEST_IDS.toolResultCard} className="text-[11px] text-[#a09d96] px-2 py-1 bg-[#1a1a18] rounded-md border border-[rgba(250,249,245,0.07)]">
                <span className="font-medium text-[#B1ADA1]">Tool result:</span> {msg.content.slice(0, 200)}{msg.content.length > 200 ? '…' : ''}
              </div>
            ) : (
              <div className="group relative">
                {msg.content && (
                  <div className="text-[#e8e4dc] text-[13px] leading-relaxed select-text">
                    <MarkdownContent content={stripToolCallsFromText(msg.content)} />
                  </div>
                )}
                {(msg.pendingEdits && msg.pendingEdits.length > 0) && (
                  <FileEditSummaryCard
                    edits={msg.pendingEdits.map((e) => ({ path: e.path, added: e.addedLines, removed: e.removedLines }))}
                    onUndo={() => { /* Undo is handled per-edit by the pending edits panel */ }}
                    onReview={() => { setShowDiff(msg.pendingEdits![0].id); }}
                  />
                )}
                {msg.editSummary && (
                  <FileEditSummaryCard
                    edits={[{ path: msg.editSummary.path, added: msg.editSummary.added, removed: msg.editSummary.removed }]}
                  />
                )}
                {msg.toolResults && msg.toolResults.length > 0 && (
                  <div className="space-y-1 mt-1">
                    {msg.toolResults.map((tr) =>
                      tr.toolName === 'run_command' ? (
                        <CommandRunCard
                          key={tr.toolCallId}
                          command={String(tr.args?.command || '')}
                          workspaceRoot={workspaceRoot}
                          status={tr.content.trimStart().startsWith('Error') || tr.content.includes('skipped') ? 'failed' : 'completed'}
                          output={tr.content}
                          onSelect={() => handleOpenToolFile(String(tr.args?.command || ''), tr.args || {})}
                          defaultCollapsed={true}
                        />
                      ) : tr.toolName === 'todowrite' ? (
                        <PlanTodoCard
                          key={tr.toolCallId}
                          rawArgs={tr.args || {}}
                          status="completed"
                          resultContent={tr.content}
                          onClick={() => onOpenInspectorView?.({ type: 'tasks' })}
                        />
                      ) : tr.toolName === 'generate_plan' || tr.toolName === 'update_plan' ? (
                        <PlanMarkdownCard
                          key={tr.toolCallId}
                          content={tr.content}
                          onClick={() => onOpenInspectorView?.({ type: 'plan' })}
                        />
                      ) : (
                        <UnifiedToolCard
                          key={tr.toolCallId}
                          toolName={tr.toolName}
                          args={tr.args || {}}
                          status="completed"
                          resultContent={tr.content}
                          onOpenFile={handleOpenToolFile}
                          onSelect={handleOpenToolFile}
                          defaultCollapsed={true}
                        />
                      )
                    )}
                  </div>
                )}
                <div className="absolute top-0 right-0 opacity-0 group-hover:opacity-100 transition-opacity">
                  <button
                    className="p-1 rounded hover:bg-[rgba(250,249,245,0.06)] text-[#8a8a8a] hover:text-[#faf9f5] transition-colors focus:outline-none"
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


        {/* Plan display removed per user request */}

        {(agentStep > 0 || isStreaming) && (
          <div className="flex items-center gap-1.5 px-1 py-0.5" data-testid={TEST_IDS.stepIndicator}>
            {isStreaming && <Spinner className="w-3 h-3 text-[#C15F3C]" />}
            <span className="text-[10px] text-[#C15F3C] font-medium">
              {prepStatus === 'preparing'
                ? 'Preparing context…'
                : streamingContent
                  ? 'Thinking'
                  : (PHASE_LABELS[agentPhase] || 'Thinking')}
            </span>
            {agentStuck && (
              <span
                className="text-[9px] font-semibold text-[#f59e0b] bg-[rgba(245,158,11,0.12)] border border-[rgba(245,158,11,0.35)] rounded px-1.5 py-0.5"
                title="Agent appears stuck — a recovery strategy prompt has been injected."
                data-testid="agent-stuck-badge"
              >
                ⚠ Stuck
              </span>
            )}
            <span className={agentStuck ? 'text-[9px] text-[#f59e0b] font-semibold' : 'text-[9px] text-[#6c6a64] font-mono ml-1'}>
              {agentStuck ? 'Stuck' : ''}
            </span>
          </div>
        )}

        {isStreaming && (
          <div className="space-y-1" data-testid="agent-streaming">
            {streamingContent ? (
              <div className="text-[#e8e4dc] text-[13px] leading-relaxed select-text">
                <MarkdownContent content={stripToolCallsFromText(streamingContent)} />
              </div>
            ) : executingTools.length === 0 ? (
              <div data-testid={TEST_IDS.thinkingIndicator}>
                <ThinkingIndicator />
              </div>
            ) : null}
          </div>
        )}

        {/* Live executing tool cards — always visible while tools are active so approved commands don't vanish while the runner is between model turns. */}
        {uniqueExecutingTools.length > 0 && (
          <div className="space-y-1 pl-1" data-testid="agent-executing-tools">
            {uniqueExecutingTools.map((tool) => (
                <div key={tool.id} data-testid={TEST_IDS.toolExecutionCard}>
                  {tool.name === '__pending__' ? (
                  <div className="flex items-center gap-2 px-3 py-2 bg-[#1f1e1b] border border-[rgba(250,249,245,0.10)] rounded-lg">
                    <Spinner className="w-3 h-3 text-[#C15F3C]" />
                    <span className="text-[11px] text-[#8FA1B8]">Preparing tool call…</span>
                  </div>
                ) : tool.name === 'run_command' ? (
                  <CommandRunCard
                    command={String(tool.args.command || '')}
                    workspaceRoot={workspaceRoot}
                    status={tool.status}
                    output={tool.output}
                    elapsedSecs={tool.elapsedSecs}
                    isPendingApproval={!!pendingApproval && !pendingApproval.request.command?.startsWith('__') && tool.status === 'pending' && String(tool.args.command || '') === pendingApproval.request.command}
                    onRun={() => resolveApproval(true)}
                    onSkip={() => resolveApproval(false)}
                    onAutoApproveSession={() => {
                      setSessionAutoApproveCommands(true);
                      resolveApproval(true);
                    }}
                    onSelect={() => handleOpenToolFile(String(tool.args.command || ''), tool.args)}
                  />
                ) : tool.name === 'todowrite' ? (
                  <PlanTodoCard rawArgs={tool.args} status={tool.status} onClick={() => onOpenInspectorView?.({ type: 'tasks' })} />
                ) : tool.name === 'generate_plan' || tool.name === 'update_plan' ? (
                  <PlanMarkdownCard 
                    content={String(tool.output || tool.args.content || tool.args.plan || 'Generating plan...')} 
                    onClick={() => onOpenInspectorView?.({ type: 'plan' })}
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
              onAllow={() => resolveApproval(true)}
              onDeny={() => resolveApproval(false)}
              onAutoApproveSession={sessionAutoApproveCommands ? undefined : () => {
                setSessionAutoApproveCommands(true);
                resolveApproval(true);
              }}
            />
          </div>
        )}

        <div ref={messagesEndRef} />

        {/* Jump-to-latest pill — appears only when the user has scrolled up
            from the bottom while content is being added. Clicking re-arms
            sticky-bottom scrolling so subsequent tokens follow the latest.
            Hidden at conversation start before any manual scroll. */}
        {!isAtBottom && hasManuallyScrolledRef.current && (
          <button
            data-testid={TEST_IDS.jumpToLatest}
            onClick={jumpToLatest}
            className="click-scale sticky bottom-2 left-1/2 -translate-x-1/2 flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-[#1f1e1b] border border-[#C15F3C]/40 text-[11px] text-[#e8e4dc] hover:border-[#C15F3C] hover:bg-[#252320] transition-all shadow-lg shadow-black/40 z-10 mx-auto"
            style={{ width: 'fit-content', display: 'flex' }}
            title="Jump to latest"
          >
            <svg className="w-3 h-3 text-[#C15F3C]" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M19 14l-7 7m0 0l-7-7m7 7V3" />
            </svg>
            <span>Jump to latest</span>
          </button>
        )}
      </div>

      {/* Pending edit review bar */}
      {pendingEditsList.length > 0 && (
        <div className="border-t border-[rgba(250,249,245,0.07)] bg-[#1a1a18] shrink-0" data-testid={TEST_IDS.pendingBar}>
          <div className="flex items-center gap-2 px-3 py-1.5">
            <button
              data-testid="agent-toggle-pending-bar"
              onClick={() => setShowPendingBar(!showPendingBar)}
              className="click-scale flex items-center gap-1.5 text-[11px] font-medium text-[#D4A843] hover:text-[#E0C060] transition-colors"
            >
              <svg className={`w-3 h-3 transition-transform ${showPendingBar ? 'rotate-180' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
              </svg>
              <span>
                {pendingEditsList.length} pending edit{pendingEditsList.length !== 1 ? 's' : ''}
              </span>
            </button>
            {pendingEditsList.length > 0 && (
              <button
                onClick={() => setShowDiff((current) => current || pendingEditsList[0].id)}
                className="click-scale text-[11px] text-[#8FA1B8] hover:text-white transition-colors truncate max-w-[220px]"
                title={pendingEditsList[activePendingIndex >= 0 ? activePendingIndex : 0]?.path}
              >
                {(() => {
                  const currentEdit = pendingEditsList[activePendingIndex >= 0 ? activePendingIndex : 0];
                  const fileName = currentEdit?.path.split(/[\\/]/).pop() || currentEdit?.path || '';
                  return fileName ? `Reviewing ${fileName}` : '';
                })()}
              </button>
            )}
            <div className="flex-1" />
            {pendingEditsList.length > 1 && (
              <div className="flex items-center gap-1">
                <button
                  onClick={() => {
                    const currentIndex = activePendingIndex >= 0 ? activePendingIndex : 0;
                    const nextIndex = (currentIndex - 1 + pendingEditsList.length) % pendingEditsList.length;
                    setShowDiff(pendingEditsList[nextIndex].id);
                  }}
                  className="click-scale p-1 rounded-md text-[#B1ADA1] hover:text-white hover:bg-[#252320] transition-all"
                  title="Previous pending file"
                >
                  <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
                  </svg>
                </button>
                <button
                  onClick={() => {
                    const currentIndex = activePendingIndex >= 0 ? activePendingIndex : -1;
                    const nextIndex = (currentIndex + 1) % pendingEditsList.length;
                    setShowDiff(pendingEditsList[nextIndex].id);
                  }}
                  className="click-scale p-1 rounded-md text-[#B1ADA1] hover:text-white hover:bg-[#252320] transition-all"
                  title="Next pending file"
                >
                  <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
                  </svg>
                </button>
              </div>
            )}
            <button
              data-testid={TEST_IDS.rejectAllBtn}
              onClick={handleRejectAllEdits}
              className="click-scale px-2.5 py-1 rounded-md text-[10px] font-medium bg-[#252320] text-[#e8e4dc] hover:bg-[#383838] transition-all"
              title="Reject all pending edits"
            >
              Reject all
            </button>
            <button
              data-testid={TEST_IDS.acceptAllBtn}
              onClick={handleAcceptAllEdits}
              className="click-scale px-3 py-1 rounded-md text-[10px] font-medium bg-[#1976D2] hover:bg-[#1667b6] text-white transition-all shadow-md"
              title="Accept all pending edits"
            >
              Accept all
            </button>
          </div>

          {showPendingBar && (
            <div className="max-h-[320px] overflow-hidden">
              <PendingEditsPanel
                edits={pendingEditsList}
                onAccept={handleAcceptEdit}
                onReject={handleRejectEdit}
                onAcceptHunk={handleAcceptHunk}
                onRejectHunk={handleRejectHunk}
              />
            </div>
          )}
        </div>
      )}

      {/* Input — hidden in minimal mode so AgentComposer owns input. */}
      <div className={`px-3 py-3 bg-[#111110] border-t border-[rgba(250,249,245,0.04)] shrink-0 ${minimal ? 'hidden' : ''}`} hidden={minimal}>
        {/* N6 token counter + A4 auto-context chips minimal bar */}
        <ContextStatusBar
          messages={activeMessages}
          activeFilePath={activeFilePath}
          activeSelection={activeSelection}
          modelId={selectedModel}
        />
        {/* A3: @-mention picker dropdown */}
        {mentionQuery !== null && mentionResults.length > 0 && (
          <div className="mb-2 max-h-[180px] overflow-y-auto rounded-lg border border-[#2A303A] bg-[#11161D] shadow-lg">
            {mentionResults.map((suggestion, idx) => (
              <button
                key={`${suggestion.type}:${suggestion.value}`}
                type="button"
                onMouseDown={(e) => { e.preventDefault(); insertMentionAtCaret(suggestion.value); }}
                className={`click-scale w-full text-left px-3 py-1.5 text-[12px] font-mono truncate transition-colors ${
                  idx === mentionIndex ? 'bg-[#1F2A3A] text-[#F2D7CB]' : 'text-[#B1ADA1] hover:bg-[#1A2028]'
                }`}
              >
                <span className="text-[#C15F3C]">@</span>
                {suggestionLabel(suggestion)}
                {suggestion.type !== 'file' && (
                  <span className="ml-2 text-[10px] uppercase tracking-wider text-[#6c6a64]">{suggestion.type}</span>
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
                    className="text-[#6c6a64] hover:text-[#E07070] transition-colors flex-shrink-0"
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
                  const ext = attachment.name.split('.').pop()?.toLowerCase() ?? '';
                  const label = ext.toUpperCase().slice(0, 4) || 'FILE';
                  return (
                    <div className="w-9 h-9 rounded-md bg-[#2a2a2a] flex flex-col items-center justify-center flex-shrink-0">
                      <span className="text-[9px] font-bold text-[#e8e4dc] leading-none">{label}</span>
                    </div>
                  );
                })()}
                <div className="flex flex-col min-w-0">
                  <span className="text-[12px] text-[#e8e4dc] truncate font-medium">
                    {attachment.name}
                  </span>
                  <span className="text-[10px] text-[#8a8a85]">Attached document</span>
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
            <div className="mb-2 px-1 text-[11px] text-[#E07070]">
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
                  }}
                  placeholder={allModelIds.length === 0 ? 'No models available' : isStreaming ? 'Queue a message (agent is working)...' : 'Ask the agent... (@ files/folders/symbols, Shift+Enter for new line)'}
                  disabled={!!pendingApproval || allModelIds.length === 0}
                  rows={1}
                  className="flex-1 bg-transparent text-[13px] text-[#faf9f5] placeholder-[#4a4844] resize-none outline-none border-none focus:ring-0 min-h-[32px] max-h-[140px] leading-relaxed w-full p-0"
                  onInput={(e) => {
                    const target = e.target as HTMLTextAreaElement;
                    target.style.height = 'auto';
                    target.style.height = Math.min(target.scrollHeight, 140) + 'px';
                  }}
                />
              </div>
              {(() => {
                // Show Send when user has typed a message (queuing) or when not streaming.
                // Show Stop only when streaming with empty input.
                const showSend = !isStreaming || input.trim();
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
                    className="w-8 h-8 flex items-center justify-center rounded-xl bg-[#C15F3C] text-white hover:bg-[#A84E2F] disabled:opacity-30 disabled:cursor-not-allowed transition-all duration-150 focus:outline-none disabled:shadow-none shadow-[0_0_12px_rgba(193,95,60,0.2)] ml-2 mb-0.5 flex-shrink-0"
                    title={isStreaming ? 'Queue message' : 'Send'}
                  >
                    <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2.5}>
                      <path strokeLinecap="round" strokeLinejoin="round" d="M5 12h14M12 5l7 7-7 7" />
                    </svg>
                  </button>
                );
              })()}
            </div>

            {/* Controls row — mode and model */}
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
                        { label: 'Build', value: 'build' as const, desc: 'Execute tasks with approval' },
                        { label: 'Auto', value: 'auto' as const, desc: 'Run autonomously' },
                      ].map(({ label, value, desc }) => (
                        <button
                          key={value}
                          type="button"
                          onClick={() => {
                            setAgentMode(value);
                            setModeDropdownOpen(false);
                            if (value === 'auto' && !autoConfirmed) {
                              const ok = window.confirm('Auto mode lets the AI modify files and run commands without asking for permission. Are you sure?');
                              if (ok) setAutoConfirmed(true);
                              else setAgentMode('build');
                            }
                          }}
                          className={`w-full text-left px-3 py-2 hover:bg-[rgba(250,249,245,0.04)] transition-colors focus:outline-none ${
                            agentMode === value ? 'bg-[rgba(193,95,60,0.08)]' : ''
                          }`}
                        >
                          <div className={`text-[12px] ${agentMode === value ? 'text-[#C15F3C]' : 'text-[#e8e4dc]'}`}>{label}</div>
                          <div className="text-[10px] text-[#4a4844] mt-0.5">{desc}</div>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              {/* Right controls */}
              <div className="flex items-center gap-1.5">
                <button
                  onClick={() => setAutoAcceptEdits(!autoAcceptEdits)}
                  className={`flex items-center gap-1.5 px-2 py-1 rounded-md text-[11px] font-medium transition-all duration-300 ${
                    autoAcceptEdits 
                      ? 'text-[#C15F3C] bg-[rgba(193,95,60,0.08)]' 
                      : 'text-[#a09d96] hover:text-[#e8e4dc] hover:bg-[rgba(250,249,245,0.04)]'
                  }`}
                  title="Automatically apply file changes"
                >
                  <div className={`relative w-5 h-3 rounded-full transition-colors duration-300 ${autoAcceptEdits ? 'bg-[#C15F3C]' : 'bg-[#383632]'}`}>
                    <div className={`absolute left-[2px] top-[2px] w-2 h-2 rounded-full bg-white transition-transform duration-300 shadow-sm ${autoAcceptEdits ? 'translate-x-2' : 'translate-x-0'}`} />
                  </div>
                  Auto-apply
                </button>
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
                    <svg className={`w-3 h-3 text-[#4a4844] transition-transform duration-150 ${modelDropdownOpen ? 'rotate-180' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.75}>
                      <path strokeLinecap="round" strokeLinejoin="round" d="M6 9l6 6 6-6" />
                    </svg>
                  </button>
                  {modelDropdownOpen && (
                    <div className="absolute right-0 bottom-full mb-1.5 w-56 max-h-72 overflow-auto bg-[#141413] border border-[rgba(250,249,245,0.10)] rounded-xl shadow-[0_8px_32px_-8px_rgba(0,0,0,0.6)] py-1 z-20 animate-rise-in">
                      {categorizedModels.local.length > 0 && (
                        <div className="px-1.5 py-1">
                          <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-[0.08em] text-[#4a4844]">Local</div>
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
                      {(['openrouter', 'openai', 'claude'] as const).map((provider) =>
                        categorizedModels[provider].length > 0 ? (
                          <div key={provider} className="px-1.5 py-1">
                            <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-[0.08em] text-[#4a4844]">
                              {provider === 'openrouter' ? 'OpenRouter' : provider === 'openai' ? 'OpenAI' : 'Claude'}
                            </div>
                            {categorizedModels[provider].map((model) => (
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
