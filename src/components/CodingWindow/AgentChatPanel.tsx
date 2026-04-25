import { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import { listen } from '@tauri-apps/api/event';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { stopChatGeneration } from '../../lib/tauri';
import {
  codingAgentChat,
  readWorkspaceFile,
  createAgentSession,
  listAgentSessions,
  getAgentMessages,
  saveAgentMessage,
  deleteAgentSession,
  type ChatCompletionResult,
} from '../../lib/coding/tauri';
import { ToolExecutor } from '../../lib/coding/toolExecutor';
import { getToolsForLlamaServer } from '../../lib/coding/tools';
import { detectProjectContext, buildProjectContextPrompt } from '../../lib/coding/projectDetector';
import type { PendingEdit, AgentMessage, ChatSession, ToolCallResult } from '../../lib/coding/types';
import { FileIcon } from '../../lib/coding/fileIcons';
import { DiffViewer } from './DiffViewer';
import { ChatSessionTabs } from './ChatSessionTabs';

interface AgentChatPanelProps {
  workspaceRoot: string;
  availableModels: string[];
  pendingEdits: PendingEdit[];
  onAcceptEdit: (id: string) => void;
  onRejectEdit: (id: string) => void;
  onEditsUpdate: (edits: PendingEdit[]) => void;
  onFileSelect: (path: string) => void;
}

const SYSTEM_PROMPT = `You are a precise, agentic coding assistant with full access to the user's workspace through tools.

## Core principles
- Think step-by-step before each tool call. State a short plan before calling tools when the task is non-trivial.
- ALWAYS read a file before editing it. The \`search\` string in edit_file MUST be an exact, character-for-character copy of the current file contents — whitespace, quotes, and line breaks must match.
- Prefer minimal, focused edits. Do NOT rewrite whole files unless necessary.
- When creating new files, use write_file. When changing existing files, use edit_file.
- You can call multiple tools per turn when they are independent.
- Paths can be relative to the workspace root (e.g. "src/main.ts") or absolute.

## Response style
- NEVER include fenced code blocks (\`\`\`) in your final summary — the user sees every change as a diff in the side panel. Repeating code is noise.
- After tools run, reply in 1–3 short sentences describing what changed and why.
- If a task is ambiguous, ask one clarifying question rather than guessing.
- If a tool call fails, read the error, adjust, and retry. Don't give up on simple tasks.`;

/** Strip fenced code blocks from a summary — keeps inline code. */
function stripFencedCodeBlocks(content: string): string {
  // Remove ```lang\n...\n``` fences but preserve surrounding text
  return content.replace(/```[\w-]*\n[\s\S]*?\n```/g, '').replace(/\n{3,}/g, '\n\n').trim();
}

function ThinkingIndicator() {
  return (
    <div className="flex items-center gap-2.5 px-3 py-2">
      <div className="flex items-center gap-1">
        <span className="w-1.5 h-1.5 rounded-full bg-[#C15F3C] typing-dot" />
        <span className="w-1.5 h-1.5 rounded-full bg-[#C15F3C] typing-dot" />
        <span className="w-1.5 h-1.5 rounded-full bg-[#C15F3C] typing-dot" />
      </div>
      <span className="text-[11px] text-[#888] font-medium tracking-wide">Thinking…</span>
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

/** Extract tool call info from a raw tool_call JSON block */
function parseToolCallInfo(raw: string): ParsedToolCall | null {
  try {
    const parsed = JSON.parse(raw.trim());
    if (!parsed) return null;
    
    const toolName: string = (parsed.name || parsed.tool || '') as string;
    const args = (parsed.arguments || parsed.args || parsed.parameters || {}) as Record<string, string>;
    const path: string = args.path || args.file || '';
    const fileName = path ? (path.split(/[\\/]/).pop() || path) : '';
    const desc: string = args.description || '';

    const actionMap: Record<string, string> = {
      write_file: 'Creating',
      edit_file: 'Editing',
      read_file: 'Reading',
      search_code: 'Searching',
      list_directory: 'Listing',
      run_command: 'Running',
    };

    let displayName = fileName;
    if (toolName === 'run_command') {
      displayName = args.command || 'command';
    } else if (toolName === 'search_code') {
      displayName = args.query || 'code';
    } else if (!displayName) {
      displayName = toolName;
    }

    return {
      tool: toolName,
      fileName: displayName,
      action: actionMap[toolName] || 'Running',
      description: desc || (toolName === 'run_command' ? args.command || '' : ''),
    };
  } catch {
    return null;
  }
}

interface ContentSegment {
  type: 'text' | 'tool_call' | 'partial_tool_call';
  content: string;
  toolCall?: ParsedToolCall;
}

/** Split raw streaming / message text into text segments and tool-call card segments */
function splitContentSegments(text: string): ContentSegment[] {
  const segments: ContentSegment[] = [];
  // Match complete tool calls (xml tags, ```tool_call fences, and ```json fences with tool-call-like content)
  const regex = /(?:<tool_call>([\s\S]*?)<\/tool_call>|```(?:tool_call|json)\n([\s\S]*?)\n```)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(text)) !== null) {
    // Text before this tool call
    if (match.index > lastIndex) {
      const before = text.slice(lastIndex, match.index).trim();
      if (before) segments.push({ type: 'text', content: before });
    }
    const raw = match[1] || match[2];
    const info = parseToolCallInfo(raw);
    // Always show a card — even if parsing fails, show a generic one
    segments.push({
      type: 'tool_call',
      content: raw,
      toolCall: info || { tool: 'unknown', fileName: 'Tool Call', action: 'Running', description: '' },
    });
    lastIndex = regex.lastIndex;
  }

  // Remaining text after last match
  const remaining = text.slice(lastIndex);

  // Check for a partial / in-progress tool call at the end
  const partialXmlMatch = remaining.match(/<tool_call>[\s\S]*$/);
  const partialFenceMatch = remaining.match(/```(?:tool_call|json)\n[\s\S]*$/);

  if (partialXmlMatch) {
    const before = remaining.slice(0, partialXmlMatch.index).trim();
    if (before) segments.push({ type: 'text', content: before });
    const partialContent = partialXmlMatch[0].replace('<tool_call>', '').trim();
    const info = parseToolCallInfo(partialContent);
    segments.push({
      type: 'partial_tool_call',
      content: partialContent,
      toolCall: info || { tool: 'unknown', fileName: 'Processing...', action: 'Running', description: '' },
    });
  } else if (partialFenceMatch) {
    const before = remaining.slice(0, partialFenceMatch.index).trim();
    if (before) segments.push({ type: 'text', content: before });
    const partialContent = partialFenceMatch[0].replace(/```(?:tool_call|json)\n/, '').trim();
    const info = parseToolCallInfo(partialContent);
    segments.push({
      type: 'partial_tool_call',
      content: partialContent,
      toolCall: info || { tool: 'unknown', fileName: 'Processing...', action: 'Running', description: '' },
    });
  } else {
    const trimmed = remaining.trim();
    if (trimmed) segments.push({ type: 'text', content: trimmed });
  }

  return segments;
}

