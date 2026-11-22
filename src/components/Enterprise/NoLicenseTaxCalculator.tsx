import { useState } from 'react';
import {
  Field,
  Notice,
  Section,
  Select,
  StatStrip,
  TableShell,
  TextInput,
  tdClass,
  thClass,
} from '../settings/SettingsKit';
import { usd } from './enterpriseUtils';

/**
 * No-License-Tax calculator (A4).
 *
 * The maths is exported as a pure function so it can be unit tested without a
 * DOM or a Tauri runtime. All numbers are planning estimates from published
 * list prices, not quotes — see SOURCE_DATE shown in the UI.
 */
export const SOURCE_DATE = '2026-11-22';
export const NIM_PER_GPU_PER_YEAR = 4_500;
export const HOURS_PER_YEAR = 8_760; // 365 * 24
export const DEFAULT_YEARS = 4;

export const GPU_RENTAL = {
  H100: { label: 'H100', hourlyUsd: 4.2 },
  H200: { label: 'H200', hourlyUsd: 5.7 },
  B200: { label: 'B200', hourlyUsd: 8.19 },
} as const;

export type GpuKind = keyof typeof GPU_RENTAL;

export interface LicenseTaxInput {
  gpuKind: GpuKind;
  gpuCount: number;
  /** Percentage of the year the GPUs are actually used (0-100). */
  utilizationPct: number;
  years: number;
}

export interface LicenseTaxEstimate {
  hourlyUsd: number;
  nimLicensePerGpuPerYear: number;
  /** Total NIM licence line over the window. */
  nimLicenseTotal: number;
  /** Bare vLLM has no inference licence fee. */
  vllmLicenseTotal: number;
  licenseSavings: number;
  /** Rented compute over the window at the chosen utilization. */
  rentedComputeTotal: number;
  nimTotalTco: number;
  vllmTotalTco: number;
  /** Utilization at which the annual NIM fee equals a full year of rent. */
  breakEvenUtilizationPct: number | null;
  /** NIM fee spread over the hours actually used. */
  effectiveLicensePerUsedHour: number | null;
}

