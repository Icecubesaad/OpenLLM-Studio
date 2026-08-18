import { browser, $, expect } from '@wdio/globals';
import { navigateTo } from './helpers';

describe('Model Wizard Tests', () => {
  before(async () => {
    await navigateTo('library');
  });

  it('should open model wizard', async () => {
    const wizardButton = await $('button*=Model Wizard');
    await wizardButton.waitForExist({ timeout: 10000 });
    await wizardButton.click();
    await browser.pause(1000);

    const wizardTitle = await $('h2*=Model Setup Wizard');
    await wizardTitle.waitForExist({ timeout: 10000 });
    await expect(wizardTitle).toBeDisplayed();
    console.log('Wizard modal opened');
  });

  it('should show the hardware scan stage first', async () => {
    const hardware = await $('h3*=Hardware scan');
    await hardware.waitForExist({ timeout: 10000 });
    await expect(hardware).toBeDisplayed();
    console.log('Hardware scan stage shown');
  });

  it('should advance to the use case entry stage', async () => {
    const nextButton = await $('button*=Next');
    await nextButton.waitForExist({ timeout: 10000 });
    await nextButton.click();
    await browser.pause(500);

    const useCase = await $('h3*=Select use case');
    await useCase.waitForExist({ timeout: 10000 });
    await expect(useCase).toBeDisplayed();
    console.log('Use case stage shown');
  });

  it('should close wizard', async () => {
    const closeButton = await $('[aria-label="Close wizard"]');
    await closeButton.waitForExist({ timeout: 10000 });
    await closeButton.click();
    await browser.pause(500);

    // Modal is gone; the library header remains.
    const heading = await $('h1*=Model Library');
    await heading.waitForExist({ timeout: 10000 });
    const wizardGone = await $('h2*=Model Setup Wizard').isExisting();
    console.log('Wizard closed (modal gone):', !wizardGone);
    expect(wizardGone).toBe(false);
  });
});
