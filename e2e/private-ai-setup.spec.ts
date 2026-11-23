import { browser, $, expect } from '@wdio/globals';
import { navigateTo } from './helpers';

/**
 * Golden path for the first-run "Set up Private AI" wizard.
 *
 * The shared wdio harness seeds the legacy onboarding flag and installs a
 * minimal Tauri bridge. This spec extends that bridge with the Private AI
 * commands and removes both flags on navigation, so each test walks the real
 * first-run sequence (legacy setup → skip → Private AI setup).
 */
async function bootFirstRun(): Promise<void> {
  await browser.addInitScript(() => {
    const w = window as unknown as Record<string, any>;
    const previous = w.__TAURI_INTERNALS__?.invoke as
      | ((cmd: string, args?: Record<string, unknown>) => Promise<unknown>)
      | undefined;
    const stamp = () => new Date().toISOString();
    w.__PAS_GATEWAY_ARGS__ = [];
    w.__OPENLLM_MOCK_CALLS__ = [];

    const handlers: Record<string, (args?: any) => unknown> = {
      db_vitals: () => ({
        ok: true, open_ms: 0, schema_ms: 0, write_ms: 0, total_ms: 0,
        journal_mode: 'mock', user_version: 0, agent_sessions: 0, agent_messages: 0, error: null,
      }),
      get_app_secrets: () => ({}),
      get_user_profile: () => ({ name: 'QA', email: 'qa@example.com' }),
      check_ollama_health: () => ({ version: 'qa-1' }),
      provider_chat: () => ({ choices: [{ message: { content: 'ready' } }] }),
      set_clipboard_text: () => undefined,
      discovery_scan: () => [{
        kind: 'ollama', name: 'Local runtime', base_url: 'http://127.0.0.1:11434',
        reachable: true, auth_hint: 'No credentials present',
      }],
      intake_create: (args) => {
        return {
          id: 'intake-1',
          owner: String(args?.owner ?? ''),
          use_case: String(args?.use_case ?? ''),
          data_class: String(args?.data_class ?? 'internal'),
          traffic: String(args?.traffic ?? 'low'),
          model_preference: String(args?.model_preference ?? 'local'),
          baseline_json: String(args?.baseline_json ?? '{}'),
          tier: null, status: 'submitted', decision_reason: null,
          review_json: null, sla_due_at: null,
          created_at: stamp(), updated_at: stamp(),
        };
      },
      intake_triage: () => ({
        id: 'intake-1', tier: 'tier1', status: 'approved',
        decision_reason: 'Auto-approved by policy: Tier 1 with public/internal data classification',
        review_json: '{"auto":true,"tier":"tier1"}', sla_due_at: stamp(),
        created_at: stamp(), updated_at: stamp(),
      }),
      intake_decide: (args) => ({
        id: String(args?.id ?? 'intake-1'), status: 'approved',
        decision_reason: 'Approved by reviewer', review_json: String(args?.review_json ?? '{}'),
        created_at: stamp(), updated_at: stamp(),
      }),
      deploy_bundle_generate: (args) => {
        const target = String(args?.target ?? 'helm');
        return {
          deployment_id: 'deploy-qa-1', directory: '/qa/bundle', target,
          manifest_path: '/qa/bundle/manifest.json',
          files: [{ path: '/qa/bundle/manifest.json', sha256: 'abc123def456', bytes: 1024 }],
        };
      },
      gateway_create_client_key: (args) => {
        // Keep the full argument record so the spec can assert the approval
        // artifact travels with production key creation.
        (w.__PAS_GATEWAY_ARGS__ as unknown[]).push(args ?? {});
        return {
          id: `key-${Date.now()}`, name: String(args?.name ?? 'qa-key'),
          key: `qa-${Math.random().toString(36).slice(2, 12)}`,
          scopes: Array.isArray(args?.scopes) ? args.scopes : ['inference:chat'],
          token_budget: args?.token_budget ?? null,
          rate_limit_per_min: args?.rate_limit_per_min ?? null,
          created_at: stamp(),
        };
      },
      generate_compliance_passport: () => JSON.stringify({
        generated_at: stamp(), product: { name: 'OpenLLM Studio' },
        signature: 'qa-signature-abcdefghijklmnop', verification: {},
      }),
      verify_passport_json: () => ({ valid: true, signature_valid: true, chain_valid: true, reasons: [] }),
      export_signed_receipts: () => '{"events":[]}',
    };

    if (!w.__TAURI_INTERNALS__) {
      w.__TAURI_INTERNALS__ = {
        transformCallback: (cb: unknown) => (typeof cb === 'function' ? 1 : String(cb)),
        unregisterCallback: () => undefined,
        convertFileSrc: (src: string) => src,
      };
    }
    w.__TAURI_INTERNALS__.invoke = async (cmd: string, args?: Record<string, unknown>) => {
      if (handlers[cmd]) return handlers[cmd](args);
      if (previous) return previous(cmd, args);
      return undefined;
    };

    localStorage.removeItem('openllm-onboarding-v1');
    localStorage.removeItem('openllm-private-setup-v1');
  });

  await browser.url('/', { wait: 'none' });
  const legacySkip = await $('//button[contains(., "Skip setup")]');
  await legacySkip.waitForExist({ timeout: 60000 });
  await legacySkip.click();
  const wizard = await $('[data-testid="private-ai-setup"]');
  await wizard.waitForExist({ timeout: 30000 });
}

