import { browser, $, expect } from '@wdio/globals';
import { navigateTo } from './helpers';

describe('Hardware Detection Tests', () => {
  before(async () => {
    await navigateTo('settings');
  });

  it('should display the Hardware Information section', async () => {
    const section = await $('h3*=Hardware Information');
    await section.waitForExist({ timeout: 10000 });
    await expect(section).toBeDisplayed();
    console.log('Hardware Information section found');
  });

  it('should detect system RAM', async () => {
    // The stat-card label renders uppercase via CSS text-transform.
    const ram = await $('*=SYSTEM RAM');
    await ram.waitForExist({ timeout: 10000 });
    const ramText = await ram.getText();
    console.log('RAM detected:', ramText);
    expect(ramText).toBeTruthy();
  });

  it('should detect GPU and VRAM information', async () => {
    // Assert on the mock-backed values, which are unique and deterministic.
    const gpuValue = await $('*=Mock GPU');
    await gpuValue.waitForExist({ timeout: 10000 });
    const gpuText = await gpuValue.getText();
    console.log('GPU detected:', gpuText);
    expect(gpuText).toContain('Mock GPU');

    const vramValue = await $('*=16.0 GB');
    await vramValue.waitForExist({ timeout: 10000 });
    const vramText = await vramValue.getText();
    console.log('VRAM detected:', vramText);
    expect(vramText).toContain('16.0 GB');
  });
});
