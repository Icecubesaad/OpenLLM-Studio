import { useEffect, useMemo, useState } from 'react';
import { CustomTitleBar } from '../components/CustomTitleBar';
import { ChatInterface } from '../components/ChatInterface';
import { useAppStore } from '../store/appStore';
import { useConversations } from '../hooks/useConversations';
import { useMessages } from '../hooks/useMessages';
import { deleteConversation, updateConversation } from '../lib/tauri';
import { useCloudModels } from '../hooks/useCloudModels';
import { type ModelOption } from '../lib/modelOptions';
import { detectProvider } from '../lib/modelOptions';
import { getCloudModelDescription } from '../lib/cloudModels';

interface ChatPageProps {
  dbPath: string;
}

export function ChatPage({ dbPath }: ChatPageProps) {
  const { installedModels } = useAppStore();
  const openRouterApiKey = useAppStore((s) => s.openRouterApiKey);
  const claudeApiKey = useAppStore((s) => s.claudeApiKey);
  const openAiApiKey = useAppStore((s) => s.openAiApiKey);
  const { conversations, createConversation, refreshConversations, isLoading: isLoadingConversations } = useConversations(dbPath);
  const [currentConversationId, setCurrentConversationId] = useState<string | null>(null);
  const { messages, isLoading: isLoadingMessages, refreshMessages } = useMessages(dbPath, currentConversationId);

  useEffect(() => {
    if (!currentConversationId && conversations.length > 0) {
      setCurrentConversationId(conversations[0].id);
    }
  }, [conversations, currentConversationId]);

  const currentConversation = useMemo(
    () => conversations.find((conversation) => conversation.id === currentConversationId) ?? null,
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
    const selectedId = currentConversation?.model_name;
    if (selectedId && !opts.some((o) => o.id === selectedId)) {
      opts.push({
        id: selectedId,
        name: selectedId,
        provider: detectProvider(selectedId),
        description: getCloudModelDescription(selectedId) ?? undefined,
      });
    }
    return opts;
  }, [cloudCatalog, currentConversation]);

  const messagesByConversation = useAppStore((s) => s.messagesByConversation);

  const createNewSession = async () => {
    if (installedModels.length === 0) {
      return;
    }

    // If there's already an empty "New Chat", just switch to it
    const existingEmpty = conversations.find((c) => {
      if (!c.title.startsWith('New Chat')) return false;
      const msgs = messagesByConversation.get(c.id);
      return !msgs || msgs.length === 0;
    });

    if (existingEmpty) {
      setCurrentConversationId(existingEmpty.id);
      return;
    }

    const newConversation = await createConversation(installedModels[0].name, 'New Chat');
    setCurrentConversationId(newConversation.id);
  };

  const patchConversation = async (updates: { title?: string; model_name?: string }) => {
    if (!currentConversation) return;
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
      const remaining = conversations.filter((conversation) => conversation.id !== id);
      setCurrentConversationId(remaining[0]?.id ?? null);
    }
  };

  return (
    <div className="flex flex-col h-full min-h-0 bg-[#141413]">
      <CustomTitleBar />

      <div className="flex flex-1 overflow-hidden">
        <div data-testid="conversation-list" className="w-64 border-r border-[rgba(250,249,245,0.07)] flex flex-col bg-[#1a1a18]">
          <div className="p-4 pb-3">
            <div className="flex items-center justify-between">
              <span className="text-[12px] font-medium uppercase tracking-wider text-[#6c6a64]">Recents</span>
              <button
                data-testid="new-chat"
                onClick={createNewSession}
                disabled={installedModels.length === 0}
                className="p-1 rounded-md text-[#6c6a64] hover:text-[#C15F3C] hover:bg-[rgba(193,95,60,0.08)] transition-all disabled:opacity-40 disabled:cursor-not-allowed"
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
                <p className="text-[#6c6a64] text-xs">Loading conversations...</p>
              </div>
            ) : conversations.length === 0 ? (
              <div className="text-center py-8">
                <p className="text-[#6c6a64] text-xs">No conversations yet</p>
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
                          ? 'bg-[rgba(193,95,60,0.10)]'
                          : 'hover:bg-[rgba(250,249,245,0.03)]'
                      }`}
                    >
                      {isActive && (
                        <div className="absolute left-0 top-1/2 -translate-y-1/2 w-[3px] h-4 rounded-r-full bg-[#C15F3C]" />
                      )}
                      <button
                        onClick={() => setCurrentConversationId(conversation.id)}
                        className="flex-1 text-left py-2.5 px-3 text-[13px] min-w-0"
                      >
                        <span className={`block truncate transition-colors ${
                          isActive ? 'text-[#faf9f5] font-medium' : 'text-[#a09d96]'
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
                        className="mr-2 p-1 rounded-md opacity-0 group-hover:opacity-100 hover:bg-[rgba(239,68,68,0.12)] hover:text-[#ef4444] transition-all text-[#6c6a64]"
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
        </div>

        <div className="flex-1 bg-[#141413]">
          {currentConversation ? (
            <ChatInterface
              dbPath={dbPath}
              conversation={currentConversation}
              messages={messages}
              availableModels={installedModels.map((model) => model.name)}
              modelOptions={modelOptions}
              isLoadingMessages={isLoadingMessages}
              onRefreshMessages={async () => {
                await refreshMessages();
                await refreshConversations();
              }}
              onConversationPatched={patchConversation}
            />
          ) : isLoadingConversations ? (
            <div className="flex items-center justify-center h-full">
              <div className="flex flex-col items-center gap-3 text-[#6c6a64]">
                <div className="w-6 h-6 border-2 border-[#C15F3C] border-t-transparent rounded-full animate-spin" />
                <p className="text-sm">Loading conversations…</p>
              </div>
            </div>
          ) : currentConversationId && !currentConversation ? (
            <div className="flex items-center justify-center h-full">
              <div className="flex flex-col items-center gap-3 text-[#6c6a64]">
                <div className="w-6 h-6 border-2 border-[#C15F3C] border-t-transparent rounded-full animate-spin" />
                <p className="text-sm">Loading conversation…</p>
              </div>
            </div>
          ) : (
            <div className="flex items-center justify-center h-full">
              <div className="text-center max-w-md px-6">
                <h2 className="text-2xl font-semibold text-white mb-2">Welcome to OpenLLM Studio</h2>
                <p className="text-[#B1ADA1] text-sm mb-6">Your private AI workspace running entirely on your machine</p>
                <button
                  onClick={createNewSession}
                  disabled={installedModels.length === 0}
                  className="px-6 py-3 bg-[#C15F3C] hover:bg-[#A84E2F] text-white rounded-xl text-sm font-medium transition-all disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  Start a conversation
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
