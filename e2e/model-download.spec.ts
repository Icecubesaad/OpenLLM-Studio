import { browser, $, expect } from '@wdio/globals';
import { navigateTo } from './helpers';

describe('Model Library Tests', () => {
  before(async () => {
    await navigateTo('library');
  });

  it('should display model library', async () => {
    const heading = await $('h1*=Models');
    await heading.waitForExist({ timeout: 10000 });
    await expect(heading).toBeDisplayed();
    console.log('Model library opened');
  });

  it('should show the My library tab by default', async () => {
    const myLibraryTab = await $('#library-tab-my-library');
    await myLibraryTab.waitForExist({ timeout: 10000 });
    await expect(myLibraryTab).toBeDisplayed();
    expect(await myLibraryTab.getAttribute('aria-selected')).toBe('true');
    console.log('My library tab present and selected');
  });

  it('should switch to the Hugging Face search tab', async () => {
    const searchTab = await $('#library-tab-search');
    await searchTab.waitForExist({ timeout: 10000 });
    await searchTab.click();
    await browser.pause(1000);

    const searchInput = await $('input[aria-label="Search Hugging Face models"]');
    const exists = await searchInput.isExisting();
    console.log('Search input found:', exists);
    expect(exists).toBe(true);
  });
});
