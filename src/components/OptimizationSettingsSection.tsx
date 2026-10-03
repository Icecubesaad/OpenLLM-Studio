import type { OptimizationSettings, HardwareInfo } from '../lib/types';
import { useState, useEffect } from 'react';
import { runtimeBench, runtimeVersion, type BenchResult } from '../lib/coding/tauri';
import { SettingsGroup, SettingsRow, GroupHeader } from './settings/SettingsKit';

interface OptimizationSettingsSectionProps {
  settings: OptimizationSettings | null;
  hardwareInfo: HardwareInfo | null;
  onChange: (settings: OptimizationSettings) => void;
  onSave: () => void;
  onReset: () => void;
  isSaving: boolean;
}

export function OptimizationSettingsSection({
  settings,
  hardwareInfo,
  onChange,
  onSave,
  onReset,
  isSaving,
}: OptimizationSettingsSectionProps) {
  if (!settings) {
    return null;
  }

  const handleChange = (key: keyof OptimizationSettings, value: number | boolean | string | null) => {
    onChange({ ...settings, [key]: value });
  };

  const [benchModel, setBenchModel] = useState('');
  const [benchPp, setBenchPp] = useState(512);
  const [benchTg, setBenchTg] = useState(128);
  const [benchResult, setBenchResult] = useState<BenchResult | null>(null);
  const [benchError, setBenchError] = useState<string | null>(null);
  const [benchBusy, setBenchBusy] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [runtimeVer, setRuntimeVer] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    runtimeVersion()
      .then((v) => { if (!cancelled) setRuntimeVer(v); })
      .catch(() => { if (!cancelled) setRuntimeVer(null); });
    return () => { cancelled = true; };
  }, []);

  const runBench = async () => {
    if (benchBusy || !benchModel.trim()) return;
    setBenchBusy(true);
    setBenchError(null);
    setBenchResult(null);
    try {
      const res = await runtimeBench(benchModel.trim(), benchPp, benchTg);
      setBenchResult(res);
    } catch (err) {
      setBenchError(err instanceof Error ? err.message : String(err));
    } finally {
      setBenchBusy(false);
    }
  };

  const estimateGpuCacheUsage = () => {
    if (!hardwareInfo) return 0;
    if (hardwareInfo.gpu_backend === 'cpu_only' || settings.num_gpu === 0) return 0;

    // Rough KV-cache estimate only. Model weights vary by model and quantization.
    const kvCachePer2kTokensGb = 0.12;
    const gpuRuntimeOverheadGb = 0.15;
    const contextCacheGb = (settings.num_ctx / 2048) * kvCachePer2kTokensGb;
    const total = gpuRuntimeOverheadGb + contextCacheGb;

    return settings.flash_attention ? total * 0.8 : total;
  };

  const gpuCacheUsage = estimateGpuCacheUsage();
  const availableGpuMemory = hardwareInfo
    ? (
        hardwareInfo.gpu_backend === 'cpu_only'
          ? Math.max(hardwareInfo.ram_gb * 0.25, 0.5)
          : hardwareInfo.vram_gb
      )
    : 0;
  const vramExceeded = hardwareInfo && settings.num_gpu > 0 && gpuCacheUsage > availableGpuMemory;
  const isCpuOnly = hardwareInfo?.gpu_backend === 'cpu_only';

  return (
    <div>
      <GroupHeader
        title="Optimization Settings"
        hint={`Context ${settings.num_ctx.toLocaleString()} · ${settings.gpu_mode || 'GPU auto'} · ${settings.num_thread ?? 'auto'} threads`}
        action={
          <button
            type="button"
            onClick={() => setExpanded((e) => !e)}
            aria-expanded={expanded}
            className="h-9 px-4 bg-[#1c2733] hover:bg-[#263242] border border-[rgba(214,228,243,0.07)] text-[#d6dfe9] rounded-lg text-xs font-medium transition-colors"
          >
            {expanded ? 'Collapse' : 'Tune'}
          </button>
        }
      />
      {expanded && <SettingsGroup>
        <div className="px-5 py-4 space-y-6">

        <div>
          <div className="flex justify-between items-center mb-3 gap-3">
            <label className="text-sm text-[#a5b3c1]">Context Length</label>
            <div className="flex items-center gap-2">
              <input
                type="number"
                min={2048}
                max={262144}
                step={1024}
                value={settings.num_ctx}
                onChange={(e) => {
                  const raw = parseInt(e.target.value, 10);
                  if (!Number.isFinite(raw)) return;
                  // Snap to 1024 so Windows range + number stay aligned
                  const snapped = Math.max(2048, Math.min(262144, Math.round(raw / 1024) * 1024));
                  handleChange('num_ctx', snapped);
                }}
                className="w-[7.5rem] bg-[#18222d] text-white text-sm font-medium text-right rounded-lg px-2 py-1 border border-[#2c3a4b] focus:outline-none focus:border-[rgba(214,228,243,0.25)]"
                aria-label="Context length tokens"
              />
              <span className="text-xs text-[#627181]">tokens</span>
            </div>
          </div>
          <input
            type="range"
            min={2048}
            max={262144}
            step={1024}
            value={Math.min(262144, Math.max(2048, settings.num_ctx))}
            onChange={(e) => {
              const raw = parseInt(e.target.value, 10);
              if (!Number.isFinite(raw)) return;
              handleChange('num_ctx', raw);
            }}
            onInput={(e) => {
              // Windows WebView2: ensure live updates while dragging
              const raw = parseInt((e.target as HTMLInputElement).value, 10);
              if (!Number.isFinite(raw)) return;
              handleChange('num_ctx', raw);
            }}
            className="w-full h-2 bg-[#243040] rounded-lg appearance-none cursor-pointer accent-[#d6dfe9] [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:w-4 [&::-webkit-slider-thumb]:h-4 [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-[#d6dfe9] [&::-webkit-slider-thumb]:cursor-pointer [&::-webkit-slider-thumb]:transition-all [&::-webkit-slider-thumb]:hover:scale-110 [&::-moz-range-thumb]:w-4 [&::-moz-range-thumb]:h-4 [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:bg-[#d6dfe9] [&::-moz-range-thumb]:border-0"
          />
          <div className="flex flex-wrap gap-1.5 mt-2">
            {[4096, 8192, 16384, 32768, 65536, 131072, 262144].map((n) => (
              <button
                key={n}
                type="button"
                onClick={() => handleChange('num_ctx', n)}
                className={`px-2 py-0.5 text-[10px] font-mono rounded-md border transition-colors ${
                  settings.num_ctx === n
                    ? 'bg-[rgba(214,228,243,0.06)] border-[#f7a41d] text-[#d6dfe9]'
                    : 'bg-[#18222d] border-[#2c3a4b] text-[#627181] hover:text-[#8d9cac] hover:border-[#444]'
                }`}
              >
                {(n / 1024).toFixed(0)}k
              </button>
            ))}
          </div>
          <p className="text-xs text-[#a5b3c1] mt-2">
            Conversation history the model can process (agent dial, compaction, local server). Drag the slider, type a value, or pick a preset — then click <strong className="text-[#8d9cac]">Save Settings</strong>. Reload the local model after saving so llama-server picks up a new size.
          </p>
        </div>

        <div>
          <div className="flex justify-between items-center mb-3">
            <label className="text-sm text-[#a5b3c1]">GPU Mode</label>
            <div className="flex bg-[#18222d] rounded-lg p-0.5">
              <button
                onClick={() => handleChange('gpu_mode', 'balanced')}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-all ${
                  settings.gpu_mode !== 'gpu_intensive'
                    ? 'bg-[#f7a41d] text-[#1b1203]'
                    : 'text-[#a5b3c1] hover:text-white'
                }`}
              >
                Balanced
              </button>
              <button
                onClick={() => handleChange('gpu_mode', 'gpu_intensive')}
                disabled={isCpuOnly}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-all disabled:opacity-40 disabled:cursor-not-allowed ${
                  settings.gpu_mode === 'gpu_intensive'
                    ? 'bg-[#f7a41d] text-[#1b1203]'
                    : 'text-[#a5b3c1] hover:text-white'
                }`}
              >
                GPU Intensive
              </button>
            </div>
          </div>
          <p className="text-xs text-[#a5b3c1] mt-2">
            {isCpuOnly
              ? 'GPU acceleration not available'
              : settings.gpu_mode === 'gpu_intensive'
                ? 'Maximizes GPU usage — larger batch size, auto-offloads as many layers as VRAM allows'
                : 'Auto-detect GPU/CPU split — balanced performance and memory usage'}
          </p>
        </div>

        <div className="flex items-center justify-between py-4 border-t border-[#243040]">
          <div>
            <label className="text-sm text-[#a5b3c1] block">Flash Attention</label>
            <p className="text-xs text-[#a5b3c1] mt-1">Reduces memory usage by ~20%</p>
          </div>
          <button
            onClick={() => handleChange('flash_attention', !settings.flash_attention)}
            className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors ${
              settings.flash_attention ? 'bg-[#f7a41d]' : 'bg-[#243040]'
            }`}
          >
            <span
              className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform shadow-sm ${
                settings.flash_attention ? 'translate-x-6' : 'translate-x-1'
              }`}
            />
          </button>
        </div>

        <div className="flex items-center justify-between py-4 border-t border-[#243040]">
          <div>
            <label className="text-sm text-[#a5b3c1] block">Speculative Decoding</label>
            <p className="text-xs text-[#a5b3c1] mt-1">20-50% faster generation, no extra VRAM</p>
          </div>
          <button
            onClick={() => handleChange('speculative_decoding', !settings.speculative_decoding)}
            className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors ${
              settings.speculative_decoding ? 'bg-[#f7a41d]' : 'bg-[#243040]'
            }`}
          >
            <span
              className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform shadow-sm ${
                settings.speculative_decoding ? 'translate-x-6' : 'translate-x-1'
              }`}
            />
          </button>
        </div>

        <div className="flex items-center justify-between py-4 border-t border-[#243040]">
          <div>
            <label className="text-sm text-[#a5b3c1] block">Auto VRAM Fit</label>
            <p className="text-xs text-[#a5b3c1] mt-1">Experimental — auto layer placement (--fit)</p>
          </div>
          <button
            onClick={() => handleChange('use_fit', !settings.use_fit)}
            className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors ${
              settings.use_fit ? 'bg-[#f7a41d]' : 'bg-[#243040]'
            }`}
          >
            <span
              className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform shadow-sm ${
                settings.use_fit ? 'translate-x-6' : 'translate-x-1'
              }`}
            />
          </button>
        </div>

        {/* KV cache type */}
        <div className="pt-4 border-t border-[#243040]">
          <div className="flex justify-between items-center mb-3">
            <label className="text-sm text-[#a5b3c1]">KV Cache Type</label>
            <div className="flex gap-2">
              <select
                value={settings.cache_type_k}
                onChange={(e) => handleChange('cache_type_k', e.target.value)}
                className="bg-[#18222d] text-white text-xs rounded-lg px-2 py-1.5 border border-[#2c3a4b] focus:outline-none focus:border-[rgba(214,228,243,0.25)]"
              >
                <option value="auto">K: auto</option>
                <option value="f16">f16</option>
                <option value="q8_0">q8_0</option>
                <option value="q4_0">q4_0</option>
              </select>
              <select
                value={settings.cache_type_v}
                onChange={(e) => handleChange('cache_type_v', e.target.value)}
                className="bg-[#18222d] text-white text-xs rounded-lg px-2 py-1.5 border border-[#2c3a4b] focus:outline-none focus:border-[rgba(214,228,243,0.25)]"
              >
                <option value="auto">V: auto</option>
                <option value="f16">f16</option>
                <option value="q8_0">q8_0</option>
                <option value="q4_0">q4_0</option>
              </select>
            </div>
          </div>
          <p className="text-xs text-[#a5b3c1] mt-2">
            Lower precision frees VRAM for more layers. "auto" picks by context length.
          </p>
        </div>

        {/* MoE CPU experts */}
        <div className="pt-4 border-t border-[#243040]">
          <div className="flex justify-between items-center mb-3">
            <label className="text-sm text-[#a5b3c1]">MoE CPU Experts (--n-cpu-moe)</label>
            <input
              type="number"
              min="0"
              placeholder="auto"
              value={settings.n_cpu_moe ?? ''}
              onChange={(e) => handleChange('n_cpu_moe', e.target.value === '' ? null : parseInt(e.target.value))}
              className="w-20 bg-[#18222d] text-white text-xs rounded-lg px-2 py-1.5 border border-[#2c3a4b] focus:outline-none focus:border-[rgba(214,228,243,0.25)]"
            />
          </div>
          <p className="text-xs text-[#a5b3c1] mt-2">
            Keep Mixture-of-Experts on CPU for large MoE models. Empty = default placement.
          </p>
        </div>

        {/* Batch Size */}
        <div className="pt-4 border-t border-[#243040]">
          <div className="flex justify-between items-center mb-3">
            <label className="text-sm text-[#a5b3c1]">Batch Size</label>
            <span className="text-sm text-white font-medium bg-[#18222d] px-2 py-1 rounded-lg">
              {settings.num_batch}
            </span>
          </div>
          <input
            type="range"
            min="128"
            max="2048"
            step="128"
            value={settings.num_batch}
            onChange={(e) => handleChange('num_batch', parseInt(e.target.value))}
            className="w-full h-2 bg-[#243040] rounded-lg appearance-none cursor-pointer [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:w-4 [&::-webkit-slider-thumb]:h-4 [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-[#d6dfe9] [&::-webkit-slider-thumb]:cursor-pointer [&::-webkit-slider-thumb]:hover:scale-110"
          />
          <p className="text-xs text-[#a5b3c1] mt-2">
            Higher = faster prompt processing on GPU. Lower = less VRAM usage.
          </p>
        </div>

        {/* Thread Count */}
        <div className="pt-4 border-t border-[#243040]">
          <div className="flex justify-between items-center mb-3">
            <label className="text-sm text-[#a5b3c1]">CPU Threads</label>
            <span className="text-sm text-white font-medium bg-[#18222d] px-2 py-1 rounded-lg">
              {settings.num_thread}
            </span>
          </div>
          <input
            type="range"
            min="1"
            max={hardwareInfo?.cpu_cores || 32}
            step="1"
            value={settings.num_thread}
            onChange={(e) => handleChange('num_thread', parseInt(e.target.value))}
            className="w-full h-2 bg-[#243040] rounded-lg appearance-none cursor-pointer [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:w-4 [&::-webkit-slider-thumb]:h-4 [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-[#d6dfe9] [&::-webkit-slider-thumb]:cursor-pointer [&::-webkit-slider-thumb]:hover:scale-110"
          />
          <p className="text-xs text-[#a5b3c1] mt-2">
            CPU cores used for inference. Match your physical core count for best results.
          </p>
        </div>

        {/* Memory Lock */}
        <div className="flex items-center justify-between py-4 border-t border-[#243040]">
          <div>
            <label className="text-sm text-[#a5b3c1] block">Memory Lock (mlock)</label>
            <p className="text-xs text-[#a5b3c1] mt-1">Locks model in RAM — lower latency but less memory for other apps</p>
          </div>
          <button
            onClick={() => handleChange('num_gpu', settings.num_gpu === -1 ? 0 : -1)}
            className={`px-3 py-1.5 text-xs font-medium rounded-lg transition-all ${
              settings.num_gpu === -1 ? 'bg-[#f7a41d] text-[#1b1203]' : 'bg-[#243040] text-[#a5b3c1]'
            }`}
          >
            {settings.num_gpu === -1 ? 'GPU ON' : 'GPU OFF'}
          </button>
        </div>

        {hardwareInfo && (
          <div className="pt-4 border-t border-[#243040]">
            <div className="flex justify-between items-center mb-3">
              <span className="text-sm text-[#a5b3c1]">Estimated GPU KV Cache</span>
              <span className={`text-sm font-medium ${vramExceeded ? 'text-[#c45c5c]' : 'text-white'}`}>
                {gpuCacheUsage.toFixed(2)} GB / {availableGpuMemory.toFixed(1)} GB
              </span>
            </div>
            <div className="w-full bg-[#243040] rounded-full h-2">
              <div
                className={`h-2 rounded-full transition-all ${
                  vramExceeded ? 'bg-[#c45c5c]' : 'bg-gradient-to-r from-[#f7a41d] to-[#ffc15e]'
                }`}
                style={{ width: `${Math.min((gpuCacheUsage / Math.max(availableGpuMemory, 0.1)) * 100, 100)}%` }}
              />
            </div>
            <p className="mt-2 text-xs text-[#8E8A80]">
              Cache estimate only. Real memory depends on selected model and quantization.
            </p>
            {vramExceeded && (
              <div className="mt-4 p-4 bg-[#18222d] border border-[#c45c5c] rounded-xl">
                <p className="text-[#c45c5c] text-xs font-medium mb-2">
                  WARNING: Estimated GPU cache exceeds available memory
                </p>
                <p className="text-[#a5b3c1] text-xs">
                  Try lowering context length, enabling Flash Attention, or running with CPU only.
                </p>
              </div>
            )}
          </div>
        )}

        {settings.recommended_quantization && (
          <div className="flex justify-between items-center py-3 border-t border-[#243040]">
            <span className="text-sm text-[#a5b3c1]">Recommended Quantization</span>
            <span className="text-sm text-white font-medium bg-[#18222d] px-2 py-1 rounded-lg">
              {settings.recommended_quantization}
            </span>
          </div>
        )}

        {/* Built-in bench (plan §9) */}
        <div className="pt-4 border-t border-[#243040]">
          <label className="text-sm text-[#a5b3c1] block mb-3">Inference Benchmark</label>
          {runtimeVer && (
            <div className="text-[10px] text-[#777] font-mono mb-2">
              llama.cpp runtime: {runtimeVer}
            </div>
          )}
          <input
            type="text"
            value={benchModel}
            placeholder="Path to model GGUF (e.g. C:/models/llama.gguf)"
            onChange={(e) => setBenchModel(e.target.value)}
            className="w-full bg-[#18222d] text-white text-xs rounded-lg px-2 py-2 border border-[#2c3a4b] focus:outline-none focus:border-[rgba(214,228,243,0.25)] mb-2"
          />
          <div className="flex items-center gap-2 mb-3">
            <label className="text-xs text-[#a5b3c1]">pp</label>
            <input
              type="number"
              min="1"
              value={benchPp}
              onChange={(e) => setBenchPp(parseInt(e.target.value) || 0)}
              className="w-20 bg-[#18222d] text-white text-xs rounded-lg px-2 py-1.5 border border-[#2c3a4b] focus:outline-none focus:border-[rgba(214,228,243,0.25)]"
            />
            <label className="text-xs text-[#a5b3c1]">tg</label>
            <input
              type="number"
              min="1"
              value={benchTg}
              onChange={(e) => setBenchTg(parseInt(e.target.value) || 0)}
              className="w-20 bg-[#18222d] text-white text-xs rounded-lg px-2 py-1.5 border border-[#2c3a4b] focus:outline-none focus:border-[rgba(214,228,243,0.25)]"
            />
            <button
              onClick={runBench}
              disabled={benchBusy || !benchModel.trim()}
              className="ml-auto px-3 py-1.5 bg-[#f7a41d] hover:bg-[#e0920f] text-[#1b1203] text-xs font-medium rounded-lg transition-all disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {benchBusy ? 'Running…' : 'Run bench'}
            </button>
          </div>
          {benchError && (
            <div className="mb-2 px-3 py-2 rounded-md bg-[#3a1f1f] border border-[#7a3030] text-[11px] text-[#ffb4b4] font-mono whitespace-pre-wrap">
              {benchError}
            </div>
          )}
          {benchResult && (
            <div className="px-3 py-2 rounded-md bg-[#18222d] border border-[#2c3a4b] text-[11px] text-[#a5b3c1] font-mono">
              <div>Prompt: {benchResult.prompt_tok_s != null ? `${benchResult.prompt_tok_s.toFixed(1)} tok/s` : 'n/a'}</div>
              <div>Generate: {benchResult.model_tok_s != null ? `${benchResult.model_tok_s.toFixed(1)} tok/s` : 'n/a'}</div>
              <details className="mt-1">
                <summary className="cursor-pointer text-[#8E8A80]">raw output</summary>
                <pre className="mt-1 whitespace-pre-wrap text-[10px] text-[#8E8A80]">{benchResult.raw}</pre>
              </details>
            </div>
          )}
          <p className="text-xs text-[#a5b3c1] mt-2">
            Runs llama-bench (next to llama-server). Measure before/after tuning to verify speedups.
          </p>
        </div>

        </div>

        <SettingsRow title="Apply changes" description="Writes the tuning above to the database">
          <button
            onClick={onReset}
            disabled={isSaving}
            className="h-9 px-4 text-xs font-medium text-[#8d9cac] hover:text-[#d6dfe9] rounded-lg transition-colors disabled:opacity-50"
          >
            Reset
          </button>
          <button
            onClick={onSave}
            disabled={isSaving}
            className="h-9 px-4 bg-[#f7a41d] hover:bg-[#e0920f] text-[#1b1203] rounded-lg text-xs font-medium transition-all disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {isSaving ? 'Saving…' : 'Save Settings'}
          </button>
        </SettingsRow>
      </SettingsGroup>}
    </div>
  );
}
