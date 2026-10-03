import { useEffect, useMemo, useRef, useState } from 'react';
import { CustomTitleBar } from '../components/CustomTitleBar';
import { ChatInterface } from '../components/ChatInterface';
import { useAppStore } from '../store/appStore';
import { useConversations } from '../hooks/useConversations';
import { useMessages } from '../hooks/useMessages';
import { deleteConversation, updateConversation, getMessages } from '../lib/tauri';
import { useCloudModels } from '../hooks/useCloudModels';
import { SemanticSearchPanel } from '../components/Search';
import { type ModelOption } from '../lib/modelOptions';
import { detectProvider } from '../lib/modelOptions';
import { getCloudModelDescription } from '../lib/cloudModels';

// Sentinel id for the transient "new chat" composer. No DB row is created for
// it — it only becomes a real conversation when the user actually sends a
// message. This is what makes the chat section always open on a fresh composer
// (first visit, or after returning from another section) without polluting the
// sidebar with empty "New Chat" entries.
export const NEW_CHAT_ID = 'new';

interface ChatPageProps {
  dbPath: string;
}

export function ChatPage({ dbPath }: ChatPageProps) {
  const { installedModels } = useAppStore();
  const appSidebarOpen = useAppStore((s) => s.appSidebarOpen ?? true);
  const openRouterApiKey = useAppStore((s) => s.openRouterApiKey);
  const claudeApiKey = useAppStore((s) => s.claudeApiKey);
  const openAiApiKey = useAppStore((s) => s.openAiApiKey);
  const {
    conversations,
    refreshConversations,
    isLoading: isLoadingConversations,
  } = useConversations(dbPath);

  // The active conversation id lives in the global store so it survives
  // navigating away from / back to the chat section (ChatPage is kept mounted
  // but hidden by App.tsx — but even if it remounts, the store restores it).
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

  // On first mount, if no conversation has been chosen yet (null/undefined),
  // start on the new chat composer — never auto-open an existing conversation.
  useEffect(() => {
    if (currentConversationId === null || currentConversationId === undefined) {
      selectConversation(NEW_CHAT_ID);
    }
  }, [currentConversationId, selectConversation]);

  // Seed draft model once installed models are known.
  const hasSeededDraftRef = useRef(false);
  useEffect(() => {
    if (!hasSeededDraftRef.current && installedModels[0]?.name) {
      hasSeededDraftRef.current = true;
      setDraftModelName(installedModels[0].name);
    }
  }, [installedModels]);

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

  const handleDeleteConversation = async (id: string) => {
    const conversationToDelete = conversations.find((conversation) => conversation.id === id);
    const label = conversationToDelete?.title || 'this conversation';
    if (!window.confirm(`Delete "${label}"? This cannot be undone.`)) {
      return;
    }

    await deleteConversation(dbPath, id);
    await refreshConversations();

    if (currentConversationId === id) {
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
    <div className="flex flex-col h-full min-h-0 bg-[#0b1118]">
      <CustomTitleBar />

      <div className="flex flex-1 overflow-hidden">
        <div data-testid="conversation-list" className={`w-64 border-r border-[rgba(214,228,243,0.07)] flex-col bg-[#101820] ${appSidebarOpen ? 'flex' : 'hidden'}`}>
          <div className="p-4 pb-3">
            <div className="flex items-center justify-between">
              <span className="text-[12px] font-medium uppercase tracking-wider text-[#627181]">Recents</span>
              <button
                data-testid="new-chat"
                onClick={createNewSession}
                disabled={installedModels.length === 0 && modelOptions.length === 0}
                className="p-1 rounded-md text-[#627181] hover:text-[#f7a41d] hover:bg-[rgba(247,164,29,0.08)] transition-all disabled:opacity-40 disabled:cursor-not-allowed"
                title="New chat"
              >
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" />
                </svg>
              </button>
            </div>
          </div>

          <div className="flex-1 overflow-y-auto px-2 py-1">
            {isLoadingConversations ? (
              <div className="text-center py-8">
                <p className="text-[#627181] text-xs">Loading conversations...</p>
              </div>
            ) : conversations.length === 0 ? (
              <div className="text-center py-8">
                <p className="text-[#627181] text-xs">No conversations yet</p>
              </div>
            ) : (
              <div className="space-y-px">
                {conversations.map((conversation) => {
                  const isActive = currentConversationId === conversation.id;
                  return (
                    <div
                      key={conversation.id}
                      data-testid="conversation-item"
                      className={`group relative flex items-center rounded-lg transition-all duration-150 ${
                        isActive
                          ? 'bg-[rgba(247,164,29,0.10)]'
                          : 'hover:bg-[rgba(214,228,243,0.03)]'
                      }`}
                    >
                      {isActive && (
                        <div className="absolute left-0 top-1/2 -translate-y-1/2 w-[3px] h-4 rounded-r-full bg-[#f7a41d]" />
                      )}
                      <button
                        onClick={() => selectConversation(conversation.id)}
                        className="flex-1 text-left py-2.5 px-3 text-[13px] min-w-0"
                      >
                        <span className={`block truncate transition-colors ${
                          isActive ? 'text-[#eef3f8] font-medium' : 'text-[#8d9cac]'
                        }`}>
                          {conversation.title}
                        </span>
                      </button>

                      <button
                        data-testid="delete-conversation"
                        title="Delete conversation"
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleDeleteConversation(conversation.id);
                        }}
                        className="mr-2 p-1 rounded-md opacity-0 group-hover:opacity-100 hover:bg-[rgba(239,68,68,0.12)] hover:text-[#ef4444] transition-all text-[#627181]"
                      >
                        <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                        </svg>
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div className="p-2 pt-4 border-t border-[rgba(214,228,243,0.07)]">
            <SemanticSearchPanel dbPath={dbPath} workspacePath="" />
          </div>
        </div>

        <div className="flex-1 bg-[#0b1118]">
          {isLoadingConversations ? (
            <div className="flex items-center justify-center h-full">
              <div className="flex flex-col items-center gap-3 text-[#627181]">
                <div className="w-6 h-6 border-2 border-[#f7a41d] border-t-transparent rounded-full animate-spin" />
                <p className="text-sm">Loading conversations…</p>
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
              onDraftModelChange={setDraftModelName}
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
