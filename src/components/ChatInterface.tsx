import { useEffect, useRef, useState, useCallback } from 'react';
import { v4 as uuidv4 } from 'uuid';
import { listen } from '@tauri-apps/api/event';
import { sendChatMessage, stopChatGeneration, createConversation, updateConversation, verifyAuditChain } from '../lib/tauri';
import { MessageList } from './MessageList';
import { ChatInput } from './ChatInput';
import { ErrorBanner } from './ErrorBanner';
import type { Conversation, InferenceMetrics, Message } from '../lib/types';
import { useAppStore } from '../store/appStore';
import { detectProvider, type ModelOption, type ModelProvider } from '../lib/modelOptions';
import { parseQuantizationType } from '../lib/utils';
import { NEW_CHAT_ID } from '../pages/ChatPage';

const STATUS_LABEL = 'Thinking…';

type OutgoingChatMessage = { role: string; content: string };

/**
 * Exact payload of a send. Retry must replay this verbatim: rebuilding it from
 * the current message list would include the optimistic user row that the
 * first attempt already added (and would lose the attachment).
 */
interface CapturedSend {
  content: string;
  attachment?: { name: string; text: string };
  displayContent: string;
  outgoingMessages: OutgoingChatMessage[];
  modelName: string;
  numPredict: number;
}

interface CapabilityChip {
  label: string;
  /** The local-runs chip is an invitation to install, not a false promise. */
  addModelLink?: boolean;
}

/** Short factual capabilities, not composer controls. Never promise local
 *  execution or signed receipts that the current state cannot back up. */
