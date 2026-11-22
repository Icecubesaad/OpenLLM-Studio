import { browser, $, expect } from '@wdio/globals';
import { navigateTo, waitForLanding } from './helpers';

describe('App boot flow', () => {
  it('reaches the ready landing state when the binary is installed', async () => {
    await waitForLanding();

    // Ready stage: project CTA + browse models link visible.
    const cta = await $('[data-testid="chat-without-project"]');
    await expect(cta).toBeDisplayed();
    console.log('Landing ready state reached (binary installed)');
  });

  it('shows hardware information in settings', async () => {
    await navigateTo('settings');

    const performanceTab = await $('[data-testid="settings-tab-performance"]');
    await performanceTab.waitForExist({ timeout: 10000 });
    await performanceTab.click();

    const hardware = await $('//*[@id="hardware"]//h2[contains(., "Your hardware")]');
    await hardware.waitForExist({ timeout: 10000 });
    await expect(hardware).toBeDisplayed();

    const text = await (await $('#hardware')).getText();
    expect(text).toContain('System memory');
    console.log('Hardware detection rendered in settings');
  });
});
