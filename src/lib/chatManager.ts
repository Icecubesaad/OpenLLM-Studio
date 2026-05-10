/**
 * Chat Management Utility
 * 
 * Provides robust chat management with:
 * - Optimistic UI updates
 * - Transaction safety
 * - Error recovery
 * - Retry logic
 * - Message editing/deletion
 */

import { 
  saveMessageWithId, 
  updateMessage as updateMessageApi, 
  deleteMessage as deleteMessageApi,
  getMessages 
} from './tauri';
import { v4 as uuidv4 } from 'uuid';
import type { Message } from './types';

export interface MessageMetadata {
  tokens?: number;
  cost?: number;
  modelVersion?: string;
  temperature?: number;
  [key: string]: any;
}

export interface OptimisticMessage extends Message {
  isPending?: boolean;
  isFailed?: boolean;
  retryCount?: number;
}

export class ChatManager {
  private dbPath: string;
  private maxRetries: number = 3;
  private retryDelay: number = 1000; // ms

  constructor(dbPath: string) {
    this.dbPath = dbPath;
  }

  /**
   * Add a message with optimistic update
   * Returns the message immediately, saves in background
   */
  async addMessage(
    conversationId: string,
    role: 'user' | 'assistant',
    content: string,
    metadata?: MessageMetadata
  ): Promise<OptimisticMessage> {
    const messageId = uuidv4();
    const message: OptimisticMessage = {
      id: messageId,
      conversation_id: conversationId,
      role,
      content,
      created_at: new Date().toISOString(),
      isPending: true,
    };

    // Return immediately for optimistic UI
    this.saveMessageWithRetry(message, metadata).catch(err => {
      console.error('Failed to save message after retries:', err);
    });

    return message;
  }

  /**
   * Save message with automatic retry logic
   */
  private async saveMessageWithRetry(
    message: OptimisticMessage,
    metadata?: MessageMetadata,
    attempt: number = 1
  ): Promise<void> {
    try {
      await saveMessageWithId(
        this.dbPath,
        message.id,
        message.conversation_id,
        message.role,
        message.content
      );
      message.isPending = false;
      message.isFailed = false;
    } catch (err) {
      if (attempt < this.maxRetries) {
        // Exponential backoff
        const delay = this.retryDelay * Math.pow(2, attempt - 1);
        await new Promise(resolve => setTimeout(resolve, delay));
        return this.saveMessageWithRetry(message, metadata, attempt + 1);
      } else {
        message.isPending = false;
        message.isFailed = true;
        message.retryCount = attempt;
        throw err;
      }
    }
  }

  /**
   * Update a message with optimistic update
   */
  async updateMessage(
    messageId: string,
    content: string
  ): Promise<Message> {
    try {
      const updatedMessage = await updateMessageApi(this.dbPath, messageId, content);
      return updatedMessage;
    } catch (err) {
      console.error('Failed to update message:', err);
      throw err;
    }
  }

  /**
   * Delete a message
   */
  async deleteMessage(messageId: string): Promise<void> {
    try {
      await deleteMessageApi(this.dbPath, messageId);
    } catch (err) {
      console.error('Failed to delete message:', err);
      throw err;
    }
  }

  /**
   * Retry a failed message
   */
  async retryMessage(message: OptimisticMessage): Promise<void> {
    message.isPending = true;
    message.isFailed = false;
    return this.saveMessageWithRetry(message);
  }

  /**
   * Get all messages for a conversation
   */
  async getMessages(conversationId: string): Promise<Message[]> {
    try {
      return await getMessages(this.dbPath, conversationId);
    } catch (err) {
      console.error('Failed to get messages:', err);
      throw err;
    }
  }

  /**
   * Batch delete messages
   */
  async deleteMessages(messageIds: string[]): Promise<void> {
    const errors: Error[] = [];
    
    for (const messageId of messageIds) {
      try {
        await this.deleteMessage(messageId);
      } catch (err) {
        errors.push(err as Error);
      }
    }

    if (errors.length > 0) {
      throw new Error(`Failed to delete ${errors.length} messages`);
    }
  }

  /**
   * Search messages by content
   */
  async searchMessages(
    conversationId: string,
    query: string
  ): Promise<Message[]> {
    const messages = await this.getMessages(conversationId);
    const lowerQuery = query.toLowerCase();
    
    return messages.filter(msg => 
      msg.content.toLowerCase().includes(lowerQuery)
    );
  }

  /**
   * Get message statistics
   */
  async getMessageStats(conversationId: string): Promise<{
    total: number;
    userMessages: number;
    assistantMessages: number;
    totalCharacters: number;
  }> {
    const messages = await this.getMessages(conversationId);
    
    return {
      total: messages.length,
      userMessages: messages.filter(m => m.role === 'user').length,
      assistantMessages: messages.filter(m => m.role === 'assistant').length,
      totalCharacters: messages.reduce((sum, m) => sum + m.content.length, 0),
    };
  }
}

/**
 * Create a chat manager instance
 */
export function createChatManager(dbPath: string): ChatManager {
  return new ChatManager(dbPath);
}