/** Styled tool-call card – shows file icon, name, action, and an animated spinner */
function ToolCallCard({ toolCall, isComplete }: { toolCall: ParsedToolCall; isComplete: boolean }) {
  const actionColors: Record<string, { bg: string; text: string; border: string }> = {
    Creating: { bg: 'bg-[#1a2f1a]', text: 'text-[#7AC090]', border: 'border-[#2a4a2a]' },
    Editing:  { bg: 'bg-[#2a2510]', text: 'text-[#D4A843]', border: 'border-[#3a3520]' },
    Reading:  { bg: 'bg-[#1a1a2f]', text: 'text-[#7A9AC0]', border: 'border-[#2a2a4a]' },
    Searching:{ bg: 'bg-[#2a1a2a]', text: 'text-[#C07AB0]', border: 'border-[#3a2a3a]' },
    Listing:  { bg: 'bg-[#1a2a2a]', text: 'text-[#7AC0B0]', border: 'border-[#2a3a3a]' },
    Running:  { bg: 'bg-[#2a1a10]', text: 'text-[#C15F3C]', border: 'border-[#3a2a1a]' },
  };

  const colors = actionColors[toolCall.action] || actionColors.Running;

  return (
    <div className={`flex items-center gap-2 px-2.5 py-1.5 rounded-md border ${colors.bg} ${colors.border} transition-all`}>
      {/* File icon / tool icon */}
      <span className="flex-shrink-0">
        {toolCall.tool === 'run_command' ? (
          <svg className="w-3.5 h-3.5 text-[#D4A843]" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 10V3L4 14h7v7l9-11h-7z"/></svg>
        ) : toolCall.tool === 'search_code' ? (
          <svg className="w-3.5 h-3.5 text-[#C07AB0]" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z"/></svg>
        ) : toolCall.tool === 'list_directory' ? (
          <svg className="w-3.5 h-3.5 text-[#7AC0B0]" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 7v10a2 2 0 002 2h14a2 2 0 002-2V9a2 2 0 00-2-2h-6l-2-2H5a2 2 0 00-2 2z"/></svg>
        ) : (
          <FileIcon name={toolCall.fileName} size={14} />
        )}
      </span>

      {/* File name */}
      <span className="text-[11px] text-[#D4D4D4] truncate flex-1 font-mono">{toolCall.fileName}</span>

      {/* Action badge */}
      <span className={`text-[10px] font-medium uppercase tracking-wider ${colors.text} flex items-center gap-1 flex-shrink-0`}>
        {!isComplete && <Spinner className="w-2.5 h-2.5" />}
        {isComplete && (
          <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
          </svg>
        )}
        {isComplete ? 'Done' : toolCall.action}
      </span>
    </div>
  );
}

/** Live tool execution card — shown while agent is running tools */
function ToolExecutionCard({ tool }: { tool: { id: string; name: string; args: Record<string, unknown>; status: string } }) {
  const actionMap: Record<string, string> = {
    read_file: 'Reading',
    write_file: 'Creating',
    edit_file: 'Editing',
    list_directory: 'Listing',
    search_code: 'Searching',
    run_command: 'Running',
  };
  const action = actionMap[tool.name] || 'Running';
  const path = (tool.args.path as string) || '';
  const fileName = path ? (path.split(/[\\/]/).pop() || path) : (tool.args.command as string) || tool.name;

  const isDone = tool.status === 'completed';
  const isFailed = tool.status === 'failed';

  const statusColor = isFailed ? 'text-[#E07070]' : isDone ? 'text-[#7AC090]' : 'text-[#B1ADA1]';

  return (
    <div className="flex items-center gap-2 px-2.5 py-1.5 rounded-md border bg-[#111111] border-[#2A2A2A] transition-all">
      <span className="flex-shrink-0">
        {tool.name === 'run_command' ? (
          <svg className="w-3.5 h-3.5 text-[#D4A843]" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 10V3L4 14h7v7l9-11h-7z"/></svg>
        ) : tool.name === 'search_code' ? (
          <svg className="w-3.5 h-3.5 text-[#C07AB0]" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z"/></svg>
        ) : tool.name === 'list_directory' ? (
          <svg className="w-3.5 h-3.5 text-[#7AC0B0]" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 7v10a2 2 0 002 2h14a2 2 0 002-2V9a2 2 0 00-2-2h-6l-2-2H5a2 2 0 00-2 2z"/></svg>
        ) : (
          <FileIcon name={fileName} size={14} />
        )}
      </span>
      <span className="text-[11px] text-[#D4D4D4] truncate flex-1 font-mono">{fileName}</span>
      {typeof tool.args.offset === 'number' && typeof tool.args.limit === 'number' && (
        <span className="text-[10px] text-[#888]">, lines {tool.args.offset as number} to {(tool.args.offset as number) + (tool.args.limit as number) - 1}</span>
      )}
      <span className={`text-[10px] font-medium uppercase tracking-wider ${statusColor} flex items-center gap-1 flex-shrink-0`}>
        {!isDone && !isFailed && <Spinner className="w-2.5 h-2.5" />}
        {isDone && (
          <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
          </svg>
        )}
        {isFailed && (
          <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
          </svg>
        )}
        {isDone ? 'Done' : isFailed ? 'Failed' : action}
      </span>
    </div>
  );
}

