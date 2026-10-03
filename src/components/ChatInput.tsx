import { useState, KeyboardEvent, useRef, useEffect } from 'react';
import { readAttachmentFile, readImageAttachment, isImageFile, ATTACHMENT_ACCEPT, type ChatAttachment } from '../lib/attachments';
import { ModelMenu } from './ModelMenu';
import type { ModelOption } from '../lib/modelOptions';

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
}

export function ChatInput({
  onSend,
  onStop,
  disabled = false,
  selectedModel,
  availableModels: _availableModels,
  modelOptions,
  onModelChange,
  isGenerating = false,
  compact = false,
  quickActions,
  position = 'bottom',
}: ChatInputProps) {
  const [value, setValue] = useState('');
  const [attaching, setAttaching] = useState(false);
  const [attachment, setAttachment] = useState<Attachment | null>(null);
  const [attachError, setAttachError] = useState<string | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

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
    if (textareaRef.current) textareaRef.current.style.height = 'auto';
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
          className="w-10 h-10 rounded-md object-cover flex-shrink-0 border border-[rgba(255,255,255,0.08)]"
        />
      );
    }
    if (ext === 'pdf') {
      return (
        <div className="w-10 h-10 rounded-md bg-[#2f3d4f] flex flex-col items-center justify-center flex-shrink-0">
          <span className="text-[10px] font-bold text-white leading-none">PDF</span>
        </div>
      );
    }
    const label = ext.toUpperCase().slice(0, 4) || 'FILE';
    return (
      <div className="w-10 h-10 rounded-md bg-[#2f3d4f] flex flex-col items-center justify-center flex-shrink-0">
        <span className="text-[10px] font-bold text-white leading-none">{label}</span>
      </div>
    );
  };

  return (
    <div className="w-full bg-transparent p-4 pb-6">
      <div className="max-w-3xl mx-auto">
        <div className="rounded-[28px] bg-[#212121] shadow-md border border-[rgba(255,255,255,0.03)] flex flex-col mb-4 transition-all duration-300 focus-within:bg-[#252525] focus-within:shadow-[0_8px_30px_rgb(0,0,0,0.12)] focus-within:border-[rgba(255,255,255,0.08)]">
          <div className="p-4 pt-5 pb-3">
            {attachment && (
              <div className="mb-3 relative group inline-block">
                <div className="bg-[#243040] rounded-lg p-2 pr-8 flex items-center gap-3 max-w-[280px]">
                  {getFilePreview(attachment.name)}
                  <div className="flex flex-col min-w-0">
                    <span className="text-[13px] text-[#d6dfe9] truncate font-medium">
                      {attachment.name}
                    </span>
                    <span className="text-[11px] text-[#7a8a9c]">
                      Attached document
                    </span>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setAttachment(null)}
                  className="absolute -top-1.5 -right-1.5 w-5 h-5 rounded-full bg-[#444] hover:bg-[#555] text-white flex items-center justify-center text-xs leading-none transition-colors"
                  title="Remove attachment"
                >
                  ×
                </button>
              </div>
            )}

            {attachError && (
              <div className="mb-3 text-[12px] text-red-400">
                {attachError}
              </div>
            )}

            <textarea
              data-testid="chat-input"
              ref={textareaRef}
              value={value}
              onChange={(e) => setValue(e.target.value)}
              onKeyDown={handleKeyDown}
              disabled={disabled || isGenerating}
              placeholder={isGenerating ? 'Generating…' : 'Write a message...'}
              className="w-full bg-transparent border-0 ring-0 text-[#d6dfe9] text-[16px] placeholder-[#627181] resize-none focus:outline-none focus:ring-0 focus:border-0 leading-relaxed mb-4"
              rows={2}
              style={{ minHeight: '52px', maxHeight: '150px' }}
            />

            <div className="flex items-center justify-between">
              <input
                ref={fileInputRef}
                type="file"
                accept={ATTACHMENT_ACCEPT}
                onChange={handleAttach}
                className="hidden"
              />
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                disabled={disabled || isGenerating || attaching}
                className="w-9 h-9 rounded-full hover:bg-[rgba(255,255,255,0.06)] text-[#d6dfe9] hover:text-white transition-all flex items-center justify-center disabled:opacity-30"
                title={attaching ? 'Reading file…' : 'Attach file'}
              >
                {attaching ? (
                  <svg className="w-5 h-5 animate-spin" fill="none" viewBox="0 0 24 24">
                    <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3" />
                    <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v4a4 4 0 00-4 4H4z" />
                  </svg>
                ) : (
                  <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.5}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M12 4.5v15m7.5-7.5h-15" />
                  </svg>
                )}
              </button>

              <div className="flex items-center gap-2">
                <ModelMenu
                  options={modelOptions ?? []}
                  selectedModelId={selectedModel}
                  onChange={onModelChange}
                  compact
                  disabled={disabled || isGenerating}
                  position={position}
                />

                <button
                  onClick={isGenerating ? onStop : handleSend}
                  disabled={disabled || (!isGenerating && !value.trim())}
                  className="h-9 w-9 rounded-full transition-all flex items-center justify-center disabled:bg-transparent disabled:text-[#444] bg-white hover:bg-[#d6dfe9] text-black"
                  title={isGenerating ? 'Stop generating' : 'Send'}
                >
                  {isGenerating ? (
                    <svg className="w-3.5 h-3.5" fill="currentColor" viewBox="0 0 24 24">
                      <rect x="6" y="6" width="12" height="12" rx="2" />
                    </svg>
                  ) : (
                    <svg className="w-4 h-4 ml-0.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2.5}>
                      <path strokeLinecap="round" strokeLinejoin="round" d="M4.5 10.5L12 3m0 0l7.5 7.5M12 3v18" />
                    </svg>
                  )}
                </button>
              </div>
            </div>
          </div>
        </div>

        {quickActions && quickActions.length > 0 && (
          <div className="flex items-center justify-center gap-2 flex-wrap">
            {quickActions.map((action) => (
              <button
                key={action.label}
                onClick={() => handleQuickAction(action.prompt)}
                className="px-4 py-2 flex items-center gap-2 rounded-xl border-0 bg-[#243040] hover:bg-[#363636] text-sm text-[#d6dfe9] transition-all"
              >
                {action.label}
              </button>
            ))}
          </div>
        )}

        {!compact && (
          <p className="text-center text-[#555] text-xs mt-3">
            Enter sends, Shift+Enter adds a new line
          </p>
        )}
      </div>
    </div>
  );
}