function finite(value: number, fallback: number): number {
  return Number.isFinite(value) ? value : fallback;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * Compare NIM licensing against bare vLLM on rented GPUs.
 *
 * Both paths pay the same rented compute; the difference is the $4,500/GPU/yr
 * licence line. "Break-even utilization" is the fraction of the year at which
 * that fixed annual fee equals the cost of renting the GPU for the hours used.
 */
export function computeLicenseTax(input: LicenseTaxInput): LicenseTaxEstimate {
  const kind = input.gpuKind in GPU_RENTAL ? input.gpuKind : 'H100';
  const hourlyUsd = GPU_RENTAL[kind].hourlyUsd;
  const gpus = Math.max(1, Math.floor(finite(input.gpuCount, 1)));
  const utilization = clamp(finite(input.utilizationPct, 0), 0, 100) / 100;
  const years = clamp(Math.floor(finite(input.years, DEFAULT_YEARS)), 1, 4);

  const nimLicenseTotal = NIM_PER_GPU_PER_YEAR * gpus * years;
  const vllmLicenseTotal = 0;
  const rentedComputeTotal = hourlyUsd * HOURS_PER_YEAR * utilization * gpus * years;
  const fullYearRentPerGpu = hourlyUsd * HOURS_PER_YEAR;
  const breakEvenUtilizationPct =
    fullYearRentPerGpu > 0 ? (NIM_PER_GPU_PER_YEAR / fullYearRentPerGpu) * 100 : null;
  const effectiveLicensePerUsedHour =
    utilization > 0 ? NIM_PER_GPU_PER_YEAR / (HOURS_PER_YEAR * utilization) : null;

  return {
    hourlyUsd,
    nimLicensePerGpuPerYear: NIM_PER_GPU_PER_YEAR,
    nimLicenseTotal,
    vllmLicenseTotal,
    licenseSavings: nimLicenseTotal - vllmLicenseTotal,
    rentedComputeTotal,
    nimTotalTco: nimLicenseTotal + rentedComputeTotal,
    vllmTotalTco: vllmLicenseTotal + rentedComputeTotal,
    breakEvenUtilizationPct,
    effectiveLicensePerUsedHour,
  };
}

const pct = (value: number | null) =>
  value === null ? '—' : `${value.toFixed(1)}%`;

/** Interactive, clearly-labelled estimate. No claim of price accuracy is made. */
export function NoLicenseTaxCalculator() {
  const [gpuKind, setGpuKind] = useState<GpuKind>('H100');
  const [gpuCount, setGpuCount] = useState(4);
  const [utilizationPct, setUtilizationPct] = useState(35);
  const [years, setYears] = useState(DEFAULT_YEARS);

  const estimate = computeLicenseTax({ gpuKind, gpuCount, utilizationPct, years });

  return (
    <Section
      id="adopt-license-tax"
      icon="chart"
      title="No-license tax calculator"
      description="Compare a per-GPU inference licence against a bare open-source engine on rented GPUs. Change the assumptions to match your deployment; the difference is the licence line."
    >
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Field label="GPU" htmlFor="tax-gpu">
          <Select id="tax-gpu" value={gpuKind} onChange={(e) => setGpuKind(e.target.value as GpuKind)}>
            {(Object.keys(GPU_RENTAL) as GpuKind[]).map((kind) => (
              <option key={kind} value={kind}>
                {GPU_RENTAL[kind].label} — {usd(GPU_RENTAL[kind].hourlyUsd)}/hr
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Number of GPUs" htmlFor="tax-count">
          <TextInput
            id="tax-count"
            type="number"
            min={1}
            max={256}
            value={gpuCount}
            onChange={(e) => setGpuCount(Number(e.target.value))}
          />
        </Field>
        <Field label="Utilization (%)" htmlFor="tax-util" hint="Share of the year the GPUs are doing useful work.">
          <TextInput
            id="tax-util"
            type="number"
            min={0}
            max={100}
            step={1}
            value={utilizationPct}
            onChange={(e) => setUtilizationPct(Number(e.target.value))}
          />
        </Field>
        <Field label="Years" htmlFor="tax-years">
          <Select id="tax-years" value={years} onChange={(e) => setYears(Number(e.target.value))}>
            {[1, 2, 3, 4].map((y) => <option key={y} value={y}>{y} year{y > 1 ? 's' : ''}</option>)}
          </Select>
        </Field>
      </div>

      <div className="mt-5">
        <StatStrip items={[
          {
            label: `${years}-yr licence tax`,
            value: usd(estimate.nimLicenseTotal),
            hint: `NIM at ${usd(NIM_PER_GPU_PER_YEAR)}/GPU/yr`,
          },
          { label: 'Bare vLLM licence', value: usd(estimate.vllmLicenseTotal), hint: 'open engine — no inference licence' },
          {
            label: 'Break-even utilization',
            value: pct(estimate.breakEvenUtilizationPct),
            hint: 'fee equals rent for hours used',
          },
          {
            label: `${years}-yr TCO difference`,
            value: usd(estimate.licenseSavings),
            hint: estimate.licenseSavings >= 0 ? 'saved without NIM' : 'NIM is cheaper',
          },
        ]} />
      </div>

      <div className="mt-5">
        <TableShell caption={`${years}-year total cost of ownership comparison`}>
          <thead>
            <tr className="border-b border-[rgba(250,249,245,0.07)]">
              <th className={thClass}>Line item</th>
              <th className={thClass}>With NIM</th>
              <th className={thClass}>Bare vLLM</th>
            </tr>
          </thead>
          <tbody>
            <tr className="border-t border-[rgba(250,249,245,0.05)]">
              <td className={tdClass}>Inference licence ({years} yr)</td>
              <td className={`${tdClass} tabular-nums`}>{usd(estimate.nimLicenseTotal)}</td>
              <td className={`${tdClass} tabular-nums`}>{usd(estimate.vllmLicenseTotal)}</td>
            </tr>
            <tr className="border-t border-[rgba(250,249,245,0.05)]">
              <td className={tdClass}>
                Rented compute ({estimate.hourlyUsd.toFixed(2)}/GPU/hr at {Math.round(clamp(finite(utilizationPct, 0), 0, 100))}%)
              </td>
              <td className={`${tdClass} tabular-nums`}>{usd(estimate.rentedComputeTotal)}</td>
              <td className={`${tdClass} tabular-nums`}>{usd(estimate.rentedComputeTotal)}</td>
            </tr>
            <tr className="border-t border-[rgba(250,249,245,0.05)]">
              <td className={`${tdClass} font-medium text-[#faf9f5]`}>Total {years}-yr TCO</td>
              <td className={`${tdClass} font-medium tabular-nums text-[#faf9f5]`}>{usd(estimate.nimTotalTco)}</td>
              <td className={`${tdClass} font-medium tabular-nums text-[#faf9f5]`}>{usd(estimate.vllmTotalTco)}</td>
            </tr>
          </tbody>
        </TableShell>
      </div>

      <p className="mt-3 text-[12.5px] leading-relaxed text-[#a09d96]">
        At {Math.round(clamp(finite(utilizationPct, 0), 0, 100))}% utilization the licence adds{' '}
        {estimate.effectiveLicensePerUsedHour === null
          ? 'no per-hour figure (no hours used)'
          : `${usd(estimate.effectiveLicensePerUsedHour)} per used GPU-hour`}.
        Break-even is {pct(estimate.breakEvenUtilizationPct)} for the selected GPU: below it the fixed annual
        fee costs more than renting the GPUs for the hours you actually use.
      </p>

      <div className="mt-4">
        <Notice tone="warn" title="Estimate — not a quote or financial advice">
          Planning figures only. Uses {usd(NIM_PER_GPU_PER_YEAR)}/GPU/yr for NVIDIA NIM and{' '}
          {usd(GPU_RENTAL.H100.hourlyUsd)}/{usd(GPU_RENTAL.H200.hourlyUsd)}/{usd(GPU_RENTAL.B200.hourlyUsd)} per
          GPU-hour for H100/H200/B200 list rental prices observed {SOURCE_DATE}. Excludes power, support,
          reservations, discounts, egress and staff time. NIM may include support and optimisations not priced
          here. Verify current prices with your vendor before making a decision.
        </Notice>
      </div>
    </Section>
  );
}