/** Completed tool result card — shown in chat history for tool messages */
function ToolResultCard({ content, toolName }: { content: string; toolName?: string }) {
  // Extract tool name and file/command from content
  let displayTool = toolName || 'tool';
  let displayFile = '';
  let isError = content.startsWith('Error');

  const pathMatch = content.match(/(?:for|in|proposed for|from)\s+([\w/.\\-]+)/);
  if (pathMatch) displayFile = pathMatch[1].split(/[\\/]/).pop() || pathMatch[1];

  const cmdMatch = content.match(/Command:\s*(.+?)(?:\n|$)/);
  if (cmdMatch) {
    displayTool = 'run_command';
    displayFile = cmdMatch[1];
  }

  const actionMap: Record<string, string> = {
    read_file: 'Read',
    write_file: 'Created',
    edit_file: 'Edited',
    list_directory: 'Listed',
    search_code: 'Searched',
    run_command: 'Ran',
  };
  const action = actionMap[displayTool] || 'Ran';

  return (
    <div className={`flex items-center gap-2 px-2.5 py-1.5 rounded-md border transition-all ${isError ? 'bg-[#2a1010] border-[#3a2020]' : 'bg-[#111111] border-[#2A2A2A]'}`}>
      <span className="flex-shrink-0">
        {isError ? (
          <svg className="w-3.5 h-3.5 text-[#E07070]" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
          </svg>
        ) : displayTool === 'run_command' ? (
          <svg className="w-3.5 h-3.5 text-[#D4A843]" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 10V3L4 14h7v7l9-11h-7z"/></svg>
        ) : displayTool === 'search_code' ? (
          <svg className="w-3.5 h-3.5 text-[#C07AB0]" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z"/></svg>
        ) : displayTool === 'list_directory' ? (
          <svg className="w-3.5 h-3.5 text-[#7AC0B0]" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 7v10a2 2 0 002 2h14a2 2 0 002-2V9a2 2 0 00-2-2h-6l-2-2H5a2 2 0 00-2 2z"/></svg>
        ) : (
          <FileIcon name={displayFile || 'file'} size={14} />
        )}
      </span>
      <span className="text-[11px] text-[#D4D4D4] truncate flex-1 font-mono">{displayFile || action}</span>
      <span className={`text-[10px] font-medium uppercase tracking-wider flex items-center gap-1 flex-shrink-0 ${isError ? 'text-[#E07070]' : 'text-[#7AC090]'}`}>
        {isError ? (
          <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
          </svg>
        ) : (
          <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
          </svg>
        )}
        {isError ? 'Error' : action}
      </span>
    </div>
  );
}

/** Inline edit summary card — "Edited style.css +447 -36" */
function EditSummaryCard({ editSummary }: { editSummary: { path: string; added: number; removed: number } }) {
  const fileName = editSummary.path.split(/[\\/]/).pop() || editSummary.path;
  return (
    <div className="flex items-center gap-2 px-2.5 py-1.5 rounded-md border bg-[#111111] border-[#2A2A2A]">
      <span className="flex-shrink-0">
        <svg className="w-3.5 h-3.5 text-[#7AC090]" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
        </svg>
      </span>
      <span className="text-[11px] text-[#D4D4D4] font-medium">Edited</span>
      <span className="text-[11px] text-[#D4D4D4] truncate flex-1 font-mono">{fileName}</span>
      <span className="text-[10px] font-mono text-[#7AC090]">+{editSummary.added}</span>
      <span className="text-[10px] font-mono text-[#E07070]">-{editSummary.removed}</span>
    </div>
  );
}

/** Command approval card with Allow / Skip buttons */
function CommandApprovalCard({ command, onAllow, onSkip }: { command: string; onAllow: () => void; onSkip: () => void }) {
  return (
    <div className="rounded-xl border border-[#2A2A2A] bg-[#111111] overflow-hidden">
      {/* Header */}
      <div className="flex items-center gap-2 px-3 py-2 border-b border-[#2A2A2A]">
        <svg className="w-3.5 h-3.5 text-[#D4A843]" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 10V3L4 14h7v7l9-11h-7z" />
        </svg>
        <span className="text-[11px] text-[#B1ADA1] font-medium">Run</span>
        <span className="text-[11px] text-[#D4A843] font-mono bg-[#2A2510] px-1.5 py-0.5 rounded">pwsh</span>
        <span className="text-[11px] text-[#B1ADA1]">command?</span>
      </div>
      {/* Command text */}
      <div className="px-3 py-2 bg-[#0A0A0A]">
        <code className="text-[11px] text-[#D4D4D4] font-mono">{command}</code>
      </div>
      {/* Actions */}
      <div className="flex items-center gap-2 px-3 py-2">
        <button
          onClick={onAllow}
          className="flex items-center gap-1 px-3 py-1 bg-[#5a9a6e]/20 hover:bg-[#5a9a6e]/30 text-[#7AC090] text-[11px] font-medium rounded-lg transition-all"
        >
          <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
          </svg>
          Allow
        </button>
        <button
          onClick={onSkip}
          className="flex items-center gap-1 px-3 py-1 bg-[#2A2A2A] hover:bg-[#3A3A3A] text-[#B1ADA1] text-[11px] font-medium rounded-lg transition-all"
        >
          <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
          </svg>
          Skip
        </button>
      </div>
    </div>
  );
}

/** Renders streaming/message content, replacing tool_call blocks with styled cards */
function SmartContent({ text, isStreaming }: { text: string; isStreaming: boolean }) {
  const segments = useMemo(() => splitContentSegments(text), [text]);

  if (segments.length === 0) return null;

  return (
    <div className="space-y-2">
      {segments.map((seg, i) => {
        if (seg.type === 'text') {
          return (
            <div key={i} className="rounded-xl px-3.5 py-2.5 bg-[#1C1C1C] border border-[#2A2A2A]">
              <MarkdownContent content={seg.content} />
            </div>
          );
        }
        if ((seg.type === 'tool_call' || seg.type === 'partial_tool_call') && seg.toolCall) {
          return (
            <ToolCallCard
              key={i}
              toolCall={seg.toolCall}
              isComplete={seg.type === 'tool_call' && !isStreaming}
            />
          );
        }
        // Partial tool call without parseable info – show spinner
        if (seg.type === 'partial_tool_call') {
          return (
            <div key={i} className="flex items-center gap-3 px-3 py-2.5 rounded-lg border bg-[#1C1C1C] border-[#333]">
              <Spinner className="w-3.5 h-3.5 text-[#C15F3C]" />
              <span className="text-[10px] font-semibold uppercase tracking-wider text-[#B1ADA1]">Preparing...</span>
            </div>
          );
        }
        return null;
      })}
    </div>
  );
}

