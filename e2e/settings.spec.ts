import { browser, $, expect } from '@wdio/globals';
import { navigateTo } from './helpers';

describe('Settings Page Tests', () => {
  before(async () => {
    await navigateTo('settings');
  });

  it('should display the settings page heading', async () => {
    const heading = await $('h1*=General');
    await heading.waitForExist({ timeout: 10000 });
    await expect(heading).toBeDisplayed();
  });

  it('should display all settings tabs', async () => {
    // Current sidebar tabs after the settings redesign.
    const tabs = ['general', 'models', 'connections', 'usage', 'performance', 'team', 'about'];
    for (const id of tabs) {
      const tab = await $(`[data-testid="settings-tab-${id}"]`);
      await tab.waitForExist({ timeout: 10000 });
      console.log(`settings-tab-${id} exists:`, await tab.isExisting());
      await expect(tab).toBeDisplayed();
    }
  });

  it('should switch between tabs', async () => {
    const connectionsTab = await $('[data-testid="settings-tab-connections"]');
    await connectionsTab.waitForExist({ timeout: 10000 });
    await connectionsTab.click();
    await browser.pause(500);
    await expect(await $('h1*=Connections')).toBeDisplayed();
    console.log('Switched to Connections tab');

    const aboutTab = await $('[data-testid="settings-tab-about"]');
    await aboutTab.waitForExist({ timeout: 10000 });
    await aboutTab.click();
    await browser.pause(500);
    await expect(await $('h1*=About')).toBeDisplayed();
    console.log('Switched to About tab');
  });

  it('should display hardware information', async () => {
    const performanceTab = await $('[data-testid="settings-tab-performance"]');
    await performanceTab.waitForExist({ timeout: 10000 });
    await performanceTab.click();
    await browser.pause(500);

    // The hardware section now lives in Performance and is titled "Your hardware".
    const hardware = await $('//*[@id="hardware"]//h2[contains(., "Your hardware")]');
    await hardware.waitForExist({ timeout: 10000 });
    await expect(hardware).toBeDisplayed();

    const text = await (await $('#hardware')).getText();
    console.log('Hardware info:', text);
    expect(text).toContain('System memory');
    expect(text).toContain('32.0 GB');
  });

  it('should allow API key configuration on the Connections tab', async () => {
    const connectionsTab = await $('[data-testid="settings-tab-connections"]');
    await connectionsTab.waitForExist({ timeout: 10000 });
    await connectionsTab.click();
    await browser.pause(500);

    await expect(await $('h1*=Connections')).toBeDisplayed();

    // SecretInput renders a password field with a reveal toggle.
    const apiKeyInput = await $('input#key-openrouter[type="password"]');
    const isDisplayed = await apiKeyInput.isDisplayed();
    console.log('API key input found:', isDisplayed);
    expect(isDisplayed).toBe(true);
  });

  it('should display tuning settings on the Performance tab', async () => {
    const performanceTab = await $('[data-testid="settings-tab-performance"]');
    await performanceTab.waitForExist({ timeout: 10000 });
    await performanceTab.click();
    await browser.pause(500);

    // The former "Optimization Settings" panel is now split into Memory,
    // Speed, Advanced and Benchmark sections under Performance.
    const memory = await $('//*[@id="tuning-memory"]//h2[contains(., "Memory")]');
    await memory.waitForExist({ timeout: 10000 });
    await expect(memory).toBeDisplayed();
    await expect(await $('//*[@id="tuning-speed"]//h2[contains(., "Speed")]')).toBeDisplayed();
    console.log('Tuning settings found');
  });
});
