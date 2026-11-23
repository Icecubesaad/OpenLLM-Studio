/**
 * Pure helpers for the first-run Private AI setup. No React, no Tauri, no DOM —
 * everything here is deterministic so the golden path can be unit tested.
 */

import type { IntakeRecord } from '../../lib/tauri';

export type DataClass = 'public' | 'internal' | 'confidential';
export type TrafficLevel = 'low' | 'medium' | 'high';
export type EnvironmentKind = 'machine' | 'server' | 'vpc';
export type RiskTier = 1 | 2 | 3;

export interface Baseline {
  evidenceHours: number;
  latencyMs: number;
  exceptionRate: number;
}

export interface IntakeDraft {
  owner: string;
  use_case: string;
  data_class: DataClass;
  traffic: TrafficLevel;
  model_preference: string;
  baseline: Baseline;
}

/** The post-triage `UseCase` row is the whole policy artifact. */
export interface SetupArtifact {
  intake: IntakeRecord;
}

export const SETUP_FLAG = 'openllm-private-setup-v1';

export const STEP_TITLES = [
  'Environment',
  'Use case intake',
  'Risk tier and SLA',
  'Sandbox key',
  'Integrate and test',
  'Production promotion',
  'First evidence',
] as const;

export const STEP_DESCRIPTIONS = [
  'Check what is already reachable before choosing where Private AI runs.',
  'Tell us the workload and its current baseline. Takes about 10 minutes.',
  'The policy assigns a review tier and a service target from your intake.',
  'A scoped key lets one script call the sandbox without touching production.',
  'Confirm the runtime answers, then send one tagged test request.',
  'Review the decision artifact, generate a bundle, and issue the production key.',
  'Generate a signed receipt and see how tampering is detected.',
] as const;

export const ENVIRONMENTS: ReadonlyArray<{
  id: EnvironmentKind;
  label: string;
  detail: string;
}> = [
  { id: 'machine', label: 'This machine', detail: 'Run locally. Prompts and files stay on this computer.' },
  { id: 'server', label: 'My server', detail: 'Point at a server you already control.' },
  { id: 'vpc', label: 'Cloud VPC', detail: 'Use an endpoint inside your own virtual network.' },
];

export const DATA_CLASSES: ReadonlyArray<{ id: DataClass; label: string; why: string }> = [
  { id: 'public', label: 'Public', why: 'Already publishable — no special handling.' },
  { id: 'internal', label: 'Internal', why: 'Staff-only material — the default for most work.' },
  { id: 'confidential', label: 'Confidential', why: 'Restricted data — needs a named reviewer.' },
];

export const TRAFFIC_LEVELS: ReadonlyArray<{ id: TrafficLevel; label: string; why: string }> = [
  { id: 'low', label: 'Low', why: 'A few requests a day, one small team.' },
  { id: 'medium', label: 'Medium', why: 'Steady daily use across a department.' },
  { id: 'high', label: 'High', why: 'Sustained or customer-facing traffic.' },
];

export const DEFAULT_INTAKE: IntakeDraft = {
  owner: '',
  use_case: '',
  data_class: 'internal',
  traffic: 'low',
  model_preference: 'local',
  baseline: { evidenceHours: 2, latencyMs: 1500, exceptionRate: 1 },
};

export const TIER_POLICY: Record<RiskTier, { label: string; businessDays: number; lane: string }> = {
  1: { label: 'Tier 1', businessDays: 5, lane: 'Standing approval' },
  2: { label: 'Tier 2', businessDays: 15, lane: 'Named reviewer' },
  3: { label: 'Tier 3', businessDays: 30, lane: 'Security review' },
};

/** Local preview only; `intake_triage` is the source of truth. */
export function previewTier(intake: IntakeDraft): RiskTier {
  if (intake.data_class === 'confidential') return 3;
  if (intake.data_class === 'internal' && intake.traffic === 'high') return 2;
  return 1;
}

export function slaForTier(tier: unknown): string {
  const days = TIER_POLICY[clampTier(tier)].businessDays;
  return `${days} business days`;
}

export function clampTier(value: unknown): RiskTier {
  const n = Number(value);
  return n === 2 ? 2 : n === 3 ? 3 : 1;
}

