import { browser, $, expect } from '@wdio/globals';

describe('Agentic Tab session load', () => {
  it('navigates to the Code tab and shows the session sidebar', async () => {
    await browser.url('/');

    // Wait for the landing page to reach the ready state
    const skipLanding = await $('[data-testid="chat-without-project"]');
    await skipLanding.waitForExist({ timeout: 10000 });
    await skipLanding.click();

    // Navigate to the Code/Agentic tab
    const codeNav = await $('[data-testid="nav-coding"]');
    await codeNav.waitForExist({ timeout: 10000 });
    await codeNav.click();

    const sidebar = await $('[data-testid="session-sidebar"]');
    await sidebar.waitForExist({ timeout: 15000 });
    await expect(sidebar).toBeDisplayed();

    const searchInput = await $('[data-testid="session-search-input"]');
    await expect(searchInput).toBeDisplayed();

    const newSession = await $('[data-testid="new-session-button"]');
    await expect(newSession).toBeDisplayed();

    const openProject = await $('[data-testid="open-project-button"]');
    await expect(openProject).toBeDisplayed();
  });
});
