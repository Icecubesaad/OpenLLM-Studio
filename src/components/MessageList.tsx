import { useEffect, useRef, useState } from 'react';
import { ThinkingOrb } from 'thinking-orbs';
import { MessageBubble } from './MessageBubble';
import type { InferenceMetrics, Message } from '../lib/types';
import { MarkdownMessage } from './MarkdownMessage';
import { useDelayedFlag } from './brand/motion';

interface MessageListProps {
  messages: Message[];
  streamingContent: string;
  isLoading?: boolean;
  statusLabel?: string | null;
  metrics?: InferenceMetrics | null;
}

function formatDuration(ms: number): string {
  return ms < 1000 ? `${ms.toFixed(0)} ms` : `${(ms / 1000).toFixed(1)} s`;
}

function MetricsBar({ metrics }: { metrics: InferenceMetrics }) {
  const [show, setShow] = useState(false);
  const rows: Array<[string, string]> = [
    ['Prompt tokens', metrics.prompt_tokens.toLocaleString()],
    ['Generated tokens', metrics.eval_tokens.toLocaleString()],
    ['Generation speed', `${metrics.tokens_per_second.toFixed(1)} tok/s`],
    ['Prompt speed', `${metrics.prompt_tokens_per_second.toFixed(0)} tok/s`],
    ['Total time', formatDuration(metrics.total_duration_ms)],
  ];

  return (
    <div className="mb-6 px-1">
      <button
        type="button"
        onClick={() => setShow((v) => !v)}
        aria-expanded={show}
        className="rounded-md px-2 py-1 font-mono text-[11px] tabular-nums text-[#627181] transition-colors hover:bg-[rgba(214,228,243,0.07)] hover:text-[#d6dfe9] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#f7a41d]"
      >
        {show ? 'Hide stats' : `${metrics.tokens_per_second.toFixed(1)} tok/s`}
      </button>
      {show && (
        <dl className="mt-1.5 max-w-[280px] rounded-[10px] border border-[rgba(214,228,243,0.07)] bg-[#101820] px-3 py-2 font-mono text-[11px] tabular-nums">
          {rows.map(([label, value]) => (
            <div key={label} className="flex justify-between gap-6 py-0.5">
              <dt className="text-[#627181]">{label}</dt>
              <dd className="text-[#d6dfe9]">{value}</dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}

/**
 * Shown while waiting for the first token. The label is instant; the orb only
 * appears once the wait passes two seconds, so quick replies do not flash it.
 */
function ThinkingIndicator({ statusLabel }: { statusLabel?: string | null }) {
  const showOrb = useDelayedFlag(true, 2000);
  return (
    <div className="mb-7 flex items-center gap-2.5 pl-1" role="status" aria-live="polite">
      <span className="inline-flex h-5 w-5 items-center justify-center" aria-hidden="true">
        {showOrb && <ThinkingOrb state="breathing" size={20} theme="dark" aria-hidden="true" />}
      </span>
      <span className="text-[13px] text-[#8d9cac]">{statusLabel || 'Thinking…'}</span>
    </div>
  );
}

function StreamingMessage({ content }: { content: string }) {
  return (
    <div className="mb-6 flex items-start">
      <div className="w-full min-w-0 px-1 py-1">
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
      <div data-testid="message-list" className="flex flex-1 items-center justify-center bg-transparent">
        <div className="max-w-md px-6">
          <h2 className="font-display text-[20px] text-[#eef3f8]">No messages yet</h2>
          <p className="mt-1.5 text-[13px] text-[#8d9cac]">Send a message to start the conversation.</p>
        </div>
      </div>
    );
  }

  return (
    <div
      ref={containerRef}
      data-testid="message-list"
      onScroll={handleScroll}
      className="flex-1 overflow-y-auto px-4 py-7 bg-transparent"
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

        {isLoading && !streamingContent && <ThinkingIndicator statusLabel={statusLabel} />}
        {streamingContent && <StreamingMessage content={streamingContent} />}
        {metrics && !streamingContent && (
          <div className="relative">
            <MetricsBar metrics={metrics} />
          </div>
        )}
      </div>
    </div>
  );
}
