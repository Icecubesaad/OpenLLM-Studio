import { useEffect, useState, type ReactNode } from 'react';
import { BorderBeam } from 'border-beam';
import { ThinkingOrb } from 'thinking-orbs';
import type { OptimizationSettings, HardwareInfo } from '../lib/types';
import { runtimeBench, runtimeVersion, type BenchResult } from '../lib/coding/tauri';
import {
  Button,
  Notice,
  Section,
  SettingsGroup,
  SettingsRow,
  Segmented,
  Select,
  Slider,
  StatusPill,
  TextInput,
  Toggle,
  cx,
  errorMessage,
  usePrefersReducedMotion,
} from './settings/SettingsKit';

interface OptimizationSettingsSectionProps {
  settings: OptimizationSettings | null;
  hardwareInfo: HardwareInfo | null;
  onChange: (settings: OptimizationSettings) => void;
  disabled?: boolean;
}

const CTX_MIN = 2048;
const CTX_MAX = 262144;
const CTX_STEP = 1024;
const CTX_PRESETS = [4096, 8192, 16384, 32768, 65536, 131072, 262144];
const BATCH_MIN = 128;
const BATCH_MAX = 2048;

/** Share of f16 cache memory each KV precision needs. "auto" is treated as f16. */
const CACHE_PRECISION: Record<string, number> = { auto: 1, f16: 1, q8_0: 0.5, q4_0: 0.25 };

const CACHE_OPTIONS = [
  { value: 'auto', label: 'Automatic' },
  { value: 'f16', label: '16-bit (f16)' },
  { value: 'q8_0', label: '8-bit (q8_0)' },
  { value: 'q4_0', label: '4-bit (q4_0)' },
];

/** Rough KV-cache footprint only; model weights come on top of this. */
export function estimateCacheGb(settings: OptimizationSettings): number {
  const perTwoK = 0.12;
  const overhead = 0.15;
  const precision = ((CACHE_PRECISION[settings.cache_type_k] ?? 1) + (CACHE_PRECISION[settings.cache_type_v] ?? 1)) / 2;
  const cache = (settings.num_ctx / 2048) * perTwoK * precision;
  const total = overhead + cache;
  return settings.flash_attention ? total * 0.8 : total;
}

function formatTokens(n: number): string {
  return n >= 1024 ? `${Math.round(n / 1024)}k` : String(n);
}

function ControlRow({
  id,
  title,
  readout,
  description,
  children,
  footer,
}: {
  id: string;
  title: string;
  readout?: ReactNode;
  description?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <div className="border-t border-[rgba(250,249,245,0.06)] py-4 first:border-t-0">
      <div className="flex items-baseline justify-between gap-4">
        <label htmlFor={id} className="text-[14px] font-medium text-[#f1ede5]">
          {title}
        </label>
        {readout && <span className="chip font-mono tabular-nums !text-[#faf9f5]">{readout}</span>}
      </div>
      {description && <p className="mt-1 max-w-[64ch] text-[13px] leading-relaxed text-[#a09d96]">{description}</p>}
      <div className="mt-3.5">{children}</div>
      {footer}
    </div>
  );
}

function FitMeter({ used, budget, label }: { used: number; budget: number; label: string }) {
  const ratio = budget > 0 ? used / budget : 1;
  const tone = ratio > 1 ? 'danger' : ratio > 0.75 ? 'warn' : 'ok';
  const bar =
    tone === 'danger'
      ? 'bg-[linear-gradient(90deg,#c25a5a,#e07070)]'
      : tone === 'warn'
        ? 'bg-[linear-gradient(90deg,#b88f2f,#d4a843)]'
        : 'bg-[linear-gradient(90deg,#c15f3c,#d47a5a)]';
  return (
    <div className="mt-4">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-3 text-[13px]">
        <span className="text-[#a09d96]">
          Estimated cache: <span className="font-mono tabular-nums text-[#e8e4dc]">{used.toFixed(1)} GB</span> of{' '}
          <span className="font-mono tabular-nums text-[#e8e4dc]">{budget.toFixed(1)} GB</span> {label}
        </span>
        <StatusPill tone={tone === 'ok' ? 'ok' : tone}>{tone === 'danger' ? 'Too large' : tone === 'warn' ? 'Tight' : 'Fits'}</StatusPill>
      </div>
      <div
        role="meter"
        aria-label="Estimated cache memory"
        aria-valuemin={0}
        aria-valuemax={Math.round(budget * 10) / 10}
        aria-valuenow={Math.round(Math.min(used, budget) * 10) / 10}
        className="h-2 overflow-hidden rounded-full bg-[rgba(250,249,245,0.08)] shadow-[inset_0_1px_2px_rgba(0,0,0,0.4)]"
      >
        <div className={cx('h-full rounded-full', bar)} style={{ width: `${Math.min(100, ratio * 100)}%` }} />
      </div>
      <p className="mt-2 text-[12.5px] text-[#8a877f]">Rough estimate for the context cache only. The model’s own weights need memory on top.</p>
    </div>
  );
}

