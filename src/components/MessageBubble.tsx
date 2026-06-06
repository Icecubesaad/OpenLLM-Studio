import type { Message } from '../lib/types';
import { cn } from '../lib/utils';
import { MarkdownMessage } from './MarkdownMessage';

interface MessageBubbleProps {
  message: Message;
}

export function MessageBubble({ message }: MessageBubbleProps) {
  const isUser = message.role === 'user';

  if (isUser) {
    // User message: right-aligned soft pill
    return (
      <div className="mb-5 flex justify-end">
        <div className="max-w-[82%] rounded-2xl rounded-br-md px-4 py-2.5 bg-[#1F1F1F] border border-[rgba(250,249,245,0.07)] text-[#E8E8E8]">
          <p className="text-[13.5px] leading-relaxed whitespace-pre-wrap">{message.content}</p>
        </div>
      </div>
    );
  }

  // Assistant message: avatar + flat text (ChatGPT/Claude style)
  return (
    <div className={cn('mb-7 flex items-start gap-3.5')}>
      <div className="w-8 h-8 rounded-xl bg-gradient-to-br from-[#C15F3C] to-[#D47A5A] text-white flex items-center justify-center flex-shrink-0 shadow-[0_8px_22px_rgba(193,95,60,0.25)]">
        <svg className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" d="M13 10V3L4 14h7v7l9-11h-7z" />
        </svg>
      </div>
      <div className="min-w-0 max-w-[82%] rounded-2xl rounded-tl-md bg-[#0A0A0A] px-4 py-3">
        <MarkdownMessage content={message.content} />
      </div>
    </div>
  );
}
