import { browser, $, expect } from '@wdio/globals';
import { navigateTo } from './helpers';

describe('Settings Page Tests', () => {
  before(async () => {
    await navigateTo('settings');
  });

  it('should display the settings page heading', async () => {
    const heading = await $('h2*=General');
    await heading.waitForExist({ timeout: 10000 });
    await expect(heading).toBeDisplayed();
  });

  it('should display all settings tabs', async () => {
    // The sidebar tabs that actually exist: General, Integrations, About.
    const tabs = ['General', 'Integrations', 'About'];
    for (const tabName of tabs) {
      const tab = await $(`button*=${tabName}`);
      await tab.waitForExist({ timeout: 10000 });
      const exists = await tab.isExisting();
      console.log(`${tabName} tab exists:`, exists);
      expect(exists).toBe(true);
    }
  });

  it('should switch between tabs', async () => {
    const integrationsTab = await $('button*=Integrations');
    await integrationsTab.waitForExist({ timeout: 10000 });
    await integrationsTab.click();
    await browser.pause(500);
    const integrationsHeading = await $('h2*=Integrations');
    await integrationsHeading.waitForExist({ timeout: 10000 });
    console.log('Switched to Integrations tab');

    const aboutTab = await $('button*=About');
    await aboutTab.waitForExist({ timeout: 10000 });
    await aboutTab.click();
    await browser.pause(500);
    const aboutHeading = await $('h2*=About');
    await aboutHeading.waitForExist({ timeout: 10000 });
    console.log('Switched to About tab');
  });

  it('should display hardware information', async () => {
    const generalTab = await $('button*=General');
    await generalTab.waitForExist({ timeout: 10000 });
    await generalTab.click();
    await browser.pause(500);

    // Hardware Information section with System RAM / GPU / VRAM stat cards.
    const hardware = await $('h3*=Hardware Information');
    await hardware.waitForExist({ timeout: 10000 });
    await expect(hardware).toBeDisplayed();

    const ram = await $('*=SYSTEM RAM');
    await ram.waitForExist({ timeout: 10000 });
    const text = await ram.getText();
    console.log('RAM info:', text);
    expect(text).toBeTruthy();
  });

  it('should allow API key configuration on Integrations tab', async () => {
    const integrationsTab = await $('button*=Integrations');
    await integrationsTab.waitForExist({ timeout: 10000 });
    await integrationsTab.click();
    await browser.pause(500);

    const integrationsHeading = await $('h2*=Integrations');
    await integrationsHeading.waitForExist({ timeout: 10000 });

    const apiKeyInput = await $('input[type="password"]');
    const isDisplayed = await apiKeyInput.isDisplayed();
    console.log('API key input found:', isDisplayed);
    expect(isDisplayed).toBe(true);
  });

  it('should display optimization settings on General tab', async () => {
    const generalTab = await $('button*=General');
    await generalTab.waitForExist({ timeout: 10000 });
    await generalTab.click();
    await browser.pause(500);

    const optimization = await $('h3*=Optimization Settings');
    await optimization.waitForExist({ timeout: 10000 });
    console.log('Optimization settings found');
    expect(await optimization.isExisting()).toBe(true);
  });
});
