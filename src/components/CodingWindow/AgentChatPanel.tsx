import React, { useState, useRef, useEffect, useCallback, useMemo, forwardRef, useImperativeHandle } from 'react';
import { listen } from '@tauri-apps/api/event';
import { Streamdown } from 'streamdown';
import { stopChatGeneration } from '../../lib/tauri';
import {
  codingAgentChat,
  readWorkspaceFile,
  listWorkspaceFiles,
  agentLog,
  createAgentSession,
  listAgentSessions,
  getAgentMessages,
  saveAgentMessage,
  renameAgentSession,
  deleteAgentSession,
  type ChatCompletionResult,
} from '../../lib/coding/tauri';
import { loadPermissions, type TrustLevel } from '../../lib/coding/permissions';
import { resolveProjectRules } from '../../lib/coding/rules';
import { discoverSkills, formatSkillDefinitions } from '../../lib/coding/skills';
import { useAppStore } from '../../store/appStore';
import type { CategorizedModels } from '../../hooks/useCloudModels';
import { ToolExecutor } from '../../lib/coding/toolExecutor';
import { parseToolCallsFromResponse, findBalancedEnd } from '../../lib/coding/toolCallParser';
import { getToolsForModel, buildToolsSystemMessage, buildMcpToolsSystemMessage } from '../../lib/coding/tools';
import { detectProjectContext, buildProjectContextPrompt, type ProjectContext } from '../../lib/coding/projectDetector';
import { captureEnvironment, buildEnvBlock } from '../../lib/coding/environment';
import { shouldCompact, compactMessages } from '../../lib/coding/subagents';
import { globSearch, lspDocumentSymbols } from '../../lib/coding/tauri';
import { getOrBuildCodebaseIndex, formatCodebaseMap, clearCodebaseIndexCache } from '../../lib/coding/codebaseIndex';
import { AgentPhase, PHASE_LABELS } from '../../lib/coding/agentState';
import { packAgentContext } from '../../lib/coding/contextPacker';
import { generatePlan, executePlan, type AgentPlan } from '../../lib/coding/planner';
import { inferModelTier } from '../../lib/coding/modelTiers';
import { loadMemory, updateMemory, formatMemoryBlock, type AgentMemory } from '../../lib/coding/memory';
import type { PendingEdit, AgentMessage, ChatSession, ToolCallResult } from '../../lib/coding/types';
import { FileIcon } from '../../lib/coding/fileIcons';
import { cn } from '../../lib/utils';
import { DiffViewer } from './DiffViewer';
import { ChatSessionTabs } from './ChatSessionTabs';
import { AgentErrorBoundary } from './AgentErrorBoundary';

export type AgentMode = 'plan' | 'build' | 'auto';

export interface AgentChatPanelHandle {
  acceptEdit: (id: string) => Promise<void>;
  rejectEdit: (id: string) => Promise<void>;
  acceptAllEdits: () => Promise<void>;
  rejectAllEdits: () => Promise<void>;
  sendMessage: (message: string) => void;
  stop: () => void;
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
  /** Called when the user changes mode from inside the panel. */
  onAgentModeChange?: (mode: AgentMode) => void;
  /** Called when the agent starts or stops running. */
  onRunningChange?: (running: boolean) => void;
}

import {
  MAX_AGENT_STEPS,
  PLAN_PROMPT,
  MAX_PLAN_STEPS,
  ACTION_HINT_PROMPT,
  MAX_TEXT_RETRIES,
  REREAD_COOLDOWN_STEPS,
  FAILED_EDIT_THRESHOLD,
  STUCK_RECOVERY_PROMPT,
} from '../../lib/coding/agentConstants';
import { getSystemPromptForModel } from '../../lib/coding/prompts';
import { computeStuckScore, STUCK_RECOVERY_COOLDOWN_STEPS } from '../../lib/coding/stuckDetection';
import { PlanTodoCard } from './PlanTodoCard';

/** Convert a planner plan into a checklist the PlanTodoCard can render. */
function formatPlanForDisplay(plan: AgentPlan): string {
  const title = `# Plan: ${plan.goal}\n`;
  const items = plan.steps
    .map((s) => `${s.number}. [${s.status === 'done' ? 'x' : ' '}] ${s.description}`)
    .join('\n');
  return `${title}${items}`;
}

/** Strip fenced code blocks from a summary — keeps inline code. */
function stripFencedCodeBlocks(content: string): string {
  // Remove ```lang\n...\n``` fences but preserve surrounding text
  return content.replace(/```[\w-]*\n[\s\S]*?\n```/g, '').replace(/\n{3,}/g, '\n\n').trim();
}

// Throttle streaming parse to avoid re-parsing full text on every token
const MIN_PARSE_INTERVAL = 50; // ms — skip parse if less time has elapsed
const MIN_PARSE_DELTA = 30; // chars — skip parse if fewer new chars added

/** N6: live token counter + A4: auto-context chips. Sits above the chat input. */
/** Context bar showing real token usage, always visible in the message area. */
function ContextBar({ token: TokenEl }: { token: React.ReactNode }) {
  return (
    <div className="mt-2">
      {TokenEl}
    </div>
  );
}

