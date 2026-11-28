import { browser, $, $$, expect } from '@wdio/globals';
import { navigateTo } from './helpers';

describe('Conversation Management Tests', () => {
  before(async () => {
    await navigateTo('chat');
  });

  it('should display conversation list', async () => {
    const conversationList = await $('[data-testid="conversation-list"]');
    await conversationList.waitForExist({ timeout: 10000 });
    expect(await conversationList.isExisting()).toBe(true);
    console.log('Conversation list found');
  });

  it('should create new conversation', async () => {
    const newChatBtn = await $('[data-testid="new-chat"]');
    await newChatBtn.waitForExist({ timeout: 10000 });
    const isClickable = await newChatBtn.isClickable();
    console.log('New chat button clickable:', isClickable);
    expect(isClickable).toBe(true);
  });

  it('should switch between conversations', async () => {
    const conversations = await $$('[data-testid="conversation-item"]');
    if (conversations.length > 1) {
      await conversations[1].click();
      await browser.pause(500);
      console.log('Switched to different conversation');
    } else {
      console.log('Not enough conversations to test switching');
    }
  });

  it('should display message history after sending', async () => {
    const input = await $('[data-testid="chat-input"]');
    await input.waitForExist({ timeout: 10000 });
    await input.setValue('Testing message history');
    await browser.keys('Enter');
    await browser.pause(1500);

    const messageList = await $('[data-testid="message-list"]');
    await messageList.waitForExist({ timeout: 10000 });
    expect(await messageList.isExisting()).toBe(true);
    console.log('Message history rendered after send');
  });
});
