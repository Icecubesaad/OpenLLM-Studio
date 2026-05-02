import { useEffect, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { sendChatMessage, stopChatGeneration } from '../lib/tauri';
import { MessageList } from './MessageList';
import { ChatInput } from './ChatInput';
import { ErrorBanner } from './ErrorBanner';
import type { Conversation, Message } from '../lib/types';
import { useAppStore } from '../store/appStore';

interface ChatInterfaceProps {
  dbPath: string;
  conversation: Conversation;
  messages: Message[];
  availableModels: string[];
  isLoadingMessages?: boolean;
  onRefreshMessages: () => Promise<void> | void;
  onConversationPatched: (updates: Partial<Conversation>) => void;
}

export function ChatInterface({
  dbPath,
  conversation,
  messages,
  availableModels,
  isLoadingMessages = false,
  onRefreshMessages,
  onConversationPatched,
}: ChatInterfaceProps) {
  const [isStreaming, setIsStreaming] = useState(false);
  const [streamingContent, setStreamingContent] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [pendingMessages, setPendingMessages] = useState<Message[]>([]);
  const [lastSubmittedMessage, setLastSubmittedMessage] = useState<string>('');
  const [statusLabel, setStatusLabel] = useState<string | null>(null);
  const lastSeqRef = useRef<number>(0);
  const bufferedTokenRef = useRef('');
  const streamingContentRef = useRef('');
  const isStoppingRef = useRef(false);
  const flushTimerRef = useRef<number | null>(null);
  const optimizationSettings = useAppStore((state) => state.optimizationSettings);

  const flushBufferedTokens = () => {
    if (!bufferedTokenRef.current) {
      return;
    }

    const buffered = bufferedTokenRef.current;
    bufferedTokenRef.current = '';
    streamingContentRef.current += buffered;
    setStreamingContent(streamingContentRef.current);
  };

  const visibleMessages = pendingMessages.length > 0
    ? [...messages, ...pendingMessages]
    : messages;

  useEffect(() => {
    if (pendingMessages.length === 0) return;

    const persistedMessages = new Set(
      messages
        .map((message) => `${message.role}:${message.content}:${message.conversation_id}`)
    );

    setPendingMessages((current) =>
      current.filter((message) => !persistedMessages.has(`${message.role}:${message.content}:${message.conversation_id}`))
    );
  }, [messages, pendingMessages.length]);

  useEffect(() => {
    setPendingMessages([]);
    let unlisten: (() => void) | undefined;
    let mounted = true;

    const setupListener = async () => {
      const unlistenFn = await listen<{ conversation_id?: string; content: string; seq?: number }>('chat-token', (event) => {
        if (!mounted) return;
        if (event.payload.conversation_id && event.payload.conversation_id !== conversation.id) return;

        const { content, seq } = event.payload;
        if (content === undefined || content === null || content === '') return;

        if (seq !== undefined) {
          if (seq <= lastSeqRef.current) return;
          lastSeqRef.current = seq;
        }
        bufferedTokenRef.current += content;
        if (flushTimerRef.current === null) {
          flushTimerRef.current = window.setTimeout(() => {
            flushBufferedTokens();
            flushTimerRef.current = null;
          }, 40);
        }
      });

      return unlistenFn;
    };

    setupListener().then((fn) => {
      if (mounted) {
        unlisten = fn;
      } else {
        fn();
      }
    });

    return () => {
      mounted = false;
      if (flushTimerRef.current !== null) {
        window.clearTimeout(flushTimerRef.current);
        flushTimerRef.current = null;
      }
      flushBufferedTokens();
      if (unlisten) unlisten();
    };
  }, [conversation.id]);

  const handleSend = async (content: string) => {
    if (!content.trim() || isStreaming) return;

    setError(null);
    isStoppingRef.current = false;
    setLastSubmittedMessage(content);
    setIsStreaming(true);
    setStatusLabel('Preparing local model...');
    setStreamingContent('');
    streamingContentRef.current = '';
    bufferedTokenRef.current = '';
    if (flushTimerRef.current !== null) {
      window.clearTimeout(flushTimerRef.current);
      flushTimerRef.current = null;
    }
    lastSeqRef.current = 0;
    setPendingMessages((current) => [
      ...current,
      {
        id: `pending-${Date.now()}`,
        conversation_id: conversation.id,
        role: 'user',
        content,
        created_at: new Date().toISOString(),
      },
    ]);

    const outgoingMessages = [
      ...visibleMessages.map((message) => ({ role: message.role, content: message.content })),
      { role: 'user', content },
    ];

    try {
      const response = await sendChatMessage(
        dbPath,
        conversation.id,
        conversation.model_name,
        outgoingMessages,
        optimizationSettings
          ? {
              num_ctx: optimizationSettings.num_ctx,
              num_gpu: optimizationSettings.num_gpu,
              num_batch: optimizationSettings.num_batch,
              num_thread: optimizationSettings.num_thread,
              num_predict: 4096,
            }
          : {
              num_ctx: 8192,
              num_predict: 4096,
            }
      );

      if (messages.length === 0) {
        onConversationPatched({
          title: content.slice(0, 50) + (content.length > 50 ? '...' : ''),
        });
      }

      const finalResponse = response.trim() ? response : streamingContentRef.current;

      if (finalResponse.trim()) {
        setStatusLabel('Finalizing response...');
        setPendingMessages((current) => [
          ...current,
          {
            id: `pending-assistant-${Date.now()}`,
            conversation_id: conversation.id,
            role: 'assistant',
            content: finalResponse,
            created_at: new Date().toISOString(),
          },
        ]);
      }

      if (!finalResponse.trim()) {
        setStatusLabel('Refreshing chat...');
      }

      await onRefreshMessages();
    } catch (err) {
      flushBufferedTokens();
      const partial = streamingContentRef.current.trim();
      if (isStoppingRef.current && partial) {
        setPendingMessages((current) => [
          ...current,
          {
            id: `pending-assistant-stopped-${Date.now()}`,
            conversation_id: conversation.id,
            role: 'assistant',
            content: streamingContentRef.current,
            created_at: new Date().toISOString(),
          },
        ]);
      } else if (!isStoppingRef.current) {
        setPendingMessages((current) => current.filter((message) => message.role !== 'assistant'));
        const errorMessage = err instanceof Error ? err.message : 'Failed to send message';
        setError(toFriendlyChatError(errorMessage));
        setStatusLabel(null);
        console.error('Failed to send chat message:', err);
      }
    } finally {
      if (flushTimerRef.current !== null) {
        window.clearTimeout(flushTimerRef.current);
        flushTimerRef.current = null;
      }
      flushBufferedTokens();
      setIsStreaming(false);
      isStoppingRef.current = false;
      setStreamingContent('');
      streamingContentRef.current = '';
      setStatusLabel(null);
    }
  };

  const handleStop = async () => {
    if (!isStreaming) {
      return;
    }

    isStoppingRef.current = true;
    setStatusLabel('Stopping generation...');
    flushBufferedTokens();
    try {
      await stopChatGeneration();
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : 'Failed to stop generation';
      setError(toFriendlyChatError(errorMessage));
      setStatusLabel(null);
    }
  };

  const handleRetry = () => {
    if (!lastSubmittedMessage || isStreaming) {
      return;
    }

    void handleSend(lastSubmittedMessage);
  };

  const handleModelChange = (model: string) => {
    onConversationPatched({ model_name: model });
  };

  if (availableModels.length === 0) {
    return (
      <div className="flex items-center justify-center h-full bg-[#0A0A0A]">
        <div className="text-center">
          <div className="w-16 h-16 mx-auto mb-4 rounded-2xl bg-[#1C1C1C] border border-[#333333] flex items-center justify-center">
            <svg className="w-8 h-8 text-[#B1ADA1]" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M20 13V6a2 2 0 00-2-2H6a2 2 0 00-2 2v7m16 0v5a2 2 0 01-2 2H6a2 2 0 01-2-2v-5m16 0h-2.586a1 1 0 00-.707.293l-2.414 2.414a1 1 0 01-.707.293h-3.172a1 1 0 01-.707-.293l-2.414-2.414A1 1 0 006.586 13H4" />
            </svg>
          </div>
          <p className="text-white text-sm mb-1">No models installed</p>
          <p className="text-[#B1ADA1] text-xs">Download a model from the Model Library</p>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full bg-[#0A0A0A]">
      {error && (
        <div className="p-4">
          <ErrorBanner
            message={error}
            onRetry={lastSubmittedMessage ? handleRetry : undefined}
            onDismiss={() => setError(null)}
          />
        </div>
      )}

      <MessageList
        messages={visibleMessages}
        streamingContent={streamingContent}
        isLoading={isLoadingMessages || (isStreaming && !streamingContent)}
        statusLabel={statusLabel}
      />

      <ChatInput
        onSend={handleSend}
        onStop={handleStop}
        disabled={false}
        placeholder="Message"
        selectedModel={conversation.model_name}
        availableModels={availableModels}
        onModelChange={handleModelChange}
        isGenerating={isStreaming}
      />
    </div>
  );
}

function toFriendlyChatError(message: string): string {
  const normalized = message.toLowerCase();

  if (normalized.includes('timed out') || normalized.includes('timeout')) {
    return 'The model took too long to respond. Try a smaller model or send the message again.';
  }

  if (normalized.includes('not installed')) {
    return 'This model is not installed yet. Download it from the Model Library and try again.';
  }

  if (normalized.includes('runtime') || normalized.includes('rejected the chat request')) {
    return 'The local model runtime is not ready right now. Try again in a moment.';
  }

  if (normalized.includes('failed to open database')) {
    return 'The local chat database could not be opened. Restart the app and try again.';
  }

  return message;
}
