import { useEffect, useRef, useState, useCallback } from 'react';
import { v4 as uuidv4 } from 'uuid';
import { listen } from '@tauri-apps/api/event';
import { sendChatMessage, stopChatGeneration } from '../lib/tauri';
import { MessageList } from './MessageList';
import { ChatInput } from './ChatInput';
import { ErrorBanner } from './ErrorBanner';
import type { Conversation, InferenceMetrics, Message } from '../lib/types';
import { useAppStore } from '../store/appStore';
import type { ModelOption } from '../lib/modelOptions';

const STATUS_PHRASES = [
  'Thinking…',
  'Processing…',
  'Analyzing…',
  'Composing…',
  'Generating response…',
  'Ranking the contenders…',
  'Crafting…',
  'Computing…',
  'Considering…',
  'Contemplating…',
  'Synthesizing…',
  'Elucidating…',
  'Orchestrating…',
  'Deliberating…',
  'Formulating…',
  'Mulling…',
  'Marinating…',
  'Pondering…',
  'Kneading ideas…',
  'Incubating…',
  'Crunching tokens…',
  'Brewing intelligence…',
  'Simmering…',
  'Channeling…',
  'Ruminating…',
];

interface ChatInterfaceProps {
  dbPath: string;
  conversation: Conversation;
  messages: Message[];
  availableModels: string[];
  modelOptions?: ModelOption[];
  isLoadingMessages?: boolean;
  onRefreshMessages: () => Promise<void> | void;
  onConversationPatched: (updates: Partial<Conversation>) => Promise<void>;
}

