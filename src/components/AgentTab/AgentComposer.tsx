import React, { useState, useRef, useEffect } from 'react';
import type { CategorizedModels } from '../../hooks/useCloudModels';

export type AgentMode = 'plan' | 'build' | 'auto';

interface AgentComposerProps {
  agentMode: AgentMode;
  onModeChange: (mode: AgentMode) => void;
  onSend: (message: string) => void;
  onAttach?: () => void;
  onStop?: () => void;
  disabled?: boolean;
  isRunning?: boolean;
  placeholder?: string;
  selectedModel: string;
  categorizedModels: CategorizedModels;
  onModelChange: (model: string) => void;
  projectName?: string;
  branchName?: string;
  variant?: 'docked' | 'inline';
}

const DEFAULT_MODEL = '5.5 Medium';

export function AgentComposer({
  onSend,
  onAttach,
  onStop,
  disabled,
  isRunning,
  placeholder = 'Do anything',
  selectedModel,
  categorizedModels,
  onModelChange,
  projectName = 'this project',
  branchName = 'main',
  variant = 'docked',
}: AgentComposerProps) {
  const [text, setText] = useState('');
  const [modelDropdownOpen, setModelDropdownOpen] = useState(false);
  const [approvalOpen, setApprovalOpen] = useState(false);
  const [approvalMode, setApprovalMode] = useState('Ask for approval');
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const modelDropdownRef = useRef<HTMLDivElement>(null);
  const approvalDropdownRef = useRef<HTMLDivElement>(null);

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

  const selectedModelDisplayName = (() => {
    if (selectedModel === DEFAULT_MODEL) return DEFAULT_MODEL;
    if (categorizedModels.local.includes(selectedModel)) return selectedModel;
    for (const provider of ['openrouter', 'openai', 'claude'] as const) {
      const found = categorizedModels[provider].find((m) => m.id === selectedModel);
      if (found) return found.name;
    }
    return selectedModel || DEFAULT_MODEL;
  })();

  const handleSend = () => {
    const trimmed = text.trim();
    if (!trimmed || disabled) return;
    onSend(trimmed);
    setText('');
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  };

  const composerContent = (
    <>
      {/* Main input box */}
        <div className="bg-[#232323] rounded-2xl p-4 transition-all">
          <textarea
            ref={textareaRef}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={handleKeyDown}
            disabled={disabled}
            placeholder={placeholder}
            rows={1}
            className="w-full bg-transparent text-[15px] text-[#faf9f5] placeholder-[#6c6a64] resize-none outline-none min-h-[28px] max-h-[160px]"
          />

          <div className="flex items-center justify-between mt-4">
            {/* Left controls */}
            <div className="flex items-center gap-2">
              <button
                onClick={onAttach}
                className="w-8 h-8 flex items-center justify-center rounded-full text-[#8a8a8a] hover:text-[#faf9f5] hover:bg-[rgba(250,249,245,0.06)] transition-colors"
                title="Attach file"
              >
                <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.75}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M12 4v16m8-8H4" />
                </svg>
              </button>

              <div className="relative" ref={approvalDropdownRef}>
                <button
                  onClick={() => setApprovalOpen((o) => !o)}
                  className="flex items-center gap-1.5 px-2.5 py-1 text-[12px] text-[#8a8a8a] hover:text-[#faf9f5] transition-colors"
                >
                  <span>{approvalMode}</span>
                  <svg className={`w-3.5 h-3.5 transition-transform ${approvalOpen ? 'rotate-180' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.75}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M6 9l6 6 6-6" />
                  </svg>
                </button>
                {approvalOpen && (
                  <div className="absolute left-0 bottom-full mb-1 w-44 bg-[#1a1a18] border border-[rgba(250,249,245,0.10)] rounded-xl shadow-lg py-1 z-20">
                    {['Ask for approval', 'Auto-approve', 'Read-only'].map((mode) => (
                      <button
                        key={mode}
                        onClick={() => {
                          setApprovalMode(mode);
                          setApprovalOpen(false);
                        }}
                        className="w-full text-left px-3 py-1.5 text-[12px] text-[#a09d96] hover:bg-[rgba(250,249,245,0.06)] hover:text-[#faf9f5] transition-colors"
                      >
                        {mode}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {/* Right controls */}
            <div className="flex items-center gap-2">
              <div className="relative" ref={modelDropdownRef}>
                <button
                  type="button"
                  onClick={() => setModelDropdownOpen((open) => !open)}
                  className="flex items-center gap-1.5 px-2.5 py-1 text-[12px] font-medium text-[#faf9f5] hover:bg-[rgba(250,249,245,0.06)] rounded-lg transition-colors"
                  aria-expanded={modelDropdownOpen}
                  aria-haspopup="listbox"
                >
                  <span className="truncate max-w-[140px]">{selectedModelDisplayName}</span>
                  <svg className={`w-3.5 h-3.5 text-[#8a8a8a] transition-transform ${modelDropdownOpen ? 'rotate-180' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.75}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M6 9l6 6 6-6" />
                  </svg>
                </button>
                {modelDropdownOpen && (
                  <div className="absolute right-0 bottom-full mb-1 w-56 max-h-72 overflow-auto bg-[#1a1a18] border border-[rgba(250,249,245,0.10)] rounded-xl shadow-[0_8px_32px_-8px_rgba(0,0,0,0.6)] py-1.5 z-20">
                    {categorizedModels.local.length > 0 && (
                      <div className="px-2 py-1">
                        <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-[#6c6a64]">Local</div>
                        {categorizedModels.local.map((model) => (
                          <button
                            key={model}
                            type="button"
                            onClick={() => {
                              onModelChange(model);
                              setModelDropdownOpen(false);
                            }}
                            className={`w-full text-left px-2 py-1.5 text-[11px] rounded-md transition-colors ${
                              model === selectedModel
                                ? 'bg-[#C15F3C]/20 text-[#faf9f5]'
                                : 'text-[#a09d96] hover:bg-[#252320] hover:text-[#faf9f5]'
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
                        <div key={provider} className="px-2 py-1">
                          <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-[#6c6a64]">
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
                              className={`w-full text-left px-2 py-1.5 text-[11px] rounded-md transition-colors ${
                                model.id === selectedModel
                                  ? 'bg-[#C15F3C]/20 text-[#faf9f5]'
                                  : 'text-[#a09d96] hover:bg-[#252320] hover:text-[#faf9f5]'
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

              <button
                className="w-8 h-8 flex items-center justify-center rounded-full text-[#8a8a8a] hover:text-[#faf9f5] hover:bg-[rgba(250,249,245,0.06)] transition-colors"
                title="Voice input"
              >
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.75}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M19 11a7 7 0 01-7 7m0 0a7 7 0 01-7-7m7 7v4m0 0H8m4 0h4m-4-8a3 3 0 01-3-3V5a3 3 0 116 0v6a3 3 0 01-3 3z" />
                </svg>
              </button>

              {isRunning ? (
                <button
                  onClick={onStop}
                  className="w-9 h-9 flex items-center justify-center rounded-full bg-[#C15F3C] text-white hover:bg-[#A84E2F] transition-colors"
                  title="Stop agent"
                >
                  <svg className="w-4 h-4" fill="currentColor" viewBox="0 0 24 24">
                    <rect x="6" y="6" width="12" height="12" rx="1" />
                  </svg>
                </button>
              ) : (
                <button
                  onClick={handleSend}
                  disabled={!text.trim() || disabled || isRunning}
                  className="w-9 h-9 flex items-center justify-center rounded-full bg-[#C15F3C] text-white hover:bg-[#A84E2F] disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                >
                  <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M5 12h14M12 5l7 7-7 7" />
                  </svg>
                </button>
              )}
            </div>
          </div>
        </div>

        {/* Context selector pills */}
        <div className="flex items-center gap-2 mt-3 px-1">
          <ContextPill
            icon={
              <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.75}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M3 7v10a2 2 0 002 2h14a2 2 0 002-2V9a2 2 0 00-2-2h-6l-2-2H5a2 2 0 00-2 2z" />
              </svg>
            }
            label={projectName}
          />
          <ContextPill
            icon={
              <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.75}>
                <rect x="2" y="3" width="20" height="14" rx="2" ry="2" />
                <line x1="8" y1="21" x2="16" y2="21" />
                <line x1="12" y1="17" x2="12" y2="21" />
              </svg>
            }
            label="Work locally"
          />
          <ContextPill
            icon={
              <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.75}>
                <line x1="6" y1="3" x2="6" y2="15" />
                <circle cx="18" cy="6" r="3" />
                <circle cx="6" cy="18" r="3" />
                <path strokeLinecap="round" strokeLinejoin="round" d="M18 9a9 9 0 01-9 9" />
              </svg>
            }
            label={branchName}
          />
        </div>
      </>
  );

  if (variant === 'inline') {
    return (
      <div className="w-full max-w-[760px] mx-auto">
        {composerContent}
      </div>
    );
  }

  return (
    <div className="flex-shrink-0 px-4 py-5 bg-[#141413]">
      <div className="max-w-[760px] mx-auto">
        {composerContent}
      </div>
    </div>
  );
}

function ContextPill({ icon, label }: { icon: React.ReactNode; label: string }) {
  return (
    <button className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[#1a1a18] text-[12px] text-[#a09d96] hover:text-[#faf9f5] hover:bg-[#1f1e1b] transition-colors">
      <span className="text-[#8a8a8a]">{icon}</span>
      <span className="truncate max-w-[120px]">{label}</span>
      <svg className="w-3 h-3 text-[#8a8a8a]" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.75}>
        <path strokeLinecap="round" strokeLinejoin="round" d="M6 9l6 6 6-6" />
      </svg>
    </button>
  );
}
