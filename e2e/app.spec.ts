import { browser, $, expect } from '@wdio/globals';
import { waitForLanding, navigateTo } from './helpers';

describe('OpenLLM Studio E2E Tests', () => {
  it('should launch the application', async () => {
    await waitForLanding();
    const title = await browser.getTitle();
    expect(title).toBeTruthy();
    console.log('App title:', title);
  });

  it('should display the main interface', async () => {
    const body = await $('body');
    await body.waitForExist({ timeout: 5000 });
    expect(await body.isDisplayed()).toBe(true);
  });

  it('should display hardware information in settings', async () => {
    await navigateTo('settings');
    // The stat-card label renders uppercase via CSS text-transform.
    const hardwareSection = await $('*=SYSTEM RAM');
    await hardwareSection.waitForExist({ timeout: 10000 });
    expect(await hardwareSection.isDisplayed()).toBe(true);
    console.log('Hardware info section found and displayed');
  });

  it('should navigate to model library', async () => {
    await navigateTo('library');
    const heading = await $('h1*=Model Library');
    await heading.waitForExist({ timeout: 10000 });
    console.log('Navigated to model library');
  });

  it('should handle settings page', async () => {
    await navigateTo('settings');
    const heading = await $('h1*=Settings');
    await heading.waitForExist({ timeout: 10000 });
    console.log('Opened settings page');
  });
});
