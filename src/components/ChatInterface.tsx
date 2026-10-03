import { useEffect, useRef, useState, useCallback } from 'react';
import { v4 as uuidv4 } from 'uuid';
import { listen } from '@tauri-apps/api/event';
import { sendChatMessage, stopChatGeneration, createConversation, updateConversation } from '../lib/tauri';
import { MessageList } from './MessageList';
import { ChatInput } from './ChatInput';
import { ErrorBanner } from './ErrorBanner';
import { ChatEngineStrip } from './ChatEngineStrip';
import type { Conversation, InferenceMetrics, Message } from '../lib/types';
import { useAppStore } from '../store/appStore';
import { detectProvider, type ModelOption } from '../lib/modelOptions';
import { NEW_CHAT_ID } from '../pages/ChatPage';

const STATUS_LABEL = 'Thinking…';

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

  // Optimistic rows belong to the conversation they were sent in; never show
  // them inside a different one. Rows the database already returns are not
  // shown twice, and rows it has not caught up with yet stay visible, so a
  // slow persist or a stale reload can never make a sent message vanish.
  const dbMessages = conversation.id === NEW_CHAT_ID ? [] : messagesFromProps;
  const pendingLocal = withoutPersisted(
    localMessages.filter((m) => m.conversation_id === conversation.id),
    dbMessages,
  );
  const messages = pendingLocal.length > 0 ? [...dbMessages, ...pendingLocal] : dbMessages;

  // A reply streams into the conversation it was sent from; if the user opens
  // another chat meanwhile, that chat must not show it.
  const streamingHere = isStreaming && activeSendIdRef.current === conversation.id;

  // Errors and speed stats belong to one conversation.
  useEffect(() => {
    if (isStreamingRef.current) return;
    setError(null);
    setCurrentMetrics(null);
  }, [conversation.id]);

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
      // Optimistic copies are dropped only after that reload lands: the store
      // copy alone is not proof, since a reload that races the first persist
      // can overwrite it.
      void Promise.resolve(onRefreshMessages(resolvedConversationId))
        .then(() => {
          const persisted = useAppStore.getState().messagesByConversation.get(resolvedConversationId);
          if (persisted && persisted.length > 0) {
            setLocalMessages((prev) => prev.filter((m) => m.conversation_id !== resolvedConversationId));
          }
        })
        .catch((err) => {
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
      <div className="flex h-full items-center justify-center bg-[#0b1118]">
        <div className="max-w-md px-6">
          <h2 className="font-display text-[28px] leading-tight text-[#eef3f8]">Chat needs a model</h2>
          <p className="mt-3 text-[14px] leading-relaxed text-[#8d9cac]">
            Download an open model to run on this computer, or connect a provider key in Settings. If you just added one, give it a moment to appear.
          </p>
          <div className="mt-6 flex items-center gap-3">
            <button
              type="button"
              onClick={() => window.dispatchEvent(new CustomEvent('navigate-to-library'))}
              className="rounded-[10px] bg-[#f7a41d] px-4 py-2.5 text-[13px] font-medium text-[#1b1203] transition-colors hover:bg-[#e0920f] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#ffc15e]"
            >
              Add a model
            </button>
            <button
              type="button"
              onClick={() => window.dispatchEvent(new CustomEvent('navigate-to-settings'))}
              className="rounded-[10px] px-3 py-2.5 text-[13px] text-[#8d9cac] transition-colors hover:text-[#eef3f8] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#f7a41d]"
            >
              Open settings
            </button>
          </div>
        </div>
      </div>
    );
  }

  const selectedProvider = modelOptions?.find((m) => m.id === selectedModel)?.provider ?? detectProvider(selectedModel);
  const engineStrip = <ChatEngineStrip modelId={selectedModel} provider={selectedProvider} metrics={currentMetrics} />;

  if (messages.length === 0 && !isStreaming) {
    const privacyLine =
      selectedProvider === 'local'
        ? 'Runs on this computer. Your messages are not sent anywhere.'
        : 'Messages are sent to the provider you picked. Choose a local model to keep them on this computer.';
    return (
      <div className="flex h-full flex-col bg-[#0b1118]">
        {error && (
          <div className="mx-auto w-full max-w-3xl p-4">
            <ErrorBanner message={error} onRetry={undefined} onDismiss={() => setError(null)} />
          </div>
        )}
        <div className="flex flex-1 flex-col justify-center px-6 pb-[8vh]">
          <div className="mx-auto w-full max-w-3xl">
            <div className="px-1">
              <h1 className="font-display text-[28px] leading-tight text-[#eef3f8]">New chat</h1>
              <p className="mt-1.5 text-[14px] text-[#8d9cac]">{privacyLine}</p>
            </div>
            <div className="mt-5">
              <ChatInput
                onSend={handleSend}
                onStop={handleStop}
                disabled={!('__TAURI_INTERNALS__' in window)}
                isGenerating={isStreaming}
                selectedModel={selectedModel}
                availableModels={availableModels}
                modelOptions={modelOptions}
                onModelChange={handleModelChange}
                engineStrip={engineStrip}
                quickActions={[
                  { label: 'Explain a concept', prompt: 'Explain ' },
                  { label: 'Write a function', prompt: 'Write a function that ' },
                  { label: 'Summarize text', prompt: 'Summarize the following:\n\n' },
                  { label: 'Draft an email', prompt: 'Draft an email to ' },
                ]}
                position="center"
              />
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col bg-[#0b1118]">
      {error && (
        <div className="mx-auto w-full max-w-3xl p-4">
          <ErrorBanner
            message={error}
            onRetry={lastSubmittedMessage ? handleRetry : undefined}
            onDismiss={() => setError(null)}
          />
        </div>
      )}

      <MessageList
        messages={messages}
        streamingContent={streamingHere ? streamingContent : ''}
        isLoading={isLoadingMessages || (streamingHere && !streamingContent)}
        statusLabel={statusLabel}
        metrics={currentMetrics}
      />

      <ChatInput
        onSend={handleSend}
        onStop={handleStop}
        disabled={false}
        placeholder="Write a message"
        selectedModel={selectedModel}
        availableModels={availableModels}
        modelOptions={modelOptions}
        onModelChange={handleModelChange}
        isGenerating={isStreaming}
        engineStrip={engineStrip}
      />
    </div>
  );
}

/** Optimistic rows that the persisted list does not contain yet (matched by role and text, one-to-one). */
function withoutPersisted(local: Message[], persisted: Message[]): Message[] {
  const used = new Set<number>();
  return local.filter((l) => {
    const idx = persisted.findIndex((p, i) => !used.has(i) && p.role === l.role && p.content === l.content);
    if (idx >= 0) {
      used.add(idx);
      return false;
    }
    return true;
  });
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
