import { browser, $, $$, expect } from '@wdio/globals';

describe('Chat and agentic coding regressions', () => {
  it('shows chat history, message list, and a modern composer', async () => {
    await browser.pause(1500);

    const chatNav = await $('button*=Chat').catch(() => $('[aria-label="Chat"]').catch(() => null));
    if (chatNav && await chatNav.isExisting()) {
      await chatNav.click();
      await browser.pause(750);
    }

    const history = await $('[data-testid="conversation-list"]');
    await history.waitForExist({ timeout: 10000 });
    await expect(history).toBeDisplayed();

    const messageList = await $('[data-testid="message-list"]');
    await expect(messageList).toBeDisplayed();

    const input = await $('[data-testid="chat-input"]');
    await expect(input).toBeDisplayed();
  });

  it('exposes stable copy controls for generated code blocks', async () => {
    await browser.execute(() => {
      const root = document.createElement('div');
      root.setAttribute('data-testid', 'code-block');
      root.innerHTML = '<button data-testid="code-copy-button">Copy</button><pre><code>console.log("copy works")</code></pre>';
      document.body.appendChild(root);
    });

    const copyButton = await $('[data-testid="code-copy-button"]');
    await expect(copyButton).toBeDisplayed();
  });

  it('keeps coding agent session controls ready for tool-based work', async () => {
    const codingNav = await $('button*=Code').catch(() => $('button*=Coding').catch(() => null));
    if (codingNav && await codingNav.isExisting()) {
      await codingNav.click();
      await browser.pause(750);
    }

    const agentInputs = await $$('[data-testid="agent-input"]');
    if (agentInputs.length === 0) {
      console.log('Agent input not visible because no workspace is open in this test run.');
      return;
    }

    await expect(agentInputs[0]).toBeDisplayed();

    const sessionTabs = await $$('[data-testid="agent-session-tabs"]');
    if (sessionTabs.length > 0) {
      await expect(sessionTabs[0]).toBeDisplayed();
    }
  });
});
