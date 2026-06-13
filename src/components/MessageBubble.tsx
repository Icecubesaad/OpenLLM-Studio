import type { Message } from '../lib/types';
import { cn } from '../lib/utils';
import { MarkdownMessage } from './MarkdownMessage';

interface MessageBubbleProps {
  message: Message;
}

const ATTACHMENT_MARKER = /^\[Attached:\s*([^\]]+)\]\s*\n+/;

function getFilePreview(name: string) {
  const ext = name.split('.').pop()?.toLowerCase() ?? '';
  const label = (ext === 'pdf' ? 'PDF' : ext.toUpperCase().slice(0, 4) || 'FILE');
  return (
    <div className="w-9 h-9 rounded-md bg-[#3a3a3a] flex items-center justify-center flex-shrink-0">
      <span className="text-[10px] font-bold text-white leading-none">{label}</span>
    </div>
  );
}

function AttachmentCard({ name }: { name: string }) {
  return (
    <div className="inline-flex items-center gap-3 bg-[#2a2a2a] rounded-lg p-2 pr-3 max-w-[240px] mb-2">
      {getFilePreview(name)}
      <div className="flex flex-col min-w-0">
        <span className="text-[12.5px] text-[#e8e4dc] truncate font-medium">
          {name}
        </span>
        <span className="text-[10.5px] text-[#8a8a85]">
          Attached document
        </span>
      </div>
    </div>
  );
}

export function MessageBubble({ message }: MessageBubbleProps) {
  const isUser = message.role === 'user';

  if (isUser) {
    // The attachment is the source of truth — render the card from the persisted
    // field, not from a regex against the body. The body may have had the marker
    // stripped or rewritten, but `attachmentName` is what the DB actually stores.
    const persistedAttachment = message.attachmentName?.trim();
    const inlineMatch = !persistedAttachment ? message.content.match(ATTACHMENT_MARKER) : null;
    const attachmentName = persistedAttachment || inlineMatch?.[1]?.trim();
    const textContent = inlineMatch
      ? message.content.replace(ATTACHMENT_MARKER, '').trim()
      : message.content;

    return (
      <div className="mb-5 flex flex-col items-end">
        {attachmentName && (
          <div className="mb-2">
            <AttachmentCard name={attachmentName} />
          </div>
        )}
        <div className="max-w-[82%] rounded-2xl rounded-br-md px-4 py-2.5 bg-[#1F1F1F] border border-[rgba(250,249,245,0.07)] text-[#E8E8E8]">
          {textContent && (
            <p className="text-[13.5px] leading-relaxed whitespace-pre-wrap">
              {textContent}
            </p>
          )}
        </div>
      </div>
    );
  }

  // Assistant message: flat text, no bubble, serif font
  return (
    <div className={cn('mb-7 flex items-start')}>
      <div className="min-w-0 w-full px-1 py-1">
        <MarkdownMessage
          content={message.content}
          className="font-display text-lg text-[#e8e4dc] leading-relaxed prose-p:leading-relaxed prose-p:text-[#e8e4dc] prose-headings:font-display prose-headings:text-[#e8e4dc] prose-strong:text-[#e8e4dc] prose-em:text-[#e8e4dc]"
        />
      </div>
    </div>
  );
}