export function validateIntake(intake: IntakeDraft): Record<string, string> {
  const errors: Record<string, string> = {};
  if (!intake.owner.trim()) errors.owner = 'Add a name or team so the decision has an owner.';
  if (intake.use_case.trim().length < 8) {
    errors.use_case = 'Describe the workflow in at least eight characters.';
  }
  const { evidenceHours, latencyMs, exceptionRate } = intake.baseline;
  if (!finiteNonNegative(evidenceHours)) errors.evidenceHours = 'Use zero or more hours.';
  if (!finiteNonNegative(latencyMs)) errors.latencyMs = 'Use zero or more milliseconds.';
  if (!finiteNonNegative(exceptionRate) || exceptionRate > 100) {
    errors.exceptionRate = 'Use a percentage between 0 and 100.';
  }
  return errors;
}

export function buildBaselineJson(baseline: Baseline): string {
  return JSON.stringify({
    manual_evidence_hours: finiteNonNegative(baseline.evidenceHours) ? baseline.evidenceHours : 0,
    current_latency_ms: finiteNonNegative(baseline.latencyMs) ? baseline.latencyMs : 0,
    exception_rate_pct: finiteNonNegative(baseline.exceptionRate) ? baseline.exceptionRate : 0,
  });
}

export function parseBaselineJson(json: string | null | undefined): Baseline | null {
  if (!json) return null;
  try {
    const value: unknown = JSON.parse(json);
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const row = value as Record<string, unknown>;
    const hours = Number(row.manual_evidence_hours);
    const latency = Number(row.current_latency_ms);
    const rate = Number(row.exception_rate_pct);
    if (![hours, latency, rate].every(finiteNonNegative)) return null;
    return { evidenceHours: hours, latencyMs: latency, exceptionRate: rate };
  } catch {
    return null;
  }
}

export interface DiscoveredEndpoint {
  id: string;
  label: string;
  kind: string;
  address: string;
  reachable: boolean;
  detail: string | null;
}

/** The backend returns a bare `DiscoveryItem[]`; tolerate wrapped shapes too. */
export function normalizeDiscovery(raw: unknown): DiscoveredEndpoint[] {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : {};
  const rows = Array.isArray(raw)
    ? raw
    : Array.isArray(source.endpoints)
      ? source.endpoints
      : [];
  return rows
    .filter((row): row is Record<string, unknown> => Boolean(row) && typeof row === 'object')
    .map((row, index) => ({
      id: String(row.id ?? `${String(row.kind ?? 'endpoint')}-${index + 1}`),
      label: String(row.name ?? row.label ?? `Endpoint ${index + 1}`),
      kind: String(row.kind ?? 'endpoint'),
      address: String(row.base_url ?? row.address ?? '—'),
      reachable: row.reachable === true,
      detail: row.auth_hint == null ? null : String(row.auth_hint),
    }));
}

export function normalizeIntake(raw: unknown): IntakeRecord | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const row = raw as Record<string, unknown>;
  const id = String(row.id ?? '');
  if (!id) return null;
  return {
    id,
    owner: String(row.owner ?? ''),
    use_case: String(row.use_case ?? ''),
    data_class: String(row.data_class ?? 'internal'),
    traffic: String(row.traffic ?? 'low'),
    model_preference: String(row.model_preference ?? 'local'),
    baseline_json: String(row.baseline_json ?? '{}'),
    tier: row.tier == null ? null : String(row.tier),
    status: String(row.status ?? 'submitted'),
    decision_reason: row.decision_reason == null ? null : String(row.decision_reason),
    review_json: row.review_json == null ? null : String(row.review_json),
    sla_due_at: row.sla_due_at == null ? null : String(row.sla_due_at),
    created_at: String(row.created_at ?? ''),
    updated_at: String(row.updated_at ?? ''),
  };
}

/** Rust stores tiers as `tier1`/`tier2`/`tier3`; accept numeric strings too. */
export function tierOf(record: IntakeRecord | null): RiskTier {
  if (!record?.tier) return 1;
  const raw = record.tier.toLowerCase();
  if (raw.includes('3')) return 3;
  if (raw.includes('2')) return 2;
  return 1;
}

export function reviewRequired(record: IntakeRecord | null): boolean {
  return record?.status !== 'approved';
}

/** Long keys and hashes are unreadable inline — keep the head and tail. */
export function shortSecret(value: string | null | undefined, head = 6, tail = 4): string {
  if (!value) return '—';
  return value.length <= head + tail + 1 ? value : `${value.slice(0, head)}…${value.slice(-tail)}`;
}

/** A benign, JSON-valid mutation used to demonstrate signature verification. */
export function tamperPassport(json: string): string | null {
  try {
    const parsed: unknown = JSON.parse(json);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const copy: Record<string, unknown> = { ...(parsed as Record<string, unknown>) };
    copy.product = 'tampered-copy';
    return JSON.stringify(copy, null, 2);
  } catch {
    return null;
  }
}

function finiteNonNegative(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}