function chatCapabilities(provider: ModelProvider, hasChain: boolean, hasLocalModels: boolean): CapabilityChip[] {
  const execution = provider === 'local' ? 'Runs on this computer' : 'Cloud provider in use';
  const chips: CapabilityChip[] = [{ label: execution }];
  if (hasChain) chips.push({ label: 'Signed receipts' });
  chips.push(hasLocalModels
    ? { label: 'Local models available' }
    : { label: 'Add a model for local runs', addModelLink: true });
  return chips;
}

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
  // A receipt chip is only shown when the local ledger actually has entries.
  const [hasChain, setHasChain] = useState(false);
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
  // Last exact outgoing payload per conversation (the transient composer id and
  // the materialized DB id both point at the same payload after a first send).
  const lastSendRef = useRef<Map<string, CapturedSend>>(new Map());

  // Only sync the send-id from props when we are NOT mid-stream. Overwriting
  // activeSendIdRef on every render used to reset it back to "new" after the
  // first-send materialize, which dropped every streamed token.
  useEffect(() => {
    if (!isStreamingRef.current) {
      activeSendIdRef.current = conversation.id;
    }
  }, [conversation.id]);

  const refreshChain = useCallback(() => {
    void verifyAuditChain()
      .then((result) => setHasChain(Number(result?.checked ?? 0) > 0))
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    let cancelled = false;
    void verifyAuditChain()
      .then((result) => {
        if (!cancelled) setHasChain(Number(result?.checked ?? 0) > 0);
      })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, []);

  const addMessage = useAppStore((state) => state.addMessage);
  const installedModels = useAppStore((state) => state.installedModels);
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

  const handleSend = async (
    content: string,
    attachment?: { name: string; text: string },
    captured?: CapturedSend,
  ) => {
    if (!content.trim() || isStreaming) return;

    const modelNameForSend = captured?.modelName || selectedModel || availableModels[0] || '';
    if (!modelNameForSend) {
      setError('Still getting your models ready. If this persists, pick one from the Model Library.');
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
        // Tokens arrive with this real id; lock the listener onto it and do not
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

    const displayContent = captured?.displayContent ?? (attachment
      ? `[Attached: ${attachment.name}]\n\n${content}`
      : content);
    const outgoingMessages: OutgoingChatMessage[] = captured?.outgoingMessages ?? [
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

    // On a retry the original optimistic user row is already in the transcript;
    // appending another one would show the prompt twice.
    const alreadyShown = Boolean(captured) && messages.some(
      (m) => m.role === 'user' && m.content === displayContent,
    );
    if (!alreadyShown) {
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
    }

    const numPredict = Math.min(16384, Math.max(2048, Math.round((useAppStore.getState().optimizationSettings?.num_ctx ?? 20480) / 8)));
    const capturedSend: CapturedSend = {
      content,
      attachment,
      displayContent,
      outgoingMessages: outgoingMessages.map((m) => ({ role: m.role, content: m.content })),
      modelName,
      numPredict,
    };
    lastSendRef.current.set(conversation.id, capturedSend);
    if (resolvedConversationId !== conversation.id) {
      lastSendRef.current.set(resolvedConversationId, capturedSend);
    }

    try {
      const shouldUpdateTitle =
        didMaterialize ||
        conversation.title === 'New Chat' ||
        conversation.title.startsWith('New Chat');
      if (shouldUpdateTitle) {
        const newTitle = content.slice(0, 50) + (content.length > 50 ? '...' : '');
        try {
          // Always update via the real conversation id; parent patchConversation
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

      // Team-host replies are returned directly (no chat-token events), so keep
      // the returned content as the fallback for the assistant message below.
      let returnedContent = '';
      try {
        const result = await sendChatMessage(
          dbPath,
          resolvedConversationId,
          modelName,
          outgoingMessages,
          {
            // Mirror the coding-agent policy: scale the prediction budget with
            // the configured context window instead of always asking the
            // runtime for a 16k ceiling it may not have memory for.
            num_predict: numPredict,
          },
          {
            openRouterKey,
            openAiKey,
            claudeKey,
          },
          provider
        );
        if (typeof result === 'string') returnedContent = result;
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
      // Local replies arrive as tokens; team-host replies arrive as the invoke
      // result, so either source builds the same assistant row immediately.
      const finalStream = streamingContentRef.current || returnedContent;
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
      // A send writes a signed receipt; re-read the chain so the capability
      // chip reflects it without forcing a page remount.
      refreshChain();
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

    // Replay the exact outgoing payload from that conversation. Calling
    // handleSend(lastSubmittedMessage) would rebuild it from a message list
    // that now contains the optimistic user row, duplicating the prompt and
    // dropping any attachment that was sent with it.
    const captured = lastSendRef.current.get(conversation.id);
    if (!captured) return;
    void handleSend(captured.content, captured.attachment, captured);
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
      <div className="flex h-full items-center justify-center bg-canvas px-6">
        <div className="w-full max-w-[520px] text-center">
          <h2 className="text-[24px] font-semibold leading-snug tracking-[-0.02em] text-ink">
            Chat needs a model
          </h2>
          <p className="mx-auto mt-3 max-w-[48ch] text-[14px] leading-relaxed text-ink-muted">
            Download an open model to run on this computer, or connect a provider key in Settings.
          </p>
          <div className="mt-7 flex flex-wrap items-center justify-center gap-x-7 gap-y-3 border-t border-canvas-hairline pt-6">
            <button
              type="button"
              onClick={() => window.dispatchEvent(new CustomEvent('navigate-to-library'))}
              className="rounded-[8px] bg-coral px-4 py-2.5 text-[13px] font-semibold text-canvas transition-colors hover:bg-coral-strong focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-coral"
            >
              Add a model
            </button>
            <button
              type="button"
              onClick={() => window.dispatchEvent(new CustomEvent('navigate-to-settings'))}
              className="text-[13px] text-ink-muted transition-colors hover:text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-coral"
            >
              Open settings
            </button>
          </div>
        </div>
      </div>
    );
  }

  const selectedProvider = modelOptions?.find((m) => m.id === selectedModel)?.provider ?? detectProvider(selectedModel);
  const capabilities = chatCapabilities(selectedProvider, hasChain, installedModels.length > 0);
  const engineStrip = (
    <ChatTelemetryLine modelId={selectedModel} provider={selectedProvider} metrics={currentMetrics} />
  );

  if (messages.length === 0 && !isStreaming) {
    const privacyLine =
      selectedProvider === 'local'
        ? 'Runs on this computer. Your messages are not sent anywhere.'
        : 'Messages are sent to the provider you picked. Choose a local model to keep them on this computer.';
    return (
      <div className="flex h-full min-h-0 flex-col overflow-hidden bg-canvas">
        {error && (
          <div className="mx-auto w-full max-w-3xl p-4">
            <ErrorBanner message={error} onRetry={undefined} onDismiss={() => setError(null)} />
          </div>
        )}
        <div className="flex flex-1 flex-col justify-center px-6 py-8">
          <div className="mx-auto w-full max-w-3xl">
            <div>
              <h1 className="text-[30px] font-semibold leading-tight tracking-[-0.025em] text-ink">What would you like to know?</h1>
              <p className="mt-2 text-[13px] text-ink-muted">{privacyLine}</p>
            </div>
            <div className="mt-5 flex flex-wrap items-center gap-2 border-t border-canvas-hairline pt-5" aria-label="Chat capabilities">
              {capabilities.map((capability) => capability.addModelLink ? (
                <button
                  key={capability.label}
                  type="button"
                  onClick={() => window.dispatchEvent(new CustomEvent('navigate-to-library'))}
                  className="rounded-[6px] border border-canvas-hairline px-2.5 py-1 text-[12.5px] font-medium text-ink-muted underline underline-offset-2 transition-colors hover:border-canvas-hairline-strong hover:text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-coral"
                >
                  {capability.label}
                </button>
              ) : (
                <span key={capability.label} className="rounded-[6px] border border-canvas-hairline px-2.5 py-1 text-[12.5px] font-medium text-ink-muted">
                  {capability.label}
                </span>
              ))}
            </div>
            <div className="mt-6">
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
                  { label: 'Explain a concept', prompt: 'Explain ', description: 'Break down an idea in plain language.' },
                  { label: 'Write a function', prompt: 'Write a function that ', description: 'Draft code for a specific task.' },
                  { label: 'Summarize text', prompt: 'Summarize the following:\n\n', description: 'Condense a document into key points.' },
                  { label: 'Draft an email', prompt: 'Draft an email to ', description: 'Write a clear, concise message.' },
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
    <div className="flex h-full min-h-0 flex-col overflow-hidden bg-canvas">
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

/** Composer footer telemetry. Labelled cells sit in separate hairline columns. */
function ChatTelemetryLine({
  modelId,
  provider,
  metrics,
}: {
  modelId: string;
  provider: ModelProvider;
  metrics?: InferenceMetrics | null;
}) {
  if (!modelId) return null;

  const rawQuant = provider === 'local' ? parseQuantizationType(modelId) : null;
  const normalize = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, '');
  const quant = rawQuant && !normalize(modelId).includes(normalize(rawQuant)) ? rawQuant : null;
  const cells: Array<{ label: string; value: string }> = [];
  if (quant) cells.push({ label: 'Quantization', value: quant });
  if (metrics && metrics.tokens_per_second > 0) cells.push({ label: 'Speed', value: `${metrics.tokens_per_second.toFixed(1)} tok/s` });

  const providerLabel: Record<ModelProvider, string> = {
    local: 'On this computer',
    openrouter: 'Via OpenRouter',
    openai: 'Via OpenAI',
    claude: 'Via Anthropic',
  };

  return (
    <div
      className="flex min-w-0 items-stretch text-[11px] tabular-nums text-ink-faint"
      aria-label="Model details"
    >
      <div className="shrink-0 border-l border-canvas-hairline pl-2.5">
        <span className="block text-[12px] text-ink-muted">Provider</span>
        <span className="block text-ink-soft">{providerLabel[provider]}</span>
      </div>
      {cells.map((cell) => (
        <div key={cell.label} className="shrink-0 border-l border-canvas-hairline pl-2.5">
          <span className="block text-[12px] text-ink-muted">{cell.label}</span>
          <span className="block font-mono text-ink-soft">{cell.value}</span>
        </div>
      ))}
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