function MarkdownContent({ content }: { content: string }) {
  return (
    <div className="prose-invert text-xs leading-relaxed break-words [&_pre]:bg-[#0A0A0A] [&_pre]:border [&_pre]:border-[#333] [&_pre]:rounded-lg [&_pre]:p-3 [&_pre]:my-2 [&_pre]:overflow-x-auto [&_code]:text-[#C15F3C] [&_code]:before:content-[''] [&_code]:after:content-[''] [&_pre>_code]:text-[#D4D4D4] [&_p]:my-1 [&_ul]:my-1 [&_ol]:my-1 [&_li]:my-0.5 [&_h1]:text-sm [&_h2]:text-sm [&_h3]:text-xs [&_strong]:text-white [&_a]:text-[#C15F3C] [&_blockquote]:border-l-2 [&_blockquote]:border-[#C15F3C] [&_blockquote]:pl-3 [&_blockquote]:text-[#999] [&_table]:text-[11px] [&_th]:bg-[#1C1C1C] [&_th]:px-2 [&_th]:py-1 [&_td]:px-2 [&_td]:py-1 [&_td]:border [&_td]:border-[#333] [&_th]:border [&_th]:border-[#333]">
      <ReactMarkdown remarkPlugins={[remarkGfm]}>{content}</ReactMarkdown>
    </div>
  );
}

