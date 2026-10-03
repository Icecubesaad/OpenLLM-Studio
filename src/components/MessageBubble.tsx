import type { Message } from '../lib/types';
import { cn } from '../lib/utils';
import { resolveAttachmentName, stripAttachmentMarker } from '../lib/coding/types';
import { MarkdownMessage } from './MarkdownMessage';

interface MessageBubbleProps {
  message: Message;
}

function getFilePreview(name: string) {
  const ext = name.split('.').pop()?.toLowerCase() ?? '';
  const label = (ext === 'pdf' ? 'PDF' : ext.toUpperCase().slice(0, 4) || 'FILE');
  return (
    <div className="w-9 h-9 rounded-md bg-[#2f3d4f] flex items-center justify-center flex-shrink-0">
      <span className="text-[10px] font-bold text-white leading-none">{label}</span>
    </div>
  );
}

export function AttachmentCard({ name }: { name: string }) {
  return (
    <div className="inline-flex items-center gap-3 bg-[#243040] rounded-lg p-2 pr-3 max-w-[240px] mb-2">
      {getFilePreview(name)}
      <div className="flex flex-col min-w-0">
        <span className="text-[12.5px] text-[#d6dfe9] truncate font-medium">
          {name}
        </span>
        <span className="text-[10.5px] text-[#7a8a9c]">
          Attached document
        </span>
      </div>
    </div>
  );
}

export function MessageBubble({ message }: MessageBubbleProps) {
  const isUser = message.role === 'user';

  if (isUser) {
    // Prefer DB attachmentName; fall back to `[Attached: name]` marker in content
    // so reloads still show which PDF/file went with this message.
    const attachmentName = resolveAttachmentName(message);
    const textContent = stripAttachmentMarker(message.content);

    return (
      <div className="mb-5 flex flex-col items-end">
        {attachmentName && (
          <div className="mb-2">
            <AttachmentCard name={attachmentName} />
          </div>
        )}
        {(textContent || !attachmentName) && (
          <div className="max-w-[82%] rounded-2xl rounded-br-md px-4 py-2.5 bg-[#18222d] border border-[rgba(214,228,243,0.07)] text-[#E8E8E8]">
            {textContent && (
              <p className="text-[13.5px] leading-relaxed whitespace-pre-wrap">
                {textContent}
              </p>
            )}
          </div>
        )}
      </div>
    );
  }

  // Assistant message: flat text, no bubble, serif font
  return (
    <div className={cn('mb-7 flex items-start')}>
      <div className="min-w-0 w-full px-1 py-1">
        <MarkdownMessage
          content={message.content}
          className="font-display text-lg text-[#d6dfe9] leading-relaxed prose-p:leading-relaxed prose-p:text-[#d6dfe9] prose-headings:font-display prose-headings:text-[#d6dfe9] prose-strong:text-[#d6dfe9] prose-em:text-[#d6dfe9]"
        />
      </div>
    </div>
  );
}
