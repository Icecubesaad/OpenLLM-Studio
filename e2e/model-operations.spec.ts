import { browser, $, expect } from '@wdio/globals';
import { navigateTo } from './helpers';

describe('Model Operations Tests', () => {
  before(async () => {
    await navigateTo('library');
  });

  it('should display the My library tab', async () => {
    const myLibraryTab = await $('#library-tab-my-library');
    await myLibraryTab.waitForExist({ timeout: 10000 });
    await myLibraryTab.click();
    await browser.pause(1000);

    expect(await myLibraryTab.getAttribute('aria-selected')).toBe('true');
    const panel = await $('#library-panel-my-library');
    await expect(panel).toBeDisplayed();
    console.log('My library tab active');
  });

  it('should switch to Search tab and back without losing state', async () => {
    const searchTab = await $('#library-tab-search');
    await searchTab.waitForExist({ timeout: 10000 });
    await searchTab.click();
    await browser.pause(1000);

    const searchInput = await $('input[aria-label="Search Hugging Face models"]');
    const searchExists = await searchInput.isExisting();
    console.log('Search tab rendered:', searchExists);
    expect(searchExists).toBe(true);

    const myLibraryTab = await $('#library-tab-my-library');
    await myLibraryTab.click();
    await browser.pause(1000);
    expect(await myLibraryTab.getAttribute('aria-selected')).toBe('true');
    console.log('Returned to My library');
  });
});