/** Older database rows may lack newer fields; fill them so every control has a value. */
const DEFAULTS: OptimizationSettings = {
  num_ctx: 8192,
  num_gpu: -1,
  num_batch: 512,
  num_thread: 0,
  flash_attention: true,
  speculative_decoding: false,
  prompt_caching: true,
  recommended_quantization: 'Q4_K_M',
  selected_gpu_name: null,
  gpu_mode: 'balanced',
  model_download_path: null,
  web_search_provider: 'brave',
  cache_type_k: 'auto',
  cache_type_v: 'auto',
  use_fit: false,
  n_cpu_moe: null,
  ubatch_size: null,
};

export function OptimizationSettingsSection({ settings: rawSettings, hardwareInfo, onChange, disabled }: OptimizationSettingsSectionProps) {
  const reduceMotion = usePrefersReducedMotion();
  const [benchModel, setBenchModel] = useState('');
  const [benchPp, setBenchPp] = useState(512);
  const [benchTg, setBenchTg] = useState(128);
  const [benchResult, setBenchResult] = useState<BenchResult | null>(null);
  const [benchError, setBenchError] = useState<string | null>(null);
  const [benchBusy, setBenchBusy] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [runtimeVer, setRuntimeVer] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    runtimeVersion()
      .then((v) => !cancelled && setRuntimeVer(v))
      .catch(() => !cancelled && setRuntimeVer(null));
    return () => {
      cancelled = true;
    };
  }, []);

  if (!rawSettings) return null;
  const settings: OptimizationSettings = { ...DEFAULTS, ...rawSettings };

  const set = <K extends keyof OptimizationSettings>(key: K, value: OptimizationSettings[K]) =>
    onChange({ ...settings, [key]: value });

  const cpuOnly = hardwareInfo?.gpu_backend === 'cpu_only';
  const gpuOn = !cpuOnly && settings.num_gpu !== 0;
  const cores = Math.max(1, hardwareInfo?.cpu_cores ?? 32);
  const threads = Math.min(cores, Math.max(1, settings.num_thread || Math.max(1, Math.floor(cores / 2))));
  const cacheGb = estimateCacheGb(settings);
  const budgetGb = hardwareInfo ? (cpuOnly || !gpuOn ? Math.max(hardwareInfo.ram_gb * 0.25, 0.5) : hardwareInfo.vram_gb) : 0;
  const budgetLabel = cpuOnly || !gpuOn ? 'of memory set aside on this machine' : hardwareInfo?.is_shared_memory ? 'shared GPU memory' : 'GPU memory';

  const runBench = async () => {
    if (benchBusy || !benchModel.trim()) return;
    setBenchBusy(true);
    setBenchError(null);
    setBenchResult(null);
    try {
      setBenchResult(await runtimeBench(benchModel.trim(), benchPp, benchTg));
    } catch (err) {
      setBenchError(errorMessage(err));
    } finally {
      setBenchBusy(false);
    }
  };

  return (
    <div>
      <Section
        id="tuning-memory"
        icon="database"
        title="Memory"
        description="How much of your conversation or codebase the model can hold at once, and what that costs in memory. Changes apply the next time a model loads."
      >
        <SettingsGroup>
          <ControlRow
            id="ctx-length"
            title="Context length"
            readout={`${settings.num_ctx.toLocaleString()} tokens`}
            description="Longer context lets the agent read more files and history, but the cache grows with it. If a model fails to load or slows down, lower this first."
            footer={hardwareInfo ? <FitMeter used={cacheGb} budget={budgetGb} label={budgetLabel} /> : null}
          >
            <div className="flex flex-wrap items-center gap-3">
              <div className="min-w-[200px] flex-1">
                <Slider
                  id="ctx-length"
                  label="Context length in tokens"
                  value={settings.num_ctx}
                  min={CTX_MIN}
                  max={CTX_MAX}
                  step={CTX_STEP}
                  disabled={disabled}
                  valueText={`${settings.num_ctx} tokens`}
                  onChange={(v) => set('num_ctx', v)}
                />
              </div>
              <TextInput
                type="number"
                inputMode="numeric"
                min={CTX_MIN}
                max={CTX_MAX}
                step={CTX_STEP}
                value={settings.num_ctx}
                disabled={disabled}
                aria-label="Context length in tokens, exact value"
                onChange={(e) => {
                  const raw = parseInt(e.target.value, 10);
                  if (!Number.isFinite(raw)) return;
                  set('num_ctx', Math.max(CTX_MIN, Math.min(CTX_MAX, Math.round(raw / CTX_STEP) * CTX_STEP)));
                }}
                className="w-28 text-right font-mono tabular-nums"
              />
            </div>
            <div className="mt-3 flex flex-wrap gap-1.5" role="group" aria-label="Context length presets">
              {CTX_PRESETS.map((n) => (
                <button
                  key={n}
                  type="button"
                  disabled={disabled}
                  aria-pressed={settings.num_ctx === n}
                  onClick={() => set('num_ctx', n)}
                  className={cx(
                    'h-8 rounded-full px-3.5 font-mono text-[12px] tabular-nums transition-colors focus-visible:rounded-full motion-reduce:transition-none disabled:opacity-50',
                    settings.num_ctx === n
                      ? 'bg-[rgba(193,95,60,0.2)] text-[#faf9f5] shadow-[inset_0_0_0_1px_rgba(193,95,60,0.5)]'
                      : 'bg-[rgba(250,249,245,0.06)] text-[#b3b0a8] hover:bg-[rgba(250,249,245,0.1)] hover:text-[#faf9f5]',
                  )}
                >
                  {formatTokens(n)}
                </button>
              ))}
            </div>
          </ControlRow>

          <SettingsRow
            title="Flash attention"
            labelFor="opt-flash"
            description="Cuts cache memory by about 20% on long contexts and is usually faster on GPU. Turn it off only if a model crashes on an older GPU."
          >
            <Toggle id="opt-flash" label="Flash attention" checked={settings.flash_attention} disabled={disabled} onChange={(v) => set('flash_attention', v)} />
          </SettingsRow>

          <SettingsRow
            title="Cache precision"
            description="Stores the context cache in fewer bits to free memory for a longer context, at a small cost in quality. 8-bit is a safe first step."
          >
            <label className="flex items-center gap-2 text-[12px] text-[#a09d96]">
              Keys
              <Select value={settings.cache_type_k} disabled={disabled} onChange={(e) => set('cache_type_k', e.target.value)} className="w-[150px]">
                {CACHE_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </Select>
            </label>
            <label className="flex items-center gap-2 text-[12px] text-[#a09d96]">
              Values
              <Select value={settings.cache_type_v} disabled={disabled} onChange={(e) => set('cache_type_v', e.target.value)} className="w-[150px]">
                {CACHE_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </Select>
            </label>
          </SettingsRow>
        </SettingsGroup>
      </Section>

      <Section id="tuning-speed" icon="bolt" title="Speed" description="Where the model runs and how it feeds your prompt to the processor.">
        <SettingsGroup>
          <SettingsRow
            title="Run on"
            description={
              cpuOnly
                ? 'No supported GPU was detected, so models run on the CPU.'
                : 'GPU is much faster when the model fits in video memory. Choose CPU only if loading fails or the GPU is needed for something else.'
            }
          >
            <Segmented
              label="Run models on"
              value={gpuOn ? 'gpu' : 'cpu'}
              disabled={disabled || cpuOnly}
              onChange={(v) => set('num_gpu', v === 'gpu' ? -1 : 0)}
              options={[
                { value: 'gpu', label: 'GPU' },
                { value: 'cpu', label: 'CPU only' },
              ]}
            />
          </SettingsRow>

          <SettingsRow
            title="GPU memory use"
            description={
              settings.gpu_mode === 'gpu_intensive'
                ? 'Uses larger batches and offloads as many layers as video memory allows. Fastest, but leaves less memory for other apps.'
                : 'Splits work between GPU and CPU automatically. Balanced speed and memory.'
            }
          >
            <Segmented
              label="GPU memory use"
              value={settings.gpu_mode === 'gpu_intensive' ? 'gpu_intensive' : 'balanced'}
              disabled={disabled || !gpuOn}
              onChange={(v) => set('gpu_mode', v)}
              options={[
                { value: 'balanced', label: 'Balanced' },
                { value: 'gpu_intensive', label: 'Maximum' },
              ]}
            />
          </SettingsRow>

          <SettingsRow
            title="Speculative decoding"
            labelFor="opt-spec"
            description="Drafts several tokens ahead and checks them in one pass. Can make replies 20–50% faster without extra video memory."
          >
            <Toggle id="opt-spec" label="Speculative decoding" checked={settings.speculative_decoding} disabled={disabled} onChange={(v) => set('speculative_decoding', v)} />
          </SettingsRow>

          <SettingsRow
            title="Prompt caching"
            labelFor="opt-cache"
            description="Reuses the processed prompt between turns so follow-up messages start sooner. Uses a little extra memory."
          >
            <Toggle id="opt-cache" label="Prompt caching" checked={settings.prompt_caching} disabled={disabled} onChange={(v) => set('prompt_caching', v)} />
          </SettingsRow>

          <ControlRow
            id="opt-batch"
            title="Batch size"
            readout={`${settings.num_batch} tokens`}
            description="Prompt tokens processed per step. Higher reads long prompts faster on GPU but needs more video memory."
          >
            <Slider
              id="opt-batch"
              label="Batch size in tokens"
              value={settings.num_batch}
              min={BATCH_MIN}
              max={BATCH_MAX}
              step={128}
              disabled={disabled}
              valueText={`${settings.num_batch} tokens`}
              onChange={(v) => set('num_batch', v)}
            />
          </ControlRow>

          <ControlRow
            id="opt-threads"
            title="CPU threads"
            readout={`${threads} of ${cores} cores`}
            description={`Threads used for CPU work. Match your physical core count; more than that slows generation down.${hardwareInfo ? '' : ' Detect your hardware to see the core count.'}`}
          >
            <Slider
              id="opt-threads"
              label="CPU threads"
              value={threads}
              min={1}
              max={cores}
              step={1}
              disabled={disabled}
              valueText={`${threads} threads`}
              onChange={(v) => set('num_thread', v)}
            />
          </ControlRow>
        </SettingsGroup>
      </Section>

      <Section
        id="tuning-advanced"
        icon="cog"
        title="Advanced"
        description="Experimental and model-specific options. Leave these alone unless you know you need them."
        action={
          <Button variant="ghost" size="sm" aria-expanded={showAdvanced} onClick={() => setShowAdvanced((v) => !v)}>
            {showAdvanced ? 'Hide advanced' : 'Show advanced'}
          </Button>
        }
      >
        {showAdvanced && (
          <SettingsGroup>
            <SettingsRow
              title="Automatic memory fit"
              labelFor="opt-fit"
              badge={<StatusPill tone="warn">Experimental</StatusPill>}
              description="Lets llama.cpp choose how many layers go on the GPU so the model fits. Can load models that otherwise run out of memory."
            >
              <Toggle id="opt-fit" label="Automatic memory fit" checked={settings.use_fit} disabled={disabled} onChange={(v) => set('use_fit', v)} />
            </SettingsRow>
            <SettingsRow
              title="Mixture-of-experts layers on CPU"
              labelFor="opt-moe"
              description="For large mixture-of-experts models: how many expert layers stay in system memory. Leave empty for the default placement."
            >
              <TextInput
                id="opt-moe"
                type="number"
                min={0}
                inputMode="numeric"
                placeholder="Automatic"
                value={settings.n_cpu_moe ?? ''}
                disabled={disabled}
                onChange={(e) => {
                  const raw = parseInt(e.target.value, 10);
                  set('n_cpu_moe', e.target.value === '' || !Number.isFinite(raw) ? null : Math.max(0, raw));
                }}
                className="w-28 text-right font-mono tabular-nums"
              />
              <span className="text-[12px] text-[#a09d96]">layers</span>
            </SettingsRow>
            <SettingsRow
              title="Micro-batch size"
              labelFor="opt-ubatch"
              description="Tokens per hardware pass inside a batch. Leave empty to use the runtime’s default."
            >
              <TextInput
                id="opt-ubatch"
                type="number"
                min={32}
                inputMode="numeric"
                placeholder="Automatic"
                value={settings.ubatch_size ?? ''}
                disabled={disabled}
                onChange={(e) => {
                  const raw = parseInt(e.target.value, 10);
                  set('ubatch_size', e.target.value === '' || !Number.isFinite(raw) ? null : Math.max(32, raw));
                }}
                className="w-28 text-right font-mono tabular-nums"
              />
              <span className="text-[12px] text-[#a09d96]">tokens</span>
            </SettingsRow>
          </SettingsGroup>
        )}
      </Section>

      <Section
        id="tuning-benchmark"
        icon="chart"
        title="Benchmark"
        description={`Measure real speed before and after you change something. Runs llama-bench${runtimeVer ? ` (${runtimeVer})` : ''} on a model file you choose.`}
      >
        <BorderBeam size="line" colorVariant="sunset" theme="dark" active={benchBusy && !reduceMotion}>
          <div className="rounded-2xl border border-[rgba(250,249,245,0.07)] bg-[rgba(14,14,13,0.4)] p-4 shadow-[inset_0_1px_2px_rgba(0,0,0,0.25)] sm:p-5">
            <div className="flex flex-wrap items-end gap-3">
              <div className="min-w-[220px] flex-1">
                <label htmlFor="bench-model" className="mb-1.5 block text-[13px] font-medium text-[#e8e4dc]">
                  Model file
                </label>
                <TextInput
                  id="bench-model"
                  value={benchModel}
                  onChange={(e) => setBenchModel(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && void runBench()}
                  placeholder="/path/to/model.gguf"
                  spellCheck={false}
                  disabled={benchBusy}
                  className="font-mono text-[12.5px]"
                />
              </div>
              <div>
                <label htmlFor="bench-pp" className="mb-1.5 block text-[13px] font-medium text-[#e8e4dc]">
                  Prompt tokens
                </label>
                <TextInput
                  id="bench-pp"
                  type="number"
                  min={1}
                  value={benchPp}
                  disabled={benchBusy}
                  onChange={(e) => setBenchPp(Math.max(1, parseInt(e.target.value, 10) || 1))}
                  className="w-24 text-right font-mono tabular-nums"
                />
              </div>
              <div>
                <label htmlFor="bench-tg" className="mb-1.5 block text-[13px] font-medium text-[#e8e4dc]">
                  Generated tokens
                </label>
                <TextInput
                  id="bench-tg"
                  type="number"
                  min={1}
                  value={benchTg}
                  disabled={benchBusy}
                  onChange={(e) => setBenchTg(Math.max(1, parseInt(e.target.value, 10) || 1))}
                  className="w-24 text-right font-mono tabular-nums"
                />
              </div>
              <Button variant="primary" onClick={() => void runBench()} disabled={!benchModel.trim()} loading={benchBusy}>
                {benchBusy ? 'Running…' : 'Run benchmark'}
              </Button>
            </div>

            {benchBusy && (
              <div className="mt-4 flex items-center gap-2 text-[13px] text-[#a09d96]" role="status">
                <ThinkingOrb state="working" size={20} />
                Loading the model and measuring. This takes a little while.
              </div>
            )}

            {benchError && (
              <div className="mt-3">
                <Notice tone="danger" title="Benchmark didn’t finish">
                  <span className="font-mono text-[12px] break-words">{benchError}</span>
                  <span className="mt-1 block">Check the file path, and that a runtime with llama-bench is installed under Runtime engines.</span>
                </Notice>
              </div>
            )}

            {benchResult && (
              <div className="mt-4">
                <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="rounded-2xl border border-[rgba(250,249,245,0.07)] bg-[rgba(250,249,245,0.04)] px-4 py-4">
                    <dd className="font-display text-[30px] leading-none tabular-nums text-[#faf9f5]">
                      {benchResult.prompt_tok_s != null ? benchResult.prompt_tok_s.toFixed(1) : '—'}
                      <span className="ml-1.5 font-sans text-[12px] font-normal text-[#a09d96]">tokens/s</span>
                    </dd>
                    <dt className="mt-2 text-[13px] text-[#a09d96]">Reading the prompt</dt>
                  </div>
                  <div className="rounded-2xl border border-[rgba(250,249,245,0.07)] bg-[rgba(250,249,245,0.04)] px-4 py-4">
                    <dd className="font-display text-[30px] leading-none tabular-nums text-[#faf9f5]">
                      {benchResult.model_tok_s != null ? benchResult.model_tok_s.toFixed(1) : '—'}
                      <span className="ml-1.5 font-sans text-[12px] font-normal text-[#a09d96]">tokens/s</span>
                    </dd>
                    <dt className="mt-2 text-[13px] text-[#a09d96]">Writing the reply</dt>
                  </div>
                </dl>
                <details className="mt-3">
                  <summary className="cursor-pointer text-[13px] text-[#a09d96] hover:text-[#e8e4dc]">Raw output</summary>
                  <pre className="mt-2 max-h-56 overflow-auto whitespace-pre-wrap rounded-xl bg-[#0e0e0d] p-3.5 font-mono text-[12px] text-[#a09d96]">{benchResult.raw}</pre>
                </details>
              </div>
            )}
          </div>
        </BorderBeam>
      </Section>
    </div>
  );
}
