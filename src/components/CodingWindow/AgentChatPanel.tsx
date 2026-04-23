import { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import { listen } from '@tauri-apps/api/event';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { stopChatGeneration } from '../../lib/tauri';
import { codingAgentChat, readWorkspaceFile, type ChatCompletionResult } from '../../lib/coding/tauri';
import { ToolExecutor } from '../../lib/coding/toolExecutor';
import { getToolsForLlamaServer } from '../../lib/coding/tools';
import { detectProjectContext, buildProjectContextPrompt } from '../../lib/coding/projectDetector';
import type { PendingEdit, AgentMessage, ChatSession, ToolCallResult } from '../../lib/coding/types';
import { getFileIcon, getFileColor } from '../../lib/coding/types';
import { DiffViewer } from './DiffViewer';
import { ChatSessionTabs } from './ChatSessionTabs';

/** Minimal file badge like Windsurf — colored pill with extension label */
function FileBadge({ name }: { name: string }) {
  const label = getFileIcon(name);
  const { bg, text } = getFileColor(name);
  return (
    <span
      className="inline-flex items-center justify-center rounded font-bold leading-none select-none flex-shrink-0"
      style={{
        backgroundColor: bg,
        color: text,
        fontSize: '10px',
        minWidth: '22px',
        height: '16px',
        padding: '1px 4px',
        letterSpacing: '0.02em',
      }}
      title={name}
    >
      {label}
    </span>
  );
}

interface AgentChatPanelProps {
  workspaceRoot: string;
  availableModels: string[];
  pendingEdits: PendingEdit[];
  onAcceptEdit: (id: string) => void;
  onRejectEdit: (id: string) => void;
  onEditsUpdate: (edits: PendingEdit[]) => void;
  onFileSelect: (path: string) => void;
}

const SYSTEM_PROMPT = `You are a coding assistant with access to the user's codebase. You can read files, search code, and propose edits using the provided tools.

Paths can be relative to the workspace root (e.g. "src/main.ts") or absolute.

Important rules:
- ALWAYS read a file before editing it so you know the exact content to search for
- The search field must be an EXACT copy of the code in the file
- Keep edits minimal and focused
- You can call multiple tools in one response
- After using tools, briefly summarize what you did in 1-2 sentences. Do NOT include code in your summary — the user can see the diff. Just describe what changed and why.`;

function ThinkingIndicator() {
  return (
    <div className="flex items-center gap-2 px-3 py-1.5">
      <div className="relative w-4 h-4">
        <div className="absolute inset-0 rounded-full bg-[#C15F3C]/30 animate-ping" />
        <div className="absolute inset-1 rounded-full bg-[#C15F3C]" />
      </div>
      <span className="text-[11px] text-[#888] font-medium">AI is working...</span>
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
          <FileBadge name={toolCall.fileName} />
        )}
      </span>

      {/* File name */}
      <span className="text-[11px] text-[#D4D4D4] truncate flex-1">{toolCall.fileName}</span>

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
  const [agentStep, setAgentStep] = useState(0);
  const [autoMode, setAutoMode] = useState(false);
  const [showPendingBar, setShowPendingBar] = useState(false);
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

      try {
        const result: ChatCompletionResult = await codingAgentChat(selectedModel, chatMessages, tools);

        setStreamingContent('');
        setIsStreaming(false);
        streamSeqRef.current = 0;

        if (stopRequestedRef.current) break;

        // Execute structured tool calls from the backend
        const toolCalls = result.tool_calls;
        const newEdits: PendingEdit[] = [];
        const toolResultMessages: { role: 'tool'; content: string; tool_call_id: string }[] = [];

        for (const call of toolCalls) {
          let args: Record<string, unknown> = {};
          try {
            args = JSON.parse(call.function.arguments);
          } catch {
            // If arguments can't be parsed, skip this tool call
            toolResultMessages.push({
              role: 'tool',
              content: `Error: Could not parse tool arguments: ${call.function.arguments}`,
              tool_call_id: call.id,
            });
            continue;
          }

          const { result: toolResult, pendingEdit } = await executor.executeTool(call.function.name, args);
          if (pendingEdit) newEdits.push(pendingEdit);
          toolResultMessages.push({
            role: 'tool',
            content: toolResult,
            tool_call_id: call.id,
          });
        }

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

        const assistantContent = result.content || (newEdits.length > 0 ? 'I\'ve proposed the following changes:' : '');

        const assistantMessage: AgentMessage = {
          id: `msg-${Date.now()}-step${step}`,
          role: 'assistant',
          content: assistantContent || (newEdits.length > 0 ? 'I\'ve proposed the following changes:' : 'Done.'),
          toolResults: toolResultItems.length > 0 ? toolResultItems : undefined,
          pendingEdits: newEdits.length > 0 ? newEdits : undefined,
          createdAt: new Date().toISOString(),
        };

        updateSessionMessages(sessionId, (prev) => [...prev, assistantMessage]);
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
  }, [selectedModel, getToolExecutor, updateSessionMessages, syncEdits]);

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
      const { success, lintIssues } = await toolExecutor.acceptEdit(id);
      if (success) {
        syncEdits();
        onAcceptEdit(id);
        setShowDiff(null);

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
              // Tool results are internal — don't show in chat
              null
            ) : (
              <div className="space-y-2">
                {msg.content && (
                  <SmartContent text={msg.content} isStreaming={false} />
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
                    <span className="flex-shrink-0"><FileBadge name={fileName} /></span>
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
                      <div className="flex items-center gap-0.5 flex-shrink-0">
                        <button
                          onClick={() => setShowDiff(edit.id)}
                          className="p-0.5 text-[#888] hover:text-white transition-colors"
                          title="View diff"
                        >
                          <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 6h16M4 12h16M4 18h7" />
                          </svg>
                        </button>
                        <button
                          onClick={() => handleRejectEdit(edit.id)}
                          className="p-0.5 text-[#888] hover:text-[#E07070] transition-colors"
                          title="Reject"
                        >
                          <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                          </svg>
                        </button>
                        <button
                          onClick={() => handleAcceptEdit(edit.id)}
                          className="p-0.5 text-[#888] hover:text-[#7AC090] transition-colors"
                          title="Accept"
                        >
                          <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
                          </svg>
                        </button>
                      </div>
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
