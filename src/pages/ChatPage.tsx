import { useEffect, useMemo, useRef, useState } from 'react';
import { CustomTitleBar } from '../components/CustomTitleBar';
import { BrandMark } from '../components/brand/BrandMark';
import { ChatInterface } from '../components/ChatInterface';
import { useAppStore } from '../store/appStore';
import { useConversations } from '../hooks/useConversations';
import { useMessages } from '../hooks/useMessages';
import { deleteConversation, updateConversation, getMessages } from '../lib/tauri';
import { useCloudModels } from '../hooks/useCloudModels';
import { type ModelOption } from '../lib/modelOptions';
import { detectProvider } from '../lib/modelOptions';
import { getCloudModelDescription } from '../lib/cloudModels';
import { SemanticSearchPanel } from '../components/Search/SemanticSearchPanel';
import type { Conversation } from '../lib/types';

// Sentinel id for the transient "new chat" composer. No DB row is created for
// it — it only becomes a real conversation when the user actually sends a
// message. This is what makes the chat section always open on a fresh composer
// (first visit, or after returning from another section) without polluting the
// sidebar with empty "New Chat" entries.
export const NEW_CHAT_ID = 'new';

/**
 * Date buckets for the chat list. Conversations have no pinned flag in the
 * schema, so grouping is only applied where the data supports it.
 */
function groupConversations(conversations: Conversation[]): Array<{ label: string; items: Conversation[] }> {
  const now = new Date();
  const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const sevenDaysAgo = startToday - 7 * 86_400_000;
  const groups: Array<{ label: string; items: Conversation[] }> = [
    { label: 'Today', items: [] },
    { label: 'Last 7 days', items: [] },
    { label: 'Older', items: [] },
  ];
  for (const conversation of conversations) {
    const time = Date.parse(conversation.updated_at || conversation.created_at);
    if (!Number.isFinite(time)) groups[2].items.push(conversation);
    else if (time >= startToday) groups[0].items.push(conversation);
    else if (time >= sevenDaysAgo) groups[1].items.push(conversation);
    else groups[2].items.push(conversation);
  }
  return groups.filter((group) => group.items.length > 0);
}

interface ChatPageProps {
  dbPath: string;
}

