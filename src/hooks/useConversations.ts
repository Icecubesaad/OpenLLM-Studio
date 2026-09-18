import { useEffect, useState, useCallback, useRef } from 'react';
import { getConversations, createConversation, updateConversation, deleteConversation } from '../lib/tauri';
import { useAppStore } from '../store/appStore';
import { generateDefaultTitle } from '../lib/utils';
import { errorRecovery } from '../lib/errorRecovery';
import type { Conversation } from '../lib/types';

export function useConversations(dbPath: string) {
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const { conversations, setConversations, addToast } = useAppStore();
  // Track whether the first fetch has completed so later refreshes never
  // re-enter the full-page loading state (that unmounts ChatInterface).
  const hasLoadedOnceRef = useRef(false);

  const refreshConversations = useCallback(async (opts?: { showLoading?: boolean }) => {
    // Only flash the full-page loading state on the initial fetch. Background
    // refreshes (after create/send/delete) must NOT flip isLoading — ChatPage
    // unmounts ChatInterface while isLoading is true, which aborts in-flight
    // first messages on the lazy "new chat" composer.
    const showLoading = opts?.showLoading === true || !hasLoadedOnceRef.current;
    if (showLoading) {
      setIsLoading(true);
    }
    setError(null);
    try {
      const convs = await errorRecovery.withRetry(
        () => getConversations(dbPath),
        (attempt, error) => {
          console.log(`Retry attempt ${attempt} for getConversations:`, error.message);
        }
      );
      setConversations(convs);
      hasLoadedOnceRef.current = true;
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : 'Failed to load conversations';
      setError(errorMessage);
      console.error('Failed to get conversations:', err);
      addToast(errorMessage, 'error');
      // Still mark loaded so a failed initial fetch doesn't leave every later
      // refresh stuck in spinner mode forever.
      hasLoadedOnceRef.current = true;
    } finally {
      if (showLoading) {
        setIsLoading(false);
      }
    }
  }, [dbPath, setConversations, addToast]);

  const handleCreateConversation = useCallback(async (modelName: string, title?: string): Promise<Conversation> => {
    const conversationTitle = title || generateDefaultTitle(modelName);
    try {
      // No withRetry here: the Rust handler mints a fresh UUID per call, so a
      // retry after a successful-but-unacked insert would create a duplicate
      // conversation row. Reads/updates/deletes below keep their retries.
      const newConv = await createConversation(dbPath, modelName, conversationTitle);
      await refreshConversations();
      return newConv;
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : 'Failed to create conversation';
      setError(errorMessage);
      console.error('Failed to create conversation:', err);
      addToast(errorMessage, 'error');
      throw err;
    }
  }, [dbPath, refreshConversations, addToast]);

  const handleUpdateConversation = useCallback(async (
    conversationId: string,
    modelName: string,
    title: string
  ): Promise<Conversation> => {
    try {
      const updatedConv = await errorRecovery.withRetry(
        () => updateConversation(dbPath, conversationId, modelName, title)
      );
      await refreshConversations();
      return updatedConv;
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : 'Failed to update conversation';
      setError(errorMessage);
      console.error('Failed to update conversation:', err);
      addToast(errorMessage, 'error');
      throw err;
    }
  }, [dbPath, refreshConversations, addToast]);

  const handleDeleteConversation = useCallback(async (conversationId: string): Promise<void> => {
    try {
      await errorRecovery.withRetry(
        () => deleteConversation(dbPath, conversationId)
      );
      await refreshConversations();
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : 'Failed to delete conversation';
      setError(errorMessage);
      console.error('Failed to delete conversation:', err);
      addToast(errorMessage, 'error');
      throw err;
    }
  }, [dbPath, refreshConversations, addToast]);

  useEffect(() => {
    refreshConversations();
  }, [refreshConversations]);

  return {
    conversations,
    isLoading,
    error,
    refreshConversations,
    createConversation: handleCreateConversation,
    updateConversation: handleUpdateConversation,
    deleteConversation: handleDeleteConversation,
  };
}
