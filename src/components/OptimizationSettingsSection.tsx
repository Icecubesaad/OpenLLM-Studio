import type { OptimizationSettings, HardwareInfo } from '../lib/types';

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

  const handleChange = (key: keyof OptimizationSettings, value: number | boolean | string) => {
    onChange({ ...settings, [key]: value });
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
    <div className="glass rounded-2xl p-6">
      <div className="mb-6">
        <h3 className="text-base font-medium text-white">Optimization Settings</h3>
        <p className="text-sm text-[#B1ADA1] mt-1">Adjust model performance</p>
      </div>

      <div className="space-y-6">
        <div>
          <div className="flex justify-between items-center mb-3">
            <label className="text-sm text-[#B1ADA1]">Context Length</label>
            <span className="text-sm text-white font-medium bg-[#1F1F1F] px-2 py-1 rounded-lg">
              {settings.num_ctx.toLocaleString()} tokens
            </span>
          </div>
          <input
            type="range"
            min="2048"
            max="131072"
            step="2048"
            value={settings.num_ctx}
            onChange={(e) => handleChange('num_ctx', parseInt(e.target.value))}
            className="w-full h-2 bg-[#2A2A2A] rounded-lg appearance-none cursor-pointer [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:w-4 [&::-webkit-slider-thumb]:h-4 [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-[#C15F3C] [&::-webkit-slider-thumb]:cursor-pointer [&::-webkit-slider-thumb]:transition-all [&::-webkit-slider-thumb]:hover:scale-110"
          />
          <p className="text-xs text-[#B1ADA1] mt-2">
            Conversation history the model can process
          </p>
        </div>

        <div>
          <div className="flex justify-between items-center mb-3">
            <label className="text-sm text-[#B1ADA1]">GPU Mode</label>
            <div className="flex bg-[#1F1F1F] rounded-lg p-0.5">
              <button
                onClick={() => handleChange('gpu_mode', 'balanced')}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-all ${
                  settings.gpu_mode !== 'gpu_intensive'
                    ? 'bg-[#C15F3C] text-white'
                    : 'text-[#B1ADA1] hover:text-white'
                }`}
              >
                Balanced
              </button>
              <button
                onClick={() => handleChange('gpu_mode', 'gpu_intensive')}
                disabled={isCpuOnly}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-all disabled:opacity-40 disabled:cursor-not-allowed ${
                  settings.gpu_mode === 'gpu_intensive'
                    ? 'bg-[#C15F3C] text-white'
                    : 'text-[#B1ADA1] hover:text-white'
                }`}
              >
                GPU Intensive
              </button>
            </div>
          </div>
          <p className="text-xs text-[#B1ADA1] mt-2">
            {isCpuOnly
              ? 'GPU acceleration not available'
              : settings.gpu_mode === 'gpu_intensive'
                ? 'Maximizes GPU usage — larger batch size, auto-offloads as many layers as VRAM allows'
                : 'Auto-detect GPU/CPU split — balanced performance and memory usage'}
          </p>
        </div>

        <div className="flex items-center justify-between py-4 border-t border-[#2A2A2A]">
          <div>
            <label className="text-sm text-[#B1ADA1] block">Flash Attention</label>
            <p className="text-xs text-[#B1ADA1] mt-1">Reduces memory usage by ~20%</p>
          </div>
          <button
            onClick={() => handleChange('flash_attention', !settings.flash_attention)}
            className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors ${
              settings.flash_attention ? 'bg-[#C15F3C]' : 'bg-[#2A2A2A]'
            }`}
          >
            <span
              className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform shadow-sm ${
                settings.flash_attention ? 'translate-x-6' : 'translate-x-1'
              }`}
            />
          </button>
        </div>

        <div className="flex items-center justify-between py-4 border-t border-[#2A2A2A]">
          <div>
            <label className="text-sm text-[#B1ADA1] block">Speculative Decoding</label>
            <p className="text-xs text-[#B1ADA1] mt-1">20-50% faster generation, no extra VRAM</p>
          </div>
          <button
            onClick={() => handleChange('speculative_decoding', !settings.speculative_decoding)}
            className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors ${
              settings.speculative_decoding ? 'bg-[#C15F3C]' : 'bg-[#2A2A2A]'
            }`}
          >
            <span
              className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform shadow-sm ${
                settings.speculative_decoding ? 'translate-x-6' : 'translate-x-1'
              }`}
            />
          </button>
        </div>

        <div className="flex items-center justify-between py-4 border-t border-[#2A2A2A]">
          <div>
            <label className="text-sm text-[#B1ADA1] block">Prompt Caching</label>
            <p className="text-xs text-[#B1ADA1] mt-1">Eliminates system prompt re-processing every turn</p>
          </div>
          <button
            onClick={() => handleChange('prompt_caching', !settings.prompt_caching)}
            className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors ${
              settings.prompt_caching ? 'bg-[#C15F3C]' : 'bg-[#2A2A2A]'
            }`}
          >
            <span
              className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform shadow-sm ${
                settings.prompt_caching ? 'translate-x-6' : 'translate-x-1'
              }`}
            />
          </button>
        </div>

        {/* Batch Size */}
        <div className="pt-4 border-t border-[#2A2A2A]">
          <div className="flex justify-between items-center mb-3">
            <label className="text-sm text-[#B1ADA1]">Batch Size</label>
            <span className="text-sm text-white font-medium bg-[#1F1F1F] px-2 py-1 rounded-lg">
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
            className="w-full h-2 bg-[#2A2A2A] rounded-lg appearance-none cursor-pointer [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:w-4 [&::-webkit-slider-thumb]:h-4 [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-[#C15F3C] [&::-webkit-slider-thumb]:cursor-pointer [&::-webkit-slider-thumb]:hover:scale-110"
          />
          <p className="text-xs text-[#B1ADA1] mt-2">
            Higher = faster prompt processing on GPU. Lower = less VRAM usage.
          </p>
        </div>

        {/* Thread Count */}
        <div className="pt-4 border-t border-[#2A2A2A]">
          <div className="flex justify-between items-center mb-3">
            <label className="text-sm text-[#B1ADA1]">CPU Threads</label>
            <span className="text-sm text-white font-medium bg-[#1F1F1F] px-2 py-1 rounded-lg">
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
            className="w-full h-2 bg-[#2A2A2A] rounded-lg appearance-none cursor-pointer [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:w-4 [&::-webkit-slider-thumb]:h-4 [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-[#C15F3C] [&::-webkit-slider-thumb]:cursor-pointer [&::-webkit-slider-thumb]:hover:scale-110"
          />
          <p className="text-xs text-[#B1ADA1] mt-2">
            CPU cores used for inference. Match your physical core count for best results.
          </p>
        </div>

        {/* Memory Lock */}
        <div className="flex items-center justify-between py-4 border-t border-[#2A2A2A]">
          <div>
            <label className="text-sm text-[#B1ADA1] block">Memory Lock (mlock)</label>
            <p className="text-xs text-[#B1ADA1] mt-1">Locks model in RAM — lower latency but less memory for other apps</p>
          </div>
          <button
            onClick={() => handleChange('num_gpu', settings.num_gpu === -1 ? 0 : -1)}
            className={`px-3 py-1.5 text-xs font-medium rounded-lg transition-all ${
              settings.num_gpu === -1 ? 'bg-[#C15F3C] text-white' : 'bg-[#2A2A2A] text-[#B1ADA1]'
            }`}
          >
            {settings.num_gpu === -1 ? 'GPU ON' : 'GPU OFF'}
          </button>
        </div>

        {hardwareInfo && (
          <div className="pt-4 border-t border-[#2A2A2A]">
            <div className="flex justify-between items-center mb-3">
              <span className="text-sm text-[#B1ADA1]">Estimated GPU KV Cache</span>
              <span className={`text-sm font-medium ${vramExceeded ? 'text-[#c45c5c]' : 'text-white'}`}>
                {gpuCacheUsage.toFixed(2)} GB / {availableGpuMemory.toFixed(1)} GB
              </span>
            </div>
            <div className="w-full bg-[#2A2A2A] rounded-full h-2">
              <div
                className={`h-2 rounded-full transition-all ${
                  vramExceeded ? 'bg-[#c45c5c]' : 'bg-gradient-to-r from-[#C15F3C] to-[#D47A5A]'
                }`}
                style={{ width: `${Math.min((gpuCacheUsage / Math.max(availableGpuMemory, 0.1)) * 100, 100)}%` }}
              />
            </div>
            <p className="mt-2 text-xs text-[#8E8A80]">
              Cache estimate only. Real memory depends on selected model and quantization.
            </p>
            {vramExceeded && (
              <div className="mt-4 p-4 bg-[#1F1F1F] border border-[#c45c5c] rounded-xl">
                <p className="text-[#c45c5c] text-xs font-medium mb-2">
                  WARNING: Estimated GPU cache exceeds available memory
                </p>
                <p className="text-[#B1ADA1] text-xs">
                  Try lowering context length, enabling Flash Attention, or running with CPU only.
                </p>
              </div>
            )}
          </div>
        )}

        {settings.recommended_quantization && (
          <div className="flex justify-between items-center py-3 border-t border-[#2A2A2A]">
            <span className="text-sm text-[#B1ADA1]">Recommended Quantization</span>
            <span className="text-sm text-white font-medium bg-[#1F1F1F] px-2 py-1 rounded-lg">
              {settings.recommended_quantization}
            </span>
          </div>
        )}

        <div className="flex gap-3 pt-4 border-t border-[#2A2A2A]">
          <button
            onClick={onSave}
            disabled={isSaving}
            className="flex-1 px-4 py-2.5 bg-[#C15F3C] hover:bg-[#A84E2F] text-white rounded-xl text-sm font-medium transition-all disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {isSaving ? 'Saving...' : 'Save Settings'}
          </button>
          <button
            onClick={onReset}
            disabled={isSaving}
            className="px-4 py-2.5 bg-[#1F1F1F] hover:bg-[#2A2A2A] border border-[#333333] text-white rounded-xl text-sm font-medium transition-all disabled:opacity-50 disabled:cursor-not-allowed"
          >
            Reset
          </button>
        </div>
      </div>
    </div>
  );
}
