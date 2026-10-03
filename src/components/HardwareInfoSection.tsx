import { LoadingSpinner } from './LoadingSpinner';
import { SettingsGroup, SettingsRow, GroupHeader, rowSelectClass } from './settings/SettingsKit';
import type { HardwareInfo } from '../lib/types';

interface HardwareInfoSectionProps {
  hardwareInfo: HardwareInfo | null;
  onRedetect: () => void;
  isDetecting: boolean;
  selectedGpuName?: string | null;
  isSavingSelection?: boolean;
  onSelectGpu?: (gpuName: string | null) => void;
}

export function HardwareInfoSection({
  hardwareInfo,
  onRedetect,
  isDetecting,
  selectedGpuName,
  isSavingSelection = false,
  onSelectGpu,
}: HardwareInfoSectionProps) {
  const gpuOptions = hardwareInfo?.available_gpus ?? [];
  const effectiveSelectedGpu = selectedGpuName ?? hardwareInfo?.selected_gpu_name ?? null;

  return (
    <div>
      <GroupHeader
        title="Hardware Information"
        hint="System specifications detected"
        action={
          <button
            onClick={onRedetect}
            disabled={isDetecting || isSavingSelection}
            className="h-9 px-4 bg-[#1c2733] hover:bg-[#263242] border border-[rgba(214,228,243,0.07)] text-[#d6dfe9] rounded-lg text-xs font-medium transition-all disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {isDetecting ? 'Detecting…' : 'Re-detect'}
          </button>
        }
      />

      <SettingsGroup>
        {hardwareInfo && onSelectGpu && gpuOptions.length > 0 && (
          <SettingsRow title="Preferred GPU" description="Auto chooses the dedicated GPU with the highest VRAM. Pin a specific adapter here.">
            <select
              value={effectiveSelectedGpu ?? '__auto__'}
              onChange={(e) => onSelectGpu(e.target.value === '__auto__' ? null : e.target.value)}
              disabled={isDetecting || isSavingSelection}
              className={`${rowSelectClass} w-72`}
            >
              <option value="__auto__">Auto (highest VRAM)</option>
              {gpuOptions.map((gpu) => (
                <option key={gpu.name} value={gpu.name}>{gpu.name} — {gpu.vram_gb.toFixed(1)} GB{gpu.is_shared_memory ? ' shared' : ''}</option>
              ))}
            </select>
          </SettingsRow>
        )}

        {isDetecting ? (
          <div className="flex flex-col items-center justify-center py-12">
            <LoadingSpinner size="lg" color="coral" />
            <p className="text-[#627181] text-xs mt-4 font-mono">Detecting hardware...</p>
          </div>
        ) : hardwareInfo ? (
          <>
            <SettingsRow title="GPU" description="Primary adapter used for inference">
              <span className="text-[13px] text-[#8d9cac]">{hardwareInfo.gpu_name}</span>
            </SettingsRow>
            <SettingsRow title="VRAM" description="Memory available for model weights and KV cache">
              <span className="text-[13px] font-mono text-[#d6dfe9]">{hardwareInfo.vram_gb.toFixed(1)} GB{hardwareInfo.is_shared_memory ? ' shared' : ''}</span>
            </SettingsRow>
            <SettingsRow title="System RAM" description="Available to the CPU backend">
              <span className="text-[13px] font-mono text-[#d6dfe9]">{hardwareInfo.ram_gb.toFixed(1)} GB</span>
            </SettingsRow>
            <SettingsRow title="CPU cores" description="Thread budget for CPU offload">
              <span className="text-[13px] font-mono text-[#d6dfe9]">{hardwareInfo.cpu_cores}</span>
            </SettingsRow>
          </>
        ) : (
          <div className="text-center py-12">
            <p className="text-[#627181] text-xs font-mono">No hardware information available</p>
            <button onClick={onRedetect} className="mt-4 px-4 py-2.5 bg-[#f7a41d] hover:bg-[#e0920f] text-[#1b1203] rounded-lg text-xs font-medium transition-colors">
              Detect Hardware
            </button>
          </div>
        )}
      </SettingsGroup>
    </div>
  );
}
