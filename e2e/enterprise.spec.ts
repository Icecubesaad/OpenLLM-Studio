import { browser, $, $$, expect } from '@wdio/globals';
import { navigateTo } from './helpers';

/**
 * E2E coverage for the ADOPT enterprise surfaces wired into Settings →
 * Team & Enterprise and the Team admin page.
 *
 * The suite runs against the browser build, so all backend calls go through
 * the `window.__TAURI_INTERNALS__` mock installed in wdio.conf.ts. This spec
 * extends that mock with deterministic command responses (no real network),
 * patches the one localhost gateway health probe so it cannot leak a request,
 * and records console errors from the views it visits.
 */

type Errors = string[];

interface TauriInternals {
  invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
}

async function recordedErrors(): Promise<Errors> {
  return await browser.execute(() => {
    const w = window as unknown as { __E2E_CONSOLE_ERRORS__?: string[] };
    return w.__E2E_CONSOLE_ERRORS__ ?? [];
  });
}

async function labelsOf(selector: string): Promise<string[]> {
  const elements = await $$(selector);
  const labels: string[] = [];
  for (const element of elements) {
    labels.push((await element.getText()).trim());
  }
  return labels;
}

/** Read rendered text even when an element sits below the visible viewport. */
async function textOf(selector: string): Promise<string> {
  return await browser.execute((sel) => document.querySelector(sel)?.textContent?.trim() ?? '', selector);
}

/** Click a control that the certified layout places outside the scrollport. */
async function clickDom(selector: string): Promise<void> {
  await browser.execute((sel) => {
    const element = document.querySelector(sel) as HTMLElement | null;
    if (!element) throw new Error(`Missing element: ${sel}`);
    element.click();
  }, selector);
}

function panelHeading(id: string, text: string): string {
  return `//*[@id="${id}"]//h2[contains(., "${text}")]`;
}

function panelButton(id: string, text: string): string {
  return `//*[@id="${id}"]//button[contains(., "${text}")]`;
}

function adoptNav(text: string): string {
  return `//*[@aria-label="ADOPT tool sections"]//button[contains(., "${text}")]`;
}

/** Return the Settings content pane to the top so the next test's tab click
 *  cannot land underneath the fixed title-bar overlay. */
async function scrollSettingsTop(): Promise<void> {
  await browser.execute(() => {
    document.querySelector('#settings-panel')?.scrollTo({ top: 0 });
  });
}

/** Make a mocked backend command reject (or restore it) for an error-state test. */
async function setInvokeFailure(cmd: string, message: string | null): Promise<void> {
  await browser.execute((command, failure) => {
    const w = window as unknown as { __E2E_INVOKE_OVERRIDES__?: Record<string, string> };
    if (!w.__E2E_INVOKE_OVERRIDES__) w.__E2E_INVOKE_OVERRIDES__ = {};
    if (failure) w.__E2E_INVOKE_OVERRIDES__[command] = failure;
    else delete w.__E2E_INVOKE_OVERRIDES__[command];
  }, cmd, message);
}

/** Deterministic starter kits (mirrors Rust `starter_kits::list_kits`, snake_case). */
const STARTER_KITS = [
  {
    id: 'healthcare-clinical-documentation',
    name: 'Clinical documentation',
    vertical: 'Healthcare',
    description: 'Draft and code clinical notes from local transcripts. Keep PHI on the device.',
    models: ['Llama-3.1-8B-Instruct-Q4_K_M.gguf'],
    mcp_servers: ['filesystem-readonly', 'local-transcription'],
    policy: { data_classification: 'phi', force_local_only: true },
    compliance_controls: [
      'BAA executed with any provider that touches PHI',
      'Audit logging enabled for every note generation and export',
    ],
  },
  {
    id: 'legal-contract-review',
    name: 'Contract review',
    vertical: 'Legal',
    description: 'First-pass clause extraction with privileged material kept inside the firm.',
    models: ['Mistral-Nemo-12B-Instruct-Q4_K_M.gguf'],
    mcp_servers: ['filesystem-readonly', 'local-document-parser'],
    policy: { data_classification: 'privileged', force_local_only: true },
    compliance_controls: [
      'Attorney-client privilege preservation reviewed by counsel',
      'Human approval recorded before any redline is issued',
    ],
  },
];

/** data-testid of the ADOPT tab that currently owns DOM focus. */
async function focusedAdoptTab(): Promise<string | null> {
  return await browser.execute(() => {
    const active = document.activeElement as HTMLElement | null;
    return active?.getAttribute('data-testid') ?? null;
  });
}

/** Hold a command unresolved so a loading state can be asserted. */
async function holdInvoke(cmd: string): Promise<void> {
  await browser.execute((command) => {
    const w = window as unknown as { __E2E_PENDING_COMMANDS__?: Set<string> };
    w.__E2E_PENDING_COMMANDS__?.add(command);
  }, cmd);
}

async function releaseHeldInvoke(cmd: string): Promise<void> {
  await browser.execute((command) => {
    const w = window as unknown as { __E2E_PENDING_COMMANDS__?: Set<string> };
    w.__E2E_PENDING_COMMANDS__?.delete(command);
  }, cmd);
}

async function resolveInvoke(cmd: string, value: unknown): Promise<void> {
  await browser.execute((command, result) => {
    const w = window as unknown as { __E2E_RESOLVE_INVOKE__?: (c: string, v: unknown) => void };
    w.__E2E_RESOLVE_INVOKE__?.(command, result);
  }, cmd, value);
}

/** Force a command to return a fixed value (bypassing the normal handler). */
async function setInvokeResult(cmd: string, value: unknown): Promise<void> {
  await browser.execute((command, result) => {
    const w = window as unknown as { __E2E_INVOKE_RESULTS__?: Record<string, unknown> };
    if (!w.__E2E_INVOKE_RESULTS__) w.__E2E_INVOKE_RESULTS__ = {};
    w.__E2E_INVOKE_RESULTS__[command] = result;
  }, cmd, value);
}

async function clearInvokeResult(cmd: string): Promise<void> {
  await browser.execute((command) => {
    const w = window as unknown as { __E2E_INVOKE_RESULTS__?: Record<string, unknown> };
    if (w.__E2E_INVOKE_RESULTS__) delete w.__E2E_INVOKE_RESULTS__[command];
  }, cmd);
}

