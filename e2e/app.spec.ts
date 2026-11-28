import { browser, $, expect } from '@wdio/globals';
import { waitForLanding, navigateTo } from './helpers';

describe('OpenLLM Studio E2E Tests', () => {
  it('should launch the application', async () => {
    await waitForLanding();
    const title = await browser.getTitle();
    expect(title).toBeTruthy();
    console.log('App title:', title);
  });

  it('should display the main interface', async () => {
    const body = await $('body');
    await body.waitForExist({ timeout: 5000 });
    expect(await body.isDisplayed()).toBe(true);
  });

  it('should display hardware information in settings', async () => {
    await navigateTo('settings');
    // Hardware details now live in the Performance tab and the section is
    // titled "Your hardware" (previously "Hardware Information").
    const performanceTab = await $('[data-testid="settings-tab-performance"]');
    await performanceTab.waitForExist({ timeout: 10000 });
    await performanceTab.click();

    const hardwareSection = await $('#hardware');
    await hardwareSection.waitForExist({ timeout: 10000 });
    await expect(hardwareSection).toBeDisplayed();
    await expect(await $('//*[@id="hardware"]//h2[contains(., "Your hardware")]')).toBeDisplayed();

    const text = await hardwareSection.getText();
    expect(text).toContain('System memory');
    console.log('Hardware info section found and displayed');
  });

  it('should navigate to model library', async () => {
    await navigateTo('library');
    const heading = await $('h1*=Models');
    await heading.waitForExist({ timeout: 10000 });
    console.log('Navigated to model library');
  });

  it('should handle settings page', async () => {
    await navigateTo('settings');
    const tabs = await $('[role="tablist"][aria-label="Settings sections"]');
    await tabs.waitForExist({ timeout: 10000 });
    await expect(tabs).toBeDisplayed();
    console.log('Opened settings page');
  });

  it('opens the Agent page from Project and Agent-session palette commands', async () => {
    await navigateTo('chat');

    // The browser harness boots with empty project/session lists, and the
    // agent reloads sessions whenever the workspace pin changes. Seed (and
    // re-seed) the palette-backed store so both command kinds are activatable.
    const seedPaletteRows = async () => {
      await browser.execute(async () => {
        const { useAppStore } = (await import('/src/store/appStore.ts')) as {
          useAppStore: { setState: (patch: Record<string, unknown>) => void };
        };
        useAppStore.setState({
          projects: [{ name: 'Palette project', workspace_root: '/workspace/palette-project' }],
          agentSessions: [{ id: 'palette-session', title: 'Palette session', modelName: 'llama3.2:3b' }],
        });
      });
    };

    const activateAndCheckAgent = async (label: string) => {
      await seedPaletteRows();
      await browser.keys(['Control', 'k']);
      const search = await $('[role="combobox"][aria-label="Search commands"]');
      await search.waitForExist({ timeout: 10000 });
      await search.setValue(label);
      const option = await $(`//*[@role="option"][contains(., "${label}")]`);
      await option.waitForExist({ timeout: 10000 });
      await option.click();
      const navAgent = await $('[data-testid="nav-coding"]');
      await browser.waitUntil(
        async () => (await navAgent.getAttribute('aria-current')) === 'page',
        { timeout: 10000 },
      );
      expect(await navAgent.getAttribute('aria-current')).toBe('page');
    };

    await activateAndCheckAgent('Palette project');
    await activateAndCheckAgent('Palette session');
  });
});
