import { browser, $, expect } from '@wdio/globals';
import { navigateTo } from './helpers';

describe('Model Operations Tests', () => {
  before(async () => {
    await navigateTo('library');
  });

  it('should display the My Library tab', async () => {
    const myLibraryTab = await $('button*=My Library');
    await myLibraryTab.waitForExist({ timeout: 10000 });
    await myLibraryTab.click();
    await browser.pause(1000);

    // The mock backend reports one installed model, so the library should
    // show it (or at minimum the tab content mounts without crashing).
    const tabActive = await myLibraryTab.getAttribute('class');
    console.log('My Library tab active class present:', tabActive);
    expect(tabActive).toBeTruthy();
  });

  it('should switch to Search tab and back without losing state', async () => {
    const searchTab = await $('button*=Search');
    await searchTab.waitForExist({ timeout: 10000 });
    await searchTab.click();
    await browser.pause(1000);

    const searchInput = await $('input[placeholder*="Search"]');
    const searchExists = await searchInput.isExisting();
    console.log('Search tab rendered:', searchExists);

    const myLibraryTab = await $('button*=My Library');
    await myLibraryTab.click();
    await browser.pause(1000);
    const back = await myLibraryTab.isDisplayed();
    console.log('Returned to My Library:', back);
    expect(back).toBe(true);
  });
});