export function ChatInterface({
  dbPath,
  conversation,
  messages: messagesFromProps,
  availableModels,
  modelOptions,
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
  const streamingContentRef = useRef('');
  const isStoppingRef = useRef(false);
  const statusCycleRef = useRef<number | null>(null);
  const phraseIndexRef = useRef<number>(Math.floor(Math.random() * STATUS_PHRASES.length));
  const addMessage = useAppStore((state) => state.addMessage);
  const openRouterKey = useAppStore((state) => state.openRouterApiKey);
  const openAiKey = useAppStore((state) => state.openAiApiKey);
  const claudeKey = useAppStore((state) => state.claudeApiKey);

  // Use messages from props (which come from Zustand store via useMessages hook)
  const messages = messagesFromProps;


  useEffect(() => {
    const unlistenRef: { current: (() => void) | null } = { current: null };
    let mounted = true;

    const setupListeners = async () => {
      const tokenUnlisten = await listen<{ conversation_id?: string; content: string; seq?: number }>('chat-token', (event) => {
        if (!mounted) return;
        if (event.payload.conversation_id && event.payload.conversation_id !== conversation.id) return;

        const { content, seq } = event.payload;
        if (!content) return;

        if (seq !== undefined) {
          if (seq <= lastSeqRef.current) return;
          lastSeqRef.current = seq;
        }
        
        streamingContentRef.current += content;
        setStreamingContent(streamingContentRef.current);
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
    };
  }, [conversation.id]);

  const clearStatusCycle = useCallback(() => {
    if (statusCycleRef.current !== null) {
      window.clearInterval(statusCycleRef.current);
      statusCycleRef.current = null;
    }
  }, []);

  const startStatusCycle = useCallback(() => {
    clearStatusCycle();
    phraseIndexRef.current = Math.floor(Math.random() * STATUS_PHRASES.length);
    setStatusLabel(STATUS_PHRASES[phraseIndexRef.current]);
    statusCycleRef.current = window.setInterval(() => {
      phraseIndexRef.current = (phraseIndexRef.current + 1) % STATUS_PHRASES.length;
      setStatusLabel(STATUS_PHRASES[phraseIndexRef.current]);
    }, 3000);
  }, [clearStatusCycle]);

  useEffect(() => {
    return () => {
      clearStatusCycle();
    };
  }, [clearStatusCycle]);

  const handleSend = async (content: string, attachment?: { name: string; text: string }) => {
    if (!content.trim() || isStreaming) return;

    console.log('[ChatInterface] handleSend called', {
      conversationId: conversation.id,
      modelName: conversation.model_name,
      messageCount: messages.length,
      hasAttachment: !!attachment,
    });

    setError(null);
    isStoppingRef.current = false;
    setLastSubmittedMessage(content);
    setIsStreaming(true);
    setCurrentMetrics(null);
    startStatusCycle();
    setStreamingContent('');
    streamingContentRef.current = '';
    lastSeqRef.current = 0;

    // Optimistic UI: show the user message immediately (with attachment label only).
    // We use the same content that will be stored in the DB so when refreshMessages
    // replaces it, there's no content flicker (React will reuse the DOM for identical content).
    const displayContent = attachment
      ? `[Attached: ${attachment.name}]\n\n${content}`
      : content;
    const optimisticId = uuidv4();
    const optimisticMessage: Message = {
      id: optimisticId,
      conversation_id: conversation.id,
      role: 'user',
      content: displayContent,
      created_at: new Date().toISOString(),
      attachmentName: attachment?.name,
    };
    addMessage(conversation.id, optimisticMessage);

    // Build the prompt that actually gets sent to the model. The user never sees
    // the raw extracted text — only the attachment card and a label in the message.
    // File content is injected as a system message so the model sees it but the
    // user message stored to DB stays clean (just the [Attached: filename] label).
    const outgoingMessages = [
      ...messages.map((message) => ({ role: message.role, content: message.content })),
      ...(attachment
        ? [{ role: 'system', content: `The user has attached a file: "${attachment.name}". Here is its full content:\n\n\`\`\`\n${attachment.text}\n\`\`\`` }]
        : []),
      { role: 'user', content: displayContent },
    ];

    try {
      // Update title BEFORE sending if this is a new conversation
      const shouldUpdateTitle = conversation.title === 'New Chat' || conversation.title.startsWith('New Chat');
      if (shouldUpdateTitle) {
        const newTitle = content.slice(0, 50) + (content.length > 50 ? '...' : '');
        await onConversationPatched({ title: newTitle });
      }

      console.log('[ChatInterface] Sending to backend', {
        dbPath,
        conversationId: conversation.id,
        modelName: conversation.model_name,
        outgoingMessageCount: outgoingMessages.length,
      });

      const currentModelOpt = modelOptions?.find(m => m.id === conversation.model_name);
      const provider = currentModelOpt?.provider;

      await sendChatMessage(
        dbPath,
        conversation.id,
        conversation.model_name,
        outgoingMessages,
        {
          num_predict: 16384,
        },
        {
          openRouterKey,
          openAiKey,
          claudeKey,
        },
        provider
      );

      // Refresh from DB to get the persisted messages, then clear streaming.
      // Keep streaming visible until the store has the fully-saved assistant message.
      await onRefreshMessages();
      setStreamingContent('');
      streamingContentRef.current = '';
      setIsStreaming(false);
      clearStatusCycle();
      setStatusLabel(null);
    } catch (err) {
      const errString = typeof err === 'string' ? err : (err instanceof Error ? err.message : JSON.stringify(err));
      const errorMessage = errString || 'Failed to send message';
      console.error('[ChatInterface] Send failed:', errorMessage, err);
      setError(toFriendlyChatError(errorMessage));
      clearStatusCycle();
      setStatusLabel(null);
      setStreamingContent('');
      streamingContentRef.current = '';
    } finally {
      setIsStreaming(false);
      isStoppingRef.current = false;
    }
  };

  const handleStop = async () => {
    if (!isStreaming) {
      return;
    }

    try {
      isStoppingRef.current = true;
      clearStatusCycle();
      setStatusLabel('Stopping…');
      await stopChatGeneration();
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : 'Failed to stop generation';
      setError(toFriendlyChatError(errorMessage));
      setStatusLabel(null);
      setIsStreaming(false);
      isStoppingRef.current = false;
      setStreamingContent('');
      streamingContentRef.current = '';
      console.error('Failed to stop generation:', err);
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

  if (messages.length === 0 && !isStreaming) {
    return (
      <div className="flex flex-col h-full bg-[#141413]">
        {error && (
          <div className="p-4 w-full max-w-3xl mx-auto">
            <ErrorBanner message={error} onRetry={undefined} onDismiss={() => setError(null)} />
          </div>
        )}
        <div className="flex-1 flex flex-col items-center justify-center px-6">
          <div className="flex flex-col items-center gap-6 max-w-2xl w-full animate-fade-in-soft">
            <div className="flex items-center justify-center gap-3">
              <svg className="w-8 h-8 text-[#C15F3C]" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                <path d="M12 2v4M12 18v4M4.93 4.93l2.83 2.83M16.24 16.24l2.83 2.83M2 12h4M18 12h4M4.93 19.07l2.83-2.83M16.24 7.76l2.83-2.83"/>
              </svg>
              <h1 className="font-display text-4xl text-[#e8e4dc] tracking-display text-center">
                What are we building today?
              </h1>
            </div>
            <ChatInput
              onSend={handleSend}
              onStop={() => void stopChatGeneration()}
              disabled={!('__TAURI_INTERNALS__' in window) || isStreaming}
              isGenerating={isStreaming}
              selectedModel={conversation.model_name}
              availableModels={availableModels}
              modelOptions={modelOptions}
              onModelChange={handleModelChange}
              quickActions={[
                { label: 'Code', prompt: 'Help me write some code for ' },
                { label: 'Write', prompt: 'Help me write ' },
                { label: 'Learn', prompt: 'Explain ' },
                { label: 'Life stuff', prompt: 'Help me with ' },
              ]}
              position="center"
            />
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full bg-[#141413]">
      {error && (
        <div className="p-4 w-full max-w-3xl mx-auto">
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
        modelOptions={modelOptions}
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
