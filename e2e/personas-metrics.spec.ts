import { browser, $, $$, expect } from '@wdio/globals';
import { navigateTo } from './helpers';

/**
 * E2E for the persona views and the four-family metrics dashboard.
 *
 * Runs against the browser build with the harness Tauri mock. All command
 * responses below are deterministic and local — no backend or network is used.
 * The suite proves UI wiring, role gating, keyboard behaviour and honest
 * empty/error states; it does not claim to prove infrastructure.
 */
type Errors = string[];

async function recordedErrors(): Promise<Errors> {
  return await browser.execute(() => {
    const w = window as unknown as { __E2E_CONSOLE_ERRORS__?: string[] };
    return w.__E2E_CONSOLE_ERRORS__ ?? [];
  });
}

async function labelsOf(selector: string): Promise<string[]> {
  const elements = await $$(selector);
  const labels: string[] = [];
  for (const element of elements) labels.push((await element.getText()).trim());
  return labels;
}

async function focusedPersonaTab(): Promise<string | null> {
  return await browser.execute(() => {
    const active = document.activeElement as HTMLElement | null;
    return active?.getAttribute('data-testid') ?? null;
  });
}

async function setRole(role: string, permissions: string[]): Promise<void> {
  await browser.execute((nextRole, nextPermissions) => {
    const w = window as unknown as Record<string, unknown>;
    w.__PM_ROLE__ = nextRole;
    w.__PM_PERMISSIONS__ = nextPermissions;
  }, role, permissions);
}

