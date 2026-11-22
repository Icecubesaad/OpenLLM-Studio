/**
 * Small pure helpers shared by the ADOPT pillar panels. Keeping the maths and
 * formatting here makes the panels easy to reason about (and testable without
 * a DOM or a Tauri runtime).
 */

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const value = bytes / 1024 ** i;
  return `${value >= 10 || i === 0 ? Math.round(value) : value.toFixed(1)} ${units[i]}`;
}

/** Long hashes / keys are unreadable in a table — keep the head and tail. */
export function shortHash(hash: string | null | undefined, head = 10, tail = 6): string {
  if (!hash) return '—';
  return hash.length <= head + tail + 1 ? hash : `${hash.slice(0, head)}…${hash.slice(-tail)}`;
}

export function formatTimestamp(value: string | null | undefined): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString();
}

export type FitVerdict = 'good' | 'okay' | 'light';

export interface HardwareFit {
  verdict: FitVerdict;
  summary: string;
  recommendedModel: string;
  notes: string[];
}

/** Heuristic, deliberately conservative: VRAM first, then system RAM. */
export function hardwareFit(hw: {
  vram_gb: number;
  ram_gb: number;
  gpu_backend: string;
}): HardwareFit {
  const vram = Number.isFinite(hw.vram_gb) ? Math.max(0, hw.vram_gb) : 0;
  const ram = Number.isFinite(hw.ram_gb) ? Math.max(0, hw.ram_gb) : 0;
  const cpuOnly = hw.gpu_backend === 'cpu_only' || vram === 0;
  const notes: string[] = [];

  if (cpuOnly) {
    notes.push('No dedicated GPU was detected. Inference will run on CPU and will be slower.');
  }
  if (ram < 8) {
    notes.push('Under 8 GB of system RAM limits useful model sizes.');
  }
  if (vram > 0 && vram < 6) {
    notes.push('With under 6 GB of VRAM, use a smaller model or a heavier quantization.');
  }

  if (cpuOnly || ram < 8) {
    return {
      verdict: 'light',
      summary: 'Suitable for small models and evaluation, not heavy workloads.',
      recommendedModel: 'Qwen2.5 0.5B / Llama 3.2 1B — Q4_K_M, CPU friendly',
      notes,
    };
  }
  if (vram >= 12 || (vram === 0 && ram >= 32)) {
    return {
      verdict: 'good',
      summary: 'Comfortable for a mid-size local model with room for a longer context.',
      recommendedModel: 'Llama 3.1 8B or Qwen2.5 7B — Q4_K_M',
      notes,
    };
  }
  return {
    verdict: 'okay',
    summary: 'Workable for compact models; choose a 4-bit quantization and shorter context.',
    recommendedModel: 'Phi-3 mini or Mistral 7B — Q4_K_M',
    notes,
  };
}

export interface RoiInput {
  /** One-off hardware spend attributed to local inference (USD). */
  hardwareUpfront: number;
  hoursPerMonth: number;
  powerKw: number;
  electricityRate: number;
  cloudMonthly: number;
  /** Amortisation window in months. */
  lifespanMonths: number;
}

export interface RoiEstimate {
  localMonthly: number;
  monthlySaving: number;
  annualSaving: number;
  breakEvenMonths: number | null;
}

/** Rough order-of-magnitude model: no new deps, no claims of precision. */
export function estimateRoi(input: RoiInput): RoiEstimate {
  const num = (v: number, fallback = 0) => (Number.isFinite(v) ? Math.max(0, v) : fallback);
  const upfront = num(input.hardwareUpfront);
  const hours = num(input.hoursPerMonth);
  const power = num(input.powerKw);
  const rate = num(input.electricityRate);
  const lifespan = Math.max(1, num(input.lifespanMonths, 36));
  const cloud = num(input.cloudMonthly);

  const electricity = hours * power * rate;
  const localMonthly = electricity + upfront / lifespan;
  const monthlySaving = cloud - localMonthly;
  const breakEvenMonths = monthlySaving > 0 ? Math.ceil(upfront / monthlySaving) : null;
  return {
    localMonthly,
    monthlySaving,
    annualSaving: monthlySaving * 12,
    breakEvenMonths,
  };
}

export interface Quickstart {
  curl: string;
  python: string;
  openai: string;
}

/** Build copy-paste snippets. The key is embedded only in the returned strings. */
export function quickstart(baseUrl: string, key: string): Quickstart {
  const url = `${baseUrl.replace(/\/+$/, '')}/v1/chat/completions`;
  return {
    curl: [
      `curl ${url} \\`,
      `  -H "Authorization: Bearer ${key}" \\`,
      '  -H "Content-Type: application/json" \\',
      `  -d '{"model":"local","messages":[{"role":"user","content":"Hello"}]}'`,
    ].join('\n'),
    python: [
      'import requests',
      '',
      `r = requests.post(${JSON.stringify(url)},`,
      `    headers={"Authorization": "Bearer ${key}"},`,
      '    json={"model": "local", "messages": [{"role": "user", "content": "Hello"}]},',
      ')',
      'print(r.json())',
    ].join('\n'),
    openai: [
      'from openai import OpenAI',
      '',
      'client = OpenAI(',
      `    base_url=${JSON.stringify(baseUrl.replace(/\/+$/, '') + '/v1')},`,
      `    api_key=${JSON.stringify(key)},`,
      ')',
      'print(client.chat.completions.create(',
      '    model="local", messages=[{"role": "user", "content": "Hello"}]',
      ').choices[0].message.content)',
    ].join('\n'),
  };
}

export function usd(value: number): string {
  if (!Number.isFinite(value)) return '—';
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 2 }).format(value);
}
