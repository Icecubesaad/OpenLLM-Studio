import { useEffect, useState, useCallback } from 'react';
import { getConversations, createConversation, updateConversation, deleteConversation } from '../lib/tauri';
import { useAppStore } from '../store/appStore';
import { generateDefaultTitle } from '../lib/utils';
import { errorRecovery } from '../lib/errorRecovery';
import type { Conversation } from '../lib/types';

export function useConversations(dbPath: string) {
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const { conversations, setConversations, addToast } = useAppStore();

  const refreshConversations = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    try {
      const convs = await errorRecovery.withRetry(
        () => getConversations(dbPath),
        (attempt, error) => {
          console.log(`Retry attempt ${attempt} for getConversations:`, error.message);
        }
      );
      setConversations(convs);
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : 'Failed to load conversations';
      setError(errorMessage);
      console.error('Failed to get conversations:', err);
      addToast(errorMessage, 'error');
    } finally {
      setIsLoading(false);
    }
  }, [dbPath, setConversations, addToast]);

  const handleCreateConversation = useCallback(async (modelName: string, title?: string): Promise<Conversation> => {
    const conversationTitle = title || generateDefaultTitle(modelName);
    try {
      const newConv = await errorRecovery.withRetry(
        () => createConversation(dbPath, modelName, conversationTitle),
        (attempt, error) => {
          console.log(`Retry attempt ${attempt} for createConversation:`, error.message);
        }
      );
      await refreshConversations();
      addToast('Conversation created successfully', 'success');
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
      addToast('Conversation updated successfully', 'success');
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
      addToast('Conversation deleted successfully', 'success');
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