describe('Personas & four-family metrics', () => {
  before(async () => {
    await browser.execute(() => {
      const w = window as unknown as Record<string, unknown>;
      w.__E2E_CONSOLE_ERRORS__ = [];
      const originalError = console.error.bind(console);
      console.error = (...args: unknown[]) => {
        (w.__E2E_CONSOLE_ERRORS__ as string[]).push(args.map((arg) => String(arg)).join(' '));
        originalError(...args);
      };
      window.addEventListener('unhandledrejection', (event) =>
        (w.__E2E_CONSOLE_ERRORS__ as string[]).push(`unhandled rejection: ${String((event as PromiseRejectionEvent).reason)}`));
    });

    // Boot through the normal flow first, then switch the IPC shim onto the
    // patched Tauri internals mock (same order as the enterprise spec).
    await navigateTo('settings');
    await browser.execute(() => {
      const w = window as unknown as { isTauri?: boolean };
      w.isTauri = true;
    });

    await browser.execute(() => {
      const w = window as unknown as Record<string, unknown>;
      w.__PM_ROLE__ = 'owner';
      w.__PM_PERMISSIONS__ = [
        'audit:read', 'compliance:export', 'seat:manage',
        'fleet:read', 'gateway:key_manage', 'access:read',
      ];
      w.__PM_FAIL_USAGE__ = false;

      const internals = (w.__TAURI_INTERNALS__ as { invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown> });
      const originalInvoke = internals.invoke;
      const now = new Date().toISOString();

      const responses: Record<string, unknown> = {
        // Team admin is plan-gated; the harness default for `get` is `{}`.
        get_license_info: {
          tier: 'Team', email: 'e2e@example.com',
          activated_at: Math.floor(Date.now() / 1000) - 3600,
          expires_at: null, offline_until: null, seat_limit: 25,
        },
        rbac_my_permissions: undefined, // computed below so gating tests can change it
        verify_audit_chain: { checked: 12, valid: true, signature_valid: true, failed_indexes: [], root_hash: 'root-1234567890' },
        get_enforced_restrictions: { disabled_features: ['external-models'], model_host: null, force_local_only: true },
        get_usage_stats: { total_completions: 42, total_prompt_tokens: 1000, total_completion_tokens: 500, total_tokens: 1500, total_duration_ms: 60000, total_cost_cents: 3.5 },
        get_usage_by_member: [{ user_id: 'dev@example.com', completions: 42, total_tokens: 1500, total_cost_cents: 3.5, last_active: now }],
        gpu_pool_stats: { node_count: 2, healthy_nodes: 2, total_vram_gb: 48, scheduled_jobs: 1, usage_events: 9, total_tokens: 1500, total_seconds: 600, chargeback: [] },
        get_cluster_metrics: [],
        get_team_host_status: { running: true, addr: '127.0.0.1', port: 9876 },
        gateway_list_client_keys: [{ id: 'key-1', name: 'sandbox-dev', key_prefix: 'sk_sbx', scopes: ['inference:chat'], token_budget: 1000, tokens_used: 120, rate_limit_per_min: 10, created_at: now, revoked_at: null }],
        gateway_usage: { total_tokens_used: 120, keys: [] },
        evidence_template_list: [{ id: 'tpl-1', name: 'SOC 2 baseline', sections_json: '[]', created_by: 'owner@example.com', created_at: now }],
        evidence_template_selected: null,
        evidence_scheduled_list: [{ id: 'sched-1', format: 'json', interval_hours: 168, recipient: 'grc@example.com', enabled: 1, created_by: 'owner@example.com', created_at: now }],
        evidence_retention_policy: { months: 6, legal_hold: false, updated_at: now, updated_by: 'owner@example.com' },
        list_team_members: [{ id: 'm1', email: 'owner@example.com', name: 'Owner', role: 'admin', status: 'active' }],
        check_sso_enforcement: { enforced: true, has_valid_session: true, satisfied: true, reason: '' },
        get_sso_config: { provider_type: 'oidc', provider_name: 'Acme IdP', issuer_url: '', client_id: '', client_secret: null, redirect_uri: '', scopes: [], group_tier_mapping: {}, enforce_sso: true },
        scim_status: { enabled: true, endpoint: 'https://scim.example.com', last_sync_at: now, last_error: null },
        access_review_list: [],
        jit_list: [],
        nhi_list: [{ id: 'nhi-1', name: 'billing-agent', owner: 'finance@example.com', purpose: 'Reconcile invoices', expires_at: '2026-12-31T00:00:00Z', status: 'active', created_at: now, revoked_at: null }],
        provider_list: [{ id: 'local-llama', kind: 'local', kind_label: 'Local / on-prem', data_class: 'confidential', model: 'llama3.2:3b' }],
        discovery_scan: { scanned_at: now, endpoints: [] },
        fleet_task_stats: { queued: 0, running: 0, completed: 0, failed: 0, cancelled: 0, total: 0 },
        fleet_list_tasks: [],
        intake_list: [],
        starter_kit_list: [{ id: 'kit-1', name: 'Clinical docs', vertical: 'Healthcare', description: 'Local drafting.', models: [], mcp_servers: [], policy: {}, compliance_controls: [] }],
      };

      internals.invoke = async (cmd: string, args?: Record<string, unknown>) => {
        if (cmd === 'rbac_my_permissions') {
          return {
            role: w.__PM_ROLE__,
            permissions: w.__PM_PERMISSIONS__,
            actor: { email: 'owner@example.com', role: w.__PM_ROLE__, source: 'e2e' },
            enforce_sso: false,
          };
        }
        if (cmd === 'get_usage_stats' && w.__PM_FAIL_USAGE__) {
          throw new Error('usage API gated');
        }
        if (cmd in responses) return responses[cmd];
        return originalInvoke(cmd, args);
      };
    });
  });

  after(async () => {
    await browser.execute(() => {
      const w = window as unknown as { isTauri?: boolean };
      w.isTauri = false;
    });
  });

  it('exposes Metrics and Persona sub-sections under Settings → Team & Enterprise', async () => {
    const teamTab = await $('[data-testid="settings-tab-team"]');
    await teamTab.waitForExist({ timeout: 10000 });
    await teamTab.click();

    const labels = await labelsOf('[aria-label="ADOPT tool sections"] button');
    expect(labels).toContain('Metrics');
    expect(labels).toContain('Persona');

    const metricsTab = await $('[data-testid="adopt-tab-metrics"]');
    await metricsTab.click();
    await (await $('#metrics-title')).waitForExist({ timeout: 10000 });
    for (const heading of ['Adoption', 'Governance', 'Cost / ROI', 'Operations']) {
      await (await $(`//*[@id="adopt-panel"]//h3[contains(., "${heading}")]`)).waitForExist({ timeout: 10000 });
    }

    const personaTab = await $('[data-testid="adopt-tab-persona"]');
    await personaTab.waitForExist({ timeout: 10000 });
    await personaTab.click();
    await (await $('#persona-panel')).waitForExist({ timeout: 10000 });
    expect(await (await $('[data-testid="persona-tab-ciso"]')).getText()).toBe('CISO');
  });

  it('exposes Metrics and Personas tabs on the Team admin page', async () => {
    const teamNav = await $('[data-testid="nav-team"]');
    await teamNav.waitForExist({ timeout: 10000 });
    await teamNav.click();
    await (await $('[role="tablist"][aria-label="Team admin sections"]')).waitForExist({ timeout: 15000 });

    // The admin sidebar scrolls: getText() returns '' for tabs below the
    // viewport, so read the rendered textContent for this full-list check.
    const labels = await browser.execute(() =>
      Array.from(document.querySelectorAll('[aria-label="Team admin sections"] button'))
        .map((button) => button.textContent?.trim() ?? '')
    );
    expect(labels).toContain('Metrics');
    expect(labels).toContain('Personas');
    for (const label of ['Dashboard', 'Members', 'Receipts', 'Host and policy']) {
      expect(labels).toContain(label);
    }

    await (await $('[data-testid="admin-tab-metrics"]')).click();
    await (await $('#metrics-title')).waitForExist({ timeout: 10000 });
    await (await $('[data-testid="admin-tab-personas"]')).click();
    await (await $('[data-testid="persona-panel"]')).waitForExist({ timeout: 10000 });
  });

  it('keeps a stable tabpanel and moves focus with the arrow keys', async () => {
    await (await $('[data-testid="admin-tab-personas"]')).click();
    const ciso = await $('[data-testid="persona-tab-ciso"]');
    await ciso.waitForExist({ timeout: 10000 });
    await ciso.click();

    expect(await focusedPersonaTab()).toBe('persona-tab-ciso');
    await browser.keys('ArrowRight');
    await browser.waitUntil(async () => await focusedPersonaTab() === 'persona-tab-grc', { timeout: 10000 });
    await browser.keys('End');
    await browser.waitUntil(async () => await focusedPersonaTab() === 'persona-tab-agent', { timeout: 10000 });
    await browser.keys('Home');
    await browser.waitUntil(async () => await focusedPersonaTab() === 'persona-tab-ciso', { timeout: 10000 });

    const panel = await $('[data-testid="persona-panel"]');
    expect(await panel.getAttribute('role')).toBe('tabpanel');
    expect(await panel.getAttribute('aria-labelledby')).toBe('persona-tab-ciso');
  });

  it('hides gated personas for a viewer role', async () => {
    await setRole('viewer', ['audit:read', 'fleet:task_read']);
    // Remount the switcher so it re-reads RBAC permissions.
    await (await $('[data-testid="admin-tab-metrics"]')).click();
    await (await $('[data-testid="admin-tab-personas"]')).click();

    await (await $('[data-testid="persona-tab-ciso"]')).waitForExist({ timeout: 10000 });
    expect(await (await $('[data-testid="persona-tab-business"]')).isExisting()).toBe(true);
    expect(await (await $('[data-testid="persona-tab-platform"]')).isExisting()).toBe(true);
    expect(await (await $('[data-testid="persona-tab-grc"]')).isExisting()).toBe(false);
    expect(await (await $('[data-testid="persona-tab-it-admin"]')).isExisting()).toBe(false);
    expect(await (await $('[data-testid="persona-tab-agent"]')).isExisting()).toBe(false);
    await setRole('owner', ['audit:read', 'compliance:export', 'seat:manage', 'fleet:read', 'gateway:key_manage', 'access:read']);
  });

  it('labels research targets and leaves unsourced metrics unmeasured', async () => {
    await (await $('[data-testid="admin-tab-metrics"]')).click();
    await (await $('#metrics-title')).waitForExist({ timeout: 10000 });

    const headers = await labelsOf('#adopt-panel th, #admin-panel th');
    expect(headers.some((header) => header === '2026 research target — not your value')).toBe(true);
    expect(headers).toContain('Your value');

    const unmeasured = await $$('//*[contains(., "Not measured yet")]');
    expect(unmeasured.length).toBeGreaterThan(5);
    expect(await (await $('//*[contains(., "no rows")]')).isExisting()).toBe(true);
    // WAU is a research target only; no percentage is presented as a value.
    expect(await (await $('//*[contains(., "70% of provisioned seats")]')).isExisting()).toBe(true);
  });

  it('shows a real error state when a metrics source fails', async () => {
    await browser.execute(() => {
      (window as unknown as Record<string, unknown>).__PM_FAIL_USAGE__ = true;
    });
    const refresh = await $('//*[@id="admin-panel"]//button[contains(., "Refresh")]');
    await refresh.waitForExist({ timeout: 10000 });
    await refresh.click();
    const unavailable = await $('//*[@id="admin-panel"]//*[contains(., "Unavailable")]');
    await unavailable.waitForExist({ timeout: 10000 });
    expect(await unavailable.getText()).toContain('usage API gated');
    await browser.execute(() => {
      (window as unknown as Record<string, unknown>).__PM_FAIL_USAGE__ = false;
    });
  });

  it('records no console errors from the persona and metrics surfaces', async () => {
    const errors = await recordedErrors();
    expect(errors).toEqual([]);
  });
});
