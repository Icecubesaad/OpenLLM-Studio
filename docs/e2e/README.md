# E2E Testing for OpenLLM Studio

## What this suite actually is

The E2E suite is **WebdriverIO 9 + Mocha driving the React app in headless Chrome**. It does **not** build or launch a Tauri binary, and there is no Rust backend behind it.

`wdio.conf.ts` does all the setup:

- **`onPrepare`** frees port `5199`, spawns the Vite dev server directly from `node_modules/.bin` with `--strictPort`, waits for it to answer, and warms the module transform cache.
- **`before`** calls `browser.addInitScript(...)` to install a mocked `window.__TAURI_INTERNALS__` (plus `__TAURI_EVENT_PLUGIN_INTERNALS__`) *before* app code runs. IPC commands such as `list_models`, `detect_hardware`, `get_settings`, and chat/session calls return deterministic fixtures. It also navigates to `/` with `wait: 'none'`.
- **`onComplete`** kills the Vite process tree.

Consequences:

- No `build:tauri` step, no Tauri WebDriver, no app-binary path to configure.
- Native-only behaviour (real RAM/VRAM detection, real downloads, real filesystem access) is **not** covered here — the mocked IPC returns canned data for those commands.
- Tests assert UI behaviour: navigation, forms, tablists, dialogs, rendered states.

## Running the suite

E2E is **manual-only** — it is not part of CI. Install dependencies once (`npm ci`), then run:

```bash
npm run test:e2e
```

That single command is all that is needed: it starts and stops Vite itself and launches headless Chrome. The suite uses `maxInstances: 1`, so specs run sequentially. Mocha's per-test timeout is 120s and WebdriverIO's element wait timeout is 10s to absorb cold Vite transforms.

## The onboarding localStorage seed

App.tsx shows the first-run onboarding overlay whenever the DB path resolves and the "done" flag is unset. A fresh Chrome profile starts with empty localStorage, so that overlay would mount over the landing page and intercept clicks on the "Chat without a project" CTA used by `navigateTo()`.

To avoid that, the init script in `wdio.conf.ts` seeds the same flag the app writes in `markOnboardingDone()`:

```ts
localStorage.setItem('openllm-onboarding-v1', 'done');
```

Every spec therefore assumes **post-onboarding** state. Do not remove this seed when adding specs, and do not write specs that depend on the first-run flow without accounting for it.

## Spec files (12)

| File | Covers |
| --- | --- |
| `app.spec.ts` | App boot and basic navigation |
| `chat.spec.ts` | Chat interface |
| `chat-agentic-regression.spec.ts` | Chat + agentic coding regressions |
| `conversation.spec.ts` | Conversation management |
| `enterprise.spec.ts` | Enterprise / ADOPT surfaces and team-admin tabs |
| `hardware.spec.ts` | Hardware detection UI (mocked values) |
| `model-download.spec.ts` | Model library |
| `model-operations.spec.ts` | Model operations |
| `onboarding.spec.ts` | Boot flow and settings hardware view |
| `session-load.spec.ts` | Agentic tab session load |
| `settings.spec.ts` | Settings page |
| `wizard.spec.ts` | Model wizard |

`e2e/helpers.ts` holds shared boot helpers. The app boots to a landing page; the sidebar only appears after clicking "Chat without a project". Use `navigateTo('chat' | 'library' | 'coding' | 'settings')` rather than assuming the shell is present. Note that the SPA is never reloaded between tests in one spec file, so state persists — helpers must tolerate being called from inside the shell.

## Adding or editing tests

Prefer stable `data-testid` selectors over text or deep CSS paths. Add the attribute to the component when one is missing:

```tsx
<div data-testid="hardware-info">
  <span data-testid="ram-info">System memory: 32 GB</span>
</div>
```

A minimal spec using the shared helpers:

```typescript
import { browser, $, expect } from '@wdio/globals';
import { navigateTo } from './helpers';

describe('My Feature', () => {
  it('renders after navigating in', async () => {
    await navigateTo('settings');
    const el = await $('[data-testid="my-element"]');
    await el.waitForExist();
    await expect(el).toBeDisplayed();
  });
});
```

If a page calls an IPC command that the mock does not handle yet, add a handler to the `handlers` map in the `before` hook of `wdio.conf.ts` (unknown commands otherwise return `[]`/`{}` by default, which can hide bugs).

## Configuration and troubleshooting

Edit `wdio.conf.ts` for timeouts, log level, reporters, capabilities, and the Vite port (`5199`).

- **Port 5199 busy:** `onPrepare` kills a stale listener before spawning Vite. If it still reports the port is occupied, stop the leftover process manually.
- **Elements not found:** make sure you entered the shell through `navigateTo()`/`waitForLanding()`; the sidebar is not present on the landing page. Add a `data-testid` instead of relying on transient copy.
- **Slow first load:** the init script boots Vite and warms key modules up front, and timeouts are generous. A genuinely cold disk can still exceed the default wait — prefer `waitForExist` over fixed `browser.pause` calls.
- **Unexpected "empty" data:** check the mocked `handlers` in `wdio.conf.ts`. Real downloads, model files, and hardware are never present.