export function AgentChatPanel({
  workspaceRoot,
  availableModels,
  onAcceptEdit,
  onRejectEdit,
  onEditsUpdate,
  onFileSelect,
}: AgentChatPanelProps) {
  // ─── Session management ───
  const [sessions, setSessions] = useState<ChatSession[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string>('');
  const [sessionsLoaded, setSessionsLoaded] = useState(false);
  const activeSession = sessions.find((s) => s.id === activeSessionId) || sessions[0];

  // Load sessions from DB on mount (or create default)
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const dbSessions = await listAgentSessions(workspaceRoot);
        if (cancelled) return;
        if (dbSessions.length === 0) {
          // Create a default session in the DB
          const defaultDb = await createAgentSession('New Chat', availableModels[0] || '', workspaceRoot);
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
            messages: dbMessages.map((m) => ({
              id: m.id,
              role: m.role as 'user' | 'assistant' | 'tool',
              content: m.content,
              createdAt: m.created_at,
            })),
            modelName: dbSess.model_name,
            createdAt: dbSess.created_at,
            lastActiveAt: dbSess.updated_at,
          });
        }
        if (!cancelled) {
          setSessions(loaded);
          setActiveSessionId(loaded[0].id);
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
            modelName: availableModels[0] || '',
            createdAt: new Date().toISOString(),
            lastActiveAt: new Date().toISOString(),
          };
          setSessions([fallback]);
          setActiveSessionId(fallback.id);
          setSelectedModel(fallback.modelName);
          setSessionsLoaded(true);
        }
      }
    })();
    return () => { cancelled = true; };
  }, [workspaceRoot, availableModels]);

  // ─── Per-session state ───
  const [input, setInput] = useState('');
  const [isStreaming, setIsStreaming] = useState(false);
  const [streamingContent, setStreamingContent] = useState('');
  const [selectedModel, setSelectedModel] = useState(availableModels[0] || '');
  const [showDiff, setShowDiff] = useState<string | null>(null);
  const [agentStep, setAgentStep] = useState(0);
  const [autoMode, setAutoMode] = useState(false);
  const [showPendingBar, setShowPendingBar] = useState(false);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const streamSeqRef = useRef<number>(0);
  const stopRequestedRef = useRef(false);

  // ─── Live tool execution display ───
  const [executingTools, setExecutingTools] = useState<Array<{ id: string; name: string; args: Record<string, unknown>; status: 'pending' | 'executing' | 'completed' | 'failed' }>>([]);

  // ─── Command approval ───
  const [pendingApproval, setPendingApproval] = useState<{ command: string; toolCallId: string } | null>(null);
  const approvalResolveRef = useRef<((approved: boolean) => void) | null>(null);

  // ─── Tool executors per session (keyed by session ID) ───
  const toolExecutorsRef = useRef<Record<string, ToolExecutor>>({});

  const getToolExecutor = useCallback((sessionId: string): ToolExecutor => {
    if (!toolExecutorsRef.current[sessionId]) {
      toolExecutorsRef.current[sessionId] = new ToolExecutor(workspaceRoot);
    }
    return toolExecutorsRef.current[sessionId];
  }, [workspaceRoot]);

  // Reset executors when workspace changes
  useEffect(() => {
    toolExecutorsRef.current = {};
  }, [workspaceRoot]);

  const toolExecutor = getToolExecutor(activeSessionId);

  // ─── Sync edits ───
  const syncEdits = useCallback(() => {
    onEditsUpdate(toolExecutor.getPendingEdits());
  }, [onEditsUpdate, toolExecutor]);

  // ─── Streaming listener ───
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    const setup = async () => {
      unlisten = await listen<{ content: string; seq?: number }>('chat-token', (event) => {
        if (!isStreaming) return;
        const { content, seq } = event.payload;
        if (!content) return;
        if (seq !== undefined) {
          if (seq <= streamSeqRef.current) return;
          streamSeqRef.current = seq;
        }
        setStreamingContent((prev) => prev + content);
      });
    };
    setup();
    return () => { if (unlisten) unlisten(); };
  }, [isStreaming]);

  // Auto-scroll
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [activeSession.messages, streamingContent]);

  // Update model when available models change
  useEffect(() => {
    if (availableModels.length > 0 && !selectedModel) {
      setSelectedModel(availableModels[0]);
    }
  }, [availableModels, selectedModel]);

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

  // Fire-and-forget DB persistence for a single message
  const dbSaveMessage = useCallback(async (sessionId: string, msg: AgentMessage) => {
    try {
      const toolCallsJson = msg.toolCalls ? JSON.stringify(msg.toolCalls) : undefined;
      await saveAgentMessage(sessionId, msg.role, msg.content, toolCallsJson);
    } catch { /* ignore DB write errors — state is the source of truth */ }
  }, []);

  const createNewSession = useCallback(async () => {
    try {
      const dbSession = await createAgentSession('New Chat', selectedModel, workspaceRoot);
      const newSession: ChatSession = {
        id: dbSession.id,
        title: dbSession.title,
        messages: [],
        modelName: dbSession.model_name,
        createdAt: dbSession.created_at,
        lastActiveAt: dbSession.updated_at,
      };
      setSessions((prev) => [...prev, newSession]);
      setActiveSessionId(newSession.id);
    } catch {
      // Fallback: in-memory only
      const newSession: ChatSession = {
        id: `session-${Date.now()}`,
        title: 'New Chat',
        messages: [],
        modelName: selectedModel,
        createdAt: new Date().toISOString(),
        lastActiveAt: new Date().toISOString(),
      };
      setSessions((prev) => [...prev, newSession]);
      setActiveSessionId(newSession.id);
    }
    setInput('');
    setShowDiff(null);
  }, [selectedModel, workspaceRoot]);

  const deleteSession = useCallback(async (id: string) => {
    try { await deleteAgentSession(id); } catch { /* ignore DB errors */ }
    setSessions((prev) => {
      const filtered = prev.filter((s) => s.id !== id);
      if (filtered.length === 0) {
        // Create a new fallback session in memory (DB sync on next interaction)
        const fallback: ChatSession = {
          id: `session-${Date.now()}`,
          title: 'New Chat',
          messages: [],
          modelName: selectedModel,
          createdAt: new Date().toISOString(),
          lastActiveAt: new Date().toISOString(),
        };
        return [fallback];
      }
      return filtered;
    });
    if (activeSessionId === id) {
      setSessions((prev) => {
        setActiveSessionId(prev[prev.length - 1].id);
        return prev;
      });
    }
    // Clean up executor
    delete toolExecutorsRef.current[id];
  }, [activeSessionId, selectedModel]);

  const renameSession = useCallback((id: string, title: string) => {
    setSessions((prev) => prev.map((s) => s.id === id ? { ...s, title } : s));
  }, []);

  // ─── Core agent loop ───
  const runAgentLoop = useCallback(async (
    sessionId: string,
    initialMessages: { role: 'user' | 'assistant' | 'system' | 'tool'; content: string; tool_call_id?: string; tool_calls?: ToolCallResult[] }[],
    _currentMessages: AgentMessage[],
  ) => {
    const executor = getToolExecutor(sessionId);
    let chatMessages = [...initialMessages];
    let step = 0;
    const tools = getToolsForLlamaServer();

    while (!stopRequestedRef.current) {
      step++;
      setAgentStep(step);
      setIsStreaming(true);
      setStreamingContent('');
      streamSeqRef.current = 0;
      setExecutingTools([]);

      try {
        let result: ChatCompletionResult | undefined;
        let lastErr: unknown;
        for (let attempt = 0; attempt < 3; attempt++) {
          try {
            result = await codingAgentChat(selectedModel, chatMessages, tools);
            break; // success
          } catch (err) {
            lastErr = err;
            if (attempt < 2) {
              // Wait before retrying (exponential backoff: 500ms, 1000ms)
              await new Promise((r) => setTimeout(r, 500 * (attempt + 1)));
            }
          }
        }
        if (!result) {
          throw lastErr;
        }

        setStreamingContent('');
        setIsStreaming(false);
        streamSeqRef.current = 0;

        if (stopRequestedRef.current) break;

        // Execute structured tool calls from the backend
        const toolCalls = result.tool_calls;
        const newEdits: PendingEdit[] = [];
        const toolResultMessages: { role: 'tool'; content: string; tool_call_id: string }[] = [];

        // Populate live tool execution display
        setExecutingTools(toolCalls.map((call) => ({
          id: call.id,
          name: call.function.name,
          args: (() => { try { return JSON.parse(call.function.arguments); } catch { return {}; } })(),
          status: 'pending' as const,
        })));

        for (const call of toolCalls) {
          let args: Record<string, unknown> = {};
          try {
            args = JSON.parse(call.function.arguments);
          } catch {
            setExecutingTools((prev) => prev.map((t) => t.id === call.id ? { ...t, status: 'failed' as const } : t));
            toolResultMessages.push({
              role: 'tool',
              content: `Error: Could not parse tool arguments: ${call.function.arguments}`,
              tool_call_id: call.id,
            });
            continue;
          }

          setExecutingTools((prev) => prev.map((t) => t.id === call.id ? { ...t, status: 'executing' as const } : t));

          const { result: toolResult, pendingEdit, needsApproval, command: cmd } = await executor.executeTool(call.function.name, args);

          // ─── Command approval pause ───
          if (needsApproval && cmd) {
            setExecutingTools((prev) => prev.map((t) => t.id === call.id ? { ...t, status: 'pending' as const } : t));
            setPendingApproval({ command: cmd, toolCallId: call.id });
            const approved = await new Promise<boolean>((resolve) => {
              approvalResolveRef.current = resolve;
            });
            setPendingApproval(null);
            approvalResolveRef.current = null;

            let resultContent: string;
            if (approved) {
              const output = await executor.runApprovedCommand(cmd);
              resultContent = `Command: ${cmd}\n${output}`;
              setExecutingTools((prev) => prev.map((t) => t.id === call.id ? { ...t, status: 'completed' as const } : t));
            } else {
              resultContent = `Command skipped by user: ${cmd}`;
              setExecutingTools((prev) => prev.map((t) => t.id === call.id ? { ...t, status: 'failed' as const } : t));
            }
            toolResultMessages.push({
              role: 'tool',
              content: resultContent,
              tool_call_id: call.id,
            });
            continue;
          }

          if (pendingEdit) newEdits.push(pendingEdit);
          setExecutingTools((prev) => prev.map((t) => t.id === call.id ? { ...t, status: 'completed' as const } : t));
          toolResultMessages.push({
            role: 'tool',
            content: toolResult,
            tool_call_id: call.id,
          });
        }

        setExecutingTools([]);

        // Build display content from the text portion of the response
        // Build structured tool results for display
        const toolResultItems = toolResultMessages.map((r, i) => {
          const call = toolCalls[i];
          return {
            toolName: call?.function.name || 'unknown',
            content: r.content,
            toolCallId: r.tool_call_id,
          };
        });

        // If edits were proposed, strip fenced code blocks from the summary text —
        // the diff viewer already shows the code. This prevents duplication.
        const rawContent = result.content || '';
        const cleanedContent = newEdits.length > 0 ? stripFencedCodeBlocks(rawContent) : rawContent;
        const assistantContent = cleanedContent || (newEdits.length > 0 ? 'Proposed the changes above.' : '');

        const assistantMessage: AgentMessage = {
          id: `msg-${Date.now()}-step${step}`,
          role: 'assistant',
          content: assistantContent || (newEdits.length > 0 ? 'Proposed the changes above.' : 'Done.'),
          toolResults: toolResultItems.length > 0 ? toolResultItems : undefined,
          pendingEdits: newEdits.length > 0 ? newEdits : undefined,
          createdAt: new Date().toISOString(),
        };

        updateSessionMessages(sessionId, (prev) => [...prev, assistantMessage]);
        dbSaveMessage(sessionId, assistantMessage);
        syncEdits();

        // If no tool calls were made, the agent is done — exit loop
        if (toolCalls.length === 0) break;

        // Feed tool results back as proper role: "tool" messages
        chatMessages = [
          ...chatMessages,
          {
            role: 'assistant' as const,
            content: result.content,
            tool_calls: toolCalls.length > 0 ? toolCalls : undefined,
          },
          ...toolResultMessages,
        ];
      } catch (err) {
        setStreamingContent('');
        setIsStreaming(false);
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
    }

    setAgentStep(0);
    setExecutingTools([]);
    stopRequestedRef.current = false;
  }, [selectedModel, getToolExecutor, updateSessionMessages, syncEdits, dbSaveMessage]);

  // ─── Send handler ───
  const handleSend = useCallback(async () => {
    if (!input.trim() || isStreaming || !!pendingApproval || !selectedModel) return;

    const userMessage: AgentMessage = {
      id: `msg-${Date.now()}`,
      role: 'user',
      content: input,
      createdAt: new Date().toISOString(),
    };

    const currentInput = input;
    updateSessionMessages(activeSessionId, (prev) => [...prev, userMessage]);
    dbSaveMessage(activeSessionId, userMessage);
    setInput('');
    stopRequestedRef.current = false;

    // Auto-title from first message
    if (activeSession.messages.length === 0) {
      const title = currentInput.length > 40 ? currentInput.slice(0, 40) + '...' : currentInput;
      renameSession(activeSessionId, title);
    }

    // Detect project context for system prompt
    let projectContextStr = '';
    try {
      const ctx = await detectProjectContext(workspaceRoot);
      projectContextStr = buildProjectContextPrompt(ctx);
    } catch { /* ignore */ }

    // Load OPENLLM.md project memory if it exists
    let projectMemory = '';
    try {
      projectMemory = await readWorkspaceFile('OPENLLM.md', workspaceRoot);
    } catch { /* file doesn't exist — that's fine */ }

    const workspaceInfo = `Current workspace: ${workspaceRoot}${projectContextStr ? '\n' + projectContextStr : ''}${projectMemory ? '\n\nProject memory (OPENLLM.md):\n' + projectMemory : ''}`;

    const chatMessages = [
      { role: 'system' as const, content: SYSTEM_PROMPT },
      { role: 'system' as const, content: workspaceInfo },
      ...activeSession.messages.map((m) => ({ role: m.role as 'user' | 'assistant' | 'system' | 'tool', content: m.content })),
      { role: 'user' as const, content: currentInput },
    ];

    await runAgentLoop(activeSessionId, chatMessages, activeSession.messages);
  }, [input, isStreaming, pendingApproval, selectedModel, activeSessionId, activeSession, workspaceRoot, updateSessionMessages, renameSession, runAgentLoop, dbSaveMessage]);

  const handleStop = useCallback(async () => {
    stopRequestedRef.current = true;
    try { await stopChatGeneration(); } catch { /* ignore */ }
    setIsStreaming(false);
    setStreamingContent('');
    streamSeqRef.current = 0;
    setAgentStep(0);
    setExecutingTools([]);
    // If waiting for command approval, resolve as skipped so loop exits
    if (approvalResolveRef.current) {
      approvalResolveRef.current(false);
      approvalResolveRef.current = null;
      setPendingApproval(null);
    }
  }, []);

  const handleAcceptEdit = useCallback(
    async (id: string) => {
      const { success, lintIssues } = await toolExecutor.acceptEdit(id);
      if (success) {
        syncEdits();
        onAcceptEdit(id);
        setShowDiff(null);

        // Add inline edit summary card to chat
        const edit = toolExecutor.getAllEdits().find((e) => e.id === id);
        if (edit) {
          const originalLines = edit.original.split('\n').length;
          const proposedLines = edit.proposed.split('\n').length;
          const added = Math.max(0, proposedLines - originalLines);
          const removed = Math.max(0, originalLines - proposedLines);
          const editNotif: AgentMessage = {
            id: `edit-notif-${Date.now()}`,
            role: 'assistant',
            content: '',
            editSummary: { path: edit.path, added, removed },
            createdAt: new Date().toISOString(),
          };
          updateSessionMessages(activeSessionId, (prev) => [...prev, editNotif]);
        }

        // Feed lint issues back to the agent as a tool result
        if (lintIssues && lintIssues.length > 0) {
          const lintMsg = lintIssues
            .map((i) => `${i.severity}: ${i.path}${i.line ? `:${i.line}` : ''} — ${i.message}`)
            .join('\n');
          updateSessionMessages(activeSessionId, (prev) => [
            ...prev,
            {
              id: `lint-${Date.now()}`,
              role: 'tool',
              content: `Lint issues found after edit:\n${lintMsg}\nPlease fix these issues.`,
              createdAt: new Date().toISOString(),
            },
          ]);
        }
      } else {
        console.error(`Accept failed for edit ${id}`);
      }
    },
    [toolExecutor, syncEdits, onAcceptEdit, activeSessionId, updateSessionMessages]
  );

  const handleRejectEdit = useCallback(
    (id: string) => {
      toolExecutor.rejectEdit(id);
      syncEdits();
      onRejectEdit(id);
      setShowDiff(null);
    },
    [toolExecutor, syncEdits, onRejectEdit]
  );

  const activeDiffEdit = useMemo(() => {
    if (!showDiff) return undefined;
    return toolExecutor.getAllEdits().find((e) => e.id === showDiff);
  }, [showDiff, toolExecutor]);

  // Auto-approve: when autoMode is on, accept all pending edits automatically
  const pendingEditsList = toolExecutor.getPendingEdits();
  useEffect(() => {
    if (!autoMode || pendingEditsList.length === 0) return;
    const timer = setTimeout(() => {
      for (const edit of pendingEditsList) {
        handleAcceptEdit(edit.id);
      }
    }, 300); // small delay so user can see the edit appear briefly
    return () => clearTimeout(timer);
  }, [autoMode, pendingEditsList.length]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="flex flex-col h-full bg-[#0A0A0A]">
      {!sessionsLoaded ? (
        <div className="flex-1 flex items-center justify-center">
          <div className="w-6 h-6 border-2 border-[#C15F3C] border-t-transparent rounded-full animate-spin" />
        </div>
      ) : (
      <>
      {/* Model selector */}
      <div className="px-3 py-2 border-b border-[#2A2A2A] bg-[#111111]">
        <select
          value={selectedModel}
          onChange={(e) => setSelectedModel(e.target.value)}
          className="w-full bg-[#1C1C1C] border border-[#333333] text-white text-xs rounded-lg px-2 py-1.5 focus:outline-none focus:border-[#C15F3C]"
        >
          {availableModels.map((model) => (
            <option key={model} value={model}>{model}</option>
          ))}
        </select>
      </div>

      {/* Session tabs */}
      <ChatSessionTabs
        sessions={sessions}
        activeSessionId={activeSessionId}
        onSelectSession={setActiveSessionId}
        onCreateSession={createNewSession}
        onDeleteSession={deleteSession}
        onRenameSession={renameSession}
      />

      {/* Diff viewer overlay */}
      {activeDiffEdit && (
        <div className="absolute inset-0 z-10 bg-[#0A0A0A] flex flex-col">
          <div className="flex items-center justify-between px-3 py-2 border-b border-[#2A2A2A] bg-[#111111]">
            <span className="text-xs text-[#D4D4D4]">
              {activeDiffEdit.path.split(/[\\/]/).pop()} — {activeDiffEdit.description}
            </span>
            <button
              onClick={() => setShowDiff(null)}
              className="p-1.5 bg-[#2A2A2A] hover:bg-[#3A3A3A] rounded-lg text-[#B1ADA1] hover:text-white transition-all"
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
      <div className="flex-1 overflow-y-auto px-3 py-4 space-y-3">
        {activeSession.messages.length === 0 && !isStreaming && (
          <div className="text-center py-12">
            <div className="w-14 h-14 mx-auto mb-4 rounded-2xl bg-gradient-to-br from-[#C15F3C] to-[#D47A5A] flex items-center justify-center shadow-lg shadow-[#C15F3C]/20">
              <svg className="w-7 h-7 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M10 20l4-16m4 4l4 4-4 4M6 16l-4-4 4-4" />
              </svg>
            </div>
            <h3 className="text-sm font-semibold text-white mb-1">Coding Agent</h3>
            <p className="text-[#888] text-xs mb-4">Ask me to read, search, or edit code</p>
            <div className="flex flex-wrap gap-1.5 justify-center max-w-[240px] mx-auto">
              {['Read a file', 'Search code', 'Fix a bug', 'Run a command'].map((hint) => (
                <button
                  key={hint}
                  onClick={() => setInput(hint)}
                  className="px-2.5 py-1 bg-[#1C1C1C] border border-[#333] rounded-full text-[10px] text-[#B1ADA1] hover:text-white hover:border-[#C15F3C] transition-all"
                >
                  {hint}
                </button>
              ))}
            </div>
          </div>
        )}

        {activeSession.messages.map((msg) => (
          <div key={msg.id}>
            {msg.role === 'user' ? (
              <div className="flex justify-end">
                <div className="max-w-[85%] rounded-2xl rounded-br-sm px-3.5 py-2 bg-[#C15F3C] text-white text-xs leading-relaxed">
                  {msg.content}
                </div>
              </div>
            ) : msg.role === 'tool' ? (
              <ToolResultCard content={msg.content} />
            ) : msg.editSummary ? (
              <EditSummaryCard editSummary={msg.editSummary} />
            ) : (
              <div className="space-y-2">
                {msg.content && (
                  <SmartContent text={msg.content} isStreaming={false} />
                )}
                {msg.toolResults && msg.toolResults.length > 0 && (
                  <div className="space-y-1">
                    {msg.toolResults.map((tr) => (
                      <ToolResultCard key={tr.toolCallId} content={tr.content} toolName={tr.toolName} />
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        ))}

        {isStreaming && (
          <div className="space-y-2">
            {agentStep > 0 && (
              <div className="flex items-center gap-1.5 px-2 py-1">
                <Spinner className="w-3 h-3 text-[#C15F3C]" />
                <span className="text-[10px] text-[#C15F3C] font-medium">Step {agentStep}</span>
              </div>
            )}
            {streamingContent ? (
              <SmartContent text={streamingContent} isStreaming={true} />
            ) : (
              <ThinkingIndicator />
            )}
            {/* Live executing tool cards */}
            {executingTools.length > 0 && (
              <div className="space-y-1 pl-1">
                {executingTools.map((tool) => (
                  <ToolExecutionCard key={tool.id} tool={tool} />
                ))}
              </div>
            )}
          </div>
        )}

        {/* Pending command approval card */}
        {pendingApproval && (
          <div className="space-y-2">
            <CommandApprovalCard
              command={pendingApproval.command}
              onAllow={() => approvalResolveRef.current?.(true)}
              onSkip={() => approvalResolveRef.current?.(false)}
            />
          </div>
        )}

        <div ref={messagesEndRef} />
      </div>

      {/* Pending changes bar (Windsurf-style) */}
      {pendingEditsList.length > 0 && (
        <div className="border-t border-[#2A2A2A] bg-[#111111]">
          {/* Compact bar */}
          <div className="flex items-center gap-2 px-3 py-1.5">
            <button
              onClick={() => setShowPendingBar(!showPendingBar)}
              className="flex items-center gap-1.5 text-[11px] font-medium text-[#D4A843] hover:text-[#E0C060] transition-colors"
            >
              <svg className={`w-3 h-3 transition-transform ${showPendingBar ? 'rotate-180' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
              </svg>
              <span>{pendingEditsList.length} change{pendingEditsList.length !== 1 ? 's' : ''} pending</span>
            </button>
            <div className="flex-1" />
            {/* Auto mode toggle */}
            <button
              onClick={() => setAutoMode(!autoMode)}
              className={`flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-medium transition-all ${
                autoMode ? 'bg-[#C15F3C]/20 text-[#C15F3C]' : 'text-[#888] hover:text-[#B1ADA1]'
              }`}
              title={autoMode ? 'Auto-approve ON — edits accepted automatically' : 'Auto-approve OFF — manual approval required'}
            >
              <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                {autoMode ? (
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 10V3L4 14h7v7l9-11h-7z" />
                ) : (
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z" />
                )}
              </svg>
              Auto
            </button>
            {/* Accept all / Reject all */}
            <button
              onClick={async () => {
                const ids = pendingEditsList.map(e => e.id);
                for (const id of ids) await handleAcceptEdit(id);
              }}
              className="px-2 py-0.5 rounded text-[10px] font-medium bg-[#5a9a6e]/20 text-[#7AC090] hover:bg-[#5a9a6e]/40 transition-all"
            >
              Accept All
            </button>
            <button
              onClick={() => {
                const ids = pendingEditsList.map(e => e.id);
                for (const id of ids) handleRejectEdit(id);
              }}
              className="px-2 py-0.5 rounded text-[10px] font-medium bg-[#E07070]/20 text-[#E07070] hover:bg-[#E07070]/40 transition-all"
            >
              Reject All
            </button>
          </div>

          {/* Expanded file list */}
          {showPendingBar && (
            <div className="px-3 pb-2 space-y-1 max-h-[200px] overflow-y-auto">
              {toolExecutor.getAllEdits().map((edit) => {
                const fileName = edit.path.split(/[\\/]/).pop() || edit.path;
                const isNewFile = !edit.original;
                const isPending = edit.status === 'pending';
                const isAccepted = edit.status === 'accepted';
                const isRejected = edit.status === 'rejected';
                return (
                  <div
                    key={edit.id}
                    className={`flex items-center gap-2 px-2 py-1.5 rounded-lg border text-[11px] transition-all ${
                      isAccepted
                        ? 'border-[#5a9a6e]/30 bg-[#5a9a6e]/10'
                        : isRejected
                        ? 'border-[#666]/20 bg-[#1C1C1C]/50 opacity-50'
                        : 'border-[#333] bg-[#1C1C1C] hover:border-[#C15F3C]/40'
                    }`}
                  >
                    <span className="flex-shrink-0"><FileIcon name={fileName} size={14} /></span>
                    <span
                      className={`truncate flex-1 cursor-pointer ${isAccepted ? 'text-[#7AC090]' : isRejected ? 'text-[#888] line-through' : 'text-[#D4D4D4]'}`}
                      onClick={() => onFileSelect(edit.path)}
                    >
                      {fileName}
                    </span>
                    <span className={`px-1 py-0.5 rounded text-[9px] font-medium uppercase tracking-wider flex items-center gap-0.5 ${
                      isAccepted ? 'bg-[#5a9a6e]/20 text-[#7AC090]' :
                      isRejected ? 'bg-[#666]/20 text-[#888]' :
                      isNewFile ? 'bg-[#C15F3C]/20 text-[#C15F3C]' : 'bg-[#D4A843]/20 text-[#D4A843]'
                    }`}>
                      {isPending && isStreaming && <Spinner className="w-2 h-2" />}
                      {isAccepted ? (isNewFile ? 'Created' : 'Edited') : isRejected ? 'Rejected' : isNewFile ? 'Creating' : 'Editing'}
                    </span>
                    {isPending && (
                      <button
                        onClick={() => setShowDiff(edit.id)}
                        className="p-0.5 text-[#888] hover:text-white transition-colors flex-shrink-0"
                        title="View diff"
                      >
                        <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 6h16M4 12h16M4 18h7" />
                        </svg>
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Input */}
      <div className="px-3 py-3 border-t border-[#2A2A2A] bg-[#111111]">
        <div className="relative">
          <input
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                handleSend();
              }
            }}
            placeholder={availableModels.length === 0 ? 'No models available' : 'Ask the agent...'}
            disabled={isStreaming || !!pendingApproval || availableModels.length === 0}
            className="w-full bg-[#1C1C1C] border border-[#333333] text-white text-sm rounded-xl pl-3 pr-10 py-2.5 focus:outline-none focus:border-[#C15F3C] placeholder-[#555] disabled:opacity-50 transition-all"
          />
          {isStreaming || !!pendingApproval ? (
            <button
              onClick={handleStop}
              className="absolute right-2 top-1/2 -translate-y-1/2 w-7 h-7 flex items-center justify-center bg-[#C15F3C] hover:bg-[#A84E2F] text-white rounded-lg transition-all"
              title={!!pendingApproval ? 'Cancel' : 'Stop'}
            >
              <svg className="w-3 h-3" fill="currentColor" viewBox="0 0 24 24">
                <rect x="6" y="6" width="12" height="12" rx="1" />
              </svg>
            </button>
          ) : (
            <button
              onClick={handleSend}
              disabled={!input.trim() || !!pendingApproval || availableModels.length === 0}
              className="absolute right-2 top-1/2 -translate-y-1/2 w-7 h-7 flex items-center justify-center bg-[#C15F3C] hover:bg-[#A84E2F] text-white rounded-lg transition-all disabled:opacity-30 disabled:cursor-not-allowed"
              title="Send"
            >
              <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M5 12h14M12 5l7 7-7 7" />
              </svg>
            </button>
          )}
        </div>
      </div>
      </>
      )}
    </div>
  );
}
