import { browser, $, expect } from '@wdio/globals';
import { navigateTo } from './helpers';

/** Text matchers must be XPath — WDIO cannot combine a CSS prefix with `*=`. */
const dialogHeading = '//*[@role="dialog"]//h2[contains(., "Recommend a model")]';
const hardwareStage = '//*[@role="dialog"]//h3[contains(., "Hardware scan")]';
const nextButton = '//*[@role="dialog"]//button[contains(., "Next")]';
const useCaseStage = '//*[@role="dialog"]//h3[contains(., "Select use case")]';

describe('Model Wizard Tests', () => {
  before(async () => {
    await navigateTo('library');
  });

  it('should open model wizard', async () => {
    const wizardButton = await $('button*=Recommend a model');
    await wizardButton.waitForExist({ timeout: 10000 });
    await wizardButton.click();
    await browser.pause(1000);

    const dialog = await $('[role="dialog"]');
    await dialog.waitForExist({ timeout: 10000 });
    const wizardTitle = await $(dialogHeading);
    await wizardTitle.waitForExist({ timeout: 10000 });
    await expect(wizardTitle).toBeDisplayed();
    console.log('Wizard modal opened');
  });

  it('should show the hardware scan stage first', async () => {
    const hardware = await $(hardwareStage);
    await hardware.waitForExist({ timeout: 10000 });
    await expect(hardware).toBeDisplayed();
    console.log('Hardware scan stage shown');
  });

  it('should advance to the use case entry stage', async () => {
    const next = await $(nextButton);
    await next.waitForExist({ timeout: 10000 });
    await next.click();
    await browser.pause(500);

    const useCase = await $(useCaseStage);
    await useCase.waitForExist({ timeout: 10000 });
    await expect(useCase).toBeDisplayed();
    console.log('Use case stage shown');
  });

  it('should close wizard', async () => {
    const closeButton = await $('[role="dialog"] button[aria-label="Close"]');
    await closeButton.waitForExist({ timeout: 10000 });
    await closeButton.click();
    await browser.pause(500);

    // Modal is gone; the library header remains.
    const heading = await $('h1*=Models');
    await heading.waitForExist({ timeout: 10000 });
    await expect(heading).toBeDisplayed();
    const wizardGone = await $(dialogHeading).isExisting();
    console.log('Wizard closed (modal gone):', !wizardGone);
    expect(wizardGone).toBe(false);
  });
});
