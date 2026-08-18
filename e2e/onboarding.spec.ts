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

    const hardware = await $('h3*=Hardware Information');
    await hardware.waitForExist({ timeout: 10000 });
    await expect(hardware).toBeDisplayed();

    const ram = await $('*=SYSTEM RAM');
    await ram.waitForExist({ timeout: 10000 });
    console.log('Hardware detection rendered in settings');
  });
});
