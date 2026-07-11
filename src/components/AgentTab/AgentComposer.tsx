import React, { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import type { CategorizedModels } from '../../hooks/useCloudModels';
import type { AgentMessage } from '../../lib/coding/types';
import { runGitCommand } from '../../lib/coding/tauri';
import { expandMentions } from '../../lib/coding/mentions';
import { getContextBudget } from '../../lib/coding/contextBudget';
import { readAttachmentFile, ATTACHMENT_ACCEPT, type ChatAttachment } from '../../lib/attachments';
import { ContextDial, formatTokens } from './ContextDial';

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
  approvalMode?: 'ask' | 'auto' | 'readonly';
  onApprovalModeChange?: (mode: 'ask' | 'auto' | 'readonly') => void;
  /** @deprecated use workspaceRoot + onBranchChange for the branch dropdown */
  onBranchClick?: () => void;
  onBranchChange?: (branch: string) => void;
  showTerminal?: boolean;
  onToggleTerminal?: () => void;
  hasMessages?: boolean;
  /** Conversation history, used to estimate live context usage for the dial. */
  messages?: AgentMessage[];
}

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
  approvalMode,
  onApprovalModeChange,
  onBranchClick,
  onBranchChange,
  showTerminal,
  onToggleTerminal,
  hasMessages,
  messages,
}: AgentComposerProps) {
  const [text, setText] = useState('');
  const [modelDropdownOpen, setModelDropdownOpen] = useState(false);
  const [approvalOpen, setApprovalOpen] = useState(false);
  const [modeDropdownOpen, setModeDropdownOpen] = useState(false);
  const [branchDropdownOpen, setBranchDropdownOpen] = useState(false);
  const [branches, setBranches] = useState<string[]>([]);
  const [branchLoading, setBranchLoading] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const modelDropdownRef = useRef<HTMLDivElement>(null);
  const approvalDropdownRef = useRef<HTMLDivElement>(null);
  const modeDropdownRef = useRef<HTMLDivElement>(null);
  const branchDropdownRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [attachment, setAttachment] = useState<ChatAttachment | null>(null);
  const [attaching, setAttaching] = useState(false);
  const [attachError, setAttachError] = useState<string | null>(null);

  const handleAttach = useCallback(async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setAttaching(true);
    setAttachError(null);
    try {
      const att = await readAttachmentFile(file);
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

  // Live context-usage estimate for the dial. Rough 1 token ≈ 4 chars; mirrors
  // the estimate used elsewhere so the dial agrees with the compaction budget.
  const budget = getContextBudget(selectedModel);
  const usedTokens = useMemo(() => {
    let total = 0;
    for (const m of messages ?? []) {
      total += m.content?.length || 0;
      if (m.toolResults) {
        for (const tr of m.toolResults) {
          total += tr.content?.length || 0;
          total += JSON.stringify(tr.args || {}).length;
        }
      }
      if (m.toolCalls) total += JSON.stringify(m.toolCalls).length;
    }
    return Math.ceil(total / 4);
  }, [messages]);

  const approvalIcon = approvalMode === 'auto' ? '⚡' : approvalMode === 'readonly' ? '👁' : '🛡';
  const approvalModeDisplay = approvalMode === 'auto' ? 'Auto-approve' : approvalMode === 'readonly' ? 'Read-only' : 'Ask for approval';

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
    if (!approvalOpen) return;
    const handleClick = (e: MouseEvent) => {
      if (approvalDropdownRef.current && !approvalDropdownRef.current.contains(e.target as Node)) {
        setApprovalOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClick);
    return () => document.removeEventListener('mousedown', handleClick);
  }, [approvalOpen]);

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
    try {
      const output = await runGitCommand(workspaceRoot, ['branch', '--format=%(refname:short)']);
      const list = output.split('\n').map((l) => l.trim()).filter(Boolean);
      setBranches(list);
    } catch {
      setBranches([]);
    } finally {
      setBranchLoading(false);
    }
  }, [workspaceRoot]);

  const switchBranch = useCallback(async (name: string) => {
    if (!workspaceRoot) return;
    try {
      await runGitCommand(workspaceRoot, ['checkout', name]);
      onBranchChange?.(name);
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error('[AgentComposer] Failed to switch branch:', err);
    } finally {
      setBranchDropdownOpen(false);
    }
  }, [workspaceRoot, onBranchChange]);

  const selectedModelDisplayName = (() => {
    if (selectedModel === DEFAULT_MODEL) return DEFAULT_MODEL;
    if (categorizedModels.local.includes(selectedModel)) return selectedModel;
    for (const provider of ['openrouter', 'openai', 'claude'] as const) {
      const found = categorizedModels[provider].find((m) => m.id === selectedModel);
      if (found) return found.name;
    }
    return selectedModel || DEFAULT_MODEL;
  })();

  const handleSend = async () => {
    const trimmed = text.trim();
    if (!trimmed && !attachment) return;
    const expanded = workspaceRoot
      ? await expandMentions(trimmed, workspaceRoot)
      : trimmed;
    onSend(expanded, attachment ?? undefined);
    setText('');
    setAttachment(null);
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  };

  const composerContent = (
    <>
      {/* Main input box — clean, no border */}
        <div className={`rounded-2xl transition-all duration-200 ${
          variant === 'inline'
            ? 'bg-[#1a1918] border border-[rgba(250,249,245,0.06)]'
            : 'bg-[#1a1918]'
        }`}>
          <div className={`relative p-4 pb-2 ${hasMessages ? 'pr-12' : ''}`}>
            <textarea
              ref={textareaRef}
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={handleKeyDown}
              disabled={disabled}
              placeholder={placeholder}
              rows={1}
              className="w-full bg-transparent text-[14px] text-[#faf9f5] placeholder-[#4a4844] resize-none outline-none border-none focus:ring-0 focus:outline-none min-h-[28px] max-h-[160px] leading-relaxed"
            />
            {hasMessages && !isRunning && (
              <div className="absolute right-2 bottom-2">
                <button
                  onClick={handleSend}
                  disabled={(!text.trim() && !attachment) || disabled || isRunning}
                  title="Send message"
                  className="w-8 h-8 flex items-center justify-center rounded-xl bg-[#C15F3C] text-white hover:bg-[#A84E2F] disabled:opacity-30 disabled:cursor-not-allowed transition-all duration-150 focus:outline-none disabled:shadow-none shadow-[0_0_12px_rgba(193,95,60,0.2)]"
                >
                  <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2.5}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M5 12h14M12 5l7 7-7 7" />
                  </svg>
                </button>
              </div>
            )}

            {(attachment || attachError) && (
              <div className="mt-2 flex items-center gap-2 flex-wrap">
                {attachment && (
                  <span className="inline-flex items-center gap-1.5 px-2 py-1 rounded-md bg-[rgba(193,95,60,0.10)] text-[#e8e4dc] text-[11px] border border-[rgba(193,95,60,0.25)]">
                    <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.75}>
                      <path strokeLinecap="round" strokeLinejoin="round" d="M15.172 7l-6.586 6.586a2 2 0 102.828 2.828l6.414-6.586a4 4 0 00-5.656-5.656l-6.415 6.585a6 6 0 108.486 8.486L20.5 13" />
                    </svg>
                    {attachment.name}
                    <button
                      type="button"
                      onClick={() => setAttachment(null)}
                      className="text-[#a09d96] hover:text-white transition-colors"
                      title="Remove attachment"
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

          {/* Controls row — Codex-style bottom bar */}
          <div className={`flex items-center justify-between px-3 py-2 ${
            variant === 'inline' ? '' : 'border-t border-[rgba(250,249,245,0.04)]'
          }`}>
              {/* Left controls */}
              <div className="flex items-center gap-1">
                {onToggleTerminal && (
                  <button
                    type="button"
                    onClick={onToggleTerminal}
                    className={`flex items-center gap-1.5 px-2 py-1 text-[11px] rounded-md transition-all duration-150 focus:outline-none ${
                      showTerminal
                        ? 'text-[#e8e4dc] bg-[rgba(250,249,245,0.08)]'
                        : 'text-[#6c6a64] hover:text-[#a09d96] hover:bg-[rgba(250,249,245,0.04)]'
                    }`}
                    title={showTerminal ? 'Hide terminal' : 'Show terminal'}
                  >
                    <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.5}>
                      <path strokeLinecap="round" strokeLinejoin="round" d="M5 7l4 4-4 4M12 17h7" />
                    </svg>
                  </button>
                )}
                <div className="relative" ref={approvalDropdownRef}>
                  <button
                    onClick={() => setApprovalOpen((o) => !o)}
                    className="flex items-center gap-1 px-2 py-1 text-[11px] text-[#6c6a64] hover:text-[#a09d96] hover:bg-[rgba(250,249,245,0.04)] rounded-md transition-all duration-150 focus:outline-none"
                  >
                    <span className="text-[10px]">{approvalIcon}</span>
                    <span>{approvalModeDisplay}</span>
                    <svg className={`w-3 h-3 transition-transform duration-150 ${approvalOpen ? 'rotate-180' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.75}>
                      <path strokeLinecap="round" strokeLinejoin="round" d="M6 9l6 6 6-6" />
                    </svg>
                  </button>
                  {approvalOpen && (
                    <div className="absolute left-0 bottom-full mb-1.5 w-48 bg-[#1a1a18] border border-[rgba(250,249,245,0.10)] rounded-xl shadow-[0_8px_32px_-8px_rgba(0,0,0,0.6)] py-1 z-20 animate-rise-in">
                      {[
                        { label: '🛡 Ask for approval', value: 'ask' as const, desc: 'Review before executing' },
                        { label: '⚡ Auto-approve', value: 'auto' as const, desc: 'Execute immediately' },
                        { label: '👁 Read-only', value: 'readonly' as const, desc: 'No file modifications' },
                      ].map(({ label, value, desc }) => (
                        <button
                          key={value}
                          onClick={() => {
                            onApprovalModeChange?.(value);
                            setApprovalOpen(false);
                          }}
                          className={`w-full text-left px-3 py-2 hover:bg-[rgba(250,249,245,0.04)] transition-colors focus:outline-none ${
                            approvalMode === value ? 'bg-[rgba(193,95,60,0.08)]' : ''
                          }`}
                        >
                          <div className={`text-[12px] ${approvalMode === value ? 'text-[#C15F3C]' : 'text-[#e8e4dc]'}`}>{label}</div>
                          <div className="text-[10px] text-[#4a4844] mt-0.5">{desc}</div>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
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
                            onModeChange(value);
                            setModeDropdownOpen(false);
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
                                onModelChange(model);
                                setModelDropdownOpen(false);
                              }}
                              className={`w-full text-left px-2 py-1.5 text-[11px] rounded-lg transition-colors focus:outline-none ${
                                model === selectedModel
                                  ? 'bg-[rgba(193,95,60,0.12)] text-[#e8e4dc]'
                                  : 'text-[#a09d96] hover:bg-[rgba(250,249,245,0.04)] hover:text-[#e8e4dc]'
                              }`}
                              role="option"
                              aria-selected={model === selectedModel}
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
                                  onModelChange(model.id);
                                  setModelDropdownOpen(false);
                                }}
                                className={`w-full text-left px-2 py-1.5 text-[11px] rounded-lg transition-colors focus:outline-none ${
                                  model.id === selectedModel
                                    ? 'bg-[rgba(193,95,60,0.12)] text-[#e8e4dc]'
                                    : 'text-[#a09d96] hover:bg-[rgba(250,249,245,0.04)] hover:text-[#e8e4dc]'
                                }`}
                                role="option"
                                aria-selected={model.id === selectedModel}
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

                {/* Live context-usage dial — reflects the model's real window,
                    not the hardcoded 20k local floor. */}
                <div className="flex items-center gap-1.5 pl-0.5" title={`Context budget: ${formatTokens(budget)} tokens`}>
                  <ContextDial used={usedTokens} budget={budget} size={26} />
                  <span className="text-[10px] font-mono text-[#4a4844] hidden sm:inline">
                    {formatTokens(usedTokens)}/{formatTokens(budget)}
                  </span>
                </div>

                {/* Attach file — paperclip opens the OS file picker and feeds
                    the parsed document into the next message (matching the
                    chat screen's attachment flow). */}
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
                  className={`w-7 h-7 flex items-center justify-center rounded-lg transition-colors focus:outline-none ${attaching ? 'opacity-40 pointer-events-none' : 'text-[#a09d96] hover:text-[#e8e4dc] hover:bg-[rgba(250,249,245,0.04)]'}`}
                  title={attaching ? 'Reading file…' : 'Attach file'}
                >
                  {attaching ? (
                    <svg className="w-3.5 h-3.5 animate-spin" fill="none" viewBox="0 0 24 24">
                      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3" />
                      <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v4a4 4 0 00-4 4H4z" />
                    </svg>
                  ) : (
                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.5}>
                      <path strokeLinecap="round" strokeLinejoin="round" d="M15.172 7l-6.586 6.586a2 2 0 102.828 2.828l6.414-6.586a4 4 0 00-5.656-5.656l-6.415 6.585a6 6 0 108.486 8.486L20.5 13" />
                    </svg>
                  )}
                </button>

                {isRunning ? (
                  <button
                    onClick={onStop}
                    className="w-8 h-8 flex items-center justify-center rounded-xl bg-[#C15F3C] text-white hover:bg-[#A84E2F] transition-all duration-150 focus:outline-none shadow-[0_0_12px_rgba(193,95,60,0.25)]"
                    title="Stop agent"
                  >
                    <svg className="w-3.5 h-3.5" fill="currentColor" viewBox="0 0 24 24">
                      <rect x="6" y="6" width="12" height="12" rx="2" />
                    </svg>
                  </button>
                ) : (
                  !hasMessages && (
                    <button
                      onClick={handleSend}
                      disabled={(!text.trim() && !attachment) || disabled || isRunning}
                      title="Send message"
                      className="w-8 h-8 flex items-center justify-center rounded-xl bg-[#C15F3C] text-white hover:bg-[#A84E2F] disabled:opacity-30 disabled:cursor-not-allowed transition-all duration-150 focus:outline-none disabled:shadow-none shadow-[0_0_12px_rgba(193,95,60,0.2)]"
                    >
                      <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2.5}>
                        <path strokeLinecap="round" strokeLinejoin="round" d="M5 12h14M12 5l7 7-7 7" />
                      </svg>
                    </button>
                  )
                )}
              </div>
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
                <div className="absolute left-0 bottom-full mb-1.5 w-44 max-h-56 overflow-y-auto bg-[#141413] border border-[rgba(250,249,245,0.10)] rounded-xl shadow-[0_8px_32px_-8px_rgba(0,0,0,0.6)] py-1 z-20 animate-rise-in">
                  {branchLoading ? (
                    <div className="px-3 py-2 text-[11px] text-[#4a4844]">Loading branches…</div>
                  ) : branches.length === 0 ? (
                    <div className="px-3 py-2 text-[11px] text-[#4a4844]">No branches found</div>
                  ) : (
                    branches.map((b) => (
                      <button
                        key={b}
                        type="button"
                        onClick={() => switchBranch(b)}
                        className={`w-full text-left px-3 py-1.5 text-[11px] transition-colors focus:outline-none ${
                          b === branchName
                            ? 'bg-[rgba(193,95,60,0.10)] text-[#e8e4dc]'
                            : 'text-[#a09d96] hover:bg-[rgba(250,249,245,0.04)] hover:text-[#e8e4dc]'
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
    <div className="flex-shrink-0 px-4 py-3 bg-[#131312]">
      <div className="max-w-[680px] mx-auto">
        {composerContent}
      </div>
    </div>
  );
}

function ContextPill({ icon, label, onClick }: { icon: React.ReactNode; label: string; onClick?: () => void }) {
  const content = (
    <>
      <span className="text-[#6c6a64]">{icon}</span>
      <span className="truncate max-w-[110px]">{label}</span>
      {onClick && (
        <svg className="w-2.5 h-2.5 text-[#4a4844]" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M6 9l6 6 6-6" />
        </svg>
      )}
    </>
  );
  if (!onClick) {
    return (
      <div className="flex items-center gap-1 px-2 py-1 rounded-md bg-[rgba(250,249,245,0.03)] text-[11px] text-[#6c6a64] border border-[rgba(250,249,245,0.04)]">
        {content}
      </div>
    );
  }
  return (
    <button
      onClick={onClick}
      className="flex items-center gap-1 px-2 py-1 rounded-md bg-[rgba(250,249,245,0.03)] text-[11px] text-[#6c6a64] border border-[rgba(250,249,245,0.04)] transition-all duration-150 hover:text-[#a09d96] hover:bg-[rgba(250,249,245,0.06)] hover:border-[rgba(250,249,245,0.08)] cursor-pointer focus:outline-none"
    >
      {content}
    </button>
  );
}
