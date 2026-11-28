import { describe, expect, it } from 'vitest';
import {
  DEFAULT_INTAKE,
  buildBaselineJson,
  clampTier,
  normalizeDiscovery,
  normalizeIntake,
  parseBaselineJson,
  previewTier,
  reviewRequired,
  shortSecret,
  slaForTier,
  tamperPassport,
  tierOf,
  validateIntake,
  type IntakeDraft,
} from './privateAiHelpers';
import type { IntakeRecord } from '../../lib/tauri';

const filled = (): IntakeDraft => ({
  ...DEFAULT_INTAKE,
  owner: 'dev@example.com',
  use_case: 'Draft replies from internal runbooks',
});

describe('intake validation', () => {
  it('accepts a complete intake with default baseline', () => {
    expect(validateIntake(filled())).toEqual({});
  });

  it('names each missing or invalid field with a recovery hint', () => {
    const errors = validateIntake({
      ...filled(),
      owner: '   ',
      use_case: 'short',
      baseline: { evidenceHours: -1, latencyMs: Number.NaN, exceptionRate: 140 },
    });
    expect(errors.owner).toMatch(/owner/i);
    expect(errors.use_case).toMatch(/eight characters/);
    expect(errors.evidenceHours).toMatch(/zero or more hours/);
    expect(errors.latencyMs).toMatch(/milliseconds/);
    expect(errors.exceptionRate).toMatch(/0 and 100/);
  });
});

describe('baseline serialization', () => {
  it('round-trips the three baseline fields', () => {
    const baseline = { evidenceHours: 3.5, latencyMs: 820, exceptionRate: 2.25 };
    expect(parseBaselineJson(buildBaselineJson(baseline))).toEqual(baseline);
  });

  it('rejects malformed or incomplete JSON', () => {
    expect(parseBaselineJson('not json')).toBeNull();
    expect(parseBaselineJson('{"manual_evidence_hours":-2}')).toBeNull();
    expect(parseBaselineJson(null)).toBeNull();
  });
});

describe('tier preview and SLA', () => {
  it('uses the conservative tier for confidential data', () => {
    expect(previewTier({ ...filled(), data_class: 'confidential' })).toBe(3);
  });

  it('promotes high-traffic internal work to tier 2', () => {
    expect(previewTier({ ...filled(), traffic: 'high' })).toBe(2);
  });

  it('keeps public work at tier 1 regardless of traffic', () => {
    expect(previewTier({ ...filled(), data_class: 'public', traffic: 'high' })).toBe(1);
  });

  it('maps tiers to 5 / 15 / 30 business days and clamps unknown values', () => {
    expect([1, 2, 3].map(slaForTier)).toEqual([
      '5 business days',
      '15 business days',
      '30 business days',
    ]);
    expect(clampTier(9)).toBe(1);
    expect(clampTier('2')).toBe(2);
  });
});

describe('backend response normalization', () => {
  it('maps Rust DiscoveryItem fields from a bare array or a wrapped shape', () => {
    const bare = normalizeDiscovery([{
      kind: 'ollama', name: 'Local runtime', base_url: 'http://127.0.0.1:11434',
      reachable: true, auth_hint: 'No credentials',
    }]);
    expect(bare[0]).toMatchObject({
      label: 'Local runtime', address: 'http://127.0.0.1:11434', reachable: true, detail: 'No credentials',
    });
    const wrapped = normalizeDiscovery({ endpoints: [{ name: 'Server', address: 'https://example.test' }] });
    expect(wrapped[0]).toMatchObject({ label: 'Server', address: 'https://example.test', reachable: false });
  });

  it('drops non-object discovery rows', () => {
    expect(normalizeDiscovery([null, 'bad', { name: 'good' }])).toHaveLength(1);
  });

  it('requires an id on an intake record', () => {
    expect(normalizeIntake({ owner: 'no id' })).toBeNull();
    expect(normalizeIntake({ id: 'intake-1', data_class: 'confidential' })).toMatchObject({
      id: 'intake-1', data_class: 'confidential', status: 'submitted', tier: null,
    });
  });
});

describe('policy artifact from the Rust UseCase row', () => {
  const record = (tier: string, status: string): IntakeRecord => ({
    id: 'intake-1', owner: 'qa@example.com', use_case: 'Draft replies', data_class: 'internal',
    traffic: 'low', model_preference: 'local', baseline_json: '{}', tier, status,
    decision_reason: null, review_json: null, sla_due_at: null,
    created_at: '', updated_at: '',
  });

  it('reads tier1/2/3 strings and defaults to tier 1', () => {
    expect(tierOf(record('tier1', 'approved'))).toBe(1);
    expect(tierOf(record('tier2', 'triaged'))).toBe(2);
    expect(tierOf(record('tier3', 'triaged'))).toBe(3);
    expect(tierOf(record('', 'submitted'))).toBe(1);
  });

  it('treats only an approved row as auto-approved', () => {
    expect(reviewRequired(record('tier1', 'approved'))).toBe(false);
    expect(reviewRequired(record('tier2', 'triaged'))).toBe(true);
    expect(reviewRequired(null)).toBe(true);
  });
});

describe('receipt helpers', () => {
  it('shortens long secrets without echoing the middle', () => {
    expect(shortSecret('abcdefghijklmnop', 4, 3)).toBe('abcd…nop');
    expect(shortSecret('short', 4, 3)).toBe('short');
  });

  it('makes a JSON-valid tampered copy of a passport', () => {
    const original = JSON.stringify({ product: { name: 'Studio' }, signature: 'sig' });
    const changed = tamperPassport(original);
    expect(changed).not.toBeNull();
    expect(JSON.parse(changed!)).toMatchObject({ signature: 'sig', product: 'tampered-copy' });
    expect(tamperPassport('{not json')).toBeNull();
  });
});
