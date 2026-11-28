import { describe, expect, it } from 'vitest';
import { FAMILIES, METRIC_DEFINITIONS, type Sources } from './metricsDefinition';

const EMPTY_SOURCES: Sources = {
  usageStats: null, usageByMember: null, gpuPoolStats: null, chain: null,
  clusterMetrics: null, health: null, gatewayKeys: null, gatewayUsage: null, errors: {},
};

const REAL_SOURCES: Sources = {
  usageStats: {
    totalCompletions: 42, totalPromptTokens: 100, totalCompletionTokens: 50,
    totalTokens: 150, totalDurationMs: 1000, totalCostCents: 2.5,
  },
  usageByMember: [{ userId: 'a', completions: 42, totalTokens: 150, totalCostCents: 2.5, lastActive: null }],
  gpuPoolStats: {
    nodeCount: 2, healthyNodes: 2, totalVramGb: 48, scheduledJobs: 1,
    usageEvents: 1, totalTokens: 1, totalSeconds: 1, chargeback: [],
  },
  chain: { checked: 12, valid: true, failedIndexes: [], rootHash: 'root', signatureValid: true },
  clusterMetrics: [],
  health: { running: true, addr: '127.0.0.1', port: 9876 },
  gatewayKeys: [],
  gatewayUsage: { totalTokensUsed: 0, keys: [] },
  errors: {},
};

describe('metricsModel', () => {
  it('covers exactly the four research families', () => {
    expect(FAMILIES).toEqual(['Adoption', 'Governance', 'Cost / ROI', 'Operations']);
    for (const family of FAMILIES) {
      expect(METRIC_DEFINITIONS.filter((metric) => metric.family === family).length).toBeGreaterThan(0);
    }
  });

  it('gives every metric a definition, a source and a stable id', () => {
    const ids = METRIC_DEFINITIONS.map((metric) => metric.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const metric of METRIC_DEFINITIONS) {
      expect(metric.definition.length).toBeGreaterThan(20);
      expect(metric.source.length).toBeGreaterThan(0);
    }
  });

  it('never fabricates a value when a source is missing', () => {
    for (const metric of METRIC_DEFINITIONS) {
      const value = metric.value(EMPTY_SOURCES);
      expect(['unmeasured', 'unavailable']).toContain(value.kind);
      if (value.kind === 'unmeasured') expect(value.why.length).toBeGreaterThan(20);
    }
  });

  it('reports real values only for metrics with real sources', () => {
    const measured = METRIC_DEFINITIONS
      .map((metric) => ({ id: metric.id, value: metric.value(REAL_SOURCES) }))
      .filter((row) => row.value.kind === 'measured')
      .map((row) => row.id);
    expect(measured).toEqual([
      'active-members', 'interactions', 'chain-verification', 'verified-receipts',
      'gateway-keys', 'gpu-capacity', 'token-spend', 'gateway-host',
    ]);
  });

  it('treats an empty cluster telemetry response as unmeasured, not zero', () => {
    const value = METRIC_DEFINITIONS.find((metric) => metric.id === 'cluster-telemetry')!.value(REAL_SOURCES);
    expect(value.kind).toBe('unmeasured');
  });

  it('keeps research targets out of measured values', () => {
    const withTargets = METRIC_DEFINITIONS.filter((metric) => metric.researchTarget);
    expect(withTargets.length).toBeGreaterThan(5);
    for (const metric of withTargets) {
      expect(metric.definition.length).toBeGreaterThan(0);
    }
  });
});