describe('Private AI setup wizard', () => {
  it('walks all seven stages and writes the done flag', async () => {
    await bootFirstRun();

    // 1 — Environment.
    await expect(await $('[data-testid="pas-env-machine"]')).toBeExisting();
    await (await $('[data-testid="pas-endpoints"]')).waitForExist({ timeout: 15000 });
    await expect(await $('[aria-valuenow="1"]')).toBeExisting();
    await (await $('[data-testid="pas-next"]')).click();

    // 2 — Intake. Smart defaults are present; only owner/workflow need input.
    await (await $('[data-testid="pas-intake-owner"]')).waitForExist({ timeout: 15000 });
    // Hints/errors are generated with an id and linked via aria-describedby.
    const owner = await $('[data-testid="pas-intake-owner"]');
    const describedBy = await owner.getAttribute('aria-describedby');
    expect(describedBy).toBeTruthy();
    await expect(await $(`[id="${describedBy}"]`)).toBeExisting();
    await owner.setValue('qa@example.com');
    await (await $('[data-testid="pas-intake-workflow"]')).setValue('Draft replies from internal runbooks');
    await (await $('[data-testid="pas-next"]')).click();

    // 3 — Policy decision artifact.
    await (await $('[data-testid="pas-triage-tier"]')).waitForExist({ timeout: 15000 });
    const tierText = await (await $('[data-testid="pas-triage-tier"]')).getText();
    expect(tierText).toContain('Tier 1');
    expect(tierText).toContain('5 business days');
    await (await $('[data-testid="pas-next"]')).click();

    // 4 — Sandbox key, shown once.
    await (await $('[data-testid="pas-create-sandbox-key"]')).click();
    await (await $('[data-testid="pas-sandbox-key"]')).waitForExist({ timeout: 15000 });
    expect((await (await $('[data-testid="pas-sandbox-key"]')).getText()).length).toBeGreaterThan(0);
    await (await $('[data-testid="pas-next"]')).click();

    // 5 — Health + tagged test call.
    await (await $('[data-testid="pas-test-call"]')).waitForExist({ timeout: 15000 });
    await browser.waitUntil(
      async () => await (await $('[data-testid="pas-test-call"]')).isEnabled(),
      { timeout: 15000 },
    );
    await (await $('[data-testid="pas-test-call"]')).click();
    await browser.waitUntil(
      async () => (await $('body').getText()).includes('Test call succeeded'),
      { timeout: 15000 },
    );
    await (await $('[data-testid="pas-next"]')).click();

    // 6 — Bundle + production key.
    await (await $('[data-testid="pas-generate-bundle"]')).click();
    await (await $('[data-testid="pas-bundle-path"]')).waitForExist({ timeout: 15000 });
    await (await $('[data-testid="pas-create-prod-key"]')).click();
    await (await $('[data-testid="pas-prod-key"]')).waitForExist({ timeout: 15000 });
    // The production key must carry the approval artifact from RiskTierStep.
    const prodArgs = await browser.execute(() => {
      const w = window as unknown as Record<string, any>;
      const calls = w.__OPENLLM_MOCK_CALLS__ as Array<{ cmd: string; args: Record<string, unknown> }> | undefined;
      const keyCalls = (calls ?? []).filter((c) => c.cmd === 'gateway_create_client_key');
      return keyCalls[keyCalls.length - 1]?.args;
    });
    console.log('PAS_DEBUG', JSON.stringify(await browser.execute(() => {
      const w = window as any;
      return {
        has: '__PAS_GATEWAY_ARGS__' in w,
        len: w.__PAS_GATEWAY_ARGS__?.length,
        keys: Object.keys(w).filter((k) => k.includes('PAS')),
      };
    })));
    console.log('PAS_PROD_ARGS', JSON.stringify(prodArgs));
    // The intake id is generated by the mock backend; assert the production key
    // carries exactly the id that the intake step created.
    const createdIntakeId = await browser.execute(() => {
      const w = window as unknown as Record<string, any>;
      const calls = w.__OPENLLM_MOCK_CALLS__ as Array<{ cmd: string; result?: { id?: string } }> | undefined;
      const create = (calls ?? []).filter((c) => c.cmd === 'intake_create').pop();
      return create?.result?.id;
    });
    expect(prodArgs?.intake_id).toBe(createdIntakeId);
    expect(typeof prodArgs?.approval_json).toBe('string');
    const approval = JSON.parse(String(prodArgs?.approval_json ?? '{}'));
    expect(approval.tier).toBe('tier1');
    expect(approval.status).toBe('approved');
    expect(approval.review_target).toBe('5 business days');
    expect(prodArgs?.namespace).toBe('private-prod/qa@example.com');
    expect(prodArgs?.retention_days).toBe(90);
    await expect(await $('[data-testid="pas-prod-receipt"]')).toBeExisting();
    await (await $('[data-testid="pas-next"]')).click();

    // 7 — Signed receipt, tamper test, completion.
    await (await $('[data-testid="pas-receipt-signature"]')).waitForExist({ timeout: 15000 });
    await (await $('[data-testid="pas-tamper-test"]')).click();
    await (await $('[data-testid="pas-tamper-result"]')).waitForExist({ timeout: 15000 });
    await (await $('[data-testid="pas-finish"]')).click();
    await (await $('[data-testid="private-ai-setup"]')).waitForExist({ timeout: 5000, reverse: true });

    const flag = await browser.execute(() => localStorage.getItem('openllm-private-setup-v1'));
    expect(flag).toBe('done');
  });

  it('skips every stage and records the skipped flag', async () => {
    await bootFirstRun();
    await (await $('[data-testid="pas-skip"]')).click();
    await (await $('[data-testid="private-ai-setup"]')).waitForExist({ timeout: 5000, reverse: true });
    const flag = await browser.execute(() => localStorage.getItem('openllm-private-setup-v1'));
    expect(flag).toBe('skipped');
  });

  it('pauses on Escape without losing the wizard, and can be reopened after skipping', async () => {
    await bootFirstRun();

    // Escape pauses — it must not write a flag or dismiss the golden path.
    await browser.keys('Escape');
    await expect(await $('[data-testid="pas-resume"]')).toBeExisting();
    expect(await browser.execute(() => localStorage.getItem('openllm-private-setup-v1'))).toBeNull();
    await (await $('[data-testid="pas-resume"]')).click();
    await expect(await $('[data-testid="private-ai-setup"]')).toBeExisting();

    // Skipping is explicit and reversible from the in-app entry point.
    await (await $('[data-testid="pas-skip"]')).click();
    await (await $('[data-testid="private-ai-setup"]')).waitForExist({ timeout: 5000, reverse: true });
    await expect(await $('[data-testid="pas-reopen"]')).toBeExisting();
    await (await $('[data-testid="pas-reopen"]')).click();
    await expect(await $('[data-testid="private-ai-setup"]')).toBeExisting();
    expect(await browser.execute(() => localStorage.getItem('openllm-private-setup-v1'))).toBeNull();
  });

  it('reopens from Settings after a skipped setup survives a reload', async () => {
    await bootFirstRun();
    await (await $('[data-testid="pas-skip"]')).click();
    await (await $('[data-testid="private-ai-setup"]')).waitForExist({ timeout: 5000, reverse: true });
    expect(await browser.execute(() => localStorage.getItem('openllm-private-setup-v1'))).toBe('skipped');

    // bootFirstRun clears both flags on every load. This later init script
    // seeds a returning-user state only when the marker is set, so other
    // specs in the session are unaffected.
    await browser.addInitScript(() => {
      try {
        if (sessionStorage.getItem('pas-e2e-returning') !== '1') return;
        localStorage.setItem('openllm-onboarding-v1', 'done');
        localStorage.setItem('openllm-private-setup-v1', 'skipped');
      } catch {
        // localStorage unavailable — nothing to seed.
      }
    });
    await browser.execute(() => sessionStorage.setItem('pas-e2e-returning', '1'));
    await browser.url('/', { wait: 'none' });

    // A skipped flag alone must not re-open the wizard on a cold load.
    await (await $('[data-testid="chat-without-project"]')).waitForExist({ timeout: 60000 });
    await expect(await $('[data-testid="private-ai-setup"]')).not.toBeExisting();

    await navigateTo('settings');
    await (await $('[data-testid="settings-tab-team"]')).click();
    const reopen = await $('[data-testid="settings-reopen-private-ai-setup"]');
    await reopen.waitForExist({ timeout: 15000 });
    await expect(reopen).toHaveText('Reopen private AI setup');
    await reopen.click();

    await (await $('[data-testid="private-ai-setup"]')).waitForExist({ timeout: 15000 });
    expect(await browser.execute(() => localStorage.getItem('openllm-private-setup-v1'))).toBeNull();
    await browser.execute(() => sessionStorage.removeItem('pas-e2e-returning'));
  });
});
