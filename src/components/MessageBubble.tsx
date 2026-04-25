import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { Message } from '../lib/types';
import { cn } from '../lib/utils';

interface MessageBubbleProps {
  message: Message;
}

export function MessageBubble({ message }: MessageBubbleProps) {
  const isUser = message.role === 'user';

  if (isUser) {
    // User message: right-aligned soft pill
    return (
      <div className="mb-5 flex justify-end">
        <div className="max-w-[82%] rounded-2xl rounded-br-md px-4 py-2.5 bg-[#1F1F1F] border border-[#2A2A2A] text-[#E8E8E8]">
          <p className="text-[13.5px] leading-relaxed whitespace-pre-wrap">{message.content}</p>
        </div>
      </div>
    );
  }

  // Assistant message: avatar + flat text (ChatGPT/Claude style)
  return (
    <div className={cn('mb-6 flex gap-3')}>
      <div className="w-7 h-7 rounded-lg bg-gradient-to-br from-[#C15F3C] to-[#D47A5A] text-white flex items-center justify-center flex-shrink-0 mt-0.5 shadow-sm shadow-[#C15F3C]/20">
        <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" d="M13 10V3L4 14h7v7l9-11h-7z" />
        </svg>
      </div>
      <div className="flex-1 min-w-0 pt-0.5">
        <ReactMarkdown
          remarkPlugins={[remarkGfm]}
          className="prose prose-sm prose-invert max-w-none text-[13.5px] leading-relaxed text-[#E8E8E8] [&>:first-child]:mt-0 [&>:last-child]:mb-0 [&_p]:my-2 [&_:not(pre)>code]:bg-[#1A1A1A] [&_:not(pre)>code]:border [&_:not(pre)>code]:border-[#2A2A2A] [&_:not(pre)>code]:px-1.5 [&_:not(pre)>code]:py-0.5 [&_:not(pre)>code]:rounded-md [&_:not(pre)>code]:text-[12px] [&_:not(pre)>code]:text-[#E0B589] [&_:not(pre)>code]:before:content-[''] [&_:not(pre)>code]:after:content-[''] [&_:not(pre)>code]:font-mono [&_pre]:bg-[#0D0D0D] [&_pre]:border [&_pre]:border-[#1F1F1F] [&_pre]:rounded-xl [&_pre]:p-3.5 [&_pre]:overflow-x-auto [&_pre]:my-3 [&_pre_code]:bg-transparent [&_pre_code]:border-0 [&_pre_code]:p-0 [&_pre_code]:text-[12.5px] [&_pre_code]:font-mono [&_pre_code]:text-[#D4D4D4] [&_strong]:text-white [&_a]:text-[#C15F3C] [&_a]:no-underline hover:[&_a]:underline [&_blockquote]:border-l-2 [&_blockquote]:border-[#C15F3C] [&_blockquote]:pl-3 [&_blockquote]:text-[#B1ADA1] [&_ul]:my-2 [&_ol]:my-2 [&_li]:my-0.5"
        >
          {message.content}
        </ReactMarkdown>
      </div>
    </div>
  );
}