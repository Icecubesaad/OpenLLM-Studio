import { useEffect, useState, useCallback } from 'react';
import { getMessages, saveMessageWithId, updateMessage as updateMessageApi, deleteMessage as deleteMessageApi } from '../lib/tauri';
import { useAppStore } from '../store/appStore';
import { v4 as uuidv4 } from 'uuid';
import type { Message } from '../lib/types';

// Stable empty array reference — used as fallback in Zustand selectors so
// getSnapshot always returns the same value when no messages exist.
const EMPTY_MESSAGES: Message[] = [];
export function useMessages(dbPath: string, conversationId: string | null) {
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  
  // Subscribe to the messages for this specific conversation - MUST be first to maintain hook order
  // IMPORTANT: The fallback MUST be a stable reference (not a new [] each render)
  // or useSyncExternalStore will infinite-loop because getSnapshot returns a new value every time.
  const messages = useAppStore((state) => 
    conversationId ? (state.messagesByConversation.get(conversationId) ?? EMPTY_MESSAGES) : EMPTY_MESSAGES
  );
  
  // Subscribe to store actions (hooks must be called unconditionally)
  const setMessagesInStore = useAppStore((state) => state.setMessages);
  const addMessageToStore = useAppStore((state) => state.addMessage);
  const updateMessageInStore = useAppStore((state) => state.updateMessage);
  const removeMessageFromStore = useAppStore((state) => state.removeMessage);
  const markMessagePending = useAppStore((state) => state.markMessagePending);
  const markMessageConfirmed = useAppStore((state) => state.markMessageConfirmed);
  const markMessageFailed = useAppStore((state) => state.markMessageFailed);
  const retryMessageInStore = useAppStore((state) => state.retryMessage);
  


  const refreshMessages = useCallback(async () => {
    if (!conversationId) {
      return;
    }


    setIsLoading(true);
    setError(null);
    try {
      const msgs = await getMessages(dbPath, conversationId);
      // A load that started before the user sent a message must not erase it:
      // keep local messages that are still saving (or failed to save) and are
      // not in the database result yet.
      const { messagesByConversation, pendingMessages, failedMessages } = useAppStore.getState();
      const persisted = new Set(msgs.map((m) => m.id));
      const unsaved = (messagesByConversation.get(conversationId) ?? []).filter(
        (m) => !persisted.has(m.id) && (pendingMessages.has(m.id) || failedMessages.has(m.id)),
      );
      setMessagesInStore(conversationId, unsaved.length > 0 ? [...msgs, ...unsaved] : msgs);
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : 'Failed to load messages';
      setError(errorMessage);
      console.error('Failed to load messages:', err);
    } finally {
      setIsLoading(false);
    }
  }, [dbPath, conversationId, setMessagesInStore]);

  // Optimistic add message
  const addMessageOptimistic = useCallback(async (
    role: 'user' | 'assistant',
    content: string
  ): Promise<Message> => {
    if (!conversationId) {
      throw new Error('No conversation selected');
    }

    // Generate ID on frontend for optimistic update
    const tempId = uuidv4();
    const tempMessage: Message = {
      id: tempId,
      conversation_id: conversationId,
      role,
      content,
      created_at: new Date().toISOString(),
    };

    // Immediately add to UI
    addMessageToStore(conversationId, tempMessage);
    markMessagePending(tempId);

    try {
      // Save to database with the same ID
      const savedMessage = await saveMessageWithId(
        dbPath,
        tempId,
        conversationId,
        role,
        content
      );
      
      // Mark as confirmed
      markMessageConfirmed(tempId);
      return savedMessage;
    } catch (err) {
      // Mark as failed but keep in UI
      markMessageFailed(tempId);
      const errorMessage = err instanceof Error ? err.message : 'Failed to save message';
      setError(errorMessage);
      console.error('Failed to save message:', err);
      throw err;
    }
  }, [dbPath, conversationId, addMessageToStore, markMessagePending, markMessageConfirmed, markMessageFailed]);

  // Retry failed message
  const retryMessage = useCallback(async (messageId: string) => {
    if (!conversationId) {
      throw new Error('No conversation selected');
    }

    const message = messages.find(m => m.id === messageId);
    if (!message) {
      throw new Error('Message not found');
    }

    retryMessageInStore(messageId);

    try {
      await saveMessageWithId(
        dbPath,
        message.id,
        message.conversation_id,
        message.role,
        message.content
      );
      markMessageConfirmed(messageId);
    } catch (err) {
      markMessageFailed(messageId);
      const errorMessage = err instanceof Error ? err.message : 'Failed to retry message';
      setError(errorMessage);
      console.error('Failed to retry message:', err);
      throw err;
    }
  }, [dbPath, conversationId, messages, retryMessageInStore, markMessageConfirmed, markMessageFailed]);

  // Update message
  const updateMessage = useCallback(async (messageId: string, content: string) => {
    if (!conversationId) {
      throw new Error('No conversation selected');
    }

    // Optimistically update UI
    const originalMessage = messages.find(m => m.id === messageId);
    if (!originalMessage) {
      throw new Error('Message not found');
    }

    updateMessageInStore(conversationId, messageId, content);
    markMessagePending(messageId);

    try {
      await updateMessageApi(dbPath, messageId, content);
      markMessageConfirmed(messageId);
    } catch (err) {
      // Rollback on error
      updateMessageInStore(conversationId, messageId, originalMessage.content);
      markMessageFailed(messageId);
      const errorMessage = err instanceof Error ? err.message : 'Failed to update message';
      setError(errorMessage);
      console.error('Failed to update message:', err);
      throw err;
    }
  }, [dbPath, conversationId, messages, updateMessageInStore, markMessagePending, markMessageConfirmed, markMessageFailed]);

  // Delete message
  const deleteMessage = useCallback(async (messageId: string) => {
    if (!conversationId) {
      throw new Error('No conversation selected');
    }

    // Optimistically remove from UI
    const originalMessage = messages.find(m => m.id === messageId);
    if (!originalMessage) {
      throw new Error('Message not found');
    }

    removeMessageFromStore(conversationId, messageId);

    try {
      await deleteMessageApi(dbPath, messageId);
    } catch (err) {
      // Rollback on error
      addMessageToStore(conversationId, originalMessage);
      const errorMessage = err instanceof Error ? err.message : 'Failed to delete message';
      setError(errorMessage);
      console.error('Failed to delete message:', err);
      throw err;
    }
  }, [dbPath, conversationId, messages, removeMessageFromStore, addMessageToStore]);

  useEffect(() => {
    if (!conversationId) {

      return;
    }


    
    // Always refresh when conversation changes to ensure we have latest data
    refreshMessages();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversationId]); // Only depend on conversationId, not refreshMessages

  return {
    messages,
    isLoading,
    error,
    refreshMessages,
    addMessageOptimistic,
    updateMessage,
    deleteMessage,
    retryMessage,
  };
}
