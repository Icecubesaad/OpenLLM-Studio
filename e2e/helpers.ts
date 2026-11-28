import { browser, $ } from '@wdio/globals';

/**
 * Boot helpers for the wdio e2e suite.
 *
 * The app boots to a landing page ("Select a project to begin") and the
 * sidebar with nav-* buttons only appears after the user navigates into one of
 * the main pages. Specs should go through these helpers instead of assuming
 * the sidebar is visible from page load.
 *
 * App state persists across tests within one spec file (the SPA never
 * reloads), so every helper must tolerate being called when we are already
 * inside the app shell.
 */

/** True if the landing page CTA is present (i.e. we are on the landing page). */
export async function onLanding(timeout = 5000): Promise<boolean> {
  try {
    const cta = await $('[data-testid="chat-without-project"]');
    await cta.waitForExist({ timeout });
    return true;
  } catch {
    return false;
  }
}

/** True if the app shell sidebar is mounted. */
export async function inShell(timeout = 5000): Promise<boolean> {
  try {
    const nav = await $('[data-testid="nav-chat"]');
    await nav.waitForExist({ timeout });
    return true;
  } catch {
    return false;
  }
}

/**
 * Wait for the landing page to be interactive. On a cold Vite cache the boot
 * can take well over 15s, so the default is generous.
 */
export async function waitForLanding(timeout = 60000): Promise<void> {
  if (await inShell(1000)) return; // Already past the landing page.
  const chatCta = await $('[data-testid="chat-without-project"]');
  await chatCta.waitForExist({ timeout });
}

/**
 * Enter the app shell (sidebar appears) by clicking "Chat without a project",
 * then click the requested sidebar nav button. Safe to call when already
 * inside the shell.
 */
export async function navigateTo(
  page: 'chat' | 'library' | 'coding' | 'settings',
  timeout = 60000
): Promise<void> {
  await waitForLanding(timeout);

  if (!(await inShell(1000))) {
    const chatCta = await $('[data-testid="chat-without-project"]');
    await chatCta.click();
    // Sidebar appears; give it a beat to mount.
    await browser.pause(1000);
  }

  const nav = await $(`[data-testid="nav-${page}"]`);
  await nav.waitForExist({ timeout: 10000 });
  await nav.click();
  // Let the lazy-loaded page mount.
  await browser.pause(1500);
}

/** True if the element exists right now (safe guard for optional UI). */
export async function exists(selector: string): Promise<boolean> {
  return await $(selector).isExisting();
}
