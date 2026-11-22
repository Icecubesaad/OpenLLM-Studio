import { describe, expect, it } from 'vitest';
import {
  computeLicenseTax,
  DEFAULT_YEARS,
  GPU_RENTAL,
  HOURS_PER_YEAR,
  NIM_PER_GPU_PER_YEAR,
  type LicenseTaxInput,
} from './NoLicenseTaxCalculator';

const base: LicenseTaxInput = {
  gpuKind: 'H100',
  gpuCount: 1,
  utilizationPct: 100,
  years: 4,
};

describe('no-license tax calculator', () => {
  it('prices the NIM licence line at $4,500/GPU/yr over the window', () => {
    const estimate = computeLicenseTax(base);
    expect(estimate.nimLicensePerGpuPerYear).toBe(4_500);
    expect(estimate.nimLicenseTotal).toBe(4_500 * 4);
    expect(estimate.vllmLicenseTotal).toBe(0);
    expect(estimate.licenseSavings).toBe(18_000);
    expect(DEFAULT_YEARS).toBe(4);
  });

  it('scales the licence tax with GPU count', () => {
    const estimate = computeLicenseTax({ ...base, gpuCount: 4 });
    expect(estimate.nimLicenseTotal).toBe(NIM_PER_GPU_PER_YEAR * 4 * 4);
  });

  it('computes rented compute from hourly rate, utilization and hours in a year', () => {
    const fullYear = computeLicenseTax(base);
    expect(fullYear.hourlyUsd).toBe(GPU_RENTAL.H100.hourlyUsd);
    expect(fullYear.rentedComputeTotal).toBeCloseTo(4.2 * HOURS_PER_YEAR * 4, 5);

    const halfUsed = computeLicenseTax({ ...base, utilizationPct: 50 });
    expect(halfUsed.rentedComputeTotal).toBeCloseTo(fullYear.rentedComputeTotal / 2, 5);
    expect(halfUsed.effectiveLicensePerUsedHour).toBeCloseTo(4_500 / (HOURS_PER_YEAR * 0.5), 5);
  });

  it('derives break-even utilization from the annual fee and the rental rate', () => {
    const h100 = computeLicenseTax({ ...base, years: 1 });
    expect(h100.breakEvenUtilizationPct).toBeCloseTo((4_500 / (4.2 * HOURS_PER_YEAR)) * 100, 5);
    expect(h100.breakEvenUtilizationPct).toBeCloseTo(12.2309, 3);

    const h200 = computeLicenseTax({ ...base, gpuKind: 'H200', years: 1 });
    expect(h200.breakEvenUtilizationPct).toBeLessThan(h100.breakEvenUtilizationPct!);

    const b200 = computeLicenseTax({ ...base, gpuKind: 'B200', years: 1 });
    expect(b200.breakEvenUtilizationPct).toBeLessThan(h200.breakEvenUtilizationPct!);
  });

  it('keeps the 4-year TCO difference equal to the licence line', () => {
    const estimate = computeLicenseTax({ ...base, gpuKind: 'B200', gpuCount: 2, utilizationPct: 25 });
    expect(estimate.nimTotalTco - estimate.vllmTotalTco).toBeCloseTo(estimate.licenseSavings, 5);
    expect(estimate.licenseSavings).toBe(NIM_PER_GPU_PER_YEAR * 2 * 4);
  });

  it('clamps invalid inputs instead of producing NaN', () => {
    const estimate = computeLicenseTax({
      gpuKind: 'H100',
      gpuCount: 0,
      utilizationPct: -20,
      years: 99,
    });
    expect(Number.isFinite(estimate.nimTotalTco)).toBe(true);
    expect(estimate.nimLicenseTotal).toBe(NIM_PER_GPU_PER_YEAR * 1 * 4);
    expect(estimate.rentedComputeTotal).toBe(0);
    expect(estimate.effectiveLicensePerUsedHour).toBeNull();

    const nan = computeLicenseTax({ ...base, utilizationPct: Number.NaN, gpuCount: Number.NaN });
    expect(Number.isFinite(nan.nimTotalTco)).toBe(true);
    expect(nan.rentedComputeTotal).toBe(0);
  });
});