describe('Enterprise / ADOPT surfaces', () => {
  before(async () => {
    // Collect console errors and unhandled failures across the whole spec.
    await browser.execute(() => {
      const w = window as unknown as { __E2E_CONSOLE_ERRORS__?: string[] };
      w.__E2E_CONSOLE_ERRORS__ = [];
      const push = (message: string) => w.__E2E_CONSOLE_ERRORS__?.push(message);
      const originalError = console.error.bind(console);
      console.error = (...args: unknown[]) => {
        push(args.map((arg) => String(arg)).join(' '));
        originalError(...args);
      };
      window.addEventListener('error', (event) => push(`window error: ${(event as ErrorEvent).message}`));
      window.addEventListener('unhandledrejection', (event) =>
        push(`unhandled rejection: ${String((event as PromiseRejectionEvent).reason)}`));
    });

    // The health dashboard probes the local gateway with fetch(). Answer that
    // one URL locally so this spec never makes a real network request.
    await browser.execute(() => {
      const w = window as unknown as { __E2E_ORIGINAL_FETCH__?: typeof fetch };
      const original = window.fetch.bind(window);
      w.__E2E_ORIGINAL_FETCH__ = original;
      window.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        if (/\/v1\/health(?:\?|$)/.test(url)) {
          return Promise.resolve(new Response(JSON.stringify({ status: 'ok' }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }));
        }
        return original(input, init);
      }) as typeof fetch;
    });

    // Boot the app normally first — flipping `isTauri` before boot sends the
    // landing flow down the native path, which cannot start in this harness.
    await navigateTo('settings');

    // `tauriInvoke` routes to the in-app browser mock unless `window.isTauri`
    // is set. Flip it now so enterpriseIpc commands (fleet, RBAC, gateway)
    // reach the patched Tauri internals mock below. Restored in after().
    await browser.execute(() => {
      const w = window as unknown as { isTauri?: boolean; __E2E_WAS_TAURI__?: boolean };
      w.__E2E_WAS_TAURI__ = w.isTauri === true;
      w.isTauri = true;
    });

    // Extend (rather than replace) the harness mock. Unknown commands keep
    // using the safe defaults from wdio.conf.ts.
    await browser.execute((kitData: Array<Record<string, unknown>>) => {
      const w = window as unknown as Record<string, unknown>;
      const internals = w.__TAURI_INTERNALS__ as TauriInternals;
      const original = internals.invoke;
      w.__E2E_RESTORE_INVOKE__ = () => { internals.invoke = original; };

      const overrides: Record<string, string> = {};
      w.__E2E_INVOKE_OVERRIDES__ = overrides;
      w.__E2E_CLEAR_OVERRIDES__ = () => {
        for (const key of Object.keys(overrides)) delete overrides[key];
      };

      const now = new Date().toISOString();
      let scimEnabled = false;
      let evidenceTemplates: Array<Record<string, unknown>> = [];
      let selectedEvidenceTemplateId: string | null = null;
      let routingPolicy = {
        allow_cloud_for_confidential: false,
        allowed_providers: ['local', 'on-prem', 'onprem'],
      };
      const mockProviders: Array<Record<string, unknown>> = [
        { id: 'local-llama', kind: 'local', kind_label: 'Local / on-prem', data_class: 'confidential', model: 'llama3.2:3b' },
        { id: 'cloud-gateway', kind: 'cloud', kind_label: 'Cloud provider', data_class: 'internal', model: 'gpt-4o-mini' },
      ];
      const handlers: Record<string, (args?: Record<string, unknown>) => unknown> = {
        get_license_info: () => ({
          tier: 'Team',
          email: 'e2e@example.com',
          activated_at: Math.floor(Date.now() / 1000) - 3600,
          expires_at: null,
          offline_until: null,
          seat_limit: 25,
        }),
        // enterpriseIpc.userProfile() invokes `get_user_profile` (not `user_profile`).
        get_user_profile: () => ({ name: 'E2E User', email: 'e2e@example.com' }),
        get_loaded_model: () => null,
        list_models: () => [{
          name: 'llama3.2:3b',
          model: 'llama3.2:3b',
          size: 1_984_938_222,
          digest: 'mock-digest',
          details: { family: 'llama', parameter_size: '3.2B', quantization_level: 'Q4_K_M' },
          modified_at: now,
        }],
        detect_hardware: () => ({
          gpu_name: 'Mock GPU',
          gpu_backend: 'cpu_only',
          vram_gb: 16,
          ram_gb: 32,
          cpu_cores: 8,
          cpu_name: 'Mock CPU',
          is_shared_memory: false,
          available_gpus: [],
        }),
        get_team_host_status: () => ({ running: false, addr: null, port: 9876 }),
        egress_snapshot: () => ({ enabled: false, allowlist: [], deny_all: false }),
        gateway_create_client_key: () => ({
          id: 'key-once-e2e',
          name: 'studio-quickstart',
          key: 'e2e-once-secret-key',
          scopes: ['inference:chat', 'models:read'],
          token_budget: null,
          rate_limit_per_min: null,
          created_at: now,
        }),
        gateway_list_client_keys: () => [],
        get_enforced_restrictions: () => ({ disabled_features: [], model_host: null, force_local_only: false }),
        verify_audit_chain: () => ({
          valid: true,
          signature_valid: true,
          chain_valid: true,
          checked: 3,
          failed_indexes: [],
          root_hash: 'mock-root-hash',
          reasons: [],
        }),
        query_audit_events: () => [{
          id: 'evt-1',
          event_type: 'app_start',
          severity: 'info',
          details: 'e2e receipt',
          user_id: 'e2e@example.com',
          timestamp: now,
          integrity_hash: 'mock-integrity-hash',
          chain_index: 1,
          receipt_sig: 'mock-signature',
        }],
        export_signed_receipts: () => 'mock signed receipts',
        set_clipboard_text: () => undefined,
        generate_compliance_passport: () => JSON.stringify({
          generated_at: now,
          product: 'OpenLLM Studio',
          data_inventory: {},
          posture: {},
          controls: {},
          audit_chain: {},
          approved_models: [],
          classification_policy: {},
          sbom_hash: 'mock-sbom-hash',
          signature: 'mock-signature',
          signing_public_key: 'mock-public-key',
        }),
        verify_passport_json: () => ({ valid: true, signature_valid: true, chain_valid: true, reasons: [] }),
        fleet_list_tasks: () => [],
        fleet_task_stats: () => ({ queued: 0, running: 0, completed: 0, failed: 0, cancelled: 0, total: 0 }),
        fleet_create_task: () => ({
          id: 'task-e2e',
          title: 'E2E task',
          prompt: 'Verify fleet console',
          status: 'queued',
          assigned_node: null,
          created_by: 'e2e@example.com',
          created_at: now,
          updated_at: now,
          result: null,
          error: null,
          attempts: 0,
          max_attempts: 3,
        }),

        // CONNECT / classification commands used by the two new panels.
        provider_list: () => mockProviders.slice(),
        provider_health: () => true,
        provider_register_openai_compatible: (args) => {
          const request = (args?.request ?? {}) as Record<string, unknown>;
          const info = {
            id: String(request.id ?? ''),
            kind: 'cloud',
            kind_label: 'Cloud provider',
            data_class: String(request.data_class ?? 'internal'),
            model: String(request.model ?? ''),
          };
          mockProviders.push(info);
          return info;
        },
        provider_register_aws: (args) => {
          const request = (args?.request ?? {}) as Record<string, unknown>;
          const info = {
            id: String(request.id ?? ''),
            kind: 'cloud',
            kind_label: 'Cloud provider',
            data_class: 'internal',
            model: String(request.model ?? ''),
          };
          mockProviders.push(info);
          return info;
        },
        provider_chat: (args) => ({
          id: 'chatcmpl-e2e',
          object: 'chat.completion',
          created: Math.floor(Date.now() / 1000),
          model: 'mock',
          choices: [{
            index: 0,
            message: { role: 'assistant', content: `Mock reply from ${String(args?.provider_id ?? 'auto')}` },
            finish_reason: 'stop',
          }],
        }),
        // Mirrors the Rust classifier for the PHI case asserted below.
        classify_text: (args) => {
          const text = String(args?.text ?? '');
          if (!text.trim()) return 'internal';
          if (/@[\w.-]+\.[A-Za-z]{2,}|\d{3}-\d{2}-\d{4}|\bmrn\b|\bicd\b|\bphi\b|\bconfidential\b/i.test(text)) {
            return 'confidential';
          }
          if (/^\s*(?:\[|classification\s*[:=]\s*)?public\b/im.test(text)) return 'public';
          return 'internal';
        },
        get_routing_policy: () => ({ ...routingPolicy }),
        set_routing_policy: (args) => {
          const policy = (args?.policy ?? {}) as typeof routingPolicy;
          routingPolicy = {
            allow_cloud_for_confidential: Boolean(policy.allow_cloud_for_confidential),
            allowed_providers: Array.isArray(policy.allowed_providers) ? policy.allowed_providers : [],
          };
          return undefined;
        },

        // A5 starter kits — deterministic copies of the data passed in above.
        starter_kit_list: () => kitData.map((kit) => ({ ...kit })),
        starter_kit_apply: (args) => {
          const kitId = String(args?.kitId ?? args?.kit_id ?? '');
          const kit = kitData.find((item) => item.id === kitId) ?? kitData[0];
          const workspace = String(args?.workspace ?? '');
          const controls = Array.isArray(kit?.compliance_controls) ? kit.compliance_controls : [];
          return {
            kit_id: kit?.id ?? '',
            workspace,
            path: `${workspace.replace(/\\/g, '/').replace(/\/$/, '')}/.openllm/starter-kit.json`,
            applied_by: String(args?.createdBy ?? args?.created_by ?? 'e2e@example.com'),
            applied_at: now,
            checklist: controls.map((control: unknown) => `Verify: ${String(control)}`),
            created: true,
          };
        },

        // Enterprise provisioning + evidence exports (snake_case wire names).
        starter_kit_details: (args) => {
          const id = String(args?.kit_id ?? args?.kitId ?? '');
          const kit = kitData.find((item) => item.id === id) ?? kitData[0];
          return {
            kit_id: kit?.id ?? '',
            readme: `# ${String(kit?.name ?? '')}\n\n${String(kit?.description ?? '')}`,
            manifest: JSON.stringify(kit ?? {}, null, 2),
            files: ['README.md', 'manifest.json', 'policy.json'],
          };
        },
        scim_status: () => ({
          enabled: scimEnabled,
          endpoint: scimEnabled ? 'https://idp.example.com/scim/v2' : null,
          last_sync_at: scimEnabled ? now : null,
          last_error: null,
        }),
        scim_set_enabled: (args) => {
          scimEnabled = Boolean(args?.enabled);
          return {
            enabled: scimEnabled,
            endpoint: scimEnabled ? 'https://idp.example.com/scim/v2' : null,
            last_sync_at: scimEnabled ? now : null,
            last_error: null,
          };
        },
        generate_sbom: () => ({
          path: '/mock/evidence/sbom.json',
          sha256: 'mock-sbom-sha256',
          component_count: 2,
          bom_json: JSON.stringify({
            bomFormat: 'CycloneDX', specVersion: '1.5', version: 1, components: [],
          }, null, 2),
          status: 'generated',
          generated: true,
        }),
        generate_compliance_passport_pdf: (args) =>
          String(args?.out_path ?? args?.outPath ?? '/mock/openllm-compliance-passport.pdf'),
        export_trace_evidence: () => JSON.stringify({
          exported_at: now,
          mapping: { TRACE: 'e2e-mapping' },
          signed_receipts: { events: [], valid: true },
        }, null, 2),
        usage_attestation: (args) => ({
          generated_at: now,
          period: String(args?.period ?? '2026-11'),
          billing_stats: { total_sessions: 42 },
          fleet_rollup: { queued: 0, running: 0, completed: 0, failed: 0, cancelled: 0, total: 0 },
          attestation_hash: 'mock-attestation-hash',
          signature: 'mock-signature',
          signing_public_key: 'mock-public-key',
          disclaimer: 'E2E mock attestation.',
        }),

        // Custom evidence templates — stateful, snake_case wire (enterpriseIpc.ts).
        // Without these the harness's generic fallback returns []/undefined and
        // the Evidence templates panel can never reach its saved/rendered state.
        evidence_template_list: () => evidenceTemplates.map((template) => ({ ...template })),
        evidence_template_save: (args) => {
          const name = String(args?.name ?? '').trim();
          const sectionsJson = String(args?.sections_json ?? '');
          if (!name) throw new Error('An evidence template needs a name.');
          let parsed: unknown;
          try {
            parsed = JSON.parse(sectionsJson);
          } catch {
            throw new Error(`Invalid sections_json: ${sectionsJson}`);
          }
          if (!Array.isArray(parsed) || parsed.length === 0) {
            throw new Error('An evidence template needs at least one section.');
          }
          const id = String(args?.id ?? '').trim();
          if (id) {
            const existing = evidenceTemplates.find((template) => template.id === id);
            if (!existing) throw new Error(`Unknown evidence template '${id}'.`);
            existing.name = name;
            existing.sections_json = sectionsJson;
            return { ...existing };
          }
          const template = {
            id: `evt_${evidenceTemplates.length + 1}`,
            name,
            sections_json: sectionsJson,
            created_by: 'e2e@example.com',
            created_at: now,
          };
          evidenceTemplates.push(template);
          return { ...template };
        },
        evidence_template_render: (args) => {
          const id = String(args?.id ?? '');
          const template = evidenceTemplates.find((item) => item.id === id);
          if (!template) throw new Error(`Unknown evidence template '${id}'.`);
          const sections = JSON.parse(template.sections_json) as Array<{
            key: string; title: string; source: string; control?: string | null;
          }>;
          return {
            template_id: template.id,
            template_name: template.name,
            generated_at: now,
            sections: sections.map((section) => ({
              key: section.key,
              title: section.title,
              source: section.source,
              control: section.control ?? null,
              data: { source: section.source, e2e: true },
            })),
          };
        },
        evidence_template_select: (args) => {
          const id = args?.id == null ? null : String(args.id);
          if (id && !evidenceTemplates.some((template) => template.id === id)) {
            throw new Error(`Unknown evidence template '${id}'.`);
          }
          selectedEvidenceTemplateId = id;
          return undefined;
        },
        evidence_template_selected: () =>
          evidenceTemplates.find((template) => template.id === selectedEvidenceTemplateId) ?? null,

        // O3 GPU capacity pool — empty by default; mutating commands echo input.
        gpu_pool_list_nodes: () => [],
        gpu_pool_register_node: (args) => ({
          id: String(args?.id ?? 'node-e2e'),
          name: String(args?.name ?? 'E2E node'),
          vram_gb: Number(args?.vramGb ?? args?.vram_gb ?? 0),
          model_hashes: Array.isArray(args?.modelHashes ?? args?.model_hashes)
            ? (args.modelHashes ?? args.model_hashes)
            : [],
          healthy: true,
          last_seen: now,
        }),
        gpu_pool_heartbeat: (args) => ({
          id: String(args?.nodeId ?? args?.node_id ?? 'node-e2e'),
          name: 'E2E node',
          vram_gb: Number(args?.vramGb ?? args?.vram_gb ?? 0),
          model_hashes: [],
          healthy: true,
          last_seen: now,
        }),
        gpu_pool_verify_model_sync: () => [],
        gpu_pool_schedule_job: (args) => ({
          id: 'job-e2e',
          kind: String(args?.kind ?? 'inference'),
          model_hash: String(args?.modelHash ?? args?.model_hash ?? ''),
          estimated_vram: Number(args?.estimatedVram ?? args?.estimated_vram ?? 0),
          node_id: String(args?.nodeId ?? args?.node_id ?? ''),
          status: 'queued',
          tokens: 0,
          seconds: 0,
          department: args?.department ?? null,
          created_by: String(args?.createdBy ?? args?.created_by ?? 'e2e@example.com'),
          created_at: now,
        }),
        gpu_pool_record_usage: (args) => ({
          id: 'usage-e2e',
          kind: 'usage',
          model_hash: String(args?.modelHash ?? args?.model_hash ?? ''),
          estimated_vram: 0,
          node_id: String(args?.nodeId ?? args?.node_id ?? ''),
          status: 'completed',
          tokens: Number(args?.tokens ?? 0),
          seconds: Number(args?.seconds ?? 0),
          department: String(args?.department ?? ''),
          created_by: String(args?.createdBy ?? args?.created_by ?? 'e2e@example.com'),
          created_at: now,
        }),
        gpu_pool_stats: () => ({
          node_count: 0,
          healthy_nodes: 0,
          total_vram_gb: 0,
          scheduled_jobs: 0,
          usage_events: 0,
          total_tokens: 0,
          total_seconds: 0,
          chargeback: [],
        }),
      };

      // Test-controlled command states: held promises (loading UI) and fixed
      // return values (empty/non-empty lists). Always cleared in after().
      const pendingCommands = new Set<string>();
      const pendingResolvers: Record<string, (value: unknown) => void> = {};
      const resultOverrides: Record<string, unknown> = {};
      w.__E2E_PENDING_COMMANDS__ = pendingCommands;
      w.__E2E_RESOLVE_INVOKE__ = (cmd: string, value: unknown) => {
        const resolve = pendingResolvers[cmd];
        if (resolve) {
          delete pendingResolvers[cmd];
          resolve(value);
        }
      };
      w.__E2E_INVOKE_RESULTS__ = resultOverrides;

      internals.invoke = async (cmd: string, args?: Record<string, unknown>) => {
        const failure = overrides[cmd];
        if (failure) throw new Error(failure);
        if (pendingCommands.has(cmd)) {
          return await new Promise<unknown>((resolve) => {
            pendingResolvers[cmd] = resolve;
          });
        }
        if (Object.prototype.hasOwnProperty.call(resultOverrides, cmd)) {
          return resultOverrides[cmd];
        }
        const handler = handlers[cmd];
        return handler ? handler(args) : original(cmd, args);
      };
    }, STARTER_KITS);
  });

  after(async () => {
    await browser.execute(() => {
      const w = window as unknown as {
        isTauri?: boolean;
        __E2E_WAS_TAURI__?: boolean;
        __E2E_ORIGINAL_FETCH__?: typeof fetch;
        __E2E_RESTORE_INVOKE__?: () => void;
        __E2E_CLEAR_OVERRIDES__?: () => void;
        __E2E_PENDING_COMMANDS__?: Set<string>;
        __E2E_INVOKE_RESULTS__?: Record<string, unknown>;
      };
      if (w.__E2E_ORIGINAL_FETCH__) window.fetch = w.__E2E_ORIGINAL_FETCH__;
      w.__E2E_PENDING_COMMANDS__?.clear();
      if (w.__E2E_INVOKE_RESULTS__) {
        for (const key of Object.keys(w.__E2E_INVOKE_RESULTS__)) delete w.__E2E_INVOKE_RESULTS__[key];
      }
      w.__E2E_CLEAR_OVERRIDES__?.();
      w.__E2E_RESTORE_INVOKE__?.();
      if (!w.__E2E_WAS_TAURI__) delete w.isTauri;
    });
    // Reload with the harness mock restored so the next spec starts from the
    // normal free-tier store state.
    await browser.url('/', { wait: 'none' });
    await browser.pause(1500);
  });

  // A modal left open by an earlier case puts a full-screen scrim (z-70) over
  // the sidebar and intercepts every nav click. Start each case with no modal.
  beforeEach(async () => {
    const cancel = await $('//*[@role="alertdialog"]//button[contains(., "Cancel")]');
    if (await cancel.isExisting()) await cancel.click();
  });

  it('shows the ADOPT sub-navigation under Settings → Team & Enterprise', async () => {
    const teamTab = await $('[data-testid="settings-tab-team"]');
    await teamTab.waitForExist({ timeout: 10000 });
    await teamTab.click();

    const adoptSection = await $('section[aria-label="ADOPT tools"]');
    await adoptSection.waitForExist({ timeout: 10000 });
    await expect(adoptSection).toBeDisplayed();
    await expect(await $('h2*=ADOPT tools')).toBeDisplayed();

    const subNavLabels = await labelsOf('[aria-label="ADOPT tool sections"] button');
    const expectedLabels = [
      'Health', 'Receipts', 'Passport', 'Business setup', 'Readiness & ROI',
      'Fleet', 'GPU pool', 'No-license tax', 'Starter kits', 'Connect', 'Classification', 'Evidence templates',
      'Metrics', 'Persona',
    ];
    for (const label of expectedLabels) {
      console.log(`ADOPT sub-nav "${label}" present:`, subNavLabels.some((text) => text.includes(label)));
      expect(subNavLabels.some((text) => text.includes(label))).toBe(true);
    }
    expect(subNavLabels.length).toBe(14);
    const tablist = await $('[role="tablist"][aria-label="ADOPT tool sections"]');
    await expect(tablist).toBeDisplayed();

    // A horizontal tablist may omit aria-orientation (that is the ARIA default);
    // if it is set explicitly it must say "horizontal".
    const orientation = await tablist.getAttribute('aria-orientation');
    expect(orientation === null || orientation === 'horizontal').toBe(true);

    // Roving tabindex: arrow/Home/End keys move selection AND focus between tabs.
    await browser.execute(() => {
      document.querySelector<HTMLElement>('[data-testid="adopt-tab-health"]')?.focus();
    });
    expect(await focusedAdoptTab()).toBe('adopt-tab-health');

    await browser.keys('ArrowRight');
    const receiptsTab = await $('[data-testid="adopt-tab-receipts"]');
    await expect(await receiptsTab.getAttribute('aria-selected')).toBe('true');
    expect(await focusedAdoptTab()).toBe('adopt-tab-receipts');

    await browser.keys('ArrowLeft');
    const healthTab = await $('[data-testid="adopt-tab-health"]');
    await expect(await healthTab.getAttribute('aria-selected')).toBe('true');
    expect(await focusedAdoptTab()).toBe('adopt-tab-health');

    await browser.keys('End');
    const lastTab = await $('[data-testid="adopt-tab-persona"]');
    await expect(await lastTab.getAttribute('aria-selected')).toBe('true');
    expect(await focusedAdoptTab()).toBe('adopt-tab-persona');

    await browser.keys('Home');
    await expect(await healthTab.getAttribute('aria-selected')).toBe('true');
    expect(await focusedAdoptTab()).toBe('adopt-tab-health');
  });

  it('renders each ADOPT panel with a heading and a primary action', async () => {
    const cases = [
      { nav: 'Health', panel: '#adopt-health', heading: 'Health & readiness', action: 'Refresh' },
      { nav: 'Receipts', panel: '#adopt-receipts', heading: 'Action receipts', action: 'Apply' },
      { nav: 'Passport', panel: '#adopt-passport', heading: 'Compliance Passport', action: 'Generate passport' },
      { nav: 'Business setup', panel: '#adopt-setup', heading: 'Business setup', action: 'Detect hardware' },
      { nav: 'Readiness & ROI', panel: '#adopt-readiness', heading: 'Local Readiness & ROI report', action: 'Print / save as PDF' },
      { nav: 'Fleet', panel: '#adopt-fleet', heading: 'Fleet console', action: 'Create task' },
      { nav: 'GPU pool', panel: '#adopt-gpu-pool', heading: 'GPU capacity pool', action: 'Refresh' },
    ];

    for (const item of cases) {
      const nav = await $(adoptNav(item.nav));
      await nav.waitForExist({ timeout: 10000 });
      await nav.click();

      const id = item.panel.slice(1);
      const panel = await $(item.panel);
      await panel.waitForExist({ timeout: 10000 });
      await expect(panel).toBeDisplayed();
      await expect(await $(panelHeading(id, item.heading))).toBeDisplayed();
      await expect(await $(panelButton(id, item.action))).toBeDisplayed();
    }
  });

  it('schedules a GPU pool job from the ADOPT panel', async () => {
    const gpuNav = await $(adoptNav('GPU pool'));
    await gpuNav.waitForExist({ timeout: 10000 });
    await gpuNav.click();
    const panel = await $('#adopt-gpu-pool');
    await panel.waitForExist({ timeout: 10000 });
    await expect(await $(panelHeading('adopt-gpu-pool', 'GPU capacity pool'))).toBeDisplayed();

    await $('#gpu-model-hash').setValue('sha256:e2e-model');
    const schedule = await $(panelButton('adopt-gpu-pool', 'Schedule job'));
    await expect(schedule).toBeEnabled();
    await schedule.click();
    const notice = await $('//*[@id="adopt-gpu-pool"]//*[@role="status"][contains(., "Job scheduled on the pool")]');
    await notice.waitForExist({ timeout: 10000 });
    await expect(notice).toBeDisplayed();
    await scrollSettingsTop();
  });

  it('renders the No-license tax and Starter kits panels', async () => {
    const cases = [
      { nav: 'No-license tax', panel: '#adopt-license-tax', heading: 'No-license tax calculator' },
      { nav: 'Starter kits', panel: '#adopt-starter-kits', heading: 'Vertical starter kits' },
    ];
    for (const item of cases) {
      const nav = await $(adoptNav(item.nav));
      await nav.waitForExist({ timeout: 10000 });
      await nav.click();
      const panel = await $(item.panel);
      await panel.waitForExist({ timeout: 10000 });
      await expect(panel).toBeDisplayed();
      const id = item.panel.slice(1);
      await expect(await $(panelHeading(id, item.heading))).toBeDisplayed();
    }
    await scrollSettingsTop();
  });

  it('shows Starter Kit loading and empty states', async () => {
    // Leave the panel so re-entering it remounts and refetches the kit list.
    const receiptsNav = await $(adoptNav('Receipts'));
    await receiptsNav.click();

    await holdInvoke('starter_kit_list');
    try {
      const kitsNav = await $(adoptNav('Starter kits'));
      await kitsNav.click();
      const loading = await $('#adopt-starter-kits [role="status"][aria-label="Loading starter kits"]');
      await loading.waitForExist({ timeout: 10000 });
      await expect(loading).toBeDisplayed();

      await resolveInvoke('starter_kit_list', []);
      const empty = await $('//*[@id="adopt-starter-kits"]//p[contains(., "No starter kits shipped")]');
      await empty.waitForExist({ timeout: 10000 });
      await expect(empty).toBeDisplayed();
    } finally {
      await releaseHeldInvoke('starter_kit_list');
    }
    await scrollSettingsTop();
  });

  it('does not contradict a starter-kit load error with an empty state', async () => {
    // Leave the panel so re-entering it remounts and refetches the kit list.
    const receiptsNav = await $(adoptNav('Receipts'));
    await receiptsNav.click();
    await setInvokeFailure('starter_kit_list', 'kits backend unavailable');
    try {
      const kitsNav = await $(adoptNav('Starter kits'));
      await kitsNav.click();
      const alert = await $('//*[@id="adopt-starter-kits"]//*[@role="alert"][contains(., "load starter kits")]');
      await alert.waitForExist({ timeout: 10000 });
      await expect(alert).toBeDisplayed();
      const empty = await $('//*[@id="adopt-starter-kits"]//p[contains(., "No starter kits shipped")]');
      expect(await empty.isExisting()).toBe(false);
    } finally {
      await setInvokeFailure('starter_kit_list', null);
    }
    await scrollSettingsTop();
  });

  it('applies a Starter Kit from the confirm dialog and shows the checklist', async () => {
    // Remount with a deterministic two-kit list.
    const receiptsNav = await $(adoptNav('Receipts'));
    await receiptsNav.click();
    await setInvokeResult('starter_kit_list', STARTER_KITS);
    try {
      const kitsNav = await $(adoptNav('Starter kits'));
      await kitsNav.click();
      const kitButton = await $('[data-testid="starter-kit-legal-contract-review"]');
      await kitButton.waitForExist({ timeout: 10000 });
      await kitButton.click();
      await expect(await kitButton.getAttribute('aria-pressed')).toBe('true');

      await $('#kit-workspace').setValue('C:\\work\\e2e-project');
      await $('#kit-actor').setValue('e2e@example.com');
      const review = await $(panelButton('adopt-starter-kits', 'Review & apply'));
      await review.click();

      // ConfirmDialog renders in a portal, outside #adopt-starter-kits.
      // Scope the confirm action to the dialog itself, not the panel.
      const confirm = await $('//*[@role="alertdialog"]//button[contains(., "Apply kit")]');
      await confirm.waitForExist({ timeout: 10000 });
      await expect(await $('//*[@role="alertdialog"]//h2[contains(., "Apply Contract review?")]')).toBeDisplayed();
      await confirm.click();

      const checklist = await $('//*[@id="adopt-starter-kits"]//h4[contains(., "Setup checklist")]');
      await checklist.waitForExist({ timeout: 10000 });
      await expect(checklist).toBeDisplayed();
      const steps = await $$('//*[@id="adopt-starter-kits"]//h4[contains(., "Setup checklist")]/following-sibling::ol/li');
      expect(steps.length).toBeGreaterThan(0);
    } finally {
      await clearInvokeResult('starter_kit_list');
    }
    await scrollSettingsTop();
  });

  it('loads real starter kit details from the backend', async () => {
    // Remount with a deterministic two-kit list.
    const receiptsNav = await $(adoptNav('Receipts'));
    await receiptsNav.click();
    await setInvokeResult('starter_kit_list', STARTER_KITS);
    try {
      const kitsNav = await $(adoptNav('Starter kits'));
      await kitsNav.click();
      const kitButton = await $('[data-testid="starter-kit-healthcare-clinical-documentation"]');
      await kitButton.waitForExist({ timeout: 10000 });
      await kitButton.click();

      const load = await $('[data-testid="kit-load-details"]');
      await load.waitForExist({ timeout: 10000 });
      await load.click();
      const details = await $('[data-testid="kit-details"]');
      await details.waitForExist({ timeout: 10000 });
      await expect(details).toBeDisplayed();
      const readme = await $('[data-testid="kit-details-readme"]');
      expect(await readme.getText()).toContain('# Clinical documentation');
      expect(await details.getText()).toContain('README.md');
      // The manifest lives inside a collapsed <details>; getText() returns ''
      // for hidden content, so inspect the serialized HTML instead.
      const manifest = await $('[data-testid="kit-details-manifest"]');
      expect(await manifest.getHTML()).toContain('healthcare-clinical-documentation');
    } finally {
      await clearInvokeResult('starter_kit_list');
    }
    await scrollSettingsTop();
  });

  it('renders the Connect and Classification panels with classifier results', async () => {
    const cases = [
      { nav: 'Connect', panel: '#adopt-connect', heading: 'Provider connections', action: 'Refresh' },
      { nav: 'Classification', panel: '#adopt-classification', heading: 'Data classification', action: 'Refresh policy' },
    ];
    for (const item of cases) {
      const nav = await $(adoptNav(item.nav));
      await nav.waitForExist({ timeout: 10000 });
      await nav.click();
      const panel = await $(item.panel);
      await panel.waitForExist({ timeout: 10000 });
      await expect(panel).toBeDisplayed();
      const id = item.panel.slice(1);
      await expect(await $(panelHeading(id, item.heading))).toBeDisplayed();
      await expect(await $(panelButton(id, item.action))).toBeDisplayed();
    }

    // The classifier must return a non-empty sensitivity and explanation from
    // the mocked command, and the policy controls must be present.
    await $('#classification-text').setValue('Patient Jane Doe, MRN: 884219, ICD-10 E11.9. This is PHI.');
    const classify = await $(panelButton('adopt-classification', 'Classify'));
    await classify.click();
    const sensitivity = await $('[data-testid="classification-result-sensitivity"]');
    await sensitivity.waitForExist({ timeout: 10000 });
    expect((await sensitivity.getText()).trim()).toBe('confidential');
    const reason = await $('[data-testid="classification-result-reason"]');
    expect((await reason.getText()).trim()).not.toBe('');
    await expect(await $('#classification-allow-cloud')).toBeDisplayed();
    await expect(await $('#classification-allowed-providers')).toBeDisplayed();
    await scrollSettingsTop();
  });

  it('lists providers and refuses confidential prompts on cloud providers', async () => {
    const nav = await $(adoptNav('Connect'));
    await nav.waitForExist({ timeout: 10000 });
    await nav.click();
    await expect(await $('//*[@id="adopt-connect"]//*[@data-testid="provider-local-llama"]')).toBeDisplayed();

    const providerSelect = await $('#connect-probe-provider');
    await providerSelect.waitForExist({ timeout: 10000 });
    await providerSelect.selectByAttribute('value', 'cloud-gateway');
    await $('#connect-probe-prompt').setValue('Patient Jane Doe, MRN: 884219. This is PHI.');
    const probe = await $(panelButton('adopt-connect', 'Run probe'));
    await probe.click();
    const refusal = await $('//*[@id="adopt-connect"]//*[@role="alert"][contains(., "Data Never Crosses")]');
    await refusal.waitForExist({ timeout: 10000 });
    await expect(refusal).toBeDisplayed();
    await scrollSettingsTop();
  });

  it('shows the backend-detected sensitivity in the Connect probe result', async () => {
    await navigateTo('settings');
    const teamTab = await $('[data-testid="settings-tab-team"]');
    await teamTab.waitForExist({ timeout: 10000 });
    await teamTab.click();

    const connectNav = await $(adoptNav('Connect'));
    await connectNav.waitForExist({ timeout: 10000 });
    await connectNav.click();
    await expect(await $('#adopt-connect')).toBeDisplayed();

    // A local provider accepts confidential content, so the probe completes
    // and the backend classifier's verdict is shown in the result panel.
    const providerSelect = await $('#connect-probe-provider');
    await providerSelect.waitForExist({ timeout: 10000 });
    await providerSelect.selectByAttribute('value', 'local-llama');
    await $('#connect-probe-prompt').setValue('Patient Jane Doe, MRN: 884219, ICD-10 E11.9. This is PHI.');
    const probe = await $(panelButton('adopt-connect', 'Run probe'));
    await probe.click();

    const sensitivity = await $('[data-testid="probe-result-sensitivity"]');
    await sensitivity.waitForExist({ timeout: 10000 });
    expect((await sensitivity.getText()).trim()).toBe('confidential');
    const route = await $('//*[@id="adopt-connect"]//*[@role="status"][contains(., "Routed confidential request to local provider")]');
    await expect(route).toBeDisplayed();
    await scrollSettingsTop();
  });

  it('keeps the ADOPT panel actions interactive', async () => {
    await scrollSettingsTop();
    // Receipts: re-run the local receipt query and chain verification.
    const receiptsNav = await $(adoptNav('Receipts'));
    await receiptsNav.click();
    const apply = await $(panelButton('adopt-receipts', 'Apply'));
    await apply.click();
    await expect(await $('#adopt-receipts')).toBeDisplayed();

    // Passport: generating locally enables verification/download controls.
    const passportNav = await $(adoptNav('Passport'));
    await passportNav.click();
    const generate = await $(panelButton('adopt-passport', 'Generate passport'));
    await generate.click();
    const verify = await $(panelButton('adopt-passport', 'Verify passport'));
    await verify.waitForEnabled({ timeout: 10000 });
    await expect(verify).toBeEnabled();

    // Fleet: creating a task reports success through the panel notice.
    const fleetNav = await $(adoptNav('Fleet'));
    await fleetNav.click();
    await $('#fleet-title').setValue('E2E task');
    await $('#fleet-prompt').setValue('Verify the fleet console creates a task');
    await $('#fleet-actor').setValue('e2e@example.com');
    const create = await $(panelButton('adopt-fleet', 'Create task'));
    await create.click();
    const notice = await $('//*[@id="adopt-fleet"]//*[@role="status"][contains(., "Task created")]');
    await notice.waitForExist({ timeout: 10000 });
    await expect(notice).toBeDisplayed();
  });

  it('exports SBOM, PDF passport, TRACE bundle and usage attestation', async () => {
    await navigateTo('settings');
    const teamTab = await $('[data-testid="settings-tab-team"]');
    await teamTab.waitForExist({ timeout: 10000 });
    await teamTab.click();
    const passportNav = await $(adoptNav('Passport'));
    await passportNav.waitForExist({ timeout: 10000 });
    await passportNav.click();

    // Generate first so the "Download PDF passport" control is enabled.
    const generate = await $(panelButton('adopt-passport', 'Generate passport'));
    await generate.waitForExist({ timeout: 10000 });
    await generate.click();
    const verify = await $(panelButton('adopt-passport', 'Verify passport'));
    await verify.waitForEnabled({ timeout: 10000 });

    const cases = [
      { id: 'passport-export-sbom', text: 'SBOM saved' },
      { id: 'passport-export-pdf', text: 'Passport PDF written to' },
      { id: 'passport-export-trace', text: 'TRACE bundle saved' },
      { id: 'passport-export-attestation', text: 'Usage attestation saved' },
    ];
    for (const item of cases) {
      const button = await $(`[data-testid="${item.id}"]`);
      await button.waitForExist({ timeout: 10000 });
      await expect(button).toBeEnabled();
      await button.click();
      const notice = await $(`//*[@role="status"][contains(., "${item.text}")]`);
      await notice.waitForExist({ timeout: 10000 });
      await expect(notice).toBeDisplayed();
    }
    await scrollSettingsTop();
  });

  it('exposes Receipts, Passport and Fleet tabs on the Team admin page', async () => {
    const teamNav = await $('[data-testid="nav-team"]');
    await teamNav.waitForExist({ timeout: 10000 });
    await teamNav.click();

    const adminTabs = await $('[role="tablist"][aria-label="Team admin sections"]');
    await adminTabs.waitForExist({ timeout: 10000 });
    await expect(adminTabs).toBeDisplayed();

    // Tabs below the sidebar viewport report '' via getText(); use the
    // rendered textContent so the whole tab list can be checked.
    const tabLabels = await browser.execute(() =>
      Array.from(document.querySelectorAll('[aria-label="Team admin sections"] button'))
        .map((button) => button.textContent?.trim() ?? '')
    );
    for (const label of ['Receipts', 'Passport', 'Fleet', 'GPU pool']) {
      console.log(`Team admin tab "${label}" present:`, tabLabels.some((text) => text === label));
      expect(tabLabels.some((text) => text === label)).toBe(true);
    }

    const panels = [
      { id: 'receipts', panel: '#adopt-receipts', heading: 'Action receipts', action: 'Refresh' },
      { id: 'passport', panel: '#adopt-passport', heading: 'Compliance Passport', action: 'Generate passport' },
      { id: 'fleet', panel: '#adopt-fleet', heading: 'Fleet console', action: 'Create task' },
      { id: 'gpu-pool', panel: '#adopt-gpu-pool', heading: 'GPU capacity pool', action: 'Refresh' },
    ];
    for (const item of panels) {
      const selector = `[data-testid="admin-tab-${item.id}"]`;
      await (await $(selector)).waitForExist({ timeout: 10000 });
      // These tabs sit below the visible sidebar; a DOM click keeps the
      // certified layout untouched and still fires React's handler.
      await clickDom(selector);
      const panel = await $(item.panel);
      await panel.waitForExist({ timeout: 10000 });
      await expect(panel).toBeDisplayed();
      const id = item.panel.slice(1);
      await expect(await $(panelHeading(id, item.heading))).toBeDisplayed();
      await expect(await $(panelButton(id, item.action))).toBeDisplayed();
    }
  });

  it('toggles SCIM provisioning from the Team admin page', async () => {
    const teamNav = await $('[data-testid="nav-team"]');
    await teamNav.waitForExist({ timeout: 10000 });
    await teamNav.click();
    const scimTab = await $('[data-testid="admin-tab-scim"]');
    await scimTab.waitForExist({ timeout: 10000 });
    await scimTab.click();
    await expect(await $('#scim-panel')).toBeDisplayed();

    const pillSelector = '[data-testid="scim-status-pill"]';
    await (await $(pillSelector)).waitForExist({ timeout: 10000 });
    expect(await textOf(pillSelector)).toBe('Disabled');

    const toggleSelector = '[data-testid="scim-toggle"]';
    await (await $(toggleSelector)).waitForExist({ timeout: 10000 });
    await clickDom(toggleSelector);
    await browser.waitUntil(async () => await textOf(pillSelector) === 'Enabled', { timeout: 10000 });
    expect(await textOf('[data-testid="scim-status-detail"]')).toContain('active');

    await clickDom(toggleSelector);
    await browser.waitUntil(async () => await textOf(pillSelector) === 'Disabled', { timeout: 10000 });
    await navigateTo('settings');
  });

  it('shows the client key once and redacts it from later Quickstart snippets', async () => {
    await navigateTo('settings');
    const teamTab = await $('[data-testid="settings-tab-team"]');
    await teamTab.waitForExist({ timeout: 10000 });
    await teamTab.click();

    const setupNav = await $(adoptNav('Business setup'));
    await setupNav.waitForExist({ timeout: 10000 });
    await setupNav.click();

    const keyStep = await $(panelButton('adopt-setup', 'Create client key'));
    await keyStep.waitForExist({ timeout: 10000 });
    await keyStep.click();
    const create = await $(panelButton('adopt-setup', 'Create key'));
    await create.click();

    // The raw key is displayed exactly once, in the key-creation step.
    const keyCode = await $('//*[@id="adopt-setup"]//code[contains(., "e2e-once-secret-key")]');
    await keyCode.waitForExist({ timeout: 10000 });
    await expect(keyCode).toBeDisplayed();
    await expect(await $('//*[@id="adopt-setup"]//p[contains(., "Shown once only")]')).toBeDisplayed();

    // Later snippets use a placeholder and never repeat the one-time key.
    const quickstartStep = await $(panelButton('adopt-setup', 'Quickstart'));
    await quickstartStep.click();
    const placeholder = await $('//*[@id="adopt-setup"]//pre[contains(., "YOUR_KEY")]');
    await placeholder.waitForExist({ timeout: 10000 });
    await expect(placeholder).toBeDisplayed();
    for (const pre of await $$('//*[@id="adopt-setup"]//pre')) {
      expect((await pre.getText()).includes('e2e-once-secret-key')).toBe(false);
    }
  });

  it('shows an alert when a fleet backend command fails', async () => {
    await navigateTo('settings');
    const teamTab = await $('[data-testid="settings-tab-team"]');
    await teamTab.waitForExist({ timeout: 10000 });
    await teamTab.click();

    const fleetNav = await $(adoptNav('Fleet'));
    await fleetNav.waitForExist({ timeout: 10000 });
    await fleetNav.click();

    await setInvokeFailure('fleet_task_stats', 'permission denied: fleet stats requires a paid plan');
    try {
      const refresh = await $(panelButton('adopt-fleet', 'Refresh'));
      await refresh.click();
      const alert = await $('//*[@id="adopt-fleet"]//*[@role="alert"][contains(., "not available for your plan")]');
      await alert.waitForExist({ timeout: 10000 });
      await expect(alert).toBeDisplayed();
    } finally {
      await setInvokeFailure('fleet_task_stats', null);
    }
  });

  it('renders the Evidence templates panel and saves then renders a template', async () => {
    await navigateTo('settings');
    const teamTab = await $('[data-testid="settings-tab-team"]');
    await teamTab.waitForExist({ timeout: 10000 });
    await teamTab.click();
    await scrollSettingsTop();

    const nav = await $(adoptNav('Evidence templates'));
    await nav.waitForExist({ timeout: 10000 });
    await nav.click();

    const panel = await $('#adopt-evidence-templates');
    await panel.waitForExist({ timeout: 10000 });
    await expect(panel).toBeDisplayed();
    await expect(await $(panelHeading('adopt-evidence-templates', 'Evidence templates'))).toBeDisplayed();

    // Primary action is present, and the mocked list starts empty.
    const save = await $('[data-testid="evidence-template-save"]');
    await expect(save).toBeDisplayed();
    expect(await save.getText()).toContain('Save template');
    await expect(await $('[data-testid="evidence-template-empty"]')).toBeDisplayed();

    // Save a template through the mocked command, then confirm it renders.
    await $('#evidence-template-name').setValue('E2E evidence template');
    await $('#evidence-template-sections').setValue(JSON.stringify([
      { key: 'access', title: 'Access control', source: 'access_control', control: 'AC-2' },
    ]));
    await save.click();

    const saved = await $('//*[@id="adopt-evidence-templates"]//button[contains(., "E2E evidence template")]');
    await saved.waitForExist({ timeout: 10000 });
    const render = await $('[data-testid="evidence-template-render"]');
    await expect(render).toBeDisplayed();
    await render.click();

    const rendered = await $('[data-testid="evidence-template-rendered"]');
    await rendered.waitForExist({ timeout: 10000 });
    await expect(rendered).toBeDisplayed();
    expect(await rendered.getText()).toContain('E2E evidence template');
    const data = await $('[data-testid="evidence-template-section-data"]');
    expect(await data.getText()).toContain('"source": "access_control"');
    await scrollSettingsTop();
  });

  it('reports no unhandled console errors on the enterprise views', async () => {
    const errors = await recordedErrors();
    if (errors.length > 0) console.log('Enterprise console errors:', errors);
    expect(errors).toEqual([]);
  });
});
