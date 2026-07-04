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
}

export function AgentComposer({
  agentMode,
  onModeChange,
  onSend,
  onAttach,
  onStop,
  disabled,
  isRunning,
  placeholder = 'What should the agent do?',
  selectedModel,
  categorizedModels,
  onModelChange,
}: AgentComposerProps) {
  const [text, setText] = useState('');
  const [modelDropdownOpen, setModelDropdownOpen] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const modelDropdownRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (textareaRef.current) {
      textareaRef.current.style.height = 'auto';
      textareaRef.current.style.height = `${Math.min(textareaRef.current.scrollHeight, 200)}px`;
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

  const selectedModelDisplayName = (() => {
    if (categorizedModels.local.includes(selectedModel)) return selectedModel;
    for (const provider of ['openrouter', 'openai', 'claude'] as const) {
      const found = categorizedModels[provider].find((m) => m.id === selectedModel);
      if (found) return found.name;
    }
    return selectedModel;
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

  return (
    <div className="flex-shrink-0 px-4 py-4 bg-[#141413] border-t border-[rgba(250,249,245,0.06)]">
      <div className="max-w-[900px] mx-auto">
        <div className="flex items-center justify-end mb-2">
          <div className="relative" ref={modelDropdownRef}>
            <button
              type="button"
              onClick={() => setModelDropdownOpen((open) => !open)}
              className="flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-medium text-[#a09d96] bg-[#1a1a18] hover:bg-[#252320] border border-[rgba(250,249,245,0.08)] rounded-lg transition-colors"
              aria-expanded={modelDropdownOpen}
              aria-haspopup="listbox"
            >
              <span className="truncate max-w-[200px]">{selectedModelDisplayName}</span>
              <svg
                className={`w-3 h-3 transition-transform ${modelDropdownOpen ? 'rotate-180' : ''}`}
                fill="none"
                stroke="currentColor"
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                viewBox="0 0 24 24"
              >
                <path d="M6 9l6 6 6-6" />
              </svg>
            </button>
            {modelDropdownOpen && (
              <div className="absolute right-0 bottom-full mb-1 w-56 max-h-72 overflow-auto bg-[#1a1a18] border border-[rgba(250,249,245,0.1)] rounded-xl shadow-[0_8px_32px_-8px_rgba(0,0,0,0.6)] py-1.5 z-20">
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
        </div>
        <div className="flex items-end gap-3">
          {/* Mode pills */}
          <div className="flex flex-col gap-1.5 pb-1.5">
            {(['plan', 'build', 'auto'] as AgentMode[]).map((mode) => {
              const active = agentMode === mode;
              return (
                <button
                  key={mode}
                  onClick={() => onModeChange(mode)}
                  className={`flex items-center gap-1.5 px-2 py-1 text-[10px] font-semibold uppercase tracking-wider rounded-md border transition-colors ${
                    active
                      ? mode === 'auto'
                        ? 'bg-[#C15F3C]/25 text-[#C15F3C] border-[#C15F3C]/50'
                        : 'bg-[#2e2c28] text-[#faf9f5] border-[rgba(250,249,245,0.14)]'
                      : 'text-[#6c6a64] border-transparent hover:text-[#faf9f5] hover:bg-[#1e1d1b] hover:border-[rgba(250,249,245,0.08)]'
                  }`}
                  title={active ? `Active mode: ${mode}` : `Switch to ${mode} mode`}
                >
                  {active && <span className="w-1 h-1 rounded-full bg-current" />}
                  {mode}
                </button>
              );
            })}
          </div>

          {/* Input container */}
          <div className="flex-1 bg-[#1a1a18] border border-[rgba(250,249,245,0.08)] rounded-2xl shadow-[0_4px_24px_-8px_rgba(0,0,0,0.4)] focus-within:border-[rgba(193,95,60,0.6)] focus-within:ring-1 focus-within:ring-[#C15F3C]/60 focus-within:shadow-[0_0_0_1px_rgba(193,95,60,0.15)] transition-all">
            <div className="px-4 pt-3 pb-2">
              <textarea
                ref={textareaRef}
                value={text}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={handleKeyDown}
                disabled={disabled}
                placeholder={placeholder}
                rows={1}
                className="w-full bg-transparent text-[14px] text-[#faf9f5] placeholder-[#6c6a64] resize-none outline-none min-h-[24px] max-h-[200px]"
              />
            </div>
            <div className="flex items-center justify-between px-3 pb-3">
              <button
                onClick={onAttach}
                className="p-1.5 rounded-lg text-[#6c6a64] hover:text-[#faf9f5] hover:bg-[#252320] transition-colors"
                title="Attach file"
              >
                <svg className="w-4 h-4" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} viewBox="0 0 24 24">
                  <path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48" />
                </svg>
              </button>
              {isRunning ? (
                <button
                  onClick={onStop}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[12px] font-medium bg-[#C15F3C]/15 text-[#C15F3C] border border-[#C15F3C]/40 hover:bg-[#C15F3C]/25 hover:border-[#C15F3C]/60 transition-colors"
                  title="Stop agent"
                >
                  <span className="w-2 h-2 rounded-sm bg-current" />
                  Stop
                </button>
              ) : (
                <button
                  onClick={handleSend}
                  disabled={!text.trim() || disabled || isRunning}
                  className="px-3 py-1.5 rounded-lg text-[12px] font-medium bg-[#C15F3C] text-white hover:bg-[#A84E2F] disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                >
                  Send
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
