import { useState, KeyboardEvent, useRef, useEffect, type ReactNode } from 'react';
import { readAttachmentFile, readImageAttachment, isImageFile, ATTACHMENT_ACCEPT, type ChatAttachment } from '../lib/attachments';
import { ModelMenu } from './ModelMenu';
import type { ModelOption } from '../lib/modelOptions';

interface QuickAction {
  label: string;
  prompt: string;
  /** One-line description shown under the title on the suggestion card. */
  description?: string;
}

export type Attachment = ChatAttachment;

interface ChatInputProps {
  onSend: (content: string, attachment?: Attachment) => void;
  onStop?: () => void;
  disabled?: boolean;
  placeholder?: string;
  selectedModel: string;
  availableModels: string[];
  modelOptions?: ModelOption[];
  onModelChange: (model: string) => void;
  isGenerating?: boolean;
  compact?: boolean;
  quickActions?: QuickAction[];
  position?: 'center' | 'bottom';
  /** Telemetry line shown under the composer (model, location, speed). */
  engineStrip?: ReactNode;
}

export function ChatInput({
  onSend,
  onStop,
  disabled = false,
  placeholder = 'Write a message',
  selectedModel,
  availableModels: _availableModels,
  modelOptions,
  onModelChange,
  isGenerating = false,
  compact = false,
  quickActions,
  position = 'bottom',
  engineStrip,
}: ChatInputProps) {
  const [value, setValue] = useState('');
  const [attaching, setAttaching] = useState(false);
  const [attachment, setAttachment] = useState<Attachment | null>(null);
  const [attachError, setAttachError] = useState<string | null>(null);
  const [toolsOpen, setToolsOpen] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const toolsRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!toolsOpen) return;
    const onPointerDown = (event: MouseEvent) => {
      if (toolsRef.current && !toolsRef.current.contains(event.target as Node)) setToolsOpen(false);
    };
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') setToolsOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [toolsOpen]);

  useEffect(() => {
    if (textareaRef.current) {
      textareaRef.current.style.height = 'auto';
      textareaRef.current.style.height = `${Math.min(textareaRef.current.scrollHeight, 150)}px`;
    }
  }, [value]);

  const handleSend = () => {
    if (!value.trim() || disabled || isGenerating) return;
    onSend(value, attachment ?? undefined);
    setValue('');
    setAttachment(null);
    if (textareaRef.current) {
      textareaRef.current.style.height = 'auto';
      textareaRef.current.focus();
    }
  };

  const handleAttach = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setAttaching(true);
    setAttachError(null);
    try {
      // Images bypass the Rust document parser — they become base64 data URLs.
      const att = isImageFile(file) ? await readImageAttachment(file) : await readAttachmentFile(file);
      setAttachment(att);
      if (att.text.startsWith('[Attachment "') && att.text.includes('cannot extract text')) {
        setAttachError(`Cannot extract text from ${file.name}. The model will be told it is unreadable.`);
      } else if (att.text.startsWith('[Attachment "') && att.text.includes('failed to read')) {
        setAttachError(`Could not fully read ${file.name}. A note will still be sent to the model.`);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setAttachError(`Error reading ${file.name}: ${msg}`);
    } finally {
      setAttaching(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  };

  const handleQuickAction = (prompt: string) => {
    setValue(prompt);
    textareaRef.current?.focus();
  };

  const getFilePreview = (name: string) => {
    const ext = name.split('.').pop()?.toLowerCase() ?? '';
    if (attachment?.dataUrl) {
      return (
        <img
          src={attachment.dataUrl}
          alt={name}
          className="w-10 h-10 rounded-md object-cover flex-shrink-0 border border-canvas-hairline-strong"
        />
      );
    }
    if (ext === 'pdf') {
      return (
        <div className="w-10 h-10 rounded-md border border-canvas-hairline flex flex-col items-center justify-center flex-shrink-0">
          <span className="text-[10px] font-semibold text-ink leading-none">PDF</span>
        </div>
      );
    }
    const label = ext.toUpperCase().slice(0, 4) || 'FILE';
    return (
      <div className="w-10 h-10 rounded-md border border-canvas-hairline flex flex-col items-center justify-center flex-shrink-0">
        <span className="text-[10px] font-semibold text-ink leading-none">{label}</span>
      </div>
    );
  };

  return (
    <div className="w-full bg-transparent px-4 pb-5 pt-2">
      <div className="mx-auto max-w-3xl">
        <div
          aria-busy={isGenerating}
          className="flex flex-col rounded-[12px] border border-canvas-hairline-strong bg-canvas-surface"
        >
          <div className="px-4 pb-2.5 pt-3.5">
            {attachment && (
              <div className="group relative mb-3 inline-block">
                <div className="flex max-w-[280px] items-center gap-3 border border-canvas-hairline px-2 py-2 pr-8">
                  {getFilePreview(attachment.name)}
                  <div className="flex min-w-0 flex-col">
                    <span className="truncate text-[13px] text-ink-soft">{attachment.name}</span>
                    <span className="text-[11px] text-ink-faint">Attached document</span>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setAttachment(null)}
                  className="absolute -right-2 -top-2 flex h-5 w-5 items-center justify-center border border-canvas-hairline bg-canvas-elevated text-ink-muted transition-colors hover:text-ink"
                  title="Remove attachment"
                  aria-label="Remove attachment"
                >
                  <svg className="h-3 w-3" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.8} aria-hidden="true">
                    <path strokeLinecap="round" d="M6 6l12 12M18 6L6 18" />
                  </svg>
                </button>
              </div>
            )}

            {attachError && (
              <div role="alert" className="mb-3 text-[12px] font-medium text-ink">
                {attachError}
              </div>
            )}

            <textarea
              data-testid="chat-input"
              ref={textareaRef}
              value={value}
              onChange={(e) => setValue(e.target.value)}
              onKeyDown={handleKeyDown}
              disabled={disabled}
              aria-label="Message"
              placeholder={isGenerating ? 'You can write your next message while this finishes' : placeholder}
              className="mb-3 w-full resize-none border-0 bg-transparent text-[15px] leading-relaxed text-ink placeholder-ink-faint ring-0 focus:border-0 focus:outline-none focus:ring-0 disabled:cursor-not-allowed disabled:opacity-60"
              rows={2}
              style={{ minHeight: '48px', maxHeight: '150px' }}
            />

            <div className="flex items-center justify-between gap-2">
              <input
                ref={fileInputRef}
                type="file"
                accept={ATTACHMENT_ACCEPT}
                onChange={handleAttach}
                className="hidden"
                tabIndex={-1}
              />
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={disabled || isGenerating || attaching}
                  className="flex h-8 w-8 items-center justify-center rounded-[8px] text-ink-muted transition-colors hover:bg-canvas-elevated hover:text-ink disabled:opacity-40 focus-visible:outline focus-visible:outline-2 focus-visible:outline-coral"
                  title={attaching ? 'Reading file…' : 'Attach a file'}
                  aria-label={attaching ? 'Reading file' : 'Attach a file'}
                >
                  {attaching ? (
                    <svg className="h-4 w-4 animate-spin" fill="none" viewBox="0 0 24 24" aria-hidden="true">
                      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3" />
                      <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v4a4 4 0 00-4 4H4z" />
                    </svg>
                  ) : (
                    <svg className="h-[18px] w-[18px]" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.6} aria-hidden="true">
                      <path strokeLinecap="round" strokeLinejoin="round" d="m20 11-7.6 7.6a4.5 4.5 0 0 1-6.4-6.4l8-8a3 3 0 0 1 4.2 4.2l-8 8a1.5 1.5 0 0 1-2.1-2.1l7.3-7.3" />
                    </svg>
                  )}
                </button>

                <div className="relative" ref={toolsRef}>
                  <button
                    type="button"
                    onClick={() => setToolsOpen((open) => !open)}
                    aria-expanded={toolsOpen}
                    aria-label="Tools"
                    className={`flex h-8 items-center gap-1.5 rounded-[8px] px-2 text-[12px] transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-coral ${
                      toolsOpen ? 'bg-canvas-elevated text-ink' : 'text-ink-muted hover:bg-canvas-elevated hover:text-ink'
                    }`}
                  >
                    <svg className="h-[15px] w-[15px]" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.6} aria-hidden="true">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M4 7h16M4 12h16M4 17h16" />
                      <circle cx="9" cy="7" r="2" fill="currentColor" stroke="none" />
                      <circle cx="15" cy="12" r="2" fill="currentColor" stroke="none" />
                      <circle cx="8" cy="17" r="2" fill="currentColor" stroke="none" />
                    </svg>
                    Tools
                  </button>
                  {toolsOpen && (
                    <div
                      role="menu"
                      aria-label="Chat tools"
                      className="absolute bottom-full left-0 z-20 mb-2 min-w-[190px] rounded-[8px] border border-canvas-hairline bg-canvas-surface p-1"
                    >
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => { setToolsOpen(false); fileInputRef.current?.click(); }}
                        className="w-full rounded-[6px] px-2.5 py-2 text-left text-[12.5px] text-ink-muted transition-colors hover:bg-canvas-elevated hover:text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-coral"
                      >
                        Attach a file
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => { setToolsOpen(false); window.dispatchEvent(new CustomEvent('navigate-to-settings')); }}
                        className="w-full rounded-[6px] px-2.5 py-2 text-left text-[12.5px] text-ink-muted transition-colors hover:bg-canvas-elevated hover:text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-coral"
                      >
                        Open settings
                      </button>
                    </div>
                  )}
                </div>
              </div>

              <div className="flex items-center gap-2">
                <div
                  className={`transition-opacity ${
                    disabled || isGenerating ? 'opacity-40' : 'active:opacity-70'
                  }`}
                >
                  <ModelMenu
                    options={modelOptions ?? []}
                    selectedModelId={selectedModel}
                    onChange={onModelChange}
                    compact
                    disabled={disabled || isGenerating}
                    position={position}
                  />
                </div>

                <button
                  type="button"
                  onClick={isGenerating ? onStop : handleSend}
                  disabled={disabled || (!isGenerating && !value.trim())}
                  className={`flex h-8 min-w-[68px] items-center justify-center gap-1.5 rounded-[8px] px-3 text-[12.5px] font-semibold transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-coral ${
                    isGenerating
                      ? 'border border-canvas-hairline-strong bg-canvas-elevated text-ink hover:bg-canvas-raised active:bg-canvas-hairline'
                      : 'bg-coral text-canvas hover:bg-coral-strong active:bg-coral-soft disabled:cursor-not-allowed disabled:border disabled:border-canvas-hairline disabled:bg-canvas-inset disabled:text-ink-dim'
                  }`}
                  title={isGenerating ? 'Stop generating' : 'Send'}
                  aria-label={isGenerating ? 'Stop generating' : 'Send'}
                >
                  {isGenerating ? (
                    <>
                      <svg className="h-3 w-3" fill="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                        <rect x="5" y="5" width="14" height="14" rx="2" />
                      </svg>
                      Stop
                    </>
                  ) : (
                    'Send'
                  )}
                </button>
              </div>
            </div>
          </div>
        </div>

        {quickActions && quickActions.length > 0 && (
          <section className="mt-6 border-t border-canvas-hairline pt-4" aria-label="Suggested prompts">
            <h2 className="mb-2.5 px-0.5 text-[11px] font-medium text-ink-faint">Try a prompt</h2>
            {disabled && (
              <p className="mb-2 px-0.5 text-[11.5px] text-ink-faint" role="note">
                Available in the desktop app.
              </p>
            )}
            <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {quickActions.map((action) => (
                <li key={action.label}>
                  <button
                    type="button"
                    onClick={() => handleQuickAction(action.prompt)}
                    disabled={disabled}
                    className="flex h-full w-full flex-col items-start gap-1 rounded-[8px] border border-canvas-hairline bg-canvas-surface px-3.5 py-3 text-left transition-colors hover:bg-canvas-elevated active:bg-canvas-raised focus-visible:outline focus-visible:outline-2 focus-visible:outline-coral disabled:cursor-not-allowed disabled:border-canvas-hairline disabled:bg-canvas-inset disabled:text-ink-dim disabled:hover:bg-canvas-inset"
                  >
                    <span className="text-[13px] font-medium text-ink">{action.label}</span>
                    {action.description && (
                      <span className="text-[12px] leading-snug text-ink-muted">{action.description}</span>
                    )}
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}

        {(engineStrip || !compact) && (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-1">
            <div className="min-w-0">{engineStrip}</div>
            {!compact && <p className="text-[11px] text-ink-faint">Enter to send, Shift+Enter for a new line</p>}
          </div>
        )}
      </div>
    </div>
  );
}