export function ChatPage({ dbPath }: ChatPageProps) {
  const installedModels = useAppStore((s) => s.installedModels);
  const appSidebarOpen = useAppStore((s) => s.appSidebarOpen ?? true);
  const workspaceRoot = useAppStore((s) => s.workspaceRoot);
  const openRouterApiKey = useAppStore((s) => s.openRouterApiKey);
  const claudeApiKey = useAppStore((s) => s.claudeApiKey);
  const openAiApiKey = useAppStore((s) => s.openAiApiKey);
  const {
    conversations,
    refreshConversations,
    isLoading: isLoadingConversations,
  } = useConversations(dbPath);
  const conversationGroups = useMemo(() => groupConversations(conversations), [conversations]);

  // The active conversation id lives in the global store so it survives
  // navigating away from / back to the chat section (App.tsx keeps ChatPage
  // mounted once opened, and the store restores the selection if it remounts).
  // It defaults to the transient "new chat" sentinel rather than auto-opening
  // an existing conversation.
  const currentConversationId = useAppStore((s) => s.currentConversationId);
  const selectConversation = useAppStore((s) => s.selectConversation);
  const setMessagesInStore = useAppStore((s) => s.setMessages);
  const { messages, isLoading: isLoadingMessages } = useMessages(
    dbPath,
    currentConversationId && currentConversationId !== NEW_CHAT_ID ? currentConversationId : null
  );

  // Draft model for the transient "new" composer (no DB row until first send).
  const [draftModelName, setDraftModelName] = useState<string>('');

  // Semantic search lives in the chat sidebar as an inline disclosure, so the
  // composer stays the focal action until someone asks for the tool.
  const [semanticSearchOpen, setSemanticSearchOpen] = useState(false);

  // On first mount, if no conversation has been chosen yet (null/undefined),
  // start on the new chat composer — never auto-open an existing conversation.
  useEffect(() => {
    if (currentConversationId === null || currentConversationId === undefined) {
      selectConversation(NEW_CHAT_ID);
    }
  }, [currentConversationId, selectConversation]);

  // Seed the draft model once installed models are known. A model picked via
  // "Use in chat" (or the last one chosen here) wins over the first installed.
  const hasSeededDraftRef = useRef(false);
  useEffect(() => {
    if (hasSeededDraftRef.current || installedModels.length === 0) return;
    hasSeededDraftRef.current = true;
    let preferred: string | null = null;
    try { preferred = localStorage.getItem('selected-model'); } catch { /* storage unavailable */ }
    setDraftModelName(
      preferred && installedModels.some((m) => m.name === preferred) ? preferred : installedModels[0].name,
    );
  }, [installedModels]);

  // "Use in chat" from the library: open a fresh chat on that model.
  useEffect(() => {
    const onUseModel = (event: Event) => {
      const model = (event as CustomEvent<{ model?: string }>).detail?.model;
      if (!model) return;
      hasSeededDraftRef.current = true;
      setDraftModelName(model);
      selectConversation(NEW_CHAT_ID);
    };
    window.addEventListener('navigate-to-chat', onUseModel);
    return () => window.removeEventListener('navigate-to-chat', onUseModel);
  }, [selectConversation]);

  const handleDraftModelChange = (model: string) => {
    setDraftModelName(model);
    try { localStorage.setItem('selected-model', model); } catch { /* storage unavailable */ }
  };

  // Resolve the conversation object to render. For the transient composer this is
  // a synthetic "New Chat"; for a real id it comes from the list. If a brand
  // new conversation was just created (id set in the store but the refresh hasn't
  // landed it in `conversations` yet) we keep showing a synthetic object so the
  // UI never flashes the placeholder between send and refresh.
  const currentConversation = useMemo(
    () => {
      if (currentConversationId === NEW_CHAT_ID) return null;
      return conversations.find((c) => c.id === currentConversationId) ?? null;
    },
    [conversations, currentConversationId]
  );

  // Cloud + local model catalog for the chat selector
  const localModelNames = installedModels.map((m) => m.name);
  const { models: cloudCatalog } = useCloudModels(
    openRouterApiKey,
    openAiApiKey,
    claudeApiKey,
    localModelNames
  );

  const modelOptions: ModelOption[] = useMemo(() => {
    const opts: ModelOption[] = [];
    for (const name of cloudCatalog.local) {
      opts.push({ id: name, name, provider: 'local' });
    }
    for (const m of cloudCatalog.openrouter) {
      opts.push({
        id: m.id,
        name: m.name,
        provider: 'openrouter',
        description: getCloudModelDescription(m.id) ?? undefined,
      });
    }
    for (const m of cloudCatalog.openai) {
      opts.push({
        id: m.id,
        name: m.name,
        provider: 'openai',
        description: getCloudModelDescription(m.id) ?? undefined,
      });
    }
    for (const m of cloudCatalog.claude) {
      opts.push({
        id: m.id,
        name: m.name,
        provider: 'claude',
        description: getCloudModelDescription(m.id) ?? undefined,
      });
    }

    // Make sure the currently-selected model is always represented, even if its
    // provider catalog hasn't loaded yet (or the model id was a cloud one that
    // got cached from a previous session).
    const selectedId =
      currentConversation?.model_name ||
      (currentConversationId === NEW_CHAT_ID ? draftModelName : '') ||
      installedModels[0]?.name;
    if (selectedId && !opts.some((o) => o.id === selectedId)) {
      opts.push({
        id: selectedId,
        name: selectedId,
        provider: detectProvider(selectedId || ''),
        description: getCloudModelDescription(selectedId) ?? undefined,
      });
    }
    return opts;
  }, [cloudCatalog, currentConversation, currentConversationId, draftModelName, installedModels]);

  // "+" returns to the transient composer (no empty DB row). First message
  // materializes a real conversation.
  const createNewSession = () => {
    selectConversation(NEW_CHAT_ID);
    if (!draftModelName && installedModels[0]?.name) {
      setDraftModelName(installedModels[0].name);
    }
  };

  const patchConversation = async (updates: { title?: string; model_name?: string }) => {
    if (currentConversationId === NEW_CHAT_ID || !currentConversation) return;
    const nextTitle = updates.title ?? currentConversation.title;
    const nextModel = updates.model_name ?? currentConversation.model_name;
    await updateConversation(dbPath, currentConversation.id, nextModel, nextTitle);
    await refreshConversations();
  };

  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null);
  const addToast = useAppStore((state) => state.addToast);

  const handleDeleteConversation = async (id: string) => {
    setPendingDeleteId(null);
    try {
      await deleteConversation(dbPath, id);
      await refreshConversations();
    } catch (err) {
      console.error('[ChatPage] Failed to delete conversation:', err);
      addToast('Could not delete that chat. Try again.', 'error');
      return;
    }
    if (useAppStore.getState().currentConversationId === id) {
      // Return to the new-chat composer rather than auto-opening another chat.
      selectConversation(NEW_CHAT_ID);
    }
  };

  // Synthetic conversation backing the transient composer (so ChatInterface can
  // render the model selector with the default model). Also used as a fallback
  // for a brand-new conversation whose row hasn't landed in the list yet — this
  // keeps ChatInterface (and its full input field) on screen during the brief
  // window between send and refresh, instead of flashing the welcome screen.
  const syntheticConversation = useMemo(
    () => ({
      id: currentConversationId ?? NEW_CHAT_ID,
      title: 'New Chat',
      model_name: draftModelName || installedModels[0]?.name || modelOptions[0]?.id || '',
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    }),
    [currentConversationId, draftModelName, installedModels, modelOptions]
  );

  // Always render a real ChatInterface: prefer the loaded conversation, otherwise
  // fall back to the synthetic one. This makes the fresh composer (with the full
  // input field) the default screen and never shows the "Welcome / Start a
  // conversation" placeholder.
  const activeConversation = currentConversation ?? syntheticConversation;

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden bg-canvas">
      <CustomTitleBar />

      <div className="flex flex-1 overflow-hidden">
        <aside
          data-testid="conversation-list"
          aria-label="Chats"
          className={`w-64 shrink-0 flex-col border-r border-canvas-hairline bg-canvas-raised ${appSidebarOpen ? 'flex' : 'hidden'}`}
        >
          <div className="border-b border-canvas-hairline px-3 py-2">
            <button
              type="button"
              data-testid="new-chat"
              onClick={createNewSession}
              className="flex w-full items-center gap-2.5 px-1 py-1.5 text-left text-[13px] text-ink transition-colors hover:text-ink-soft"
              title="Start a new chat"
            >
              <svg className="h-3.5 w-3.5 text-ink-muted" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.7} aria-hidden="true">
                <path strokeLinecap="round" strokeLinejoin="round" d="M12 5v14M5 12h14" />
              </svg>
              New chat
            </button>
          </div>

          <div className="flex-1 overflow-y-auto px-2 pb-2 pt-3">
            {isLoadingConversations ? (
              <p className="px-2 py-6 text-[12px] text-ink-faint" role="status">Loading chats…</p>
            ) : conversations.length === 0 ? (
              <div className="flex h-full min-h-[140px] items-center justify-center px-4">
                <p className="max-w-[24ch] text-center text-[12px] leading-relaxed text-ink-faint">
                  No chats yet. Send a message to start one.
                </p>
              </div>
            ) : (
              <div className="space-y-4">
                {conversationGroups.map((group) => (
                  <section key={group.label} aria-label={group.label}>
                    <h3 className="px-2 pb-1 text-[11px] font-medium text-ink-faint">{group.label}</h3>
                    <ul className="space-y-px">
                      {group.items.map((conversation) => {
                        const isActive = currentConversationId === conversation.id;
                        const confirming = pendingDeleteId === conversation.id;
                        return (
                          <li
                            key={conversation.id}
                            data-testid="conversation-item"
                            className={`group relative flex items-center rounded-md transition-colors ${isActive ? 'bg-canvas-elevated' : 'hover:bg-canvas-hairline'}`}
                          >
                            {confirming ? (
                              <div className="flex min-w-0 flex-1 items-center justify-between gap-2 py-1.5 pl-3 pr-1.5" role="alertdialog" aria-label={`Delete ${conversation.title}?`}>
                                <span className="truncate text-[12px] text-ink-soft">Delete this chat?</span>
                                <span className="flex shrink-0 items-center gap-1">
                                  <button
                                    type="button"
                                    onClick={() => void handleDeleteConversation(conversation.id)}
                                    className="rounded px-2 py-1 text-[12px] font-medium text-ink hover:text-ink-soft"
                                    autoFocus
                                  >
                                    Delete
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setPendingDeleteId(null)}
                                    className="rounded px-2 py-1 text-[12px] text-ink-muted hover:text-ink"
                                  >
                                    Cancel
                                  </button>
                                </span>
                              </div>
                            ) : (
                              <>
                                <button
                                  type="button"
                                  onClick={() => selectConversation(conversation.id)}
                                  aria-current={isActive ? 'true' : undefined}
                                  title={conversation.title}
                                  className="min-w-0 flex-1 rounded-md py-2 pl-3 pr-8 text-left text-[13px] focus-visible:outline focus-visible:outline-2 focus-visible:outline-coral"
                                >
                                  <span className={`block truncate ${isActive ? 'font-medium text-ink' : 'text-ink-muted group-hover:text-ink-soft'}`}>
                                    {conversation.title}
                                  </span>
                                </button>
                                <button
                                  type="button"
                                  data-testid="delete-conversation"
                                  title="Delete chat"
                                  aria-label={`Delete ${conversation.title}`}
                                  onClick={() => setPendingDeleteId(conversation.id)}
                                  className="absolute right-1 flex h-6 w-6 items-center justify-center rounded text-ink-faint opacity-0 transition-opacity hover:text-ink focus-visible:opacity-100 group-hover:opacity-100"
                                >
                                  <svg className="h-3.5 w-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.8} aria-hidden="true">
                                    <path strokeLinecap="round" strokeLinejoin="round" d="M4 7h16M10 11v6m4-6v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3" />
                                  </svg>
                                </button>
                              </>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  </section>
                ))}
              </div>
            )}
          </div>

          <div className="border-t border-canvas-hairline px-3 py-2">
            <button
              type="button"
              data-testid="semantic-search-toggle"
              aria-expanded={semanticSearchOpen}
              onClick={() => setSemanticSearchOpen((open) => !open)}
              className="flex w-full items-center justify-between px-1 py-1.5 text-left text-[12.5px] text-ink-muted transition-colors hover:text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-coral"
            >
              Semantic search
              <span aria-hidden="true" className="text-[11px] text-ink-faint">{semanticSearchOpen ? '−' : '+'}</span>
            </button>
            {semanticSearchOpen && (
              <div className="mt-1">
                <SemanticSearchPanel dbPath={dbPath} workspacePath={workspaceRoot ?? ''} compact />
              </div>
            )}
          </div>
        </aside>

        <div className="min-w-0 flex-1 bg-canvas">
          {isLoadingConversations ? (
            <div className="flex h-full items-center justify-center" role="status">
              <div className="flex items-center gap-3 text-[13px] text-ink-muted">
                <BrandMark size={22} spinning />
                Loading chats…
              </div>
            </div>
          ) : (
            <ChatInterface
              dbPath={dbPath}
              conversation={activeConversation}
              messages={
                currentConversationId && currentConversationId !== NEW_CHAT_ID
                  ? messages
                  : []
              }
              availableModels={
                installedModels.length > 0
                  ? installedModels.map((model) => model.name)
                  : modelOptions.filter((m) => m.provider === 'local').map((m) => m.id)
              }
              modelOptions={modelOptions}
              isLoadingMessages={
                currentConversationId && currentConversationId !== NEW_CHAT_ID
                  ? isLoadingMessages
                  : false
              }
              draftModelName={draftModelName}
              onDraftModelChange={handleDraftModelChange}
              onRefreshMessages={async (conversationId) => {
                // Always load by the id the sender just used — the hook's
                // conversationId can lag a render behind a mid-send select.
                const id =
                  conversationId && conversationId !== NEW_CHAT_ID
                    ? conversationId
                    : currentConversationId && currentConversationId !== NEW_CHAT_ID
                      ? currentConversationId
                      : null;
                if (id) {
                  try {
                    const msgs = await getMessages(dbPath, id);
                    setMessagesInStore(id, msgs);
                  } catch (err) {
                    console.error('[ChatPage] Failed to refresh messages:', err);
                  }
                }
                await refreshConversations();
              }}
              onConversationPatched={patchConversation}
            />
          )}
        </div>
      </div>
    </div>
  );
}
