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
    // Hardware details now live in the Performance tab and the section is
    // titled "Your hardware" (previously "Hardware Information").
    const performanceTab = await $('[data-testid="settings-tab-performance"]');
    await performanceTab.waitForExist({ timeout: 10000 });
    await performanceTab.click();

    const hardwareSection = await $('#hardware');
    await hardwareSection.waitForExist({ timeout: 10000 });
    await expect(hardwareSection).toBeDisplayed();
    await expect(await $('//*[@id="hardware"]//h2[contains(., "Your hardware")]')).toBeDisplayed();

    const text = await hardwareSection.getText();
    expect(text).toContain('System memory');
    console.log('Hardware info section found and displayed');
  });

  it('should navigate to model library', async () => {
    await navigateTo('library');
    const heading = await $('h1*=Models');
    await heading.waitForExist({ timeout: 10000 });
    console.log('Navigated to model library');
  });

  it('should handle settings page', async () => {
    await navigateTo('settings');
    const tabs = await $('[role="tablist"][aria-label="Settings sections"]');
    await tabs.waitForExist({ timeout: 10000 });
    await expect(tabs).toBeDisplayed();
    console.log('Opened settings page');
  });
});
