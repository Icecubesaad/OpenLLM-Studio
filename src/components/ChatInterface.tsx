import { useEffect, useRef, useState } from 'react';
import { v4 as uuidv4 } from 'uuid';
import { listen } from '@tauri-apps/api/event';
import { sendChatMessage, stopChatGeneration } from '../lib/tauri';
import { MessageList } from './MessageList';
import { ChatInput } from './ChatInput';
import { ErrorBanner } from './ErrorBanner';
import type { Conversation, InferenceMetrics, Message } from '../lib/types';
import { useAppStore } from '../store/appStore';

interface ChatInterfaceProps {
  dbPath: string;
  conversation: Conversation;
  messages: Message[];
  availableModels: string[];
  isLoadingMessages?: boolean;
  onRefreshMessages: () => Promise<void> | void;
  onConversationPatched: (updates: Partial<Conversation>) => Promise<void>;
}

export function ChatInterface({
  dbPath,
  conversation,
  messages: messagesFromProps,
  availableModels,
  isLoadingMessages = false,
  onRefreshMessages,
  onConversationPatched,
}: ChatInterfaceProps) {
  const [isStreaming, setIsStreaming] = useState(false);
  const [streamingContent, setStreamingContent] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [lastSubmittedMessage, setLastSubmittedMessage] = useState<string>('');
  const [currentMetrics, setCurrentMetrics] = useState<InferenceMetrics | null>(null);
  const [statusLabel, setStatusLabel] = useState<string | null>(null);
  const lastSeqRef = useRef<number>(0);
  const bufferedTokenRef = useRef('');
  const streamingContentRef = useRef('');
  const isStoppingRef = useRef(false);
  const flushTimerRef = useRef<number | null>(null);
  const optimizationSettings = useAppStore((state) => state.optimizationSettings);
  const addMessage = useAppStore((state) => state.addMessage);

  // Use messages from props (which come from Zustand store via useMessages hook)
  const messages = messagesFromProps;


  const flushBufferedTokens = () => {
    if (!bufferedTokenRef.current) {
      return;
    }

    const buffered = bufferedTokenRef.current;
    bufferedTokenRef.current = '';
    streamingContentRef.current += buffered;
    setStreamingContent(streamingContentRef.current);
  };

  useEffect(() => {
    const unlistenRef: { current: (() => void) | null } = { current: null };
    let mounted = true;

    const setupListeners = async () => {
      const tokenUnlisten = await listen<{ conversation_id?: string; content: string; seq?: number }>('chat-token', (event) => {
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

      const metricsUnlisten = await listen<{ conversation_id: string; metrics: InferenceMetrics }>('chat-metrics', (event) => {
        if (!mounted) return;
        if (event.payload.conversation_id !== conversation.id) return;
        setCurrentMetrics(event.payload.metrics);
      });

      if (!mounted) {
        tokenUnlisten();
        metricsUnlisten();
        return;
      }
      unlistenRef.current = () => { tokenUnlisten(); metricsUnlisten(); };
    };

    setupListeners();

    return () => {
      mounted = false;
      unlistenRef.current?.();
      if (flushTimerRef.current !== null) {
        window.clearTimeout(flushTimerRef.current);
        flushTimerRef.current = null;
      }
      flushBufferedTokens();
    };
  }, [conversation.id]);

  const handleSend = async (content: string) => {
    if (!content.trim() || isStreaming) return;

    setError(null);
    isStoppingRef.current = false;
    setLastSubmittedMessage(content);
    setIsStreaming(true);
    setCurrentMetrics(null);
    setStatusLabel('Preparing local model...');
    setStreamingContent('');
    streamingContentRef.current = '';
    bufferedTokenRef.current = '';
    if (flushTimerRef.current !== null) {
      window.clearTimeout(flushTimerRef.current);
      flushTimerRef.current = null;
    }
    lastSeqRef.current = 0;

    // Optimistic UI: show the user message immediately
    const optimisticMessage: Message = {
      id: uuidv4(),
      conversation_id: conversation.id,
      role: 'user',
      content,
      created_at: new Date().toISOString(),
    };
    addMessage(conversation.id, optimisticMessage);

    const outgoingMessages = [
      ...messages.map((message) => ({ role: message.role, content: message.content })),
      { role: 'user', content },
    ];

    try {
      // Update title BEFORE sending if this is a new conversation
      const shouldUpdateTitle = conversation.title === 'New Chat' || conversation.title.startsWith('New Chat');
      if (shouldUpdateTitle) {
        const newTitle = content.slice(0, 50) + (content.length > 50 ? '...' : '');
        await onConversationPatched({ title: newTitle });
      }

      await sendChatMessage(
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

      // Clear streaming content BEFORE refreshing from DB to avoid a frame where
      // both the streaming bubble and the persisted message are visible (causes jitter).
      if (flushTimerRef.current !== null) {
        window.clearTimeout(flushTimerRef.current);
        flushTimerRef.current = null;
      }
      bufferedTokenRef.current = '';
      setStreamingContent('');
      streamingContentRef.current = '';
      setIsStreaming(false);
      setStatusLabel(null);

      // Refresh messages from database to get the saved messages
      await onRefreshMessages();
    } catch (err) {
      if (flushTimerRef.current !== null) {
        window.clearTimeout(flushTimerRef.current);
        flushTimerRef.current = null;
      }
      flushBufferedTokens();
      const errorMessage = err instanceof Error ? err.message : 'Failed to send message';
      setError(toFriendlyChatError(errorMessage));
      setStatusLabel(null);
      console.error('Failed to send chat message:', err);
    } finally {
      isStoppingRef.current = false;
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
    void onConversationPatched({ model_name: model });
  };

  if (availableModels.length === 0) {
    return (
      <div className="flex items-center justify-center h-full bg-[#141413]">
        <div className="text-center">
          <div className="w-16 h-16 mx-auto mb-4 rounded-2xl bg-[#1f1e1b] border border-[rgba(250,249,245,0.10)] flex items-center justify-center">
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
    <div className="flex flex-col h-full bg-[#141413]">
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
        messages={messages}
        streamingContent={streamingContent}
        isLoading={isLoadingMessages || (isStreaming && !streamingContent)}
        statusLabel={statusLabel}
        metrics={currentMetrics}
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