function ContextToken({ activeMessages }: { activeMessages: AgentMessage[] }) {
  const tokens = useMemo(() => {
    let total = 0;
    for (const m of activeMessages) {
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
  }, [activeMessages]);

  const budget = 200000;
  const pct = Math.min(100, Math.round((tokens / budget) * 100));
  const danger = pct >= 85;
  const warn = pct >= 70 && !danger;
  const barColor = danger ? 'bg-[#E07070]' : warn ? 'bg-[#D4A843]' : 'bg-[#5a9a6e]';

  return (
    <div>
      <div className="flex items-center justify-between text-[9px] text-[#6c6a64] font-mono mb-1">
        <span>Context: ~{tokens.toLocaleString()} / 200K tokens</span>
        <span className={danger ? 'text-[#E07070]' : warn ? 'text-[#D4A843]' : ''}>{pct}%</span>
      </div>
      <div className="w-full h-1 bg-[#1a1a18] rounded-full overflow-hidden">
        <div
          className={`h-full rounded-full transition-all duration-500 ${barColor}`}
          style={{ width: `${pct}%` }}
        />
      </div>
    </div>
  );
}

function ContextStatusBar({
  messages,
  activeFilePath,
  activeSelection,
}: {
  messages: AgentMessage[];
  activeFilePath?: string | null;
  activeSelection?: string | null;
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

  const budget = 200000;
  const pct = Math.min(100, Math.round((tokens / budget) * 100));
  const danger = pct >= 85;
  const warn = pct >= 70 && !danger;
  const tokenColor = danger ? 'text-[#E07070]' : warn ? 'text-[#D4A843]' : 'text-[#6c6a64]';
  const selBytes = activeSelection ? activeSelection.length : 0;

  return (
    <div className="flex items-center gap-2 flex-wrap text-[10px]">
      {activeFilePath && (
        <span className="px-1.5 py-0.5 rounded bg-[#1A2028]/60 border border-[#2A303A]/60 text-[#B1ADA1] flex items-center gap-1">
          <span className="text-[#C15F3C]">@</span>
          <span className="truncate max-w-[90px]">{activeFilePath.split(/[\\/]/).pop()}</span>
        </span>
      )}
      {selBytes > 0 && (
        <span className="px-1.5 py-0.5 rounded bg-[#1A2028]/60 border border-[#2A303A]/60 text-[#B1ADA1]">
          sel {selBytes}b
        </span>
      )}
      <span className={`ml-auto font-mono ${tokenColor}`} title="Estimated context tokens">
        {tokens.toLocaleString()} / {budget.toLocaleString()}
      </span>
    </div>
  );
}

function ThinkingIndicator() {
  return (
    <div className="flex items-center gap-2.5 px-3 py-1.5 rounded-full bg-white/5 border border-white/10 w-fit backdrop-blur-sm shadow-sm animate-pulse mb-2 mt-1">
      <div className="relative flex items-center justify-center w-3 h-3">
        <span className="absolute inline-flex h-full w-full rounded-full bg-[#C15F3C] opacity-40 animate-ping"></span>
        <span className="relative inline-flex rounded-full h-1.5 w-1.5 bg-[#C15F3C]"></span>
      </div>
      <span className="text-[12px] text-[#e8e4dc] font-medium tracking-wide">Thinking...</span>
    </div>
  );
}

/** Inline spinner SVG for tool call cards */
function Spinner({ className = '' }: { className?: string }) {
  return (
    <svg
      className={`animate-spin ${className}`}
      viewBox="0 0 24 24"
      fill="none"
    >
      <circle cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3" strokeOpacity="0.2" />
      <path d="M12 2a10 10 0 0 1 10 10" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
    </svg>
  );
}

interface ParsedToolCall {
  tool: string;
  fileName: string;
  action: string;
  description: string;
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

/** Extract tool call info from a raw tool_call JSON block */
function parseToolCallInfo(raw: string): ParsedToolCall | null {
  const buildInfo = (toolName: string, args: Record<string, string>): ParsedToolCall => {
    const path: string = args.path || args.file || args.old_path || '';
    const fileName = path ? (path.split(/[\\/]/).pop() || path) : '';
    const desc: string = args.description || '';

    const actionMap: Record<string, string> = {
      write_file: 'Creating',
      edit_file: 'Editing',
      read_file: 'Reading',
      search_code: 'Searching',
      list_directory: 'Listing',
      run_command: 'Running',
      create_directory: 'Creating folder',
      delete_path: 'Deleting',
      rename_path: 'Renaming',
    };

    let displayName = fileName;
    if (toolName === 'run_command') {
      displayName = args.command || 'command';
    } else if (toolName === 'search_code') {
      displayName = args.query || 'code';
    } else if (toolName === 'create_directory') {
      displayName = path || args.name || 'folder';
    } else if (!displayName) {
      displayName = toolName;
    }

    return {
      tool: toolName,
      fileName: displayName,
      action: actionMap[toolName] || 'Working',
      description: desc || (toolName === 'run_command' ? args.command || '' : ''),
    };
  };

  try {
    const parsed = JSON.parse(raw.trim());
    if (!parsed) return null;

    const toolName: string = (parsed.name || parsed.tool || '') as string;
    const args = (parsed.arguments || parsed.args || parsed.parameters || {}) as Record<string, string>;
    return buildInfo(toolName, args);
  } catch {
    const toolName = raw.match(/["'](?:name|tool)["']\s*:\s*["']([^"']+)/)?.[1]
      || raw.match(/\b(read_file|write_file|edit_file|create_directory|list_directory|search_code|run_command|delete_path|rename_path)\b/)?.[1]
      || '';
    if (!toolName) return null;
    const args: Record<string, string> = {};
    for (const key of ['path', 'file', 'old_path', 'new_path', 'command', 'query', 'description']) {
      const match = raw.match(new RegExp(`["']${key}["']\\s*:\\s*["']([^"']*)`));
      if (match) args[key] = match[1];
    }
    return buildInfo(toolName, args);
  }
}

interface ContentSegment {
  type: 'text' | 'tool_call' | 'partial_tool_call';
  content: string;
  toolCall?: ParsedToolCall;
}

/** Split raw streaming / message text into text segments and tool-call card segments.
 *  Covers: XML tags, fenced blocks, AND bare JSON objects that local models emit. */
function splitContentSegments(text: string): ContentSegment[] {
  const segments: ContentSegment[] = [];
  const fencedRegex = /(?:<tool_call>([\s\S]*?)<\/tool_call>|\`\`\`(?:tool_call|json)\n([\s\S]*?)\n\`\`\`)/g;
  // Match ANY tool name, not just KNOWN_TOOLS, to prevent typos from leaking raw JSON
  const bareStartRegex = /\{\s*"(?:name|tool)"\s*:\s*"([a-zA-Z0-9_-]+)"/;
  const toolRanges: Array<{ start: number; end: number; raw: string; complete: boolean }> = [];
  let fencedMatch: RegExpExecArray | null;
  while ((fencedMatch = fencedRegex.exec(text)) !== null) {
    const raw = fencedMatch[1] || fencedMatch[2];
    toolRanges.push({ start: fencedMatch.index, end: fencedRegex.lastIndex, raw, complete: true });
  }
  let searchFrom = 0;
  while (true) {
    const slice = text.slice(searchFrom);
    const match = slice.match(bareStartRegex);
    if (!match || match.index === undefined) break;
    const start = searchFrom + match.index;
    const overlaps = toolRanges.some(r => start >= r.start && start < r.end);
    if (overlaps) { searchFrom = start + 1; continue; }
    const end = findBalancedEnd(text, start);
    if (end !== -1) {
      toolRanges.push({ start, end, raw: text.slice(start, end), complete: true });
      searchFrom = end;
    } else {
      toolRanges.push({ start, end: text.length, raw: text.slice(start), complete: false });
      searchFrom = text.length;
    }
  }
  toolRanges.sort((a, b) => a.start - b.start);
  let lastIndex = 0;
  for (const range of toolRanges) {
    if (range.start > lastIndex) {
      const before = text.slice(lastIndex, range.start).trim();
      if (before) segments.push({ type: 'text', content: before });
    }
    const info = parseToolCallInfo(range.raw);
    segments.push({
      type: range.complete ? 'tool_call' : 'partial_tool_call',
      content: range.raw,
      toolCall: info || { tool: 'unknown', fileName: range.complete ? 'Tool Call' : 'Processing...', action: 'Running', description: '' },
    });
    lastIndex = range.end;
  }
  if (lastIndex < text.length) {
    const remaining = text.slice(lastIndex).trimStart();
    if (remaining) {
      // Predictive hiding: if the remaining text looks like the very beginning
      // of a bare JSON tool call, hide it as a partial call to prevent UI flicker.
      // This matches prefixes like '{', '{"name"', '{\n  "name": "wr'
      const isPredictiveTool = /^\{\s*(?:"[a-zA-Z0-9_]*"?(?:\s*:\s*)?(?:"[a-zA-Z0-9_]*"?)?)?$/.test(remaining);
      if (isPredictiveTool) {
        segments.push({
          type: 'partial_tool_call',
          content: remaining,
          toolCall: { tool: 'unknown', fileName: 'Processing...', action: 'Running', description: '' }
        });
      } else {
        segments.push({ type: 'text', content: remaining });
      }
    }
  }
  return segments;
}


/** Unified tool card — used both during live execution and in chat history.
 *  Shows ONE card per tool call with filename, action, and line info.
 *  No separate "processing" / "done" boxes — just one card that transitions. */
function UnifiedToolCard({
  toolName,
  args,
  status,
  resultContent,
  onOpenFile,
}: {
  toolName: string;
  args: Record<string, unknown>;
  status: 'pending' | 'executing' | 'completed' | 'failed';
  resultContent?: string;
  onOpenFile?: (path: string, args: Record<string, unknown>) => void;
}) {
  const actionMap: Record<string, { active: string; past: string }> = {
    read_file: { active: 'Reading', past: 'Read' },
    write_file: { active: 'Creating', past: 'Created' },
    edit_file: { active: 'Editing', past: 'Edited' },
    list_directory: { active: 'Listing', past: 'Listed' },
    search_code: { active: 'Searching', past: 'Searched' },
    run_command: { active: 'Running', past: 'Ran' },
    create_directory: { active: 'Creating folder', past: 'Created folder' },
    delete_path: { active: 'Deleting', past: 'Deleted' },
    rename_path: { active: 'Renaming', past: 'Renamed' },
  };
  const actionInfo = actionMap[toolName] || { active: 'Working', past: 'Done' };

  // Extract path/filename from args (handles both parsed and raw streaming args)
  const rawArgs = (args.__raw as string | undefined) || '';
  const extractFromRaw = (key: string): string => {
    const re = new RegExp(`["']${key}["']\\s*:\\s*["']([^"']*)`);
    const m = rawArgs.match(re);
    return m ? m[1] : '';
  };
  const pathKeys = ['TargetFile', 'path', 'file', 'file_path', 'filepath', 'filename', 'target_file', 'old_path', 'source', 'AbsolutePath', 'SearchPath', 'DirectoryPath'];
  
  let path = '';
  for (const k of pathKeys) {
    const v = extractFromRaw(k);
    if (v) { path = v; break; }
  }
  if (!path) {
    for (const k of pathKeys) {
      const v = args[k];
      if (typeof v === 'string' && v) { path = v; break; }
    }
  }

  const command = (args.command as string) || extractFromRaw('command') || '';
  const query = (args.query as string) || extractFromRaw('query') || '';
  
  // Clean string and handle double backslashes correctly (e.g. C:\\Users)
  const cleanedPath = typeof path === 'string' ? path.replace(/^[{[\s"'`]+|[}\]\s"'`]+$/g, '').replace(/\\\\/g, '\\').replace(/^[/\\]+/, '') : '';
  const isFileTool = ['write_file', 'edit_file', 'read_file', 'delete_path', 'rename_path', 'apply_patch'].includes(toolName);
  const pathParts = cleanedPath.split(/[\\/]+/).filter(Boolean);
  const fileName = pathParts.length > 0 
    ? pathParts[pathParts.length - 1] 
    : isFileTool
      ? (status === 'pending' || status === 'executing' ? 'file...' : 'file')
      : command || query || (status === 'pending' || status === 'executing' ? '...' : toolName);

  // Auto-detect error/pending from result content
  const effectiveFailed = status === 'failed' || 
    (status === 'completed' && resultContent && (
      resultContent.trimStart().startsWith('Error') ||
      resultContent.includes('Error:')
    ));

  const isDone = status === 'completed' && !effectiveFailed;
  const isFailed = effectiveFailed;
  const isInProgress = status === 'pending' || status === 'executing';
  const statusColor = isFailed ? 'text-[#E07070]' : isDone ? 'text-[#7AC090]' : 'text-[#B1ADA1]';

  // Prefer exact diff stats captured by the executor once the edit is computed.
  const totalLineMatch = resultContent?.match(/\((\d+)\s+lines\)/i);
  const totalLines = totalLineMatch ? Number(totalLineMatch[1]) : null;
  let lineBadge: string | null = null;
  const diffAdded = typeof args.__diffAdded === 'number' ? (args.__diffAdded as number) : null;
  const diffRemoved = typeof args.__diffRemoved === 'number' ? (args.__diffRemoved as number) : null;
  const editKind = typeof args.__editKind === 'string' ? String(args.__editKind) : null;
  if (diffAdded !== null && diffRemoved !== null && editKind === 'edit') {
    lineBadge = `+${diffAdded} -${diffRemoved}`;
  } else if (toolName === 'write_file') {
    if (typeof args.content === 'string') {
      lineBadge = `+${(args.content as string).split('\n').length} -0`;
    } else {
      const contentMatch = rawArgs.match(/"content"\s*:\s*"((?:[^"\\]|\\.)*)/);
      const rawContent = contentMatch ? contentMatch[1] : '';
      const lines = (rawContent.match(/\\n/g) || []).length + (rawContent ? 1 : 0);
      lineBadge = `+${lines} -0`;
    }
  } else if (toolName === 'edit_file') {
    const newStr = (args.replace as string) || extractFromRaw('replace') || '';
    const oldStr = (args.search as string) || extractFromRaw('search') || '';
    const added = newStr ? newStr.split('\n').length : 0;
    const removed = oldStr ? oldStr.split('\n').length : 0;
    lineBadge = `+${added} -${removed}`;
  } else if (toolName === 'read_file' && totalLines !== null) {
    lineBadge = `${totalLines} lines`;
  }

  const displayAction = typeof args.__displayAction === 'string'
    ? String(args.__displayAction)
    : (isDone || isFailed ? actionInfo.past : actionInfo.active);
  const reviewCount = typeof args.__reviewCount === 'number' ? (args.__reviewCount as number) : null;
  const readOffset = typeof args.offset === 'number' ? (args.offset as number) : 1;
  const readLimit = typeof args.limit === 'number' ? (args.limit as number) : null;
  const readStart = readOffset > 0 ? readOffset : 1;
  const readEnd = readLimit !== null
    ? readStart + Math.max(readLimit, 1) - 1
    : totalLines;

  const label = toolName === 'search_code'
    ? `Searched for regex ${query}`
    : `${displayAction} ${fileName}${reviewCount && reviewCount > 1 ? ` (${reviewCount} edits)` : ''}`;

  const handleOpen = cleanedPath && onOpenFile ? (e: React.MouseEvent) => { e.stopPropagation(); onOpenFile(cleanedPath, args); } : undefined;

  return (
    <div
      className={cn(
        'group flex items-center gap-2.5 px-3 py-1.5 rounded-full border shadow-[0_0_0px_transparent] text-[12px] font-mono backdrop-blur-sm transition-all my-1 max-w-full overflow-hidden',
        isFailed && 'bg-red-500/5 border-red-500/30 text-red-300 shadow-[0_0_12px_rgba(224,112,112,0.18)]',
        isDone && 'bg-emerald-500/5 border-emerald-500/30 text-emerald-300 shadow-[0_0_12px_rgba(122,192,144,0.15)]',
        isInProgress && 'bg-amber-500/5 border-amber-500/30 text-amber-200 shadow-[0_0_12px_rgba(212,168,67,0.12)] animate-pulse'
      )}
    >
      <span className="flex-shrink-0">
        {toolName === 'run_command' ? (
          <svg className="w-3.5 h-3.5 text-amber-400" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 10V3L4 14h7v7l9-11h-7z"/></svg>
        ) : toolName === 'search_code' ? (
          <svg className="w-3.5 h-3.5 text-slate-400" fill="none" stroke="currentColor" viewBox="0 0 24 24"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
        ) : toolName === 'list_directory' || toolName === 'create_directory' ? (
          <svg className="w-3.5 h-3.5 text-slate-400" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 7v10a2 2 0 002 2h14a2 2 0 002-2V9a2 2 0 00-2-2h-6l-2-2H5a2 2 0 00-2 2z"/></svg>
        ) : toolName === 'read_file' ? (
          <svg className="w-3.5 h-3.5 text-slate-400" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z"/><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z"/></svg>
        ) : (
          <FileIcon name={fileName} size={14} />
        )}
      </span>
      {handleOpen ? (
        <button
          onClick={handleOpen}
          className={cn('click-scale flex-1 min-w-0 whitespace-nowrap overflow-hidden text-ellipsis text-left hover:underline', statusColor)}
          title={cleanedPath}
        >
          {label}
        </button>
      ) : (
        <span className={cn('flex-1 min-w-0 whitespace-nowrap overflow-hidden text-ellipsis', statusColor)}>
          {label}
        </span>
      )}
      {lineBadge && (
        <span className="text-[10px] bg-black/30 px-1.5 py-0.5 rounded-full whitespace-nowrap flex-shrink-0">
          {lineBadge.split(' ').map((part, i) => (
            <span
              key={i}
              className={cn(
                part.startsWith('+') && 'text-emerald-400',
                part.startsWith('-') && 'text-red-400',
                !part.startsWith('+') && !part.startsWith('-') && 'text-slate-500'
              )}
            >
              {part}
            </span>
          ))}
        </span>
      )}
      {toolName === 'read_file' && readEnd !== null && (
        <span className="text-[10px] bg-black/30 px-1.5 py-0.5 rounded-full whitespace-nowrap text-slate-400 flex-shrink-0">
          L{readStart}-L{readEnd}
        </span>
      )}
      {isInProgress && <Spinner className="w-3 h-3 text-amber-400 ml-1" />}
      {isDone && !isInProgress && <svg className="w-3 h-3 text-emerald-400 ml-1" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" /></svg>}
      {isFailed && !isInProgress && <svg className="w-3 h-3 text-red-400 ml-1" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>}
    </div>
  );
}


/** Command/file-op approval card with Allow / Skip buttons */
function CommandApprovalCard({ command, onAllow, onSkip, onAutoApproveSession }: { command: string; onAllow: () => void; onSkip: () => void; onAutoApproveSession?: () => void }) {
  // Detect file operations vs shell commands for better labels
  const isDelete = command.startsWith('__DELETE__');
  const isRename = command.startsWith('__RENAME__');
  const displayCommand = isDelete
    ? command.slice('__DELETE__'.length)
    : isRename
    ? (() => {
        const rest = command.slice('__RENAME__'.length);
        const sep = rest.indexOf('::');
        if (sep === -1) return rest;
        return `${rest.slice(0, sep)} → ${rest.slice(sep + 2)}`;
      })()
    : command;

  const label = isDelete ? 'Delete' : isRename ? 'Rename' : 'Run';
  const shellLabel = isDelete ? 'file/folder' : isRename ? 'paths' : 'shell';
  const warningColor = isDelete ? 'text-[#E07070]' : 'text-[#D4A843]';

  return (
    <div className="rounded-xl border border-[rgba(250,249,245,0.07)] bg-[#1a1a18] overflow-hidden">
      {/* Header */}
      <div className="flex items-center gap-2 px-3 py-2 border-b border-[rgba(250,249,245,0.07)]">
        <svg className={`w-3.5 h-3.5 ${warningColor}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
          {isDelete ? (
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
          ) : isRename ? (
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 7h12m0 0l-4-4m4 4l-4 4m0 6H4m0 0l4 4m-4-4l4-4" />
          ) : (
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 10V3L4 14h7v7l9-11h-7z" />
          )}
        </svg>
        <span className="text-[11px] text-[#B1ADA1] font-medium">{label}</span>
        <span className={`text-[11px] ${warningColor} font-mono bg-[#2A2510] px-1.5 py-0.5 rounded`}>{shellLabel}</span>
        <span className="text-[11px] text-[#B1ADA1]">{isDelete ? '?' : isRename ? '?' : 'command?'}</span>
      </div>
      {/* Command text */}
      <div className="px-3 py-2 bg-[#141413]">
        <code className="text-[11px] text-[#e8e4dc] font-mono">{displayCommand}</code>
      </div>
      {/* Actions */}
      <div className="flex items-center gap-2 px-3 py-2">
        <button
          onClick={onAllow}
          className={`click-scale flex items-center gap-1 px-3 py-1 text-[11px] font-medium rounded-lg transition-all ${
            isDelete
              ? 'bg-[#E07070]/20 hover:bg-[#E07070]/30 text-[#E07070]'
              : 'bg-[#5a9a6e]/20 hover:bg-[#5a9a6e]/30 text-[#7AC090]'
          }`}
        >
          <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
          </svg>
          {isDelete ? 'Delete' : 'Allow'}
        </button>
        <button
          onClick={onSkip}
          className="click-scale flex items-center gap-1 px-3 py-1 bg-[#252320] hover:bg-[#2c2a26] text-[#B1ADA1] text-[11px] font-medium rounded-lg transition-all"
        >
          <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
          </svg>
          Skip
        </button>
        {onAutoApproveSession && (
          <button
            onClick={onAutoApproveSession}
            className="click-scale flex items-center gap-1 px-3 py-1 bg-[#4F86E5]/10 hover:bg-[#4F86E5]/20 text-[#4F86E5] text-[11px] font-medium rounded-lg transition-all ml-auto"
            title="Automatically approve all commands for the rest of this session"
          >
            <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 10V3L4 14h7v7l9-11h-7z" />
            </svg>
            Auto-approve for session
          </button>
        )}
      </div>
    </div>
  );
}

/** Compact command alert — same glowing pill style as UnifiedToolCard.
 *  The command is shown in the header pill; output expands below. */
function CommandRunCard({
  command,
  workspaceRoot,
  status,
  output,
  elapsedSecs,
  isPendingApproval,
  onRun,
  onSkip,
  onAutoApproveSession,
}: {
  command: string;
  workspaceRoot: string;
  status: 'pending' | 'executing' | 'completed' | 'failed';
  output?: string;
  elapsedSecs?: number;
  isPendingApproval?: boolean;
  onRun?: () => void;
  onSkip?: () => void;
  onAutoApproveSession?: () => void;
}) {
  const isFailed = status === 'failed';
  const isDone = status === 'completed';
  const isInProgress = status === 'executing';
  const isPending = status === 'pending';
  const [expanded, setExpanded] = useState(isInProgress || isDone || isFailed);
  const [showFullOutput, setShowFullOutput] = useState(false);

  useEffect(() => {
    if (isInProgress || isDone || isFailed) {
      setExpanded(true);
    }
  }, [isInProgress, isDone, isFailed]);

  // Truncate output to last 100 lines by default to prevent browser freezes
  const MAX_DISPLAY_LINES = 100;
  const outputLines = output ? output.split('\n') : [];
  const truncated = outputLines.length > MAX_DISPLAY_LINES && !showFullOutput;
  const displayOutput = truncated ? outputLines.slice(-MAX_DISPLAY_LINES).join('\n') : output;

  const handleCopy = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    if (!command) return;
    navigator.clipboard.writeText(command).catch(() => {});
  };

  const statusColor = isFailed
    ? 'text-red-300'
    : isDone
    ? 'text-emerald-300'
    : 'text-amber-200';

  return (
    <div className="my-1 max-w-full" title={workspaceRoot}>
      {/* Alert pill header */}
      <div
        role="button"
        tabIndex={0}
        onClick={() => setExpanded((v) => !v)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            setExpanded((v) => !v);
          }
        }}
        className={cn(
          'group flex items-center gap-2.5 px-3 py-1.5 rounded-full border shadow-[0_0_0px_transparent] text-[12px] font-mono backdrop-blur-sm transition-all cursor-pointer overflow-hidden',
          isFailed && 'bg-red-500/5 border-red-500/30 text-red-300 shadow-[0_0_12px_rgba(224,112,112,0.18)]',
          isDone && 'bg-emerald-500/5 border-emerald-500/30 text-emerald-300 shadow-[0_0_12px_rgba(122,192,144,0.15)]',
          (isPending || isInProgress) && 'bg-amber-500/5 border-amber-500/30 text-amber-200 shadow-[0_0_12px_rgba(212,168,67,0.12)] animate-pulse'
        )}
      >
        <svg
          className={cn('w-3.5 h-3.5 flex-shrink-0', statusColor)}
          fill="none"
          stroke="currentColor"
          viewBox="0 0 24 24"
        >
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 10V3L4 14h7v7l9-11h-7z" />
        </svg>
        <span className={cn('flex-1 min-w-0 whitespace-nowrap overflow-hidden text-ellipsis text-left', statusColor)} title={command}>
          {command}
        </span>

        {isInProgress && <Spinner className="w-3 h-3 text-amber-400 flex-shrink-0" />}
        {isDone && !isInProgress && (
          <svg className="w-3 h-3 text-emerald-400 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
          </svg>
        )}
        {isFailed && !isInProgress && (
          <svg className="w-3 h-3 text-red-400 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
          </svg>
        )}

        <button
          type="button"
          onClick={handleCopy}
          className="click-scale text-[#5B6D86] hover:text-white transition-colors flex-shrink-0"
          title="Copy command"
        >
          <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
            <path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1" />
          </svg>
        </button>

        <svg
          className={cn('w-3 h-3 flex-shrink-0 transition-transform', expanded && 'rotate-180')}
          fill="none"
          stroke="currentColor"
          viewBox="0 0 24 24"
        >
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
        </svg>
      </div>

      {/* Pending approval buttons */}
      {isPendingApproval && (
        <div className="flex items-center gap-2 px-3 py-2 mt-1">
          <button
            onClick={onRun}
            className="click-scale flex items-center gap-1 px-3 py-1 text-[11px] font-medium rounded-lg bg-[#5a9a6e]/20 hover:bg-[#5a9a6e]/30 text-[#7AC090] transition-all"
          >
            <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
            </svg>
            Run
          </button>
          <button
            onClick={onSkip}
            className="click-scale flex items-center gap-1 px-3 py-1 bg-[#252320] hover:bg-[#2c2a26] text-[#B1ADA1] text-[11px] font-medium rounded-lg transition-all"
          >
            <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
            Skip
          </button>
          {onAutoApproveSession && (
            <button
              onClick={onAutoApproveSession}
              className="click-scale flex items-center gap-1 px-3 py-1 bg-[#4F86E5]/10 hover:bg-[#4F86E5]/20 text-[#4F86E5] text-[11px] font-medium rounded-lg transition-all ml-auto"
              title="Automatically approve all commands for the rest of this session"
            >
              <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 10V3L4 14h7v7l9-11h-7z" />
              </svg>
              Auto-approve for session
            </button>
          )}
        </div>
      )}

      {/* Expandable output */}
      {expanded && (
        <div className="mt-1 rounded-lg border border-[rgba(250,249,245,0.07)] bg-[#0D0D0D] overflow-hidden">
          <div className="max-h-60 overflow-y-auto px-3 py-2">
            {isInProgress && (
              <div className="flex items-center gap-1.5 mb-1.5">
                <Spinner className="w-3 h-3 text-[#D4A843]" />
                <span className="text-[10px] text-[#D4A843]">
                  Running{elapsedSecs !== undefined ? ` (${elapsedSecs}s)` : ''}...
                </span>
              </div>
            )}
            {isPending && !isPendingApproval && (
              <div className="flex items-center gap-1.5 mb-1.5">
                <Spinner className="w-3 h-3 text-[#5B6D86]" />
                <span className="text-[10px] text-[#5B6D86]">Waiting...</span>
              </div>
            )}
            {(isDone || isInProgress) && output && (
              <pre className="text-[11px] text-[#A3B3C9] font-mono whitespace-pre-wrap break-words">{displayOutput}</pre>
            )}
            {isFailed && (
              <pre className="text-[11px] text-[#E07070] font-mono whitespace-pre-wrap break-words">{displayOutput || 'Command failed or was skipped'}</pre>
            )}
            {truncated && (
              <button
                onClick={() => setShowFullOutput(true)}
                className="mt-1 text-[10px] text-[#5B6D86] hover:text-[#8FA1B8] transition-colors"
              >
                Show all {outputLines.length} lines
              </button>
            )}
          </div>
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
function SmartContent({ text }: { text: string }) {
  const segments = useMemo(() => splitContentSegments(text), [text]);

  if (segments.length === 0) return null;

  return (
    <div className="space-y-2">
      {segments.map((seg, i) => {
        if (seg.type === 'text') {
          const cleaned = stripToolCallsFromText(seg.content);
          if (!cleaned) return null;
          return (
            <div key={i} className="text-[#A3B3C9] text-[13px] leading-relaxed">
              <MarkdownContent content={cleaned} />
            </div>
          );
        }
        // tool_call or partial_tool_call → DON'T render cards here
        // These are just the model's OUTPUT, not actual execution results.
        // Tool execution cards are shown separately via executingTools state.
        // Showing them here causes the "CREATED but not actually created" bug
        // because the card appears with a green checkmark before the tool runs.
        if ((seg.type === 'tool_call' || seg.type === 'partial_tool_call') && seg.toolCall) {
          return null; // Skip - actual execution is shown via executingTools
        }
        return null;
      })}
    </div>
  );
}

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
    <div className="group relative my-2">
      <pre className="bg-[#141413] border border-[rgba(250,249,245,0.10)] rounded-lg p-3 overflow-x-auto select-text">
        <code ref={codeRef} className={`text-[#e8e4dc] select-text ${language ? `language-${language}` : ''}`}>
          {children}
        </code>
      </pre>
      <button
        onClick={handleCopy}
        title={copied ? 'Copied!' : 'Copy code'}
        className="click-scale absolute top-2 right-2 flex items-center gap-1 px-2 py-1 text-[10px] font-medium bg-[#1f1e1b]/90 hover:bg-[#252320] border border-[rgba(250,249,245,0.10)] rounded text-[#B1ADA1] hover:text-white opacity-0 group-hover:opacity-100 focus:opacity-100 transition-all"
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
  );
}

function MarkdownContent({ content }: { content: string }) {
  return (
    <div className="prose-invert break-words select-text [&_code]:text-[#A3B3C9] [&_code]:bg-[#1A2536]/50 [&_code]:px-1.5 [&_code]:py-0.5 [&_code]:rounded-md [&_code]:before:content-[''] [&_code]:after:content-[''] [&_p]:my-1.5 [&_ul]:my-1.5 [&_ol]:my-1.5 [&_li]:my-1 [&_h1]:text-[14px] [&_h2]:text-[14px] [&_h3]:text-[13px] [&_strong]:text-[#D0DFFF] [&_a]:text-[#4F86E5] [&_blockquote]:border-l-2 [&_blockquote]:border-[#4F86E5] [&_blockquote]:pl-3 [&_blockquote]:text-[#72849A] [&_table]:text-[12px] [&_th]:bg-[#1A2536] [&_th]:px-2 [&_th]:py-1 [&_td]:px-2 [&_td]:py-1 [&_td]:border [&_td]:border-[#1A2536] [&_th]:border [&_th]:border-[#1A2536]">
      <Streamdown
        components={{
          // Intercept <pre> tags (which wrap block-level code in react-markdown)
          // and render our ChatCodeBlock.
          pre({ children, ...props }: any) {
            // Check if the children of <pre> is a <code> element
            if (React.isValidElement(children) && children.type === 'code') {
              const codeProps = children.props as any;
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
  activeFilePath,
  activeSelection,
  minimal,
  externalAgentMode,
  onAgentModeChange,
  onRunningChange,
}: AgentChatPanelProps, ref) {
  // Data-testid constants for E2E testing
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
  const [sessions, setSessions] = useState<ChatSession[]>([]);
  const [visibleTabIds, setVisibleTabIds] = useState<string[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string>('');
  const [sessionsLoaded, setSessionsLoaded] = useState(false);
  const [agentPhase, setAgentPhase] = useState<AgentPhase>(AgentPhase.explore);
  // Doom-loop / stuck indicator surfaced to the UI
  const [agentStuck, setAgentStuck] = useState(false);
  // Track temp→DB ID promotions so lookups always resolve during async gaps
  const sessionIdMapRef = useRef<Record<string, string>>({});
  const resolveSessionId = useCallback((id: string): string => {
    return sessionIdMapRef.current[id] || id;
  }, []);
  const activeSession = sessions.find((s) => s.id === resolveSessionId(activeSessionId)) || sessions.find((s) => s.id === activeSessionId) || null;
  const activeMessages = activeSession?.messages ?? [];

  useEffect(() => {
    setSessionsLoaded(false);
  }, [workspaceRoot]);

  // Reload custom agents whenever the workspace changes.
  useEffect(() => {
    if (workspaceRoot) {
      loadCustomAgents().catch(() => {});
    }
  }, [workspaceRoot, loadCustomAgents]);

  // Load sessions from DB on mount (or create default)
  useEffect(() => {
    if (sessionsLoaded) return;
    let cancelled = false;
    (async () => {
      try {
        const dbSessions = await listAgentSessions(workspaceRoot);
        if (cancelled) return;
        if (dbSessions.length === 0) {
          // Create a default session in the DB
          const defaultDb = await createAgentSession('New Chat', allModelIds[0] || '', workspaceRoot);
          if (cancelled) return;
          setSessions([{
            id: defaultDb.id,
            title: defaultDb.title,
            messages: [],
            modelName: defaultDb.model_name,
            createdAt: defaultDb.created_at,
            lastActiveAt: defaultDb.updated_at,
          }]);
          setActiveSessionId(defaultDb.id);
          setVisibleTabIds([defaultDb.id]);
          setSelectedModel(defaultDb.model_name);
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
              return {
                id: m.id,
                role: m.role as 'user' | 'assistant' | 'tool',
                content: m.content,
                createdAt: m.created_at,
                ...extra,
              };
            }),
            modelName: dbSess.model_name,
            createdAt: dbSess.created_at,
            lastActiveAt: dbSess.updated_at,
          });
        }
        if (!cancelled) {
          setSessions(loaded);
          setActiveSessionId(loaded[0].id);
          setVisibleTabIds([loaded[0].id]);
          setSelectedModel(loaded[0].modelName);
          setSessionsLoaded(true);
        }
      } catch {
        // Fallback: in-memory only
        if (!cancelled) {
          const fallback: ChatSession = {
            id: `session-${Date.now()}`,
            title: 'New Chat',
            messages: [],
            modelName: allModelIds[0] || '',
            createdAt: new Date().toISOString(),
            lastActiveAt: new Date().toISOString(),
          };
          setSessions([fallback]);
          setActiveSessionId(fallback.id);
          setVisibleTabIds([fallback.id]);
          setSelectedModel(fallback.modelName);
          setSessionsLoaded(true);
        }
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workspaceRoot]);

  // ─── Per-session state ───
  const [input, setInput] = useState('');
  const [queuedMessages, setQueuedMessages] = useState<string[]>([]);
  // A3: @-mention picker state
  const [mentionQuery, setMentionQuery] = useState<string | null>(null);
  const [mentionResults, setMentionResults] = useState<string[]>([]);
  const [mentionIndex, setMentionIndex] = useState(0);
  const inputRefA3 = useRef<HTMLTextAreaElement>(null);
  const [isStreaming, setIsStreaming] = useState(false);
  const [streamingContent, setStreamingContent] = useState('');
  const [selectedModel, setSelectedModel] = useState('');
  const [agentModeInternal, setAgentModeInternal] = useState<AgentMode>('build');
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

  const [latestPlan, setLatestPlan] = useState<string | null>(null);
  const [planName, setPlanName] = useState<string | null>(null);
  const [pendingPlanContent, setPendingPlanContent] = useState<string | null>(null);
  const [planSendPending, setPlanSendPending] = useState(false);
  const [autoConfirmed, setAutoConfirmed] = useState(false);
  const [autoAcceptEdits, setAutoAcceptEdits] = useState(false);
  const [sessionAutoApproveCommands, setSessionAutoApproveCommands] = useState(false);

  // Sync plan mode and trust tier to all tool executors
  useEffect(() => {
    const _trustLevel: TrustLevel = agentMode === 'plan' ? 'low' : agentMode === 'build' ? 'medium' : 'high';
    for (const exec of Object.values(toolExecutorsRef.current)) {
      exec.setPlanMode(agentMode === 'plan');
      exec.setTrustLevel(_trustLevel);
    }
  }, [agentMode]);

  // Clear plan state when switching sessions
  useEffect(() => {
    setLatestPlan(null);
    setPlanName(null);
    // Reset scroll state so the "jump to latest" pill doesn't appear immediately
    // in a fresh chat just because the user had scrolled up in a previous session.
    hasManuallyScrolledRef.current = false;
    isAtBottomRef.current = true;
    setIsAtBottom(true);
  }, [activeSessionId]);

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
  // Tracks whether we've shown a placeholder card for an in-flight tool call
  // so raw JSON doesn't flash on screen before parseToolCallsFromResponse
  // can assemble the complete object.
  const pendingToolPlaceholderRef = useRef(false);
  // Phase 2: Prevent concurrent agent loops
  const runLockRef = useRef<Promise<unknown> | null>(null);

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

  // ─── Command approval queue ───
  const [pendingApproval, setPendingApproval] = useState<{ command: string; toolCallId: string } | null>(null);
  const approvalQueueRef = useRef<Array<{ resolve: (approved: boolean) => void; command: string; toolCallId: string }>>([]);
  const abortControllerRef = useRef<AbortController | null>(null);

  // Ref to latest handleSend so Build from Plan can auto-submit
  const handleSendRef = useRef<() => Promise<void>>();
  const handleStopRef = useRef<() => Promise<void>>();

  // ─── Tool executors per session (keyed by session ID) ───
  const toolExecutorsRef = useRef<Record<string, ToolExecutor>>({});

  const getToolExecutor = useCallback((sessionId: string): ToolExecutor => {
    if (!toolExecutorsRef.current[sessionId]) {
      const executor = new ToolExecutor(workspaceRoot, selectedModel);
      executor.setSessionId(sessionId);
      executor.setCustomAgents(customAgents);
      // Map the current agent mode to a trust tier: plan → low, build → medium, auto → high
      const _trustLevel: TrustLevel = agentMode === 'plan' ? 'low' : agentMode === 'build' ? 'medium' : 'high';
      executor.setTrustLevel(_trustLevel);
      // Load persisted permission overrides from .openllm/permissions.json
      loadPermissions(workspaceRoot, _trustLevel).then((perms) => {
        if (perms && Object.keys(perms).length > 0) {
          executor.setPermissions(perms);
        }
      }).catch(() => { /* file may not exist yet */ });
      toolExecutorsRef.current[sessionId] = executor;
    } else {
      // Keep custom agents in sync when definitions change
      toolExecutorsRef.current[sessionId].setCustomAgents(customAgents);
      // Keep model name in sync so §4.3 truncation picks the right cap
      toolExecutorsRef.current[sessionId].setModelName(selectedModel);
      // Keep trust tier in sync when the agent mode changes
      const _trustLevel: TrustLevel = agentMode === 'plan' ? 'low' : agentMode === 'build' ? 'medium' : 'high';
      toolExecutorsRef.current[sessionId].setTrustLevel(_trustLevel);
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
  }, [workspaceRoot, selectedModel, openRouterApiKey, claudeApiKey, openAiApiKey, customAgents, agentMode]);

  // Reset executors and file tree cache when workspace changes
  useEffect(() => {
    toolExecutorsRef.current = {};
    fileTreeCacheRef.current = null;
    clearCodebaseIndexCache();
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
    sendMessage: (message: string) => {
      if (!message.trim() || !activeSessionId || !selectedModel) return;
      setInput(message);
      // Defer to the next tick so React has applied the input state before
      // handleSend reads it. handleSendRef is kept in sync at the top of each
      // handleSend invocation, so this works after the first send.
      setTimeout(() => {
        if (handleSendRef.current) {
          handleSendRef.current();
        } else {
          // Fallback: trigger the native submit flow via the form button.
          const btn = document.querySelector('[data-testid="agent-send-button"]') as HTMLButtonElement | null;
          btn?.click();
        }
      }, 0);
    },
    stop: () => {
      handleStopRef.current?.();
    },
  }), [toolExecutor, onAcceptEdit, onRejectEdit, onEditsUpdate, onFileModified, onFileExplorerRefreshProp, activeSessionId, selectedModel]);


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
  const streamingToolsRef = useRef<Array<{ id: string; name: string; args: string }>>([]);
  // Throttle incremental parse to avoid re-parsing the full text on every token
  const lastStreamParseTimeRef = useRef(0);
  const lastStreamParsedLengthRef = useRef(0);

  // ─── Streaming listener (always active, uses ref to gate) ───
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    const setup = async () => {
      unlisten = await listen<{ content: string; seq?: number }>('agent-token', (event) => {
        if (!isStreamingRef.current) return;
        const { content, seq } = event.payload;
        if (!content) return;
        if (seq !== undefined) {
          if (seq <= streamSeqRef.current) return;
          streamSeqRef.current = seq;
        }
        streamingContentRef.current += content;
        setStreamingContent(streamingContentRef.current);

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
      }>('chat-tool-delta', (event) => {
        if (!isStreamingRef.current) return;
        const { index, id, name, arguments_delta } = event.payload;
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
    return () => { if (unlisten) unlisten(); };
  }, []);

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
  }, [activeMessages, streamingContent]);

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
    };
    container.addEventListener('scroll', onScroll, { passive: true });
    return () => container.removeEventListener('scroll', onScroll);
  }, [sessionsLoaded]);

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
      prev.map((s) => s.id === sessionId ? { ...s, messages: updater(s.messages), lastActiveAt: new Date().toISOString() } : s)
    );
  }, []);

  // Fire-and-forget DB persistence for a single message.
  // We pack any structured payloads (toolCalls, toolResults, pendingEdits,
  // editSummary) into the existing tool_calls_json column so reloads can
  // restore the chat exactly as it was — including which files were proposed
  // for edit, the per-tool result cards, and the diff summary chips.
  const dbSaveMessage = useCallback(async (sessionId: string, msg: AgentMessage) => {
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
      await saveAgentMessage(sessionId, msg.role, msg.content, toolCallsJson);
    } catch { /* ignore DB write errors — state is the source of truth */ }
  }, []);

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

  // ─── Core agent loop ───
  const runAgentLoop = useCallback(async (
    sessionId: string,
    initialMessages: { role: 'user' | 'assistant' | 'system' | 'tool'; content: string; tool_call_id?: string; tool_calls?: ToolCallResult[] }[],
    _currentMessages: AgentMessage[],
  ): Promise<void> => {
    const executor = getToolExecutor(sessionId);
    let chatMessages = [...initialMessages];
    let step = 0;
    const loopHistory: Array<{ toolName: string; primaryArg: string; searchHash: string; wasError: boolean }> = [];
    const filesRead = new Set<string>(); // track files read via read_file for read-before-edit enforcement
    const recentReads = new Map<string, number>(); // path → step of last read (for cooldown)
    const recentEdits = new Map<string, number>(); // path → step of last successful edit (invalidates cooldown)
    const failedEditsPerFile = new Map<string, number>(); // path → consecutive failed/dedup edit count
    let textOnlyRetries = 0;
    let consecutiveNonUsefulTurns = 0;
    let successfulEdits = 0;
    let stepsWithoutEdit = 0;
    let saturationOverrideUsed = false;
    let completionSignaled = false;
    let completionSummary = '';
    // Doom-loop / stuck detection state (reset on successful edits via loopHistory)
    let stuckLastRecoveryStep = -100;
    // How many times we've injected a loop nudge for a given loopKey. The model
    // gets ONE nudge to change course; a second nudge for the SAME key with no
    // behavior change means it's truly stuck and the loop stops. This is the
    // difference between "burns all 40 steps" and Codex-style decisive stops.
    const loopNudgesByKey = new Map<string, number>();
    let currentPhase: AgentPhase = AgentPhase.explore;
    setAgentPhase(currentPhase);
    // Track files edited this run and recent tool results for working memory.
    const editedFilesThisRun = new Set<string>();
    let verificationResults: string[] = [];
    let lastToolResults: string[] = [];
    let projectContext: ProjectContext | undefined;
    const tools = await getToolsForModel(selectedModel, agentMode);
    // Grammar mode is now disabled for local models — native llama.cpp
    // function-calling (via the tools field) is used instead, which avoids
    // SSE stream stalls on large grammar-constrained outputs. The frontend
    // text-recovery parsers (parseToolCallsFromResponse) handle models that
    // output tool calls as text instead of native tool_calls chunks.
    const grammarAlwaysOn = false;
    const isPlanMode = agentMode === 'plan';


    while (!stopRequestedRef.current) {
      step++;
      setAgentStep(step);
      // Keep UI in sync with the loop's phase state machine.
      if (step === 1) setAgentPhase(currentPhase);
      let hadEditThisStep = false;
      // A7: track edits made during this step so Stop can roll them back
      executor.beginStep();
      isStreamingRef.current = true;
      setIsStreaming(true);
      streamingContentRef.current = '';
      setStreamingContent('');
      streamSeqRef.current = 0;
      setExecutingTools([]);
      pendingToolPlaceholderRef.current = false;
      // Reset streaming write state for each new step
      streamingWriteStateRef.current = { active: false, path: '', rawContent: '', inContentValue: false };
      streamingToolsRef.current = [];

      // Step cap: safety net to prevent truly runaway loops (100)
      const maxSteps = isPlanMode ? MAX_PLAN_STEPS : MAX_AGENT_STEPS;
      if (step > maxSteps) {
        const capMessage: AgentMessage = {
          id: `msg-${Date.now()}-cap`,
          role: 'assistant',
          content: `Reached maximum step limit (${maxSteps}). Stopping to prevent infinite loops. You can continue by sending another message.`,
          createdAt: new Date().toISOString(),
        };
        updateSessionMessages(sessionId, (prev) => [...prev, capMessage]);
        dbSaveMessage(sessionId, capMessage);
        break;
      }

      // Context budget guard: force compaction when context exceeds 32K.
      // The bar turns red but previously the oversized request still went through,
      // causing silent truncation or garbled output from the model.
      const currentCtxTokens = Math.ceil(
        chatMessages.reduce((s, m) => s + (m.content?.length || 0) + JSON.stringify((m as any).tool_calls || []).length, 0) / 4
      );
      if (currentCtxTokens > 200000 && !isPlanMode) {
        chatMessages = await compactMessages(chatMessages, selectedModel) as typeof chatMessages;
        const afterTokens = Math.ceil(
          chatMessages.reduce((s, m) => s + (m.content?.length || 0), 0) / 4
        );
        const trimmedMessage: AgentMessage = {
          id: `msg-${Date.now()}-ctx`,
          role: 'assistant',
          content: `Context exceeded 200K tokens. Compaction reduced from ~${currentCtxTokens.toLocaleString()} to ~${afterTokens.toLocaleString()} tokens. Continuing.`,
          createdAt: new Date().toISOString(),
        };
        updateSessionMessages(sessionId, (prev) => [...prev, trimmedMessage]);
        dbSaveMessage(sessionId, trimmedMessage);
      }

      // No-progress termination: stop when the agent stalls AFTER it has started
      // making changes. Reading the codebase for many steps before writing is
      // legitimate exploration and must NOT be cut off — so this guard only
      // applies once at least one edit has landed (successfulEdits > 0).
      // Genuine "reads the same file forever" loops are caught separately by the
      // loopKey detector further down, which is the right tool for that job.
      const STALL_AFTER_EDIT_THRESHOLD = 10;
      const NO_EDIT_CEILING = 30; // never explored-then-stalled, just spun forever
      if (
        (successfulEdits > 0 && stepsWithoutEdit >= STALL_AFTER_EDIT_THRESHOLD) ||
        (successfulEdits === 0 && stepsWithoutEdit >= NO_EDIT_CEILING)
      ) {
        const editsPart = successfulEdits > 0
          ? `${successfulEdits} edit(s) were made before the agent got stuck. `
          : 'The agent explored but never made any edits. ';
        const stuckMessage: AgentMessage = {
          id: `msg-${Date.now()}-stuck`,
          role: 'assistant',
          content: `No progress detected for ${stepsWithoutEdit} steps — stopping. ${editsPart}You can continue by sending another message.`,
          createdAt: new Date().toISOString(),
        };
        updateSessionMessages(sessionId, (prev) => [...prev, stuckMessage]);
        dbSaveMessage(sessionId, stuckMessage);
        break;
      }

      // Token-based context compaction: trigger at 75% of the effective context window.
      // The Rust side enforces num_ctx = max(user_setting, 32768) for the coding agent
      // (see coding_commands.rs), so use 32768 as the budget. compactMessages preserves
      const EFFECTIVE_CTX = 200000;
      if (shouldCompact(chatMessages, EFFECTIVE_CTX)) {
        chatMessages = await compactMessages(chatMessages, selectedModel) as typeof chatMessages;
        // Trim long tool results that survived compaction
        // Trim long tool results that survived compaction
        chatMessages = chatMessages.map(m => {
          if (m.role === 'tool' && m.content.length > 1500) {
            return { ...m, content: m.content.slice(0, 1500) + '\n...[truncated for context window]' };
          }
          return m;
        });
      }

      // Ensure the first message is always our system prompt — if context
      // compaction or any other logic drops it, Rust will inject a generic
      // "You are a helpful assistant" fallback, which breaks tool usage.
      if (chatMessages.length === 0 || chatMessages[0].role !== 'system') {
        const systemPrompt = isPlanMode ? PLAN_PROMPT : getSystemPromptForModel(selectedModel);
        chatMessages.unshift({ role: 'system' as const, content: systemPrompt });
      }

      // Phase 5: inject a compact working-memory block so the model sees the
      // current phase, progress, changed files, verification status, and budget.
      const contextPack = packAgentContext({
        phase: currentPhase,
        stepCount: step,
        maxSteps,
        todos: executor.getTodos(),
        editedFiles: Array.from(editedFilesThisRun),
        verificationResults,
        runningProcesses: [],
        lastResults: lastToolResults,
        repairAttempts: 0,
        projectContext,
        modelTier: inferModelTier(selectedModel),
      });
      chatMessages.push({ role: 'system' as const, content: `[WORKING MEMORY]\n${contextPack.text}` });
      agentLog(`Step ${step} | Injected context pack: ${contextPack.tokens} tokens`).catch(() => {});

      try {
        let result: ChatCompletionResult | undefined;
        let lastErr: unknown;
        for (let attempt = 0; attempt < 3; attempt++) {
          try {
            const detectProvider = (modelId: string): string => {
              if (modelId.includes('/')) return 'openrouter';
              if (modelId.startsWith('claude') || modelId.startsWith('anthropic/')) return 'claude';
              if (modelId.startsWith('gpt-') || modelId.startsWith('o1-') || modelId.startsWith('o3-')) return 'openai';
              return 'openrouter';
            };
            const prov = detectProvider(selectedModel);
            const apiKey = prov === 'openai' ? openAiApiKey
              : prov === 'claude' ? claudeApiKey
              : prov === 'openrouter' ? openRouterApiKey
              : undefined;
            // Phase 2: Check stop before each API call (not just after)
            if (stopRequestedRef.current) break;
            const signal = abortControllerRef.current?.signal;
            const provParam = selectedModel.includes('/') || prov === 'openai' || prov === 'claude' ? prov : undefined;
            console.log(`[agent] Step ${step} attempt ${attempt}: calling codingAgentChat`, { model: selectedModel, provider: prov, hasApiKey: !!apiKey, msgCount: chatMessages.length, toolCount: tools?.length });
            result = await codingAgentChat(selectedModel, chatMessages, tools, apiKey, provParam, grammarAlwaysOn, signal);
            console.log(`[agent] Step ${step} attempt ${attempt}: codingAgentChat returned`, { contentLen: result.content?.length, toolCalls: result.tool_calls?.length });
            // ─── Raw LLM output logging for debugging (visible in terminal) ───
            const logData = {
              content: result.content?.slice(0, 500),
              tool_calls: result.tool_calls?.map(tc => ({
                name: tc.function.name,
                args: tc.function.arguments?.slice(0, 200),
              })),
              has_tool_calls: result.tool_calls.length > 0,
            };
            agentLog(`Step ${step} | Content: ${logData.content}`).catch(() => {});
            if (logData.tool_calls && logData.tool_calls.length > 0) {
              agentLog(`Step ${step} | Tool calls: ${logData.tool_calls.map(tc => `${tc.name}(${tc.args})`).join(', ')}`).catch(() => {});
            } else {
              agentLog(`Step ${step} | No tool calls (text-only response)`).catch(() => {});
            }
            break; // success
          } catch (err) {
            // Break immediately on abort (stop requested)
            if (err instanceof DOMException && err.name === 'AbortError') break;
            lastErr = err; console.error(`[agent] Step ${step} attempt ${attempt}: codingAgentChat error`, err);
            if (attempt < 2 && !stopRequestedRef.current) {
              // Compact messages before retry — retrying with the same overflowing
              // context is useless (llama-server will keep truncating output JSON).
              if (shouldCompact(chatMessages, EFFECTIVE_CTX)) {
                agentLog(`Step ${step} | Compacting context before retry ${attempt + 1}`).catch(() => {});
                chatMessages = await compactMessages(chatMessages, selectedModel) as typeof chatMessages;
              }
              await new Promise((r) => setTimeout(r, 500 * (attempt + 1)));
            }
          }
        }
        if (!result) {
          // If stop was requested, don't throw — just break the outer loop
          if (stopRequestedRef.current) break;
          throw lastErr;
        }

        // Stop accumulating tokens but keep streaming UI active for tool execution
        isStreamingRef.current = false;
        streamSeqRef.current = 0;

        if (stopRequestedRef.current) {
          persistStoppedPartial(sessionId);
          setIsStreaming(false);
          streamingContentRef.current = '';
          setStreamingContent('');
          break;
        }

        // Execute structured tool calls from the backend. Some local coder
        // models ignore function-calling metadata and instead print tool JSON
        // into the message body, so recover those calls before falling back to
        // a corrective turn.
        let toolCalls = result.tool_calls;
        if (toolCalls.length === 0) {
          const parsedTextCalls = parseToolCallsFromResponse(result.content);
          if (parsedTextCalls.length > 0) {
            agentLog(`Step ${step} | Recovered tool calls from text: ${parsedTextCalls.map(c => c.tool).join(', ')}`).catch(() => {});
            toolCalls = parsedTextCalls.map((call, index) => ({
              id: `text-tool-${Date.now()}-${index}`,
              type: 'function',
              function: {
                name: call.tool,
                arguments: JSON.stringify(call.args),
              },
            }));
          }

          // ─── Last-resort fallback for local models ───
          // If the complex parser chain failed but the content clearly IS a
          // tool call (starts with {"name": "...), extract with simple string
          // ops. Local models frequently output malformed JSON that trips up
          // the regex-based parsers but is still perfectly usable.
          if (toolCalls.length === 0) {
            const trimmed = result.content.trim();
            const nameMatch = trimmed.match(/^\{\s*"(?:name|tool)"\s*:\s*"(\w+)"/);
            if (nameMatch) {
              const toolName = nameMatch[1];
              const fallbackArgs: Record<string, unknown> = {};
              // Extract path
              const pathMatch = trimmed.match(/"path"\s*:\s*"([^"]+)"/);
              if (pathMatch) fallbackArgs.path = pathMatch[1];
              // Extract content (everything between "content": " and the end)
              const contentStart = trimmed.indexOf('"content"');
              if (contentStart !== -1) {
                const afterKey = trimmed.slice(contentStart);
                const valStart = afterKey.indexOf(': "');
                if (valStart !== -1) {
                  let raw = afterKey.slice(valStart + 3);
                  // Strip trailing JSON scaffolding if present
                  raw = raw.replace(/"\s*\}\s*\}\s*$/, '');
                  fallbackArgs.content = raw
                    .replace(/\\n/g, '\n').replace(/\\r/g, '\r')
                    .replace(/\\t/g, '\t').replace(/\\"/g, '"')
                    .replace(/\\\\/g, '\\');
                  fallbackArgs.__truncated = true;
                }
              }
              // Extract search/replace for edit_file
              const searchMatch = trimmed.match(/"search"\s*:\s*"((?:[^"\\]|\\.)*)"/);
              if (searchMatch) fallbackArgs.search = searchMatch[1].replace(/\\n/g, '\n').replace(/\\"/g, '"').replace(/\\\\/g, '\\');
              const replaceMatch = trimmed.match(/"replace"\s*:\s*"((?:[^"\\]|\\.)*)"/);
              if (replaceMatch) fallbackArgs.replace = replaceMatch[1].replace(/\\n/g, '\n').replace(/\\"/g, '"').replace(/\\\\/g, '\\');
              // Extract command
              const cmdMatch = trimmed.match(/"command"\s*:\s*"((?:[^"\\]|\\.)*)"/);
              if (cmdMatch) fallbackArgs.command = cmdMatch[1].replace(/\\n/g, '\n').replace(/\\"/g, '"');

              if (Object.keys(fallbackArgs).length > 0) {
                agentLog(`Step ${step} | Last-resort extraction: ${toolName}(${fallbackArgs.path || fallbackArgs.command || ''})`).catch(() => {});
                toolCalls = [{
                  id: `fallback-tool-${Date.now()}`,
                  type: 'function',
                  function: { name: toolName, arguments: JSON.stringify(fallbackArgs) },
                }];
              }
            }
          }
        }

        // Sanitize tool call names: small models (especially Gemma) sometimes
        // leak chat-template special tokens like <|channel|>commentary into
        // the function name during streaming. Strip them so the tool executor
        // recognizes the call.
        toolCalls = toolCalls.map((tc) => ({
          ...tc,
          function: {
            ...tc.function,
            name: tc.function.name.replace(/<\|[^>]*\|>[^<]*/g, '').trim(),
          },
        }));

        // ─── Truncation detection (AFTER recovery attempt) ───
        // If the model was truncated AND we couldn't recover any tool calls,
        // inject a corrective nudge. If we DID recover calls, execute them
        // (even if partial — a partial file is better than no file).
        const hasUnclosedJsonBlock = result.content.includes('```json') &&
          (result.content.match(/```json/g) || []).length >
          (result.content.match(/\n```/g) || []).length;
        const isTruncated = result.finish_reason === 'length' || hasUnclosedJsonBlock;

        if (isTruncated && toolCalls.length === 0) {
          agentLog(`Step ${step} | Truncation detected with no recoverable calls (finish_reason=${result.finish_reason})`).catch(() => {});
          chatMessages.push(
            { role: 'assistant' as const, content: result.content },
            {
              role: 'system' as const,
              content: 'Your previous response was TRUNCATED — you ran out of output tokens and your tool call was too incomplete to recover. IMPORTANT: Do NOT put the entire file content in one write_file call. Instead: 1) Create a minimal skeleton with write_file (just the basic structure, 10-20 lines). 2) Then use edit_file to add content section by section. Try again now with a minimal skeleton.',
            },
          );
          continue;
        }

        // If no tool calls and the model gave a text-only response, check for
        // corrective re-prompt below (after display message is persisted)
        const newEdits: PendingEdit[] = [];
        const pendingEditByToolCallId = new Map<string, PendingEdit>();
        const toolResultMessages: { role: 'tool'; content: string; tool_call_id: string }[] = [];

        // Populate live tool execution display — for both structured API tool_calls
        // and text-recovered calls from local models. Cards transition from
        // "pending" → "executing" → "completed" so the user sees what's happening.
        const allToolCalls = toolCalls.length > 0 ? toolCalls : result.tool_calls;
        if (allToolCalls.length > 0) {
          setExecutingTools(allToolCalls.map((call) => {
            const rawArgs = call.function.arguments || '{}';
            let parsedArgs: Record<string, unknown>;
            try {
              parsedArgs = JSON.parse(rawArgs);
            } catch {
              // Strict parse can fail when content/replace contain unescaped newlines.
              // Fall back to regex extraction so the tool card shows the file name
              // immediately instead of the generic "Creating file..." placeholder.
              const fallback: Record<string, unknown> = {};
              const keyRegex = (k: string) => new RegExp(`"${k}"\\s*:\\s*"([^"\\\\]*(?:\\\\.[^"\\\\]*)*)"`);
              for (const k of ['path', 'file', 'file_path', 'filepath', 'filename', 'target_file', 'old_path', 'source', 'command', 'query']) {
                const m = rawArgs.match(keyRegex(k));
                if (m) fallback[k] = m[1].replace(/\\"/g, '"').replace(/\\\\/g, '\\');
              }
              parsedArgs = fallback;
            }
            return {
              id: call.id || `text-tool-${Date.now()}-${call.function.name}`,
              name: call.function.name,
              args: parsedArgs,
              status: 'pending' as const,
            };
          }));
        } else {
          setExecutingTools([]);
        }

        // ─── Parallel read-only + sequential write tool execution ───
        // Classify tools: read-only tools can run in parallel; write/dangerous
        // tools must run sequentially (order matters, may need approval).
        const READ_ONLY_TOOLS = new Set(['read_file', 'list_directory', 'search_code', 'glob', 'grep', 'lsp', 'webfetch', 'websearch']);

        // Helper to execute a single tool call and return its result
        async function executeOneToolCall(call: ToolCallResult): Promise<{
          toolCallId: string;
          content: string;
          pendingEdit?: PendingEdit;
          needsRefresh?: boolean;
        }> {
          // Robust card matching: backend local-runtime sometimes sends empty call.id,
          // so fallback to tool name + path when exact ID doesn't match.
          const matchesCard = (t: typeof executingTools[0]): boolean => {
            if (t.id === call.id) return true;
            if (!call.id && t.name === call.function.name) {
              try {
                const callArgs = JSON.parse(call.function.arguments || '{}');
                const callPath = String(callArgs.path || callArgs.file || callArgs.old_path || '');
                const tPath = String(t.args.path || t.args.file || t.args.old_path || '');
                if (callPath && tPath === callPath) return true;
              } catch { /* ignore */ }
            }
            return false;
          };

          let args: Record<string, unknown> = {};
          try {
            args = JSON.parse(call.function.arguments);
          } catch {
            setExecutingTools((prev) => prev.map((t) => matchesCard(t) ? { ...t, status: 'failed' as const } : t));
            // Detect truncation: if the JSON looks incomplete (doesn't end with }),
            // the model's output was likely cut off by num_predict limit.
            const rawArgs = call.function.arguments;
            const trimmed = rawArgs.trimEnd();
            const looksTruncated = trimmed.length > 50 && !trimmed.endsWith('}');
            const truncationHint = looksTruncated
              ? ' Your output was likely TRUNCATED — the JSON is incomplete. Break your task into smaller steps: create the file with a minimal skeleton first, then add content with edit_file.'
              : ' Make sure your arguments are valid JSON with all required fields.';
            return {
              toolCallId: call.id,
              content: `Error: Could not parse tool arguments for ${call.function.name}.${truncationHint} First 200 chars: ${rawArgs.slice(0, 200)}`,
            };
          }

          setExecutingTools((prev) => prev.map((t) => matchesCard(t) ? { ...t, status: 'executing' as const } : t));

          // ─── attempt_completion: explicit done signal ──
          if (call.function.name === 'attempt_completion') {
            completionSignaled = true;
            completionSummary = String(args.summary || args.result || 'Task complete');
            setExecutingTools((prev) => prev.map((t) => matchesCard(t) ? { ...t, status: 'completed' as const } : t));
            return { toolCallId: call.id, content: `__COMPLETION__: ${completionSummary}` };
          }

          // ─── Read-before-edit enforcement ───
          // Track files read via read_file or created via write_file; reject edit_file on unread files
          const filePath = String(args.path || '');
          if (call.function.name === 'read_file' && filePath) {
            // ─── Re-read cooldown ──
            // Block re-reading the same file section within N steps unless it
            // was edited since the last read. Partial reads (with offset/limit)
            // target different sections, so key by filepath + offset.
            const readOffset = typeof args.offset === 'number' ? args.offset : 0;
            const cooldownKey = readOffset > 0 ? `${filePath}:${readOffset}` : filePath;
            const lastReadStep = recentReads.get(cooldownKey);
            const lastEditStep = recentEdits.get(filePath) || 0;
            const wasEditedSinceRead = lastEditStep > (lastReadStep || 0);
            if (lastReadStep && (step - lastReadStep) < REREAD_COOLDOWN_STEPS && !wasEditedSinceRead) {
              setExecutingTools((prev) => prev.map((t) => matchesCard(t) ? { ...t, status: 'failed' as const } : t));
              return {
                toolCallId: call.id,
                content: `Skipped: You already read "${filePath}" ${step - lastReadStep} step(s) ago and it hasn't been edited since. Use the content you already know — call edit_file with the next change.`,
              };
            }
            filesRead.add(filePath);
            recentReads.set(cooldownKey, step);
          }
          if (call.function.name === 'write_file' && filePath) {
            filesRead.add(filePath); // newly created files are "known" — edit_file is allowed on them
          }
          if (call.function.name === 'edit_file' && filePath && !filesRead.has(filePath)) {
            setExecutingTools((prev) => prev.map((t) => matchesCard(t) ? { ...t, status: 'failed' as const } : t));
            return {
              toolCallId: call.id,
              content: `Error: You must read_file("${filePath}") before editing it. Your search string will be wrong if you haven't read the file first. Call read_file, then retry edit_file.`,
            };
          }

          // ─── write_file overwrite fallback ──
          // When edit_file has failed/dedup'd repeatedly on this file, the
          // SYSTEM hint we inject tells the model to use write_file. Honor that
          // by forcing overwrite=true so the executor's "already exists" guard
          // doesn't reject the rescue write.
          if (
            call.function.name === 'write_file' &&
            filePath &&
            (failedEditsPerFile.get(filePath) || 0) >= FAILED_EDIT_THRESHOLD &&
            args.overwrite !== true
          ) {
            args = { ...args, overwrite: true };
          }

          const { result: toolResult, pendingEdit, needsApproval, command: cmd } = await executor.executeToolWithLimits(call.function.name, args);

          // ─── Post-execution file tracking ───
          // If edit_file failed, keep the file marked as read. The error result
          // already includes the current file content, and forcing another read
          // is what causes local models to spiral into read loops.
          // If write_file failed because file exists, mark it as read so
          // edit_file is allowed on the next attempt.
          if (toolResult.trimStart().startsWith('Error')) {
            setExecutingTools((prev) => prev.map((t) => matchesCard(t) ? { ...t, status: 'failed' as const } : t));
            if (call.function.name === 'edit_file' && filePath) {
              filesRead.add(filePath);
              recentReads.set(filePath, step);
              const failCount = (failedEditsPerFile.get(filePath) || 0) + 1;
              failedEditsPerFile.set(filePath, failCount);
            }
            if (call.function.name === 'write_file' && filePath) {
              filesRead.add(filePath); // file exists, allow edit_file
              // Count the "already exists" failure toward failedEditsPerFile so
              // the forced-overwrite rescue (above) and the FAILED_EDIT_THRESHOLD
              // escalation actually arm. Previously only edit_file fed this
              // counter, so the rescue designed for exactly this loop never
              // triggered — the model kept re-calling write_file on an existing
              // file and nothing escalated.
              const failCount = (failedEditsPerFile.get(filePath) || 0) + 1;
              failedEditsPerFile.set(filePath, failCount);
            }
          } else {
            // Successful tool — track edits for re-read invalidation + counters
            if ((call.function.name === 'edit_file' || call.function.name === 'write_file') && filePath) {
              recentEdits.set(filePath, step);
              successfulEdits++;
              failedEditsPerFile.set(filePath, 0); // reset on success
              onFileModified?.(filePath);
              editedFilesThisRun.add(filePath);
            }
            if (call.function.name === 'apply_patch' || call.function.name === 'batch_patch') {
              const patchPath = String(args.path || args.file || '');
              if (patchPath) editedFilesThisRun.add(patchPath);
            }
          }

          // ─── Command/file-op approval pause ───
          if (needsApproval && cmd) {
            setExecutingTools((prev) => prev.map((t) => matchesCard(t) ? { ...t, status: 'pending' as const } : t));
            const approved = (agentMode === 'auto' || autoAcceptEdits || sessionAutoApproveCommands) ? true : await new Promise<boolean>((resolve) => {
              approvalQueueRef.current.push({ resolve, command: cmd, toolCallId: call.id });
              // Show the pending approval if it's the front of the queue
              if (approvalQueueRef.current.length === 1) {
                setPendingApproval({ command: cmd, toolCallId: call.id });
              }
            });
            setPendingApproval(null);
            // Dequeue — if more approvals are queued, show the next one
            approvalQueueRef.current.shift();
            if (approvalQueueRef.current.length > 0) {
              const next = approvalQueueRef.current[0];
              setPendingApproval({ command: next.command, toolCallId: next.toolCallId });
            }

            let resultContent: string;
            if (approved) {
              let output: string;
              if (cmd.startsWith('__DELETE__') || cmd.startsWith('__RENAME__')) {
                output = await executor.runApprovedFileOperation(cmd);
                resultContent = output;
              } else {
                output = await executor.runApprovedCommand(cmd, undefined, {
                  onOutput: (chunk, isStderr) => {
                    setExecutingTools((prev) =>
                      prev.map((t) =>
                        matchesCard(t)
                          ? {
                              ...t,
                              output: (t.output || '') + (isStderr ? `[stderr] ${chunk}` : chunk),
                            }
                          : t
                      )
                    );
                  },
                  onStatus: (elapsedSecs) => {
                    setExecutingTools((prev) =>
                      prev.map((t) => (matchesCard(t) ? { ...t, elapsedSecs } : t))
                    );
                  },
                });
                resultContent = `Command: ${cmd}\n${output}`;
              }
              setExecutingTools((prev) => prev.map((t) => matchesCard(t) ? { ...t, status: 'completed' as const, output } : t));
              if (cmd.startsWith('__DELETE__') || cmd.startsWith('__RENAME__')) {
                onFileExplorerRefresh();
                // Extract path from the encoded command and notify editor
                const encodedPath = cmd.replace(/^__(DELETE|RENAME)__/, '');
                if (encodedPath) onFileModified?.(encodedPath);
              }
            } else {
              resultContent = cmd.startsWith('__DELETE__')
                ? `Deletion skipped by user`
                : cmd.startsWith('__RENAME__')
                ? `Rename skipped by user`
                : `Command skipped by user: ${cmd}`;
              setExecutingTools((prev) => prev.map((t) => matchesCard(t) ? { ...t, status: 'failed' as const } : t));
            }
            return { toolCallId: call.id, content: resultContent };
          }

          if (pendingEdit) {
            newEdits.push(pendingEdit);
            pendingEditByToolCallId.set(call.id, pendingEdit);
            onStreamingWriteDone?.();
            successfulEdits++;
            hadEditThisStep = true;
            stepsWithoutEdit = 0;
          }
          setExecutingTools((prev) => prev.map((t) => matchesCard(t) ? {
            ...t,
            status: 'completed' as const,
            args: pendingEdit
                ? {
                  ...t.args,
                  __editKind: pendingEdit.kind,
                  __diffAdded: pendingEdit.addedLines,
                  __diffRemoved: pendingEdit.removedLines,
                  __pendingEditId: pendingEdit.id,
                  __reviewCount: pendingEdit.editCount,
                }
              : t.args,
          } : t));
          const needsRefresh = ['create_directory', 'write_file', 'edit_file'].includes(call.function.name);
          if (needsRefresh) onFileExplorerRefresh();
          const resultPreview = toolResult.startsWith('Error') ? `ERROR: ${toolResult.slice(0, 200)}` : `OK: ${toolResult.slice(0, 120)}`;
          agentLog(`Step ${step} | ${call.function.name} result → ${resultPreview}${toolResult.length > 200 ? '...' : ''}`).catch(() => {});
          return { toolCallId: call.id, content: toolResult, pendingEdit, needsRefresh };
        }

        // Split into parallel (read-only) and sequential (write/dangerous) groups
        const parallelCalls = toolCalls.filter(c => READ_ONLY_TOOLS.has(c.function.name));
        let sequentialCalls = toolCalls.filter(c => !READ_ONLY_TOOLS.has(c.function.name));

        const WRITE_TOOLS = new Set(['edit_file', 'write_file', 'create_directory']);

        // ─── Deduplicate write tools across steps ───
        // If the model tries to edit the same file with the same search string
        // it already used, skip it and tell the model to move on.
        // Key includes searchHash so different edits to the same file are allowed.
        for (const call of [...sequentialCalls]) {
          if (!WRITE_TOOLS.has(call.function.name)) continue;
          try {
            const args = JSON.parse(call.function.arguments) as Record<string, unknown>;
            const path = String(args.path || '');
            const search = String(args.search || '');
            const searchHash = search.slice(0, 80);
            // Check if this exact edit (same file + same search string) was already attempted
            const alreadyDone = loopHistory.some(h =>
              h.toolName === call.function.name && h.primaryArg === path && h.searchHash === searchHash && !h.wasError
            );
            if (alreadyDone && search) {
              // Remove from sequentialCalls and add a skip result
              sequentialCalls = sequentialCalls.filter(c => c.id !== call.id);
              toolResultMessages.push({
                role: 'tool',
                content: `Skipped: You already edited ${path} with the same search string in a previous step. Try a different search string or use write_file to replace the whole file. If the task is complete, call attempt_completion.`,
                tool_call_id: call.id,
              });
              // Count dedup-block toward the write_file fallback threshold
              const failCount = (failedEditsPerFile.get(path) || 0) + 1;
              failedEditsPerFile.set(path, failCount);
              if (failCount >= FAILED_EDIT_THRESHOLD) {
                chatMessages.push({
                  role: 'system' as const,
                  content: `[SYSTEM: edit_file has failed/dedup-blocked ${failCount} times on "${path}". Stop retrying edit_file. Use write_file to overwrite the entire file with the corrected content — overwrite is now permitted for this file.]`,
                });
              }
            }
          } catch { /* ignore parse errors */ }
        }

        // Execute read-only tools in parallel
        if (parallelCalls.length > 0) {
          const parallelResults = await Promise.all(parallelCalls.map(c => executeOneToolCall(c)));
          for (const r of parallelResults) {
            toolResultMessages.push({ role: 'tool', content: r.content, tool_call_id: r.toolCallId });
          }
        }

        // Execute write/dangerous tools sequentially with UI stagger
        const stagger = sequentialCalls.length > 1 ? 180 : 0;
        for (const call of sequentialCalls) {
          const r = await executeOneToolCall(call);
          toolResultMessages.push({ role: 'tool', content: r.content, tool_call_id: r.toolCallId });
          // Count commands, processes, tests, and file operations as progress
          const PROGRESS_TOOLS = new Set(['run_command', 'start_process', 'kill_process', 'run_tests', 'delete_path', 'rename_path', 'create_directory', 'batch_patch', 'apply_patch', 'write_file', 'edit_file', 'todowrite', 'attempt_completion']);
          if (PROGRESS_TOOLS.has(call.function.name) && !r.content.toLowerCase().startsWith('error') && !r.content.includes('skipped')) {
            hadEditThisStep = true;
            stepsWithoutEdit = 0;
            // Successful progress — the next computeStuckScore call will see
            // the non-error tail and recompute from scratch; clear the badge.
            if (agentStuck) setAgentStuck(false);
          }
          if (stagger) await new Promise((r2) => setTimeout(r2, stagger));
        }

        // ─── Non-useful turn detection ───
        // Count turns where EVERY tool call errored (malformed JSON, blocked
        // writes, etc.) and STOP once it happens 3 times in a row. Previously this
        // counter was incremented and reset but never read — pure dead code — so
        // the model could spend 20 steps hammering failing calls (steps 21→40 in
        // the logs were exactly this).
        if (toolCalls.length > 0) {
          const allErrors = toolResultMessages.length === 0 || toolResultMessages.every(r => r.content.toLowerCase().startsWith('error'));
          if (allErrors) {
            consecutiveNonUsefulTurns++;
          }
        }
        if (consecutiveNonUsefulTurns >= 3) {
          const editsPart = successfulEdits > 0
            ? `${successfulEdits} edit(s) were made before this. `
            : '';
          const failMessage: AgentMessage = {
            id: `msg-${Date.now()}-nonuseful`,
            role: 'assistant',
            content: `Stopping after ${consecutiveNonUsefulTurns} consecutive turns where every tool call failed. ${editsPart}You can continue by sending another message.`,
            createdAt: new Date().toISOString(),
          };
          updateSessionMessages(sessionId, (prev) => [...prev, failMessage]);
          dbSaveMessage(sessionId, failMessage);
          break;
        }

        setExecutingTools([]);

        // ─── Generic loop detection ───
        // Track (toolName, primaryArg, searchHash, wasError) for each tool call this step.
        // primaryArg is the first useful string arg (path, command, query, etc.)
        // — no hardcoded tool names or regex patterns.
        // Build a Map from toolResultMessages by tool_call_id so we can look up
        // results correctly even after one-write-per-step filtering changes indices.
        const resultMap = new Map(toolResultMessages.map(r => [r.tool_call_id, r]));
        for (let i = 0; i < toolCalls.length; i++) {
          const call = toolCalls[i];
          let primaryArg = '';
          let searchHash = '';
          try {
            const a = JSON.parse(call.function.arguments) as Record<string, unknown>;
            primaryArg = String(a.path || a.command || a.query || a.search || '');
            // Differentiate read_file offsets so reading different chunks of a
            // large file doesn't trigger the loop detector.
            if (call.function.name === 'read_file' && typeof a.offset === 'number') {
              primaryArg += `:${a.offset}`;
            }
            searchHash = String(a.search || '').slice(0, 80);
          } catch { /* empty */ }
          const resultMsg = resultMap.get(call.id);
          const wasError = resultMsg ? resultMsg.content.toLowerCase().startsWith('error') : false;
          loopHistory.push({ toolName: call.function.name, primaryArg, searchHash, wasError });
        }

        if (step > 1) {
          // ─── Loop detection (single source of truth) ───
          // computeStuckScore inspects the recent window and attributes a loopKey
          // to the CURRENT (last) call when it is itself part of an active
          // repetition. This replaces the old inline detector, which picked the
          // duplicate key from anywhere in the window and so reported
          // "write_file on fastapi_app.py" while the model was actually calling
          // read_file — an incoherent nudge the model correctly ignored.
          const stuck = computeStuckScore(loopHistory);
          const consecutiveErrors = stuck.signals.consecutiveErrors;

          // Active repetition involving the current call. nudgeCount tracks how
          // many times we've already nudged for THIS key: the model gets ONE
          // chance to change course; a second detection for the same key with
          // no behavior change means it is truly stuck and the loop stops.
          // (Codex/OpenCode behavior — you don't get 16 chances to repeat.)
          if (stuck.loopKey) {
            const nudgeCount = (loopNudgesByKey.get(stuck.loopKey) || 0) + 1;
            loopNudgesByKey.set(stuck.loopKey, nudgeCount);
            if (nudgeCount === 1) {
              // First nudge: name the tool the model is calling RIGHT NOW and
              // tell it exactly what to do differently.
              const reason = `You have called the same tool on the same target repeatedly (${stuck.loopKey.split('::').join(' on ')}).`;
              agentLog(`Step ${step} | LOOP DETECTED: ${reason} Injecting nudge (1st).`).catch(() => {});
              chatMessages.push({
                role: 'system' as const,
                content: `SYSTEM: ${reason} You are stuck in a loop. **DO NOT call this tool again with the same arguments.** Either call attempt_completion if the task is done, or choose a genuinely different next step (a different file, a different tool, or ask the user for clarification).`,
              });
              setAgentStuck(true);
            } else {
              // Already nudged once for this exact repetition and the model
              // repeated it anyway — stop cleanly instead of burning the rest of
              // the step budget.
              const editsPart = successfulEdits > 0
                ? `${successfulEdits} edit(s) were made before this. `
                : '';
              agentLog(`Step ${step} | LOOP DETECTED again (${stuck.loopKey}) after nudge — stopping.`).catch(() => {});
              const stopMessage: AgentMessage = {
                id: `msg-${Date.now()}-loop`,
                role: 'assistant',
                content: `Stopping — repeated the same action (${stuck.loopKey.split('::').join(' on ')}) after being told to stop. ${editsPart}You can continue by sending another message.`,
                createdAt: new Date().toISOString(),
              };
              updateSessionMessages(sessionId, (prev) => [...prev, stopMessage]);
              dbSaveMessage(sessionId, stopMessage);
              break;
            }
          } else if (consecutiveErrors >= 3) {
            // 3+ consecutive errors on WRITE tools at the tail. Read-only tools
            // don't count (exploratory). Distinct from the loopKey path above
            // because here there may be no single repeated key — just a failing
            // streak. Nudge once via the recovery prompt below.
            agentLog(`Step ${step} | LOOP DETECTED: last ${consecutiveErrors} tool calls all errored.`).catch(() => {});
          } else if (!stuck.isStuck) {
            // Score dropped below the threshold; clear the stuck indicator.
            if (agentStuck) setAgentStuck(false);
          }

          // ─── Doom-loop / stuck recovery ───
          // A stronger, strategy-offering prompt, cooldown-gated so it isn't
          // spammed every step. Fires on a high stuck score (multiple signals)
          // regardless of whether loopKey was set — e.g. a long error streak.
          if (
            stuck.isStuck &&
            (step - stuckLastRecoveryStep) >= STUCK_RECOVERY_COOLDOWN_STEPS
          ) {
            stuckLastRecoveryStep = step;
            agentLog(`Step ${step} | DOOM-LOOP RECOVERY (score=${stuck.score}): ${stuck.reason}`).catch(() => {});
            chatMessages.push({
              role: 'system' as const,
              content: STUCK_RECOVERY_PROMPT,
            });
            setAgentStuck(true);
          }

          // ─── Guard-saturation override ──
          // If recent tool results are dominated by "Skipped:" / re-read blocks
          // and no successful edits have happened yet, the model is stuck in a
          // read→blocked ping-pong. Force a one-shot pivot to edit_file before
          // giving up. (Only triggers once per task.)
          const last6Results = toolResultMessages.slice(-6);
          if (!saturationOverrideUsed && successfulEdits === 0 && last6Results.length >= 6) {
            const blockedCount = last6Results.filter(r =>
              r.content.startsWith('Skipped:') || r.content.startsWith('Error: You must read_file')
            ).length;
            if (blockedCount >= 4) {
              saturationOverrideUsed = true;
              recentReads.clear();
              agentLog(`Step ${step} | Guard-saturation override: forcing pivot (no edits yet)`).catch(() => {});
              chatMessages.push({
                role: 'system' as const,
                content: `[SYSTEM: STOP calling read_file. The file content is already in your context above. Call edit_file NOW with one specific change. Do not read_file or list_directory again until at least one edit succeeds.]`,
              });
            }
          }
        }

        // Build display content from the text portion of the response
        // Build structured tool results for display (match by tool_call_id, not index)
        // Filter out attempt_completion — its summary is shown as plain text, not a tool card.
        const toolResultItems = toolResultMessages
          .filter((r) => {
            const call = allToolCalls.find(c => c.id === r.tool_call_id);
            return call?.function.name !== 'attempt_completion';
          })
          .map((r) => {
            const call = allToolCalls.find(c => c.id === r.tool_call_id);
            let parsedArgs: Record<string, unknown> | undefined;
            if (call) {
              const rawArgs = call.function.arguments || '';
              try {
                parsedArgs = JSON.parse(rawArgs);
              } catch {
                // Strict parse failed (e.g. unescaped newlines in `replace`/`content`).
                // Fall back to regex extraction of common keys so the tool card
                // still shows the file name instead of the literal "file" placeholder.
                const fallback: Record<string, unknown> = {};
                const keyRegex = (k: string) => new RegExp(`"${k}"\\s*:\\s*"([^"\\\\]*(?:\\\\.[^"\\\\]*)*)"`);
                for (const k of ['path', 'file', 'file_path', 'filepath', 'filename', 'target_file', 'old_path', 'source', 'command', 'query']) {
                  const m = rawArgs.match(keyRegex(k));
                  if (m) fallback[k] = m[1].replace(/\\"/g, '"').replace(/\\\\/g, '\\');
                }
                if (Object.keys(fallback).length > 0) parsedArgs = fallback;
              }
            }
            const pendingEdit = pendingEditByToolCallId.get(r.tool_call_id);
            return {
              toolName: call?.function.name || 'unknown',
              content: r.content,
              toolCallId: r.tool_call_id,
              args: pendingEdit
                ? {
                    ...(parsedArgs || {}),
                    __editKind: pendingEdit.kind,
                    __diffAdded: pendingEdit.addedLines,
                    __diffRemoved: pendingEdit.removedLines,
                    __pendingEditId: pendingEdit.id,
                    __reviewCount: pendingEdit.editCount,
                  }
                : parsedArgs,
            };
          });

        const groupedToolResultItems = toolResultItems.reduce<typeof toolResultItems>((acc, item) => {
          const path = typeof item.args?.path === 'string' ? item.args.path : '';
          if (item.toolName !== 'edit_file' || !path) {
            acc.push(item);
            return acc;
          }

          const existing = acc.find((candidate) => candidate.toolName === 'edit_file' && candidate.args?.path === path);
          if (!existing) {
            acc.push({
              ...item,
              args: {
                ...(item.args || {}),
                __displayAction: 'Edited',
                __reviewCount: typeof item.args?.__reviewCount === 'number' ? item.args.__reviewCount : 1,
              },
            });
            return acc;
          }

          const existingCount = typeof existing.args?.__reviewCount === 'number' ? existing.args.__reviewCount : 1;
          const incomingCount = typeof item.args?.__reviewCount === 'number' ? item.args.__reviewCount : 1;
          existing.content = item.content;
          existing.args = {
            ...(item.args || {}),
            __displayAction: 'Edited',
            __reviewCount: Math.max(existingCount, incomingCount),
          };
          return acc;
        }, []);

        // If edits were proposed, strip fenced code blocks from the summary text —
        // the diff viewer already shows the code. This prevents duplication.
        // Also strip tool-call JSON blocks when tool results exist — they're shown
        // as UnifiedToolCard via msg.toolResults, so showing them in SmartContent
        // too would create duplicate cards.
        const rawContent = result.content || '';
        let cleanedContent = newEdits.length > 0 ? stripFencedCodeBlocks(rawContent) : rawContent;
        // Strip tool-call JSON blocks whenever tool calls were executed —
        // whether native (structured tool_calls) or text-recovered.
        // They're already shown as UnifiedToolCards via msg.toolResults,
        // so leaving them in SmartContent creates duplicate cards.
        if (toolCalls.length > 0) {
          cleanedContent = cleanedContent
            .replace(/```(?:tool_call|json)\n[\s\S]*?\n```/g, '')
            .replace(/<tool_call>[\s\S]*?<\/tool_call>/g, '')
            // Strip Hermes/ChatML function-call format
            .replace(/<function=\w+>[\s\S]*?<\/function>/g, '')
            // Also strip trailing </tool_call> or </function> tags without openers
            .replace(/<\/(?:tool_call|function)>/g, '')
            // Also strip bare JSON tool call objects that weren't fenced
            .replace(/\{\s*"name"\s*:\s*"[^"]+"\s*,\s*"arguments"\s*:\s*\{[\s\S]*?\}\s*\}/g, '')
            .replace(/\n{3,}/g, '\n\n')
            .trim();
        }
        // Prefer: completion summary > cleaned LLM text > empty (tool cards speak for themselves)
        const assistantContent = completionSummary || cleanedContent;

        const uniqueNewEdits = Array.from(new Map(newEdits.map((edit) => [edit.id, edit])).values());

        const assistantMessage: AgentMessage = {
          id: `msg-${Date.now()}-step${step}`,
          role: 'assistant',
          content: assistantContent || '',
          toolResults: groupedToolResultItems.length > 0 ? groupedToolResultItems : undefined,
          pendingEdits: uniqueNewEdits.length > 0 ? uniqueNewEdits : undefined,
          createdAt: new Date().toISOString(),
        };

        updateSessionMessages(sessionId, (prev) => [...prev, assistantMessage]);
        dbSaveMessage(sessionId, assistantMessage);
        onEditsUpdate(toolExecutor.getPendingEdits());

        // Step complete — clear streaming UI now that the message is in chat
        setIsStreaming(false);
        streamingContentRef.current = '';
        setStreamingContent('');

        // --- Text-only response handling (no tool calls) ---
        // The agent decides when it is done via attempt_completion. A text-only
        // turn is not a completion signal; nudge once, then keep looping.
        if (toolCalls.length === 0 && result.content) {
          // Allow plain conversational replies on step 1 to finish naturally.
          const userMessages = chatMessages.filter(m => m.role === 'user');
          const originalUserMessage = userMessages.length > 0 ? userMessages[0].content : '';
          const hasCodingKeywords = /\b(build|create|write|implement|fix|refactor|update|edit|add|generate)\b/i.test(originalUserMessage);
          const hasCodeBlock = /```[a-z0-9_-]*\n[\s\S]*?\n```/.test(result.content);
          const hasToolRef = /\b(read_file|write_file|edit_file|list_directory|search_code|run_command|create_directory|delete_path|rename_path)\b/.test(result.content);
          if (step === 1 && !hasCodeBlock && !hasToolRef && !hasCodingKeywords) {
            agentLog(`Step ${step} | Conversational response detected - no tool usage needed`).catch(() => {});
            break;
          }

          if (textOnlyRetries < MAX_TEXT_RETRIES) {
            textOnlyRetries++;
            agentLog(`Step ${step} | Corrective re-prompt ${textOnlyRetries}/${MAX_TEXT_RETRIES}: model output text without tools`).catch(() => {});
            chatMessages.push(
              { role: 'assistant' as const, content: result.content },
              { role: 'system' as const, content: ACTION_HINT_PROMPT },
            );
            continue;
          }

          // Model keeps explaining instead of acting — stop to avoid burning steps.
          agentLog(`Step ${step} | Max text-only retries exhausted - stopping`).catch(() => {});
          break;
        } else if (toolCalls.length > 0) {
          // Reset non-useful turn counters on any successful tool turn
          textOnlyRetries = 0;
          consecutiveNonUsefulTurns = 0;
        }

        // attempt_completion - agent is done
        if (completionSignaled) break;

        // --- Empty response handling (no tool calls, no text) ---
        // Empty responses can mean the model is done, but they can also mean
        // the model hit a token limit or glitched. Only treat as done if we've
        // already done edits AND the truncation handler hasn't already kicked
        // in (isTruncated is handled earlier with its own continue logic).
        if (toolCalls.length === 0 && !result.content) {
          if (successfulEdits > 0) {
            agentLog(`Step ${step} | Empty response after ${successfulEdits} edit(s) - model is done`).catch(() => {});
            const autoSummary = `Task complete. I have successfully made ${successfulEdits} edit(s) to your project.`;
            const doneMessage: AgentMessage = {
              id: `msg-${Date.now()}-autocomplete`,
              role: 'assistant',
              content: autoSummary,
              createdAt: new Date().toISOString(),
            };
            updateSessionMessages(sessionId, (prev) => [...prev, doneMessage]);
            dbSaveMessage(sessionId, doneMessage);
          }
          break;
        }

        // Feed tool results back as proper role: "tool" messages
        // When tool calls were recovered from text (not native API tool_calls),
        // the model doesn't understand the tool role, so convert results to
        // role: "user" messages instead — modeled on Continue.dev's approach.
        const usedNativeToolCalls = result.tool_calls.length > 0;
        const feedbackMessages = usedNativeToolCalls
          ? toolResultMessages
          : toolResultMessages.map(r => {
              // Find the matching tool call to include the tool name in the
              // feedback — small models need explicit context about which tool
              // produced this result, otherwise they can't self-correct.
              const matchingCall = toolCalls.find(c => c.id === r.tool_call_id);
              const toolLabel = matchingCall?.function.name || 'tool';
              return {
                role: 'user' as const,
                content: `[Result of ${toolLabel}]: ${r.content}`,
              };
            });

        const editRecoveryMessages = toolResultMessages.flatMap((r) => {
          if (!r.content.startsWith('Error: Search string not found')) return [];
          const matchingCall = toolCalls.find(c => c.id === r.tool_call_id);
          if (matchingCall?.function.name !== 'edit_file') return [];
          let path = 'the file';
          try {
            const args = JSON.parse(matchingCall.function.arguments || '{}') as Record<string, unknown>;
            path = String(args.path || path);
          } catch {
            // Keep generic path.
          }
          return [{
            role: 'system' as const,
            content: `Recovery instruction: the failed edit result already contains the current contents of "${path}". Do not call read_file for "${path}" again. Copy the exact block from the tool result and call edit_file once with a smaller search/replace. If you cannot identify the exact block, call attempt_completion with what is already done.`,
          }];
        });

        // When tool calls were recovered from text (not native function calling),
        // strip the ```json blocks from the assistant message. Otherwise the model
        // sees its own ```json output on the next step and tries to redo it,
        // causing the "write_file again on an existing file" loop.
        const cleanedAssistantContent = usedNativeToolCalls
          ? result.content
          : stripFencedCodeBlocks(result.content || '') || '';

        chatMessages.push(
          {
            role: 'assistant' as const,
            content: cleanedAssistantContent,
            tool_calls: usedNativeToolCalls ? toolCalls : undefined,
          },
          ...feedbackMessages,
          ...editRecoveryMessages,
        );

        // ─── LSP nudge ───
        // If any tool result reported lint errors, inject a system reminder
        // so the model addresses them before running tests or completing.
        const lintMatch = feedbackMessages
          .map((r) => /\bLint:\s*(\d+)\s+error\(s\)/.exec(r.content))
          .find((m) => m !== null);
        if (lintMatch && parseInt(lintMatch[1], 10) > 0) {
          chatMessages.push({
            role: 'system' as const,
            content: '[SYSTEM: LSP diagnostics reported errors in recent edits. Fix the reported errors before calling run_tests or attempt_completion.]',
          });
        }
      } catch (err) {
        isStreamingRef.current = false;
        setIsStreaming(false);
        if (stopRequestedRef.current) {
          persistStoppedPartial(sessionId);
        }
        streamingContentRef.current = '';
        setStreamingContent('');
        setExecutingTools([]);
        const errorMessage: AgentMessage = {
          id: `msg-${Date.now()}-err`,
          role: 'assistant',
          content: `Error: ${err instanceof Error ? err.message : 'Failed to get response'}`,
          createdAt: new Date().toISOString(),
        };
        updateSessionMessages(sessionId, (prev) => [...prev, errorMessage]);
        dbSaveMessage(sessionId, errorMessage);
        break;
      }

      // Track progress: if no successful edit this iteration, increment the stall counter
      if (!hadEditThisStep) stepsWithoutEdit++;
    }

    setAgentStep(0);
    setExecutingTools([]);
    stopRequestedRef.current = false;
    isStreamingRef.current = false;
    setIsStreaming(false);
  }, [selectedModel, agentMode, getToolExecutor, updateSessionMessages, onEditsUpdate, dbSaveMessage, onFileExplorerRefresh, persistStoppedPartial, onStreamingWriteDone, onFileModified]);

  // ─── A3: @-mention picker ───
  // Detect a trailing "@..." token in the input and fetch matching files via
  // glob search. The dropdown is rendered just above the textarea.
  useEffect(() => {
    if (mentionQuery === null) return;
    let cancelled = false;
    const q = mentionQuery.trim();
    const pattern = q.length === 0 ? '**/*' : `**/*${q}*`;
    (async () => {
      try {
        const matches = await globSearch(workspaceRoot, pattern, 12);
        if (cancelled) return;
        setMentionResults(matches.filter((m) => !m.is_dir).slice(0, 8).map((m) => m.path));
        setMentionIndex(0);
      } catch {
        if (!cancelled) setMentionResults([]);
      }
    })();
    return () => { cancelled = true; };
  }, [mentionQuery, workspaceRoot]);

  /** Detect trailing "@token" in the cursor position. Returns null if none. */
  const detectMentionTrigger = (text: string, caret: number): string | null => {
    const before = text.slice(0, caret);
    const m = before.match(/@([\w.\-/]*)$/);
    return m ? m[1] : null;
  };

  const handleInputChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const val = e.target.value;
    setInput(val);
    const caret = e.target.selectionStart || val.length;
    const trigger = detectMentionTrigger(val, caret);
    setMentionQuery(trigger);
  };

  const insertMention = (path: string) => {
    const ta = inputRefA3.current;
    const caret = ta?.selectionStart || input.length;
    const before = input.slice(0, caret);
    const after = input.slice(caret);
    const replaced = before.replace(/@([\w.\-/]*)$/, `@${path} `);
    setInput(replaced + after);
    setMentionQuery(null);
    setMentionResults([]);
    requestAnimationFrame(() => {
      if (ta) {
        ta.style.height = 'auto';
        ta.style.height = Math.min(ta.scrollHeight, 140) + 'px';
        ta.focus();
        const pos = (replaced).length;
        ta.setSelectionRange(pos, pos);
      }
    });
  };

  /** Resolve @path mentions in `text` to attached file blocks appended after.
   *  Returns the original text plus an "<attached_files>" section. */
  const resolveMentions = useCallback(
    async (text: string): Promise<string> => {
      const re = /@([A-Za-z0-9_./\\-]+\.[A-Za-z0-9]+)/g;
      const seen = new Set<string>();
      const matches: string[] = [];
      let m: RegExpExecArray | null;
      while ((m = re.exec(text)) !== null) {
        if (!seen.has(m[1])) {
          seen.add(m[1]);
          matches.push(m[1]);
        }
      }
      if (matches.length === 0) return text;
      const blocks: string[] = [];
      for (const path of matches) {
        try {
          const content = await readWorkspaceFile(path, workspaceRoot);
          const trimmed = content.length > 6000 ? content.slice(0, 6000) + '\n... (truncated)' : content;
          blocks.push(`<file path="${path}">\n${trimmed}\n</file>`);
        } catch { /* file missing — ignore */ }
      }
      if (blocks.length === 0) return text;
      return `${text}\n\n<attached_files>\n${blocks.join('\n\n')}\n</attached_files>`;
    },
    [workspaceRoot]
  );

  // ─── Send handler ───
  const handleSend = useCallback(async () => {
    handleSendRef.current = handleSend; // keep ref in sync for Build from Plan

    // Clear plan state FIRST — before any guard checks — so the plan card
    // never reappears regardless of whether the message gets queued or sent.
    setLatestPlan(null);
    setPlanName(null);

    if (!activeSession || !activeSessionId || !input.trim() || !!pendingApproval || !selectedModel) return;

    // ─── Slash commands (e.g. /lsp, /help) ───
    // Intercept at the top so slash input never reaches the model. Feedback is
    // posted to the active session and persisted like any assistant message.
    const trimmedInput = input.trim();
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
      setQueuedMessages((prev) => [...prev, input.trim()]);
      setInput('');
      const ta = inputRefA3.current;
      if (ta) { ta.style.height = 'auto'; }
      return;
    }

    // Phase 2: Prevent concurrent agent loops via run lock
    if (runLockRef.current) return;

    // Reset session auto-approve on a new user request
    setSessionAutoApproveCommands(false);

    let targetSessionId = resolveSessionId(activeSessionId);
    let localMessages = activeMessages;

    const userMessage: AgentMessage = {
      id: `msg-${Date.now()}`,
      role: 'user',
      content: input,
      createdAt: new Date().toISOString(),
    };
    // Remember correction-like user messages for future context.
    const lowerInput = input.trim().toLowerCase();
    const correctionPrefixes = ['no', 'wrong', 'incorrect', 'fix', 'actually', "don't", 'do not'];
    if (correctionPrefixes.some((prefix) => lowerInput.startsWith(prefix))) {
      updateMemory(workspaceRoot, { content: `User correction: ${input}`, tags: ['user-correction'] }).catch(() => {});
    }
    // A3: resolve @-mentions to attached file blocks before sending.
    let currentInput = await resolveMentions(input);
    if (pendingPlanContent) {
      currentInput = currentInput + `\n\n<approved_plan>\n${pendingPlanContent}\n</approved_plan>`;
      setPendingPlanContent(null);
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

    // Auto-title from first user message
    const autoTitle = currentInput.length > 40 ? currentInput.slice(0, 40) + '...' : currentInput;

    // Lazy create DB session for new chats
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
        dbSaveMessage(newId, userMessage);
      } catch (err) {
        console.error('Failed to create db session', err);
        return;
      }
    } else {
      // Auto-title existing sessions on their first message
      const session = sessions.find(s => s.id === targetSessionId);
      if (session && session.messages.length === 0 && session.title === 'New Chat') {
        setSessions(prev => prev.map(s => s.id === targetSessionId ? { ...s, title: autoTitle } : s));
        renameAgentSession(targetSessionId, autoTitle).catch(() => {});
      }
      updateSessionMessages(targetSessionId, (prev) => [...prev, userMessage]);
      dbSaveMessage(targetSessionId, userMessage);
    }

    // Detect project context for system prompt
    let projectContext: ProjectContext | undefined;
    let projectContextStr = '';
    try {
      projectContext = await detectProjectContext(workspaceRoot);
      projectContextStr = buildProjectContextPrompt(projectContext);
    } catch { /* ignore */ }

    // Read file tree from eager cache (rebuilt on refresh, never stale).
    let fileTreeStr = fileTreeCacheRef.current?.workspaceRoot === workspaceRoot
      ? fileTreeCacheRef.current.tree
      : '';

    // Load .openllm/memory.md project memory (§4.2)
    let projectMemory: AgentMemory = { entries: [] };
    let projectMemoryStr = '';
    try {
      projectMemory = await loadMemory(workspaceRoot);
      projectMemoryStr = formatMemoryBlock(projectMemory);
    } catch { /* memory file may not exist yet */ }

    // Load project rules from AGENTS.md / CLAUDE.md + global rules (§4.2)
    const projectRules = await resolveProjectRules(workspaceRoot);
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

    // Discover workspace skills and register them with the current executor.
    let skillCatalog = '';
    try {
      const skills = await discoverSkills({ workspaceRoot });
      getToolExecutor(activeSessionId).setAvailableSkills(skills);
      skillCatalog = formatSkillDefinitions(skills);
    } catch { /* skills directory may not exist */ }

    // Build a lightweight codebase index and inject a compact map into the prompt.
    let codebaseMapStr = '';
    try {
      const index = await getOrBuildCodebaseIndex(workspaceRoot, {
        globSearch,
        lspDocumentSymbols,
      });
      codebaseMapStr = formatCodebaseMap(index);
    } catch { /* ignore index failures — exploration still works without it */ }

    // §1.7 Environment injection (cwd, OS, date, git branch + dirty count)
    let envBlock = '';
    try {
      const env = await captureEnvironment(workspaceRoot);
      envBlock = '\n\n' + buildEnvBlock(env);
    } catch { /* ignore */ }

    const workspaceInfo = `Current workspace: ${workspaceRoot}${envBlock}${projectContextStr ? '\n' + projectContextStr : ''}${fileTreeStr}${codebaseMapStr ? '\n\n' + codebaseMapStr : ''}${projectMemoryStr ? '\n\n' + projectMemoryStr : ''}${rulesBlock ? '\n\n' + rulesBlock : ''}${skillCatalog ? '\n\n' + skillCatalog : ''}`;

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
    const mcpSystemMessage = await buildMcpToolsSystemMessage();

    const chatMessages: { role: 'user' | 'assistant' | 'system' | 'tool'; content: string }[] = [
      { role: 'system' as const, content: basePrompt },
      ...(isPlanMode ? [] : [{ role: 'system' as const, content: buildToolsSystemMessage(workspaceRoot) + mcpSystemMessage } as const]),
      { role: 'system' as const, content: workspaceInfo },
      ...localMessages.map((m) => ({ role: m.role as 'user' | 'assistant' | 'system' | 'tool', content: m.content })),
      { role: 'user' as const, content: currentInput + autoContextSuffix },
    ];

    // Tag this run's background processes so Stop can terminate them all.
    const runId = (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function')
      ? crypto.randomUUID()
      : `run-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const startExec = toolExecutorsRef.current[targetSessionId];
    if (startExec) startExec.setRunId(runId);
    // Reset phase state machine for the new run.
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
        setLatestPlan(planContent);
        const titleMatch = planContent.match(/^# (.+)$/m);
        const planTitle = titleMatch ? titleMatch[1].trim() : 'Untitled Plan';
        setPlanName(planTitle);
      }
    }
  }, [activeSession, activeSessionId, activeMessages, input, isStreaming, pendingApproval, selectedModel, agentMode, workspaceRoot, sessions, updateSessionMessages, resolveSessionId, runAgentLoop, dbSaveMessage, activeFilePath, activeSelection, resolveMentions]);

  const handleBuildFromPlan = useCallback(() => {
    if (!latestPlan) return;
    const planContent = latestPlan;
    setLatestPlan(null);
    setPlanName(null);
    setAgentMode('build');
    setPendingPlanContent(planContent);
    setPlanSendPending(true);
    setInput(`IMPLEMENT the following approved plan step-by-step. DO NOT rewrite the plan to a file. Just write the code.`);
  }, [latestPlan]);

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
    streamingContentRef.current = '';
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
    setPlanName(null);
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
            exec.rollbackCurrentStepEdits().then((reverted) => {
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
  }, [activeSessionId, persistStoppedPartial, onEditsUpdate, onFileExplorerRefresh, queuedMessages]);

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
      {/* Model selector + mode toggle */}
      <div className="px-4 pt-4 pb-3 border-b border-[rgba(250,249,245,0.05)] shrink-0">
        <div className="flex items-center justify-between mb-3">
          <div className="flex items-center gap-2">
            <p className="font-display text-base tracking-display text-[#faf9f5]">Agent</p>
            <span className={`h-1.5 w-1.5 rounded-full ${isStreaming ? 'bg-[#C15F3C] animate-pulse' : 'bg-[#5a9a6e]'}`} />
          </div>
          <p className="text-[10px] text-[#6c6a64] font-mono uppercase tracking-widest">
            {isStreaming ? (
              <span className="text-[#C15F3C]">
                Step {agentStep}
                {agentStep > 0 && <span className="text-[#6c6a64]"> / MAX</span>}
              </span>
            ) : agentMode === 'auto' ? 'Auto' : agentMode === 'plan' ? 'Plan' : 'Build'}
          </p>
        </div>
        <div className="flex items-center gap-1 bg-[#1a1a18] rounded-lg p-0.5 border border-[rgba(250,249,245,0.05)] mb-3">
            <button
              onClick={() => { setAgentMode('plan'); setLatestPlan(null); setPlanName(null); }}
              className={`flex-1 px-2 py-1 text-[10px] font-medium uppercase tracking-widest rounded-md transition-all ${
                agentMode === 'plan'
                  ? 'bg-[#C15F3C] text-white'
                  : 'text-[#6c6a64] hover:text-[#e8e4dc]'
              }`}
            >
              Plan
            </button>
            <button
              onClick={async () => {
                setAgentMode('build');
                try {
                  const planContent = await readWorkspaceFile('plan.md', workspaceRoot);
                  if (planContent) {
                    setPendingPlanContent(planContent);
                  }
                } catch {
                  // no plan.md exists — proceed without injection
                }
              }}
              className={`flex-1 px-2 py-1 text-[10px] font-medium uppercase tracking-widest rounded-md transition-all ${
                agentMode === 'build'
                  ? 'bg-[#C15F3C] text-white'
                  : 'text-[#6c6a64] hover:text-[#e8e4dc]'
              }`}
            >
              Build
            </button>
            <button
              data-testid={TEST_IDS.autoModeToggle}
              onClick={() => {
                if (agentMode === 'auto') return;
                if (!autoConfirmed) {
                  const ok = window.confirm('Auto mode lets the AI modify files and run commands without asking for permission. Are you sure?');
                  if (!ok) return;
                  setAutoConfirmed(true);
                }
                setAgentMode('auto');
              }}
              className={`flex-1 px-2 py-1 text-[10px] font-medium uppercase tracking-widest rounded-md transition-all ${
                agentMode === 'auto'
                  ? 'bg-[#B33A3A] text-white'
                  : 'text-[#6c6a64] hover:text-[#e8e4dc]'
              }`}
            >
              Auto
            </button>
        </div>
        <select
          data-testid={TEST_IDS.modelSelector}
          value={selectedModel}
          onChange={(e) => setSelectedModel(e.target.value)}
          className="w-full bg-[#1a1a18] border border-[rgba(250,249,245,0.07)] text-white text-xs rounded-lg px-3 py-2 focus:outline-none focus:border-[#C15F3C] transition-colors"
        >
          {categorizedModels.local.length > 0 && (
            <optgroup label="Local Models">
              {categorizedModels.local.map((model) => (
                <option key={model} value={model}>{model}</option>
              ))}
            </optgroup>
          )}
          {categorizedModels.openrouter.length > 0 && (
            <optgroup label="OpenRouter">
              {categorizedModels.openrouter.map((model) => (
                <option key={model.id} value={model.id}>{model.name}</option>
              ))}
            </optgroup>
          )}
          {categorizedModels.openai.length > 0 && (
            <optgroup label="OpenAI">
              {categorizedModels.openai.map((model) => (
                <option key={model.id} value={model.id}>{model.name}</option>
              ))}
            </optgroup>
          )}
          {categorizedModels.claude.length > 0 && (
            <optgroup label="Claude">
              {categorizedModels.claude.map((model) => (
                <option key={model.id} value={model.id}>{model.name}</option>
              ))}
            </optgroup>
          )}
        </select>

        {/* Context bar — always visible under the model selector */}
        {activeMessages.length > 0 && <ContextBar token={<ContextToken activeMessages={activeMessages} />} />}
      </div>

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
            <DiffViewer edit={activeDiffEdit} onAccept={handleAcceptEdit} onReject={handleRejectEdit} />
          </div>
        </div>
      )}

      {/* Messages */}
      <div ref={messagesContainerRef} data-testid={TEST_IDS.messagesContainer} className="flex-1 overflow-y-auto overflow-x-hidden px-4 py-4 space-y-3 relative bg-[#141413] min-w-0" style={{ overflowAnchor: 'auto' }}>
        {activeMessages.length === 0 && !isStreaming && (
          <div className="text-center py-12">
            <img src="/animation-logo.gif" alt="Coding Agent" className="w-20 h-20 mx-auto mb-4 object-contain" />
            <h3 className="text-sm font-semibold text-white mb-1">Coding Agent</h3>
            <p className="text-[#a09d96] text-xs mb-4">Ask me to read, search, or edit code</p>
            <div className="flex flex-wrap gap-1.5 justify-center max-w-[240px] mx-auto">
              {['Read a file', 'Search code', 'Fix a bug', 'Run a command'].map((hint) => (
                <button
                  key={hint}
                  onClick={() => setInput(hint)}
                  className="click-scale px-2.5 py-1 bg-[#1f1e1b] border border-[rgba(250,249,245,0.10)] rounded-full text-[10px] text-[#B1ADA1] hover:text-white hover:border-[#C15F3C] transition-all"
                >
                  {hint}
                </button>
              ))}
            </div>
          </div>
        )}

        {activeMessages.map((msg) => (
          <div key={msg.id} data-testid={msg.role === 'user' ? TEST_IDS.messageUser : TEST_IDS.messageAssistant} className="animate-rise-in">
            {msg.role === 'user' ? (
              <div className="flex justify-end mb-2">
                <div className="max-w-[85%] rounded-2xl rounded-br-sm px-3.5 py-2 bg-[#C15F3C] text-white text-[13px] leading-relaxed select-text whitespace-pre-wrap break-words shadow-[0_8px_22px_-8px_rgba(193,95,60,0.55)]">
                  {msg.content}
                </div>
              </div>
            ) : msg.role === 'tool' ? (
              <div data-testid={TEST_IDS.toolResultCard} className="text-[11px] text-[#a09d96] px-2 py-1 bg-[#1a1a18] rounded-md border border-[rgba(250,249,245,0.07)]">
                <span className="font-medium text-[#B1ADA1]">Tool result:</span> {msg.content.slice(0, 200)}{msg.content.length > 200 ? '…' : ''}
              </div>
            ) : (
              <div className="space-y-2">
                {msg.content && (
                  <SmartContent text={msg.content} />
                )}
                {msg.toolResults && msg.toolResults.length > 0 && (
                  <div className="space-y-1">
                    {msg.toolResults.map((tr) =>
                      tr.toolName === 'run_command' ? (
                        <CommandRunCard
                          key={tr.toolCallId}
                          command={String(tr.args?.command || '')}
                          workspaceRoot={workspaceRoot}
                          status={tr.content.trimStart().startsWith('Error') || tr.content.includes('skipped') ? 'failed' : 'completed'}
                          output={tr.content}
                        />
                      ) : tr.toolName === 'todowrite' ? (
                        <PlanTodoCard
                          key={tr.toolCallId}
                          rawArgs={tr.args || {}}
                          status="completed"
                          resultContent={tr.content}
                        />
                      ) : (
                        <UnifiedToolCard
                          key={tr.toolCallId}
                          toolName={tr.toolName}
                          args={tr.args || {}}
                          status="completed"
                          resultContent={tr.content}
                          onOpenFile={handleOpenToolFile}
                        />
                      )
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        ))}

        {/* Continue button — shown when agent stopped mid-task */}
        {!isStreaming && !latestPlan && agentStep > 0 && activeMessages.length > 0 && (
          <div className="flex justify-center pt-1 pb-2">
            <button
              onClick={() => {
                const lastMsg = activeMessages[activeMessages.length - 1];
                if (lastMsg?.role === 'assistant') {
                  setInput('continue');
                  setTimeout(() => handleSendRef.current?.(), 50);
                }
              }}
              className="flex items-center gap-2 px-4 py-2 rounded-xl bg-[#1f1e1b] border border-[rgba(250,249,245,0.10)] text-[12px] text-[#B1ADA1] hover:text-white hover:border-[#C15F3C] transition-all font-medium"
            >
              <svg className="w-3.5 h-3.5 text-[#C15F3C]" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 9l3 3m0 0l-3 3m3-3H8m13 0a9 9 0 11-18 0 9 9 0 0118 0z" />
              </svg>
              Continue
            </button>
          </div>
        )}

        {/* Plan display + Build from Plan button */}
        {latestPlan && !isStreaming && (
          <div className="animate-rise-in space-y-3 px-1">
            <div className="rounded-xl border border-[rgba(250,249,245,0.10)] bg-[#1a1a18] overflow-hidden">
              <div className="flex items-center gap-2 px-3 py-2 border-b border-[rgba(250,249,245,0.07)] bg-[#1f1e1b]">
                <svg className="w-3.5 h-3.5 text-[#C15F3C]" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
                </svg>
                <span className="text-[11px] font-semibold text-[#e8e4dc]">Generated Plan</span>
              </div>
              <div className="p-3 text-[13px] text-[#e8e4dc] leading-relaxed whitespace-pre-wrap">
                <SmartContent text={latestPlan.split(/^\s*\d+\.\s+\[/m)[0] || latestPlan} />
              </div>
              <div className="p-0 border-t border-[rgba(250,249,245,0.07)]">
                <PlanTodoCard resultContent={latestPlan} status="completed" />
              </div>
            </div>
            <button
              onClick={handleBuildFromPlan}
              className="click-scale w-full flex items-center justify-center gap-2 px-4 py-2.5 bg-[#C15F3C] hover:bg-[#A84E2F] text-white text-[13px] font-medium rounded-xl transition-all shadow-lg"
            >
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 20l4-16m4 4l4 4-4 4M6 16l-4-4 4-4" />
              </svg>
              Build with Plan {planName ? `(${planName})` : ''}
            </button>
          </div>
        )}

        {(agentStep > 0 || isStreaming) && (
          <div className="flex items-center gap-1.5 px-2 py-1" data-testid={TEST_IDS.stepIndicator}>
            {isStreaming && <Spinner className="w-3 h-3 text-[#C15F3C]" />}
            <span className="text-[10px] text-[#C15F3C] font-medium">{streamingContent ? 'Thinking' : PHASE_LABELS[agentPhase]}</span>
            {agentStuck && (
              <span
                className="text-[9px] font-semibold text-[#f59e0b] bg-[rgba(245,158,11,0.12)] border border-[rgba(245,158,11,0.35)] rounded px-1.5 py-0.5"
                title="Agent appears stuck — a recovery strategy prompt has been injected."
                data-testid="agent-stuck-badge"
              >
                ⚠ Stuck
              </span>
            )}
            <span className="text-[9px] text-[#6c6a64] font-mono ml-1">Step {agentStep}</span>
          </div>
        )}

        {isStreaming && (
          <div className="space-y-2" data-testid="agent-streaming">
            {streamingContent ? (
              <SmartContent text={streamingContent} />
            ) : executingTools.length === 0 ? (
              <div data-testid={TEST_IDS.thinkingIndicator}>
                <ThinkingIndicator />
              </div>
            ) : null}
            {/* Live executing tool cards — filtered and deduped via useMemo */}
            {uniqueExecutingTools.length > 0 ? (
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
                        isPendingApproval={!!pendingApproval && !pendingApproval.command.startsWith('__') && tool.status === 'pending' && String(tool.args.command || '') === pendingApproval.command}
                        onRun={() => approvalQueueRef.current[0]?.resolve(true)}
                        onSkip={() => approvalQueueRef.current[0]?.resolve(false)}
                        onAutoApproveSession={() => {
                          setSessionAutoApproveCommands(true);
                          approvalQueueRef.current[0]?.resolve(true);
                        }}
                      />
                    ) : tool.name === 'todowrite' ? (
                      <PlanTodoCard rawArgs={tool.args} status={tool.status} />
                    ) : (
                      <UnifiedToolCard toolName={tool.name} args={tool.args} status={tool.status} onOpenFile={handleOpenToolFile} />
                    )}
                    </div>
                  ))}
                </div>
              ) : null}
          </div>
        )}

        {/* Pending file-op approval card (commands use inline CommandRunCard) */}
        {pendingApproval && (pendingApproval.command.startsWith('__DELETE__') || pendingApproval.command.startsWith('__RENAME__')) && (
          <div className="space-y-2" data-testid={TEST_IDS.commandApproval}>
            <CommandApprovalCard
              command={pendingApproval.command}
              onAllow={() => approvalQueueRef.current[0]?.resolve(true)}
              onSkip={() => approvalQueueRef.current[0]?.resolve(false)}
              onAutoApproveSession={() => {
                setSessionAutoApproveCommands(true);
                approvalQueueRef.current[0]?.resolve(true);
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
            <div className="px-3 pb-2 space-y-1 max-h-[200px] overflow-y-auto">
              {pendingEditsList.map((edit) => {
                const fileName = edit.path.split(/[\\/]/).pop() || edit.path;
                const addedLines = typeof edit.addedLines === 'number' ? edit.addedLines : 0;
                const removedLines = typeof edit.removedLines === 'number' ? edit.removedLines : 0;
                return (
                  <div
                    key={edit.id}
                    className="flex items-center gap-2 px-2 py-1.5 rounded-lg border border-[rgba(250,249,245,0.10)] bg-[#1f1e1b] hover:border-[#C15F3C]/40 text-[11px] transition-all"
                  >
                    <span className="flex-shrink-0"><FileIcon name={fileName} size={14} /></span>
                    <span
                      className="truncate flex-1 cursor-pointer text-[#e8e4dc]"
                      onClick={() => {
                        onFileSelect(edit.path);
                        setShowDiff(edit.id);
                      }}
                    >
                      {fileName}
                    </span>
                    <span className="px-1 py-0.5 rounded text-[9px] font-medium uppercase tracking-wider bg-[#D4A843]/20 text-[#D4A843]">
                      {edit.editCount > 1 ? `${edit.editCount} edits` : 'Edited'}
                    </span>
                    <span className="text-[10px] font-mono bg-[#1A2536] px-1.5 py-0.5 rounded whitespace-nowrap">
                      <span className="text-[#7AC090]">+{addedLines}</span>{' '}
                      <span className="text-[#E07070]">-{removedLines}</span>
                    </span>
                    <button
                      onClick={() => setShowDiff(edit.id)}
                      className="click-scale p-0.5 text-[#a09d96] hover:text-white transition-colors flex-shrink-0"
                      title="View diff"
                    >
                      <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 6h16M4 12h16M4 18h7" />
                      </svg>
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Input — hidden in minimal mode so AgentComposer owns input. */}
      <div className={`px-3 py-3 border-t border-[rgba(250,249,245,0.07)] bg-[#1a1a18] shrink-0 ${minimal ? 'hidden' : ''}`} hidden={minimal}>
        <div className="flex items-center justify-between mb-2">
          {/* N6 token counter + A4 auto-context chips */}
          <ContextStatusBar
            messages={activeMessages}
            activeFilePath={activeFilePath}
            activeSelection={activeSelection}
          />
          <button
            onClick={() => setAutoAcceptEdits(!autoAcceptEdits)}
            className={`flex items-center gap-2 px-3 py-1.5 rounded-full text-[11px] font-medium transition-all duration-300 shadow-sm border ${
              autoAcceptEdits 
                ? 'bg-[#C15F3C]/10 border-[#C15F3C]/30 text-[#C15F3C]' 
                : 'bg-[#1f1e1b] border-white/5 text-[#B1ADA1] hover:text-white hover:border-white/10'
            }`}
            title="Automatically apply file changes"
          >
            <div className={`relative w-7 h-4 rounded-full transition-colors duration-300 ${autoAcceptEdits ? 'bg-[#C15F3C]' : 'bg-[#383632]'}`}>
              <div className={`absolute left-[2px] top-[2px] w-3 h-3 rounded-full bg-white transition-transform duration-300 shadow-sm ${autoAcceptEdits ? 'translate-x-3' : 'translate-x-0'}`} />
            </div>
            Auto-apply edits
          </button>
        </div>
        {/* A3: @-mention picker dropdown */}
        {mentionQuery !== null && mentionResults.length > 0 && (
          <div className="mb-2 max-h-[180px] overflow-y-auto rounded-lg border border-[#2A303A] bg-[#11161D] shadow-lg">
            {mentionResults.map((path, idx) => (
              <button
                key={path}
                type="button"
                onMouseDown={(e) => { e.preventDefault(); insertMention(path); }}
                className={`click-scale w-full text-left px-3 py-1.5 text-[12px] font-mono truncate transition-colors ${
                  idx === mentionIndex ? 'bg-[#1F2A3A] text-[#F2D7CB]' : 'text-[#B1ADA1] hover:bg-[#1A2028]'
                }`}
              >
                <span className="text-[#C15F3C]">@</span>{path}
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
          <div className="flex items-end gap-2">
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
                  insertMention(mentionResults[mentionIndex]);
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
            placeholder={allModelIds.length === 0 ? 'No models available' : isStreaming ? 'Queue a message (agent is working)...' : 'Ask the agent... (@ to mention files, Shift+Enter for new line)'}
            disabled={!!pendingApproval || allModelIds.length === 0}
            rows={1}
            className="flex-1 bg-[#1f1e1b] border border-[rgba(250,249,245,0.10)] text-white text-[13px] rounded-xl pl-3 pr-3 py-3 focus:outline-none focus:border-[#C15F3C] placeholder-[#6c6a64] disabled:opacity-50 transition-all resize-none overflow-y-auto min-h-[44px] max-h-[140px] shadow-inner"
            onInput={(e) => {
              const target = e.target as HTMLTextAreaElement;
              target.style.height = 'auto';
              target.style.height = Math.min(target.scrollHeight, 140) + 'px';
            }}
          />
          {(() => {
            // Show Send when user has typed a message (queuing) or when not streaming.
            // Show Stop only when streaming with empty input.
            const showSend = !isStreaming || input.trim();
            if (!showSend) {
              return (
                <button
                  data-testid={TEST_IDS.stopBtn}
                  onClick={handleStop}
                  className="click-scale mb-1.5 w-7 h-7 flex items-center justify-center bg-[#C15F3C] hover:bg-[#A84E2F] text-white rounded-lg transition-all flex-shrink-0"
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
                onClick={handleSend}
                disabled={!input.trim() || allModelIds.length === 0}
                className="click-scale mb-1.5 w-7 h-7 flex items-center justify-center bg-[#C15F3C] hover:bg-[#A84E2F] text-white rounded-lg transition-all disabled:opacity-30 disabled:cursor-not-allowed flex-shrink-0"
                title={isStreaming ? 'Queue message' : 'Send'}
              >
                <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M5 12h14M12 5l7 7-7 7" />
                </svg>
              </button>
            );
          })()}
        </div>
      </div>
      </div>
      </>
      )}
    </div>
    </AgentErrorBoundary>
  );
  });
