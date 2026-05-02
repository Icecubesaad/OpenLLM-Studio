import { useEffect, useRef } from 'react';
import { MessageBubble } from './MessageBubble';
import type { Message } from '../lib/types';
import { MarkdownMessage } from './MarkdownMessage';

interface MessageListProps {
  messages: Message[];
  streamingContent: string;
  isLoading?: boolean;
  statusLabel?: string | null;
}

function TypingIndicator({ statusLabel }: { statusLabel?: string | null }) {
  return (
    <div className="mb-7 flex items-center gap-3.5">
      <div className="w-8 h-8 rounded-xl bg-gradient-to-br from-[#C15F3C] to-[#D47A5A] flex items-center justify-center flex-shrink-0 shadow-[0_8px_22px_rgba(193,95,60,0.25)]">
        <svg className="w-4 h-4 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 10V3L4 14h7v7l9-11h-7z" />
        </svg>
      </div>

      <div className="rounded-2xl rounded-tl-md border border-[#222832] bg-[#101419] px-4 py-3 shadow-[0_14px_35px_rgba(0,0,0,0.18)]">
        <div className="flex items-center gap-1.5">
          <span className="text-[#B8C0CC] text-sm mr-2">{statusLabel || 'Generating response...'}</span>
          <div className="w-1.5 h-1.5 bg-[#C15F3C] rounded-full typing-dot" />
          <div className="w-1.5 h-1.5 bg-[#C15F3C] rounded-full typing-dot" />
          <div className="w-1.5 h-1.5 bg-[#C15F3C] rounded-full typing-dot" />
        </div>
      </div>
    </div>
  );
}

function StreamingMessage({ content }: { content: string }) {
  return (
    <div className="mb-7 flex items-start gap-3.5">
      <div className="w-8 h-8 rounded-xl bg-gradient-to-br from-[#C15F3C] to-[#D47A5A] flex items-center justify-center flex-shrink-0 shadow-[0_8px_22px_rgba(193,95,60,0.25)]">
        <svg className="w-4 h-4 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 10V3L4 14h7v7l9-11h-7z" />
        </svg>
      </div>
      <div className="min-w-0 max-w-[82%] rounded-2xl rounded-tl-md bg-[#0A0A0A] px-4 py-3">
        <MarkdownMessage content={content} streaming />
      </div>
    </div>
  );
}

export function MessageList({
  messages,
  streamingContent,
  isLoading = false,
  statusLabel = null,
}: MessageListProps) {
  const bottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, streamingContent, isLoading]);

  if (messages.length === 0 && !streamingContent && !isLoading) {
    return (
      <div data-testid="message-list" className="flex-1 flex items-center justify-center bg-[#0A0A0A]">
        <div className="text-center max-w-md px-6">
          <div className="w-16 h-16 mx-auto mb-6 rounded-2xl bg-gradient-to-br from-[#C15F3C] to-[#D47A5A] flex items-center justify-center glow-crail">
            <svg className="w-8 h-8 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 10h.01M12 10h.01M16 10h.01M9 16H5a2 2 0 01-2-2V6a2 2 0 012-2h14a2 2 0 012 2v8a2 2 0 01-2 2h-5l-5 5v-5z" />
            </svg>
          </div>
          <h2 className="text-xl font-semibold text-white mb-2">Start a conversation</h2>
          <p className="text-[#B1ADA1] text-sm">Send a message to begin chatting with your AI assistant</p>
        </div>
      </div>
    );
  }

  return (
    <div
      data-testid="message-list"
      className="flex-1 overflow-y-auto px-4 py-7 bg-[#0A0A0A]"
    >
      <div className="max-w-3xl mx-auto">
        {messages.map((message) => (
          <MessageBubble key={message.id} message={message} />
        ))}

        {isLoading && !streamingContent && <TypingIndicator statusLabel={statusLabel} />}
        {streamingContent && <StreamingMessage content={streamingContent} />}

        <div ref={bottomRef} />
      </div>
    </div>
  );
}
