import { browser, $, expect } from '@wdio/globals';
import { navigateTo } from './helpers';

describe('Hardware Detection Tests', () => {
  before(async () => {
    await navigateTo('settings');
    // The redesigned settings UI moved hardware details into the Performance
    // tab, under a section titled "Your hardware".
    const performanceTab = await $('[data-testid="settings-tab-performance"]');
    await performanceTab.waitForExist({ timeout: 10000 });
    await performanceTab.click();
    await browser.pause(500);
  });

  it('should display the hardware section', async () => {
    const section = await $('//*[@id="hardware"]//h2[contains(., "Your hardware")]');
    await section.waitForExist({ timeout: 10000 });
    await expect(section).toBeDisplayed();
    console.log('Hardware section found');
  });

  it('should detect system memory', async () => {
    const hardware = await $('#hardware');
    const text = await hardware.getText();
    console.log('Hardware summary:', text);
    expect(text).toContain('System memory');
    expect(text).toContain('32.0 GB');
  });

  it('should detect GPU and VRAM information', async () => {
    // Assert on the mock-backed values, which are unique and deterministic.
    const hardware = await $('#hardware');
    const text = await hardware.getText();
    expect(text).toContain('Mock GPU');
    expect(text).toContain('16.0 GB');
    console.log('GPU detected: Mock GPU, VRAM detected: 16.0 GB');
  });
});
