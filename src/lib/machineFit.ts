import type { HardwareInfo } from './types';
import { estimateModelVramGb } from './modelSize';

/** Parameter counts (billions) shown on the fit meter. */
export const FIT_SIZES_B = [3, 7, 14, 32, 70] as const;

export interface MemoryBudget {
  gb: number;
  /** Where models would load: GPU memory, or system RAM on CPU-only machines. */
  kind: 'gpu' | 'ram';
}

/** Memory this machine can realistically give a model. */
export function memoryBudget(hw: HardwareInfo): MemoryBudget {
  const vram = hw.usable_vram_gb ?? hw.vram_gb;
  if (vram > 0) return { gb: vram, kind: 'gpu' };
  // CPU inference shares RAM with the OS and other apps.
  const ram = hw.usable_ram_gb ?? hw.ram_gb * 0.7;
  return { gb: Math.max(0, ram), kind: 'ram' };
}

export interface FitRung {
  sizeB: number;
  needGb: number;
  fits: boolean;
}

export function fitRungs(budget: MemoryBudget): FitRung[] {
  return FIT_SIZES_B.map((sizeB) => {
    const needGb = estimateModelVramGb(`${sizeB}b`);
    return { sizeB, needGb, fits: needGb <= budget.gb };
  });
}

/** Largest meter size that fits, or null when even the smallest does not. */
export function largestFit(rungs: FitRung[]): FitRung | null {
  const fitting = rungs.filter((r) => r.fits);
  return fitting.length > 0 ? fitting[fitting.length - 1] : null;
}

export function formatGb(gb: number): string {
  return gb >= 10 ? `${Math.round(gb)} GB` : `${gb.toFixed(1)} GB`;
}
