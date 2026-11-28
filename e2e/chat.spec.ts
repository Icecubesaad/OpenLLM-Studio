import { browser, $, expect } from '@wdio/globals';
import { navigateTo } from './helpers';

describe('Chat Interface Tests', () => {
  before(async () => {
    await navigateTo('chat');
  });

  it('should display chat input', async () => {
    const chatInput = await $('[data-testid="chat-input"]');
    await chatInput.waitForExist({ timeout: 10000 });
    await expect(chatInput).toBeDisplayed();
    console.log('Chat input found');
  });

  it('should allow typing in chat input', async () => {
    const chatInput = await $('[data-testid="chat-input"]');
    await chatInput.waitForExist({ timeout: 10000 });
    await chatInput.setValue('Hello, this is a test message');
    const value = await chatInput.getValue();
    expect(value).toContain('test message');
    console.log('Successfully typed in chat input');
  });

  it('should display conversation list', async () => {
    const conversationList = await $('[data-testid="conversation-list"]');
    await conversationList.waitForExist({ timeout: 10000 });
    expect(await conversationList.isExisting()).toBe(true);
    console.log('Conversation list found');
  });
});
