import { useEffect, useRef, useState, useCallback } from 'react';
import { v4 as uuidv4 } from 'uuid';
import { listen } from '@tauri-apps/api/event';
import { sendChatMessage, stopChatGeneration, createConversation, updateConversation } from '../lib/tauri';
import { MessageList } from './MessageList';
import { ChatInput } from './ChatInput';
import { ErrorBanner } from './ErrorBanner';
import type { Conversation, InferenceMetrics, Message } from '../lib/types';
import { useAppStore } from '../store/appStore';
import type { ModelOption } from '../lib/modelOptions';
import { NEW_CHAT_ID } from '../pages/ChatPage';

const STATUS_LABEL = 'Generating…';

interface ChatInterfaceProps {
  dbPath: string;
  conversation: Conversation;
  messages: Message[];
  availableModels: string[];
  modelOptions?: ModelOption[];
  isLoadingMessages?: boolean;
  onRefreshMessages: (conversationId?: string) => Promise<void> | void;
  onConversationPatched: (updates: Partial<Conversation>) => Promise<void>;
  /** Optional draft model for the transient composer (before a DB row exists). */
  draftModelName?: string;
  onDraftModelChange?: (model: string) => void;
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
  draftModelName,
  onDraftModelChange,
}: ChatInterfaceProps) {
  const [isStreaming, setIsStreaming] = useState(false);
  const [streamingContent, setStreamingContent] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [lastSubmittedMessage, setLastSubmittedMessage] = useState<string>('');
  const [currentMetrics, setCurrentMetrics] = useState<InferenceMetrics | null>(null);
  const [statusLabel, setStatusLabel] = useState<string | null>(null);
  // Local optimistic messages for the transient "new" composer (and the brief
  // window after materialize before the parent wires the real conversation id).
  const [localMessages, setLocalMessages] = useState<Message[]>([]);
  const lastSeqRef = useRef<number>(0);
  const streamingContentRef = useRef('');
  const isStoppingRef = useRef(false);
  const isStreamingRef = useRef(false);
  // The conversation id that the *current* outgoing request is scoped to. Starts
  // as the composer's id and is updated to the real DB id once a new chat is
  // materialized, so streaming tokens (emitted with the real id) still match.
  const activeSendIdRef = useRef<string>(conversation.id);
  // Live ref to the currently-rendered conversation id, so the event listeners
  // (which are subscribed ONCE on mount, below) can match by ref instead of by a
  // value captured at subscription time.
  const conversationIdRef = useRef<string>(conversation.id);
  conversationIdRef.current = conversation.id;

  // Only sync the send-id from props when we are NOT mid-stream. Overwriting
  // activeSendIdRef on every render used to reset it back to "new" after the
  // first-send materialize, which dropped every streamed token.
  useEffect(() => {
    if (!isStreamingRef.current) {
      activeSendIdRef.current = conversation.id;
    }
  }, [conversation.id]);

  const addMessage = useAppStore((state) => state.addMessage);
  const openRouterKey = useAppStore((state) => state.openRouterApiKey);
  const openAiKey = useAppStore((state) => state.openAiApiKey);
  const claudeKey = useAppStore((state) => state.claudeApiKey);

  const selectedModel =
    conversation.id === NEW_CHAT_ID
      ? (draftModelName || conversation.model_name || availableModels[0] || '')
      : (conversation.model_name || availableModels[0] || '');

  // Prefer parent-provided messages once we are on a real conversation; fall
  // back to local optimistic rows for the transient composer.
  const messages =
    conversation.id === NEW_CHAT_ID || messagesFromProps.length === 0
      ? (localMessages.length > 0 ? localMessages : messagesFromProps)
      : messagesFromProps;

  // Drop local optimistic copies once the parent is serving real messages for
  // the active conversation (after select + refresh).
  useEffect(() => {
    if (conversation.id !== NEW_CHAT_ID && messagesFromProps.length > 0) {
      setLocalMessages([]);
    }
  }, [conversation.id, messagesFromProps.length]);

  useEffect(() => {
    const unlistenRef: { current: (() => void) | null } = { current: null };
    let mounted = true;

    const setupListeners = async () => {
      const tokenUnlisten = await listen<{ conversation_id?: string; content: string; seq?: number }>('chat-token', (event) => {
        if (!mounted) return;
        const expectedId = activeSendIdRef.current;
        if (event.payload.conversation_id && event.payload.conversation_id !== expectedId) return;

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
        // Accept metrics for either the rendered conversation or the in-flight send id
        // (they diverge briefly during first-send materialize).
        const id = event.payload.conversation_id;
        if (id !== conversationIdRef.current && id !== activeSendIdRef.current) return;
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
  }, []);

  const startStatusCycle = useCallback(() => {
    setStatusLabel(STATUS_LABEL);
  }, []);

  const handleSend = async (content: string, attachment?: { name: string; text: string }) => {
    if (!content.trim() || isStreaming) return;

    const modelNameForSend = selectedModel || availableModels[0] || '';
    if (!modelNameForSend) {
      setError('Still getting your models ready — if this persists, pick one from the Model Library.');
      return;
    }

    console.log('[ChatInterface] handleSend called', {
      conversationId: conversation.id,
      modelName: modelNameForSend,
      messageCount: messages.length,
      hasAttachment: !!attachment,
    });

    setError(null);
    isStoppingRef.current = false;
    isStreamingRef.current = true;
    setLastSubmittedMessage(content);
    setIsStreaming(true);
    setCurrentMetrics(null);
    startStatusCycle();
    setStreamingContent('');
    streamingContentRef.current = '';
    lastSeqRef.current = 0;

    // Lazily materialize the transient "new chat" composer into a real DB
    // conversation on the first send.
    let conversationId = conversation.id;
    let modelName = modelNameForSend;
    let didMaterialize = false;
    try {
      if (conversationId === NEW_CHAT_ID) {
        const created = await createConversation(dbPath, modelName, 'New Chat');
        conversationId = created.id;
        modelName = created.model_name || modelName;
        didMaterialize = true;
        // Tokens arrive with this real id — lock the listener onto it and do not
        // let prop-driven re-renders overwrite it while streaming.
        activeSendIdRef.current = conversationId;
        conversationIdRef.current = conversationId;
        // Switch the global selection immediately. Stream listeners are mounted
        // once (empty deps) and match via refs, so this is safe mid-send and
        // lets the sidebar + useMessages wire up to the real id.
        useAppStore.getState().selectConversation(conversationId);
      }
    } catch (err) {
      const errString = typeof err === 'string' ? err : (err instanceof Error ? err.message : JSON.stringify(err));
      setError(toFriendlyChatError(errString || 'Failed to create conversation'));
      isStreamingRef.current = false;
      setIsStreaming(false);
      setStatusLabel(null);
      return;
    }

    const resolvedConversationId = conversationId;

    const displayContent = attachment
      ? `[Attached: ${attachment.name}]\n\n${content}`
      : content;
    const optimisticId = uuidv4();
    const optimisticMessage: Message = {
      id: optimisticId,
      conversation_id: resolvedConversationId,
      role: 'user',
      content: displayContent,
      created_at: new Date().toISOString(),
      attachmentName: attachment?.name,
    };
    // Store under the real id (sidebar/history) and also keep a local copy so
    // the empty-state composer flips to the message list immediately.
    addMessage(resolvedConversationId, optimisticMessage);
    setLocalMessages((prev) => [...prev, optimisticMessage]);

    const outgoingMessages = [
      ...messages.map((message) => ({ role: message.role, content: message.content })),
      ...(attachment
        ? [{
            role: 'system',
            content: attachment.text.startsWith('[Attachment "')
              ? `The user attached a file named "${attachment.name}".\n${attachment.text}`
              : `The user has attached a file: "${attachment.name}". Here is its full content:\n\n\`\`\`\n${attachment.text}\n\`\`\``,
          }]
        : []),
      { role: 'user', content: displayContent },
    ];

    try {
      const shouldUpdateTitle =
        didMaterialize ||
        conversation.title === 'New Chat' ||
        conversation.title.startsWith('New Chat');
      if (shouldUpdateTitle) {
        const newTitle = content.slice(0, 50) + (content.length > 50 ? '...' : '');
        try {
          // Always update via the real conversation id — parent patchConversation
          // no-ops while still on the NEW_CHAT_ID sentinel.
          await updateConversation(dbPath, resolvedConversationId, modelName, newTitle);
        } catch (titleErr) {
          console.warn('[ChatInterface] Title update failed (non-fatal):', titleErr);
        }
      }

      console.log('[ChatInterface] Sending to backend', {
        dbPath,
        conversationId: resolvedConversationId,
        modelName,
        outgoingMessageCount: outgoingMessages.length,
      });

      const currentModelOpt = modelOptions?.find((m) => m.id === modelName);
      const provider = currentModelOpt?.provider;

      try {
        await sendChatMessage(
          dbPath,
          resolvedConversationId,
          modelName,
          outgoingMessages,
          {
            // Mirror the coding-agent policy: scale the prediction budget with
            // the configured context window instead of always asking the
            // runtime for a 16k ceiling it may not have memory for.
            num_predict: Math.min(16384, Math.max(2048, Math.round((useAppStore.getState().optimizationSettings?.num_ctx ?? 20480) / 8))),
          },
          {
            openRouterKey,
            openAiKey,
            claudeKey,
          },
          provider
        );
      } catch (err) {
        const errString = typeof err === 'string' ? err : (err instanceof Error ? err.message : JSON.stringify(err));
        const errorMessage = errString || 'Failed to send message';
        console.error('[ChatInterface] Send failed:', errorMessage, err);
        setError(toFriendlyChatError(errorMessage));
      }

      // Hand off stream → final message without a blank frame or double-render:
      // promote the streamed text into the message list first, then clear the
      // streaming bubble in the same tick. Refreshing first then clearing
      // streaming caused a layout thrash (and with scrollIntoView, full-page jitter).
      const finalStream = streamingContentRef.current;
      if (finalStream.trim()) {
        const assistantMessage: Message = {
          id: uuidv4(),
          conversation_id: resolvedConversationId,
          role: 'assistant',
          content: finalStream,
          created_at: new Date().toISOString(),
        };
        addMessage(resolvedConversationId, assistantMessage);
        setLocalMessages((prev) => {
          if (prev.some((m) => m.role === 'assistant' && m.content === finalStream)) return prev;
          return [...prev, assistantMessage];
        });
      }
      setStreamingContent('');
      streamingContentRef.current = '';
      setIsStreaming(false);
      isStreamingRef.current = false;
      setStatusLabel(null);

      // Background reconcile with DB (ids may change; content is the same so
      // the list shouldn't jump). Don't block the UI on this.
      void Promise.resolve(onRefreshMessages(resolvedConversationId)).catch((err) => {
        console.error('[ChatInterface] Refresh after send failed:', err);
      });
    } catch (err) {
      const errString = typeof err === 'string' ? err : (err instanceof Error ? err.message : JSON.stringify(err));
      const errorMessage = errString || 'Failed to send message';
      console.error('[ChatInterface] Send failed:', errorMessage, err);
      setError(toFriendlyChatError(errorMessage));
      setStatusLabel(null);
      setStreamingContent('');
      streamingContentRef.current = '';
    } finally {
      setIsStreaming(false);
      isStreamingRef.current = false;
      isStoppingRef.current = false;
    }
  };

  const handleStop = async () => {
    if (!isStreaming) {
      return;
    }

    try {
      isStoppingRef.current = true;
      setStatusLabel('Stopping…');
      await stopChatGeneration();
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : 'Failed to stop generation';
      setError(toFriendlyChatError(errorMessage));
      setStatusLabel(null);
      setIsStreaming(false);
      isStreamingRef.current = false;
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
    if (conversation.id === NEW_CHAT_ID) {
      onDraftModelChange?.(model);
      return;
    }
    void onConversationPatched({ model_name: model });
  };

  if (availableModels.length === 0 && !(modelOptions && modelOptions.length > 0)) {
    return (
      <div className="flex items-center justify-center h-full bg-[#0b1118]">
        <div className="text-center max-w-sm px-6">
          <div className="w-16 h-16 mx-auto mb-4 rounded-2xl bg-[#151e27] border border-[rgba(214,228,243,0.10)] flex items-center justify-center">
            <svg className="w-8 h-8 text-[#a5b3c1]" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M20 13V6a2 2 0 00-2-2H6a2 2 0 00-2 2v7m16 0v5a2 2 0 01-2 2H6a2 2 0 01-2-2v-5m16 0h-2.586a1 1 0 00-.707.293l-2.414 2.414a1 1 0 01-.707.293h-3.172a1 1 0 01-.707-.293l-2.414-2.414A1 1 0 006.586 13H4" />
            </svg>
          </div>
          <p className="text-white text-sm mb-1">Getting your models ready…</p>
          <p className="text-[#a5b3c1] text-xs mb-5">If nothing shows up, grab a free model from the library — it only takes a minute.</p>
          <button
            type="button"
            onClick={() => window.dispatchEvent(new CustomEvent('navigate-to-library'))}
            className="px-5 py-2.5 bg-[#f7a41d] hover:bg-[#e0920f] text-[#1b1203] rounded-lg text-xs font-medium transition-colors"
          >
            Browse models
          </button>
        </div>
      </div>
    );
  }

  if (messages.length === 0 && !isStreaming) {
    return (
      <div className="flex flex-col h-full bg-[#0b1118]">
        {error && (
          <div className="p-4 w-full max-w-3xl mx-auto">
            <ErrorBanner message={error} onRetry={undefined} onDismiss={() => setError(null)} />
          </div>
        )}
        <div className="flex-1 flex flex-col items-center justify-center px-6">
          <div className="flex flex-col items-center gap-6 max-w-2xl w-full animate-fade-in-soft">
            <div className="flex items-center justify-center gap-3">
              <svg className="w-8 h-8 text-[#f7a41d]" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                <path d="M12 2v4M12 18v4M4.93 4.93l2.83 2.83M16.24 16.24l2.83 2.83M2 12h4M18 12h4M4.93 19.07l2.83-2.83M16.24 7.76l2.83-2.83"/>
              </svg>
              <h1 className="font-display text-4xl text-[#d6dfe9] tracking-display text-center">
                What are we building today?
              </h1>
            </div>
            <ChatInput
              onSend={handleSend}
              onStop={() => void stopChatGeneration()}
              disabled={!('__TAURI_INTERNALS__' in window) || isStreaming}
              isGenerating={isStreaming}
              selectedModel={selectedModel}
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
    <div className="flex flex-col h-full bg-[#0b1118]">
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
        selectedModel={selectedModel}
        availableModels={availableModels}
        modelOptions={modelOptions}
        onModelChange={handleModelChange}
        isGenerating={isStreaming}
      />
    </div>
  );
}

function toFriendlyChatError(message: string | null | undefined): string {
  if (message == null || message === '') {
    return 'Something went wrong. Please try again.';
  }
  const normalized = String(message).toLowerCase();

  if (normalized.includes('timed out') || normalized.includes('timeout')) {
    return 'The model took too long to respond. Try a smaller model or send the message again.';
  }

  if (normalized.includes('not installed')) {
    return 'This model is not installed yet. Download it from the Model Library and try again.';
  }

  // Keep actionable spawn failures instead of collapsing them into a vague message.
  if (
    normalized.includes('exited during startup') ||
    normalized.includes('failed to start llama-server') ||
    normalized.includes('invalid argument') ||
    normalized.includes('could not find a usable llama')
  ) {
    return message;
  }

  if (normalized.includes('runtime') || normalized.includes('rejected the chat request')) {
    return 'The local model runtime is not ready right now. Try again in a moment.';
  }

  if (normalized.includes('failed to open database')) {
    return 'The local chat database could not be opened. Restart the app and try again.';
  }

  return message;
}
