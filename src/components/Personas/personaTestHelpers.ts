/** Deterministic snake_case backend responses shared by persona/metrics tests. */
export const PERSONA_HANDLERS: Record<string, unknown> = {
  rbac_my_permissions: {
    role: 'owner',
    permissions: ['audit:read', 'compliance:export', 'seat:manage', 'fleet:read', 'gateway:key_manage', 'access:read'],
    actor: { email: 'owner@example.com', role: 'owner', source: 'test' },
    enforce_sso: false,
  },
  verify_audit_chain: {
    checked: 12, valid: true, signature_valid: true,
    failed_indexes: [], root_hash: 'root-hash-1234567890',
  },
  get_enforced_restrictions: { disabled_features: ['external-models'], model_host: null, force_local_only: true },
  evidence_template_list: [
    { id: 'tpl-1', name: 'SOC 2 baseline', sections_json: '[{"key":"a"},{"key":"b"}]', created_by: 'owner@example.com', created_at: '2026-11-01T00:00:00Z' },
  ],
  evidence_template_selected: { id: 'tpl-1', name: 'SOC 2 baseline', sections_json: '[{"key":"a"}]', created_by: 'owner@example.com', created_at: '2026-11-01T00:00:00Z' },
  evidence_scheduled_list: [
    { id: 'sched-1', format: 'json', interval_hours: 168, recipient: 'grc@example.com', enabled: 1, created_by: 'owner@example.com', created_at: '2026-11-02T00:00:00Z' },
  ],
  evidence_retention_policy: { months: 6, legal_hold: false, updated_at: '2026-11-02T00:00:00Z', updated_by: 'owner@example.com' },
  list_team_members: [
    { id: 'm1', email: 'owner@example.com', name: 'Owner', role: 'admin', status: 'active' },
    { id: 'm2', email: 'dev@example.com', name: 'Dev', role: 'member', status: 'active' },
  ],
  check_sso_enforcement: { enforced: true, has_valid_session: true, satisfied: true, reason: '' },
  get_sso_config: { provider_type: 'oidc', provider_name: 'Acme IdP', issuer_url: '', client_id: '', client_secret: null, redirect_uri: '', scopes: [], group_tier_mapping: {}, enforce_sso: true },
  scim_status: { enabled: true, endpoint: 'https://scim.example.com', last_sync_at: '2026-11-20T00:00:00Z', last_error: null },
  access_review_list: [
    { id: 'rev-1', campaign_name: 'Q4 access review', created_by: 'owner@example.com', due_at: '2026-12-15T00:00:00Z', status: 'open', created_at: '2026-11-24T00:00:00Z', completed_at: null },
  ],
  jit_list: [
    { id: 'jit-1', resource: 'prod-db', reason: 'incident 42', requester: 'dev@example.com', approver: null, duration_minutes: 30, status: 'pending', created_at: '2026-11-23T00:00:00Z', expires_at: '2026-11-24T00:00:00Z', decided_at: null },
  ],
  jit_approve: { id: 'jit-1', resource: 'prod-db', reason: 'incident 42', requester: 'dev@example.com', approver: 'owner@example.com', duration_minutes: 30, status: 'approved', created_at: '2026-11-23T00:00:00Z', expires_at: '2026-11-24T00:00:00Z', decided_at: '2026-11-23T01:00:00Z' },
  get_user_profile: { name: 'Owner', email: 'owner@example.com' },
  nhi_list: [
    { id: 'nhi-1', name: 'billing-agent', owner: 'finance@example.com', purpose: 'Reconcile invoices', expires_at: '2026-12-31T00:00:00Z', status: 'active', created_at: '2026-11-01T00:00:00Z', revoked_at: null },
  ],
  nhi_register: { id: 'nhi-2', name: 'new-agent', owner: 'team@example.com', purpose: 'Triage', expires_at: '2026-12-31T00:00:00Z', status: 'active', created_at: '2026-11-23T00:00:00Z', revoked_at: null },
  nhi_revoke: { id: 'nhi-1', name: 'billing-agent', owner: 'finance@example.com', purpose: 'Reconcile invoices', expires_at: '2026-12-31T00:00:00Z', status: 'revoked', created_at: '2026-11-01T00:00:00Z', revoked_at: '2026-11-23T00:00:00Z' },
  provider_list: [{ id: 'local-llama', kind: 'local', kind_label: 'Local / on-prem', data_class: 'confidential', model: 'llama3.2:3b' }],
  provider_health: true,
  discovery_scan: {
    scanned_at: '2026-11-23T08:00:00Z',
    endpoints: [{ id: 'local', label: 'Local runtime', kind: 'local', address: 'http://127.0.0.1:11434', reachable: true, detail: 'Responded' }],
  },
  fleet_task_stats: { queued: 1, running: 0, completed: 4, failed: 0, cancelled: 0, total: 5 },
  fleet_list_tasks: [{ id: 'task-1', title: 'Nightly eval', prompt: '', status: 'completed', assigned_node: 'node-a', created_by: 'owner@example.com', created_at: '2026-11-22T00:00:00Z', updated_at: '2026-11-22T00:00:00Z', result: null, error: null, attempts: 1, max_attempts: 3 }],
  intake_list: [
    { id: 'intake-1', owner: 'dev@example.com', use_case: 'Contract review', data_class: 'confidential', traffic: 'low', model_preference: 'local', baseline_json: '{}', tier: '2', status: 'triaged', decision_reason: null, review_json: null, sla_due_at: '2026-12-15T00:00:00Z', created_at: '2026-11-20T00:00:00Z', updated_at: '2026-11-21T00:00:00Z' },
  ],
  intake_create: { id: 'intake-2', owner: 'dev@example.com', use_case: 'New workflow', data_class: 'internal', traffic: 'low', model_preference: 'local', baseline_json: '{}', created_at: '2026-11-23T00:00:00Z' },
  deploy_bundle_generate: { intake_id: 'intake-1', target: 'sandbox', path: '/tmp/bundle.json', bundle_json: '{}', sha256: 'abc123', created_at: '2026-11-23T00:00:00Z' },
  starter_kit_list: [
    { id: 'kit-1', name: 'Clinical docs', vertical: 'Healthcare', description: 'Draft clinical notes locally.', models: ['llama3'], mcp_servers: [], policy: {}, compliance_controls: ['BAA'] },
  ],
  gateway_list_client_keys: [
    { id: 'key-1', name: 'sandbox-dev', key_prefix: 'sk_sbx', scopes: ['inference:chat'], token_budget: 1000, tokens_used: 120, rate_limit_per_min: 10, created_at: '2026-11-01T00:00:00Z', revoked_at: null },
  ],
  gateway_usage: { total_tokens_used: 120, keys: [{ id: 'key-1', name: 'sandbox-dev', tokens_used: 120, token_budget: 1000 }] },
  get_usage_stats: { total_completions: 42, total_prompt_tokens: 1000, total_completion_tokens: 500, total_tokens: 1500, total_duration_ms: 60000, total_cost_cents: 3.5 },
  get_usage_by_member: [{ user_id: 'dev@example.com', completions: 42, total_tokens: 1500, total_cost_cents: 3.5, last_active: '2026-11-23T00:00:00Z' }],
  gpu_pool_stats: { node_count: 2, healthy_nodes: 2, total_vram_gb: 48, scheduled_jobs: 1, usage_events: 9, total_tokens: 1500, total_seconds: 600, chargeback: [] },
  get_cluster_metrics: [],
  get_team_host_status: { running: true, addr: '127.0.0.1', port: 9876 },
};

/** Install a default implementation on a mocked `invoke`. */
export function installPersonaHandlers(invokeMock: {
  mockImplementation: (fn: (command: string, args?: Record<string, unknown>) => Promise<unknown>) => unknown;
}): void {
  invokeMock.mockImplementation((command: string) => {
    if (command in PERSONA_HANDLERS) return Promise.resolve(PERSONA_HANDLERS[command]);
    return Promise.reject(new Error(`Unexpected command: ${command}`));
  });
}
