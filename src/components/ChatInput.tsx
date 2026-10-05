import { useState, KeyboardEvent, useRef, useEffect, type ReactNode } from 'react';
import { BorderBeam } from 'border-beam';
import { readAttachmentFile, readImageAttachment, isImageFile, ATTACHMENT_ACCEPT, type ChatAttachment } from '../lib/attachments';
import { ModelMenu } from './ModelMenu';
import type { ModelOption } from '../lib/modelOptions';
import { useDelayedFlag, usePrefersReducedMotion } from './brand/motion';

interface QuickAction {
  label: string;
  prompt: string;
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
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  // A beam on every quick reply would be noise: only waits over 3s earn one.
  const reducedMotion = usePrefersReducedMotion();
  const beamActive = useDelayedFlag(isGenerating, 3000) && !reducedMotion;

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
          className="w-10 h-10 rounded-md object-cover flex-shrink-0 border border-[rgba(250,249,245,0.12)]"
        />
      );
    }
    if (ext === 'pdf') {
      return (
        <div className="w-10 h-10 rounded-md bg-[#3a3833] flex flex-col items-center justify-center flex-shrink-0">
          <span className="text-[10px] font-semibold text-[#faf9f5] leading-none">PDF</span>
        </div>
      );
    }
    const label = ext.toUpperCase().slice(0, 4) || 'FILE';
    return (
      <div className="w-10 h-10 rounded-md bg-[#3a3833] flex flex-col items-center justify-center flex-shrink-0">
        <span className="text-[10px] font-semibold text-[#faf9f5] leading-none">{label}</span>
      </div>
    );
  };

  return (
    <div className="w-full bg-transparent px-4 pb-5 pt-2">
      <div className="mx-auto max-w-3xl">
        <BorderBeam active={beamActive} size="md" colorVariant="sunset" strength={1} theme="dark" style={{ borderRadius: 14 }}>
          <div
            aria-busy={isGenerating}
            className={`flex flex-col rounded-[14px] border bg-[#1f1e1b] transition-colors focus-within:border-[#C15F3C]/50 ${
              // Reduced motion gets a still cue in place of the beam.
              reducedMotion && isGenerating ? 'border-[#C15F3C]/40' : 'border-[rgba(250,249,245,0.12)]'
            }`}
          >
            <div className="px-4 pb-2.5 pt-3.5">
              {attachment && (
                <div className="group relative mb-3 inline-block">
                  <div className="flex max-w-[280px] items-center gap-3 rounded-lg bg-[#252320] p-2 pr-8">
                    {getFilePreview(attachment.name)}
                    <div className="flex min-w-0 flex-col">
                      <span className="truncate text-[13px] font-medium text-[#e8e4dc]">{attachment.name}</span>
                      <span className="text-[11px] text-[#6c6a64]">Attached document</span>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setAttachment(null)}
                    className="absolute -right-1.5 -top-1.5 flex h-5 w-5 items-center justify-center rounded-full bg-[#3a3833] text-xs leading-none text-[#e8e4dc] transition-colors hover:bg-[#4a4844] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#C15F3C]"
                    title="Remove attachment"
                    aria-label="Remove attachment"
                  >
                    ×
                  </button>
                </div>
              )}

              {attachError && (
                <div role="alert" className="mb-3 text-[12px] text-[#e07070]">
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
                className="mb-3 w-full resize-none border-0 bg-transparent text-[15px] leading-relaxed text-[#faf9f5] placeholder-[#6c6a64] ring-0 focus:border-0 focus:outline-none focus:ring-0 disabled:cursor-not-allowed disabled:opacity-60"
                rows={2}
                style={{ minHeight: '48px', maxHeight: '150px' }}
              />

              <div className="flex items-center justify-between">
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
                  disabled={disabled || isGenerating || attaching}
                  className="flex h-8 w-8 items-center justify-center rounded-md text-[#a09d96] transition-colors hover:bg-[rgba(250,249,245,0.07)] hover:text-[#faf9f5] disabled:opacity-40 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#C15F3C]"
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

                <div className="flex items-center gap-1.5">
                  <ModelMenu
                    options={modelOptions ?? []}
                    selectedModelId={selectedModel}
                    onChange={onModelChange}
                    compact
                    disabled={disabled || isGenerating}
                    position={position}
                  />

                  <button
                    type="button"
                    onClick={isGenerating ? onStop : handleSend}
                    disabled={disabled || (!isGenerating && !value.trim())}
                    className={`flex h-8 w-8 items-center justify-center rounded-lg transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#D47A5A] ${
                      isGenerating
                        ? 'border border-[rgba(250,249,245,0.18)] bg-[#252320] text-[#C15F3C] hover:bg-[#302d29]'
                        : 'bg-[#C15F3C] text-[#ffffff] hover:bg-[#A84E2F] disabled:bg-[#252320] disabled:text-[#4a4844]'
                    }`}
                    title={isGenerating ? 'Stop generating' : 'Send'}
                    aria-label={isGenerating ? 'Stop generating' : 'Send'}
                  >
                    {isGenerating ? (
                      <svg className="h-3 w-3" fill="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                        <rect x="5" y="5" width="14" height="14" rx="2" />
                      </svg>
                    ) : (
                      <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2.4} aria-hidden="true">
                        <path strokeLinecap="round" strokeLinejoin="round" d="M12 19V5m0 0-6 6m6-6 6 6" />
                      </svg>
                    )}
                  </button>
                </div>
              </div>
            </div>
          </div>
        </BorderBeam>

        {quickActions && quickActions.length > 0 && (
          <div className="mt-4 flex flex-wrap items-center gap-2">
            {quickActions.map((action) => (
              <button
                key={action.label}
                type="button"
                onClick={() => handleQuickAction(action.prompt)}
                className="rounded-md border border-[rgba(250,249,245,0.10)] px-3 py-1.5 text-[13px] text-[#a09d96] transition-colors hover:border-[rgba(250,249,245,0.2)] hover:text-[#faf9f5] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#C15F3C]"
              >
                {action.label}
              </button>
            ))}
          </div>
        )}

        {(engineStrip || !compact) && (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-1">
            <div className="min-w-0">{engineStrip}</div>
            {!compact && <p className="text-[11px] text-[#6c6a64]">Enter to send, Shift+Enter for a new line</p>}
          </div>
        )}
      </div>
    </div>
  );
}
