import { useEffect, useRef, useState } from 'react';
import { MessageBubble } from './MessageBubble';
import type { InferenceMetrics, Message } from '../lib/types';
import { MarkdownMessage } from './MarkdownMessage';

interface MessageListProps {
  messages: Message[];
  streamingContent: string;
  isLoading?: boolean;
  statusLabel?: string | null;
  metrics?: InferenceMetrics | null;
}

function MetricsBar({ metrics }: { metrics: InferenceMetrics }) {
  const [show, setShow] = useState(false);

  return (
    <div className="relative mb-7 flex justify-end max-w-[82%] ml-auto">
      <button
        onClick={() => setShow(!show)}
        className="flex items-center gap-2 px-3 py-1.5 rounded-lg bg-[#1A1A1A] border border-[#2A2A2A] text-[#999] hover:text-[#CCC] hover:border-[#3A3A3A] transition-all text-xs"
      >
        <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 10V3L4 14h7v7l9-11h-7z" />
        </svg>
        <span>{show ? 'Hide stats' : `${metrics.tokens_per_second.toFixed(1)} tok/s`}</span>
      </button>
      {show && (
        <div className="absolute mt-9 right-0 bg-[#1A1A1A] border border-[#2A2A2A] rounded-xl p-3 shadow-xl z-10 min-w-[200px]">
          <div className="space-y-1.5 text-xs">
            <div className="flex justify-between text-[#B1ADA1]">
              <span>Prompt tokens</span>
              <span className="text-white font-medium">{metrics.prompt_tokens.toLocaleString()}</span>
            </div>
            <div className="flex justify-between text-[#B1ADA1]">
              <span>Generation tokens</span>
              <span className="text-white font-medium">{metrics.eval_tokens.toLocaleString()}</span>
            </div>
            <div className="border-t border-[#2A2A2A] my-1.5" />
            <div className="flex justify-between text-[#B1ADA1]">
              <span>Speed</span>
              <span className="text-white font-medium">{metrics.tokens_per_second.toFixed(1)} tok/s</span>
            </div>
            <div className="flex justify-between text-[#B1ADA1]">
              <span>Prompt processing</span>
              <span className="text-white font-medium">{metrics.prompt_tokens_per_second.toFixed(0)} tok/s</span>
            </div>
            <div className="flex justify-between text-[#B1ADA1]">
              <span>Total time</span>
              <span className="text-white font-medium">{metrics.total_duration_ms < 1000 ? `${metrics.total_duration_ms.toFixed(0)}ms` : `${(metrics.total_duration_ms / 1000).toFixed(1)}s`}</span>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function TypingIndicator({ statusLabel }: { statusLabel?: string | null }) {
  return (
    <div className="mb-7 flex items-center gap-3 pl-1">
      <img
        src="/animation-logo.gif"
        alt="Generating"
        className="w-12 h-12 object-contain"
      />
      <span className="font-display italic text-[#e8e4dc] text-xl leading-snug">
        {statusLabel || 'Generating response…'}
      </span>
    </div>
  );
}

function StreamingMessage({ content }: { content: string }) {
  return (
    <div className="mb-7 flex items-start">
      <div className="min-w-0 w-full px-1 py-1">
        <MarkdownMessage 
          content={content} 
          streaming 
          className="font-display text-lg text-[#e8e4dc] leading-relaxed prose-p:leading-relaxed prose-p:text-[#e8e4dc] prose-headings:font-display prose-headings:text-[#e8e4dc] prose-strong:text-[#e8e4dc] prose-em:text-[#e8e4dc]"
        />
      </div>
    </div>
  );
}

export function MessageList({
  messages,
  streamingContent,
  isLoading = false,
  statusLabel = null,
  metrics = null,
}: MessageListProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const stickToBottomRef = useRef(true);

  // Track whether the user has scrolled away from the bottom. While they are
  // near the bottom we keep pinning; if they scroll up, stop fighting them.
  const handleScroll = () => {
    const el = containerRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    stickToBottomRef.current = distanceFromBottom < 80;
  };

  useEffect(() => {
    const el = containerRef.current;
    if (!el || !stickToBottomRef.current) return;

    // scrollIntoView scrolls *all* ancestors (title bar / page) and with
    // behavior:"smooth" it stacks animations on every token + on completion —
    // that is the whole-screen "jitter" after a response finishes.
    // Pin only this container, instantly.
    el.scrollTop = el.scrollHeight;
  }, [messages, streamingContent, isLoading]);

  if (messages.length === 0 && !streamingContent && !isLoading) {
    return (
      <div data-testid="message-list" className="flex-1 flex items-center justify-center bg-transparent">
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
      ref={containerRef}
      data-testid="message-list"
      onScroll={handleScroll}
      className="flex-1 overflow-y-auto px-4 py-7 bg-transparent relative"
    >
      <div className="max-w-3xl mx-auto">
        {messages.map((message, idx) => (
          // Prefer content-stable keys: after stream ends the DB refresh swaps
          // optimistic UUIDs for real ids. Keying only on id remounts every
          // bubble (markdown re-parse) and looks like a layout jitter.
          <MessageBubble
            key={`${message.role}-${idx}-${message.content.length}:${message.content.slice(0, 48)}`}
            message={message}
          />
        ))}

        {isLoading && !streamingContent && <TypingIndicator statusLabel={statusLabel} />}
        {streamingContent && <StreamingMessage content={streamingContent} />}
        {metrics && !streamingContent && (
          <div className="relative">
            <MetricsBar metrics={metrics} />
          </div>
        )}
      </div>
      <div className="sticky bottom-0 left-0 right-0 h-20 -mt-20 pointer-events-none bg-gradient-to-t from-[#141413] via-[#141413] to-transparent z-10" />
    </div>
  );
}
