import { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import { listen } from '@tauri-apps/api/event';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { stopChatGeneration } from '../../lib/tauri';
import { codingAgentChat } from '../../lib/coding/tauri';
import { ToolExecutor, parseToolCallsFromResponse, tryParseJSON } from '../../lib/coding/toolExecutor';
import { getToolDefinitionsForPrompt } from '../../lib/coding/tools';
import type { PendingEdit, AgentMessage, ChatSession } from '../../lib/coding/types';
import { getFileIcon } from '../../lib/coding/types';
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

const THINKING_WORDS = [
  'Thinking', 'Analyzing', 'Reading', 'Searching',
  'Crafting', 'Building', 'Weaving', 'Forging',
  'Compiling', 'Iterating',
];

const SYSTEM_PROMPT = `You are a coding assistant with access to the user's codebase. You can read files, search code, and propose edits.

Available tools:
{TOOLS}

To call a tool, wrap a JSON object in <tool_call> tags:
<tool_call>
{"name": "tool_name", "arguments": {"param": "value"}}
</tool_call>

Paths can be relative to the workspace root (e.g. "src/main.ts") or absolute.

Examples:

To read a file:
<tool_call>
{"name": "read_file", "arguments": {"path": "src/main.ts"}}
</tool_call>

To create a new file:
<tool_call>
{"name": "write_file", "arguments": {"path": "hello.py", "content": "print('hello')", "description": "Create hello.py"}}
</tool_call>

To edit an existing file (search must be a VERBATIM excerpt from the file):
<tool_call>
{"name": "edit_file", "arguments": {"path": "src/main.ts", "search": "console.log('old')", "replace": "console.log('new')", "description": "Update log message"}}
</tool_call>

Important rules:
- ALWAYS read a file before editing it so you know the exact content to search for
- The search field must be an EXACT copy of the code in the file
- Keep edits minimal and focused
- You can call multiple tools in one response
- After using tools, briefly summarize what you did`;

function ThinkingIndicator() {
  const [wordIndex, setWordIndex] = useState(0);
  const [opacity, setOpacity] = useState(1);

  useEffect(() => {
    const interval = setInterval(() => {
      setOpacity(0);
      setTimeout(() => {
        setWordIndex((prev) => (prev + 1) % THINKING_WORDS.length);
        setOpacity(1);
      }, 300);
    }, 2000);
    return () => clearInterval(interval);
  }, []);

  return (
    <div className="flex items-center gap-2 px-3 py-2">
      <div className="flex gap-1">
        <span className="w-1.5 h-1.5 rounded-full bg-[#C15F3C] animate-bounce" style={{ animationDelay: '0ms' }} />
        <span className="w-1.5 h-1.5 rounded-full bg-[#C15F3C] animate-bounce" style={{ animationDelay: '150ms' }} />
        <span className="w-1.5 h-1.5 rounded-full bg-[#C15F3C] animate-bounce" style={{ animationDelay: '300ms' }} />
      </div>
      <span
        className="text-xs text-[#C15F3C] font-medium transition-opacity duration-300"
        style={{ opacity }}
      >
        {THINKING_WORDS[wordIndex]}...
      </span>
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
    // Use the robust parser that handles unescaped newlines
    const parsed = tryParseJSON(raw.trim());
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
    <div className={`flex items-center gap-3 px-3 py-2.5 rounded-lg border ${colors.bg} ${colors.border} transition-all`}>
      {/* File icon */}
      <span className="text-base flex-shrink-0">
        {toolCall.tool === 'run_command' ? '⚡' : toolCall.tool === 'search_code' ? '🔍' : toolCall.tool === 'list_directory' ? '📁' : getFileIcon(toolCall.fileName)}
      </span>

      {/* File name and description */}
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2">
          <span className="text-xs font-medium text-[#D4D4D4] truncate">{toolCall.fileName}</span>
        </div>
        {toolCall.description && (
          <p className="text-[10px] text-[#888] truncate mt-0.5">{toolCall.description}</p>
        )}
      </div>

      {/* Action badge + spinner */}
      <div className="flex items-center gap-1.5 flex-shrink-0">
        {!isComplete && <Spinner className={`w-3 h-3 ${colors.text}`} />}
        {isComplete && (
          <svg className={`w-3 h-3 ${colors.text}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M5 13l4 4L19 7" />
          </svg>
        )}
        <span className={`text-[10px] font-semibold uppercase tracking-wider ${colors.text}`}>
          {isComplete ? (
            toolCall.action === 'Creating' ? 'Created' :
            toolCall.action === 'Editing' ? 'Edited' :
            toolCall.action === 'Reading' ? 'Read' :
            toolCall.action === 'Searching' ? 'Searched' :
            toolCall.action === 'Listing' ? 'Listed' :
            toolCall.action === 'Running' ? 'Ran' : 'Done'
          ) : toolCall.action}
        </span>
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

function FileActionCard({
  edit,
  onAccept,
  onReject,
  onOpenFile,
  onShowDiff,
}: {
  edit: PendingEdit;
  onAccept: (id: string) => void;
  onReject: (id: string) => void;
  onOpenFile: (path: string) => void;
  onShowDiff: (id: string) => void;
}) {
  const fileName = edit.path.split(/[\\/]/).pop() || edit.path;
  const isNewFile = !edit.original;
  const isAccepted = edit.status === 'accepted';
  const isRejected = edit.status === 'rejected';

  return (
    <div
      className={`group rounded-lg border transition-all ${
        isAccepted
          ? 'border-[#5a9a6e]/40 bg-[#5a9a6e]/10'
          : isRejected
          ? 'border-[#666]/30 bg-[#1C1C1C]/50 opacity-60'
          : 'border-[#C15F3C]/30 bg-[#1C1C1C] hover:border-[#C15F3C]/60'
      }`}
    >
      <button
        className="w-full text-left px-3 py-2 flex items-center gap-2.5"
        onClick={() => onOpenFile(edit.path)}
      >
        <span className="text-base flex-shrink-0">{getFileIcon(fileName)}</span>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2">
            <span className="text-xs font-medium text-[#D4D4D4] truncate">{fileName}</span>
            <span
              className={`px-1.5 py-0.5 rounded text-[10px] font-medium uppercase tracking-wider ${
                isNewFile
                  ? 'bg-[#C15F3C]/20 text-[#C15F3C]'
                  : 'bg-[#D4A843]/20 text-[#D4A843]'
              }`}
            >
              {isNewFile ? 'Creating' : 'Editing'}
            </span>
          </div>
          <p className="text-[10px] text-[#888] truncate mt-0.5">{edit.description}</p>
        </div>
        {!isAccepted && !isRejected && (
          <svg className="w-3.5 h-3.5 text-[#555] group-hover:text-[#C15F3C] transition-colors flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
          </svg>
        )}
      </button>
      {edit.status === 'pending' && (
        <div className="flex border-t border-[#2A2A2A]/50">
          <button onClick={(e) => { e.stopPropagation(); onShowDiff(edit.id); }} className="flex-1 px-2 py-1.5 text-[10px] text-[#B1ADA1] hover:text-white hover:bg-[#2A2A2A] transition-all border-r border-[#2A2A2A]/50">
            View Diff
          </button>
          <button onClick={(e) => { e.stopPropagation(); onReject(edit.id); }} className="flex-1 px-2 py-1.5 text-[10px] text-[#B1ADA1] hover:text-[#E07070] hover:bg-[#3A2020] transition-all border-r border-[#2A2A2A]/50">
            Reject
          </button>
          <button onClick={(e) => { e.stopPropagation(); onAccept(edit.id); }} className="flex-1 px-2 py-1.5 text-[10px] text-[#B1ADA1] hover:text-[#7AC090] hover:bg-[#1A3A2A] transition-all">
            Accept
          </button>
        </div>
      )}
      {isAccepted && (
        <div className="px-3 py-1 border-t border-[#5a9a6e]/20 text-[10px] text-[#5a9a6e]">✓ Applied</div>
      )}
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
  const [sessions, setSessions] = useState<ChatSession[]>(() => {
    const initial: ChatSession = {
      id: `session-${Date.now()}`,
      title: 'New Chat',
      messages: [],
      modelName: availableModels[0] || '',
      createdAt: new Date().toISOString(),
      lastActiveAt: new Date().toISOString(),
    };
    return [initial];
  });
  const [activeSessionId, setActiveSessionId] = useState<string>(sessions[0].id);
  const activeSession = sessions.find((s) => s.id === activeSessionId) || sessions[0];

  // ─── Per-session state ───
  const [input, setInput] = useState('');
  const [isStreaming, setIsStreaming] = useState(false);
  const [streamingContent, setStreamingContent] = useState('');
  const [selectedModel, setSelectedModel] = useState(availableModels[0] || '');
  const [showDiff, setShowDiff] = useState<string | null>(null);
  const [editStatuses, setEditStatuses] = useState<Record<string, 'pending' | 'accepted' | 'rejected'>>({});
  const [agentStep, setAgentStep] = useState(0);
  const [maxSteps] = useState(5);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const streamSeqRef = useRef<number>(0);
  const stopRequestedRef = useRef(false);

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

  const createNewSession = useCallback(() => {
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
    setInput('');
    setShowDiff(null);
  }, [selectedModel]);

  const deleteSession = useCallback((id: string) => {
    setSessions((prev) => {
      const filtered = prev.filter((s) => s.id !== id);
      if (filtered.length === 0) {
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
    initialMessages: { role: 'user' | 'assistant' | 'system'; content: string }[],
    _currentMessages: AgentMessage[],
  ) => {
    const executor = getToolExecutor(sessionId);
    let chatMessages = [...initialMessages];
    let step = 0;

    while (step < maxSteps && !stopRequestedRef.current) {
      step++;
      setAgentStep(step);
      setIsStreaming(true);
      setStreamingContent('');
      streamSeqRef.current = 0;

      try {
        const response = await codingAgentChat(selectedModel, chatMessages);

        setStreamingContent('');
        setIsStreaming(false);
        streamSeqRef.current = 0;

        if (stopRequestedRef.current) break;

        // Parse and execute tool calls
        const toolCalls = parseToolCallsFromResponse(response);
        const toolResults: string[] = [];
        const newEdits: PendingEdit[] = [];

        for (const call of toolCalls) {
          const { result, pendingEdit } = await executor.executeTool(call.tool, call.args);
          toolResults.push(result);
          if (pendingEdit) newEdits.push(pendingEdit);
        }

        // Clean response for display
        const cleanResponse = response
          .replace(/<tool_call>[\s\S]*?<\/tool_call>/g, '')
          .replace(/```(?:tool_call|json)\n[\s\S]*?\n```/g, '')
          .trim();

        const cleanResults = toolResults.filter(
          (r) => !r.startsWith('File write proposed') && !r.startsWith('Edit proposed')
        );

        const assistantContent = cleanResponse + (cleanResults.length > 0
          ? '\n\n**Tool Results:**\n' + cleanResults.join('\n\n')
          : '');

        const assistantMessage: AgentMessage = {
          id: `msg-${Date.now()}-step${step}`,
          role: 'assistant',
          content: assistantContent || (newEdits.length > 0 ? 'I\'ve proposed the following changes:' : 'Done.'),
          pendingEdits: newEdits.length > 0 ? newEdits : undefined,
          createdAt: new Date().toISOString(),
        };

        updateSessionMessages(sessionId, (prev) => [...prev, assistantMessage]);
        syncEdits();

        // If no tool calls were made, the agent is done — exit loop
        if (toolCalls.length === 0) break;

        // Otherwise, feed tool results back to the model for the next iteration
        chatMessages = [
          ...chatMessages,
          { role: 'assistant' as const, content: response },
          { role: 'user' as const, content: 'Tool results:\n' + toolResults.join('\n\n') + '\n\nContinue with the task. If you are done, provide a summary without tool calls.' },
        ];
      } catch (err) {
        setStreamingContent('');
        setIsStreaming(false);
        const errorMessage: AgentMessage = {
          id: `msg-${Date.now()}-err`,
          role: 'assistant',
          content: `Error: ${err instanceof Error ? err.message : 'Failed to get response'}`,
          createdAt: new Date().toISOString(),
        };
        updateSessionMessages(sessionId, (prev) => [...prev, errorMessage]);
        break;
      }
    }

    setAgentStep(0);
    stopRequestedRef.current = false;
  }, [selectedModel, maxSteps, getToolExecutor, updateSessionMessages, syncEdits]);

  // ─── Send handler ───
  const handleSend = useCallback(async () => {
    if (!input.trim() || isStreaming || !selectedModel) return;

    const userMessage: AgentMessage = {
      id: `msg-${Date.now()}`,
      role: 'user',
      content: input,
      createdAt: new Date().toISOString(),
    };

    const currentInput = input;
    updateSessionMessages(activeSessionId, (prev) => [...prev, userMessage]);
    setInput('');
    stopRequestedRef.current = false;

    // Auto-title from first message
    if (activeSession.messages.length === 0) {
      const title = currentInput.length > 40 ? currentInput.slice(0, 40) + '...' : currentInput;
      renameSession(activeSessionId, title);
    }

    const systemPrompt = SYSTEM_PROMPT.replace('{TOOLS}', getToolDefinitionsForPrompt());
    const chatMessages = [
      { role: 'system' as const, content: systemPrompt },
      { role: 'system' as const, content: `Current workspace: ${workspaceRoot}` },
      ...activeSession.messages.map((m) => ({ role: m.role as 'user' | 'assistant', content: m.content })),
      { role: 'user' as const, content: currentInput },
    ];

    await runAgentLoop(activeSessionId, chatMessages, activeSession.messages);
  }, [input, isStreaming, selectedModel, activeSessionId, activeSession, workspaceRoot, updateSessionMessages, renameSession, runAgentLoop]);

  const handleStop = useCallback(async () => {
    stopRequestedRef.current = true;
    try { await stopChatGeneration(); } catch { /* ignore */ }
    setIsStreaming(false);
    setStreamingContent('');
    streamSeqRef.current = 0;
    setAgentStep(0);
  }, []);

  const handleAcceptEdit = useCallback(
    async (id: string) => {
      const success = await toolExecutor.acceptEdit(id);
      if (success) {
        setEditStatuses((prev) => ({ ...prev, [id]: 'accepted' }));
        syncEdits();
        onAcceptEdit(id);
        setShowDiff(null);
      } else {
        console.error(`Accept failed for edit ${id}`);
      }
    },
    [toolExecutor, syncEdits, onAcceptEdit]
  );

  const handleRejectEdit = useCallback(
    (id: string) => {
      toolExecutor.rejectEdit(id);
      setEditStatuses((prev) => ({ ...prev, [id]: 'rejected' }));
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

  return (
    <div className="flex flex-col h-full bg-[#0A0A0A]">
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
            ) : (
              <div className="space-y-2">
                {msg.content && (
                  <SmartContent text={msg.content} isStreaming={false} />
                )}
                {msg.pendingEdits && msg.pendingEdits.length > 0 && (
                  <div className="space-y-1.5">
                    {msg.pendingEdits.map((edit) => {
                      const liveEdit = { ...edit, status: editStatuses[edit.id] || edit.status };
                      return (
                        <FileActionCard
                          key={edit.id}
                          edit={liveEdit}
                          onAccept={handleAcceptEdit}
                          onReject={handleRejectEdit}
                          onOpenFile={onFileSelect}
                          onShowDiff={setShowDiff}
                        />
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>
        ))}

        {isStreaming && (
          <div className="space-y-2">
            {agentStep > 1 && (
              <div className="flex items-center gap-1.5 px-2 py-1">
                <span className="text-[10px] text-[#C15F3C] font-medium">Step {agentStep}/{maxSteps}</span>
                <div className="flex-1 h-0.5 bg-[#2A2A2A] rounded-full overflow-hidden">
                  <div
                    className="h-full bg-[#C15F3C] rounded-full transition-all duration-300"
                    style={{ width: `${(agentStep / maxSteps) * 100}%` }}
                  />
                </div>
              </div>
            )}
            {streamingContent ? (
              <SmartContent text={streamingContent} isStreaming={true} />
            ) : (
              <ThinkingIndicator />
            )}
          </div>
        )}

        <div ref={messagesEndRef} />
      </div>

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
            disabled={isStreaming || availableModels.length === 0}
            className="w-full bg-[#1C1C1C] border border-[#333333] text-white text-sm rounded-xl pl-3 pr-10 py-2.5 focus:outline-none focus:border-[#C15F3C] placeholder-[#555] disabled:opacity-50 transition-all"
          />
          {isStreaming ? (
            <button
              onClick={handleStop}
              className="absolute right-2 top-1/2 -translate-y-1/2 w-7 h-7 flex items-center justify-center bg-[#C15F3C] hover:bg-[#A84E2F] text-white rounded-lg transition-all"
              title="Stop"
            >
              <svg className="w-3 h-3" fill="currentColor" viewBox="0 0 24 24">
                <rect x="6" y="6" width="12" height="12" rx="1" />
              </svg>
            </button>
          ) : (
            <button
              onClick={handleSend}
              disabled={!input.trim() || availableModels.length === 0}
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
    </div>
  );
}
