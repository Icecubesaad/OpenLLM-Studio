import { useState, KeyboardEvent, useRef, useEffect } from 'react';

interface ChatInputProps {
  onSend: (content: string) => void;
  onStop?: () => void;
  disabled?: boolean;
  placeholder?: string;
  selectedModel: string;
  availableModels: string[];
  onModelChange: (model: string) => void;
  isGenerating?: boolean;
}

export function ChatInput({
  onSend,
  onStop,
  disabled = false,
  placeholder = 'Message',
  selectedModel,
  availableModels,
  onModelChange,
  isGenerating = false,
}: ChatInputProps) {
  const [value, setValue] = useState('');
  const [isModelMenuOpen, setIsModelMenuOpen] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const modelMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (textareaRef.current) {
      textareaRef.current.style.height = 'auto';
      textareaRef.current.style.height = `${Math.min(textareaRef.current.scrollHeight, 150)}px`;
    }
  }, [value]);

  useEffect(() => {
    if (!isModelMenuOpen) {
      return;
    }

    const onPointerDown = (event: MouseEvent) => {
      if (!modelMenuRef.current?.contains(event.target as Node)) {
        setIsModelMenuOpen(false);
      }
    };

    const onEscape = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        setIsModelMenuOpen(false);
      }
    };

    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onEscape);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onEscape);
    };
  }, [isModelMenuOpen]);

  const handleSend = () => {
    if (!value.trim() || disabled || isGenerating) return;

    onSend(value);
    setValue('');
    if (textareaRef.current) {
      textareaRef.current.style.height = 'auto';
    }
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  };

  const selectedModelLabel = getModelDisplayName(selectedModel);

  return (
    <div className="border-t border-[#20242B] bg-[#0A0A0A]/95 p-4 pb-6">
      <div className="max-w-3xl mx-auto">
        <div className="overflow-visible rounded-2xl border border-[#242A34] bg-[#11161D] p-1 shadow-[0_18px_45px_rgba(0,0,0,0.28)]">
          <div className="flex items-center gap-2 rounded-xl bg-[#0F1318] p-2 overflow-visible">
            <div ref={modelMenuRef} className="relative flex-shrink-0">
              <button
                type="button"
                onClick={() => {
                  if (!disabled && !isGenerating) {
                    setIsModelMenuOpen((open) => !open);
                  }
                }}
                disabled={disabled || isGenerating}
                className="relative h-10 w-[240px] px-3 bg-[#151A21] hover:bg-[#1A2028] border border-[#2A303A] hover:border-[#C15F3C] rounded-lg text-white text-sm font-medium text-left focus:outline-none focus:border-[#C15F3C] transition-all disabled:opacity-50 disabled:cursor-not-allowed"
                title={selectedModelLabel}
              >
                <span className="block truncate pr-6">{selectedModelLabel}</span>
                <svg
                  className={`w-3 h-3 absolute right-2.5 top-1/2 -translate-y-1/2 text-[#8B877E] pointer-events-none transition-transform ${isModelMenuOpen ? 'rotate-180' : ''}`}
                  fill="none"
                  stroke="currentColor"
                  viewBox="0 0 24 24"
                >
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                </svg>
              </button>

              {isModelMenuOpen && (
                <div className="absolute left-0 right-0 bottom-[calc(100%+0.5rem)] max-h-[40vh] overflow-y-auto rounded-xl border border-[#3A2B25] bg-[#151515] p-1 shadow-[0_14px_40px_rgba(0,0,0,0.5)] z-50 origin-bottom animate-fade-in">
                  {availableModels.map((model) => {
                    const isActive = model === selectedModel;
                    return (
                      <button
                        key={model}
                        type="button"
                        onClick={() => {
                          onModelChange(model);
                          setIsModelMenuOpen(false);
                        }}
                        className={`w-full rounded-lg px-3 py-2 text-left text-sm transition-colors ${
                          isActive
                            ? 'bg-[#2A1B16] text-[#F2D7CB]'
                            : 'text-[#D9D4C8] hover:bg-[#222222] hover:text-white'
                        }`}
                        title={model}
                      >
                        <span className="block truncate">{getModelDisplayName(model)}</span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            <textarea
              data-testid="chat-input"
              ref={textareaRef}
              value={value}
              onChange={(e) => setValue(e.target.value)}
              onKeyDown={handleKeyDown}
              disabled={disabled || isGenerating}
              placeholder={isGenerating ? 'Generating...' : placeholder}
              className="flex-1 px-4 py-2.5 bg-transparent text-white text-sm placeholder-[#6B7280] resize-none focus:outline-none disabled:opacity-50 leading-relaxed"
              rows={1}
              style={{ minHeight: '40px', maxHeight: '150px' }}
            />

            <button
              onClick={isGenerating ? onStop : handleSend}
              disabled={disabled || (!isGenerating && !value.trim())}
              className="h-10 w-10 bg-[#C15F3C] hover:bg-[#A84E2F] text-white rounded-xl transition-all disabled:opacity-30 disabled:cursor-not-allowed disabled:hover:bg-[#C15F3C] flex-shrink-0 flex items-center justify-center"
              title={isGenerating ? 'Stop generating' : 'Send'}
            >
              {isGenerating ? (
                <svg className="w-4 h-4" fill="currentColor" viewBox="0 0 24 24">
                  <rect x="6" y="6" width="12" height="12" rx="2" />
                </svg>
              ) : (
                <svg className="w-4 h-4" fill="currentColor" viewBox="0 0 24 24">
                  <path d="M4 12l14-7-4 14-2.5-5.5L4 12z" />
                </svg>
              )}
            </button>
          </div>
        </div>

        <p className="text-center text-[#6B6B6B] text-xs mt-2">
          Enter sends, Shift+Enter adds a new line
        </p>
      </div>
    </div>
  );
}

/**
 * Extracts a clean display name from a model filename.
 * "gemma-4-e2b-it-uncensored-gguf-q4-k-m" -> "gemma-4-e2b-it-uncensored"
 * "llama3.2:1b" -> "llama3.2:1b"
 */
function getModelDisplayName(model: string): string {
  const clean = model
    .replace(/[-_](gguf|ggml)([-_][a-zA-Z0-9]+)*/i, '')
    .replace(/[-_][qiQI]\d[_-]?[a-zA-Z0-9_]*/g, '')
    .replace(/[-_]+$/, '')
    .trim();

  if (clean.length <= 30) return clean;
  return clean.slice(0, 30) + '...';
}
