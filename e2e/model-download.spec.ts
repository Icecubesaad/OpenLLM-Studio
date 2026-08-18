import { browser, $, expect } from '@wdio/globals';
import { navigateTo } from './helpers';

describe('Model Library Tests', () => {
  before(async () => {
    await navigateTo('library');
  });

  it('should display model library', async () => {
    const heading = await $('h1*=Model Library');
    await heading.waitForExist({ timeout: 10000 });
    await expect(heading).toBeDisplayed();
    console.log('Model library opened');
  });

  it('should show the My Library tab by default', async () => {
    const myLibraryTab = await $('button*=My Library');
    await myLibraryTab.waitForExist({ timeout: 10000 });
    await expect(myLibraryTab).toBeDisplayed();
    console.log('My Library tab present');
  });

  it('should switch to the Search (HuggingFace) tab', async () => {
    const searchTab = await $('button*=Search');
    await searchTab.waitForExist({ timeout: 10000 });
    await searchTab.click();
    await browser.pause(1000);

    // Search tab renders a search input.
    const searchInput = await $('input[placeholder*="Search"]');
    const exists = await searchInput.isExisting();
    console.log('Search input found:', exists);
    expect(exists).toBe(true);
  });
});
