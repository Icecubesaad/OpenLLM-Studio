import { ThinkingOrb } from 'thinking-orbs';
import type { HardwareInfo } from '../lib/types';
import { Button, Section, SettingsGroup, SettingsRow, Select, StatStrip, useDelayedFlag } from './settings/SettingsKit';

interface HardwareInfoSectionProps {
  hardwareInfo: HardwareInfo | null;
  onRedetect: () => void;
  isDetecting: boolean;
  selectedGpuName?: string | null;
  isSavingSelection?: boolean;
  onSelectGpu?: (gpuName: string | null) => void;
}

/** Billions of parameters that roughly fit at 4-bit, leaving room for the cache. */
function roughModelCeilingB(memoryGb: number): number {
  return Math.max(0, Math.floor((memoryGb - 1.5) / 0.6));
}

export function HardwareInfoSection({
  hardwareInfo,
  onRedetect,
  isDetecting,
  selectedGpuName,
  isSavingSelection = false,
  onSelectGpu,
}: HardwareInfoSectionProps) {
  const showOrb = useDelayedFlag(isDetecting, 1500);
  const gpuOptions = hardwareInfo?.available_gpus ?? [];
  const effectiveSelectedGpu = selectedGpuName ?? hardwareInfo?.selected_gpu_name ?? null;
  const cpuOnly = hardwareInfo?.gpu_backend === 'cpu_only';
  const modelMemory = hardwareInfo ? (cpuOnly ? hardwareInfo.ram_gb * 0.5 : hardwareInfo.vram_gb) : 0;
  const ceiling = roughModelCeilingB(modelMemory);

  return (
    <Section
      id="hardware"
      icon="chip"
      title="Your hardware"
      description="What Studio found on this machine. Model recommendations and the tuning below are based on it."
      action={
        <Button onClick={onRedetect} loading={isDetecting} disabled={isSavingSelection}>
          {isDetecting ? 'Detecting…' : 'Detect again'}
        </Button>
      }
    >
      {isDetecting && showOrb && (
        <div className="mb-3 flex items-center gap-2 text-[12px] text-[#a09d96]" role="status">
          <ThinkingOrb state="searching" size={20} />
          Reading your GPU and memory…
        </div>
      )}
      <SettingsGroup>
        {hardwareInfo && onSelectGpu && gpuOptions.length > 1 && (
          <SettingsRow
            title="Preferred GPU"
            labelFor="preferred-gpu"
            description="Automatic picks the GPU with the most video memory. Choose one here if you want a different adapter."
          >
            <Select
              id="preferred-gpu"
              value={effectiveSelectedGpu ?? '__auto__'}
              onChange={(e) => onSelectGpu(e.target.value === '__auto__' ? null : e.target.value)}
              disabled={isDetecting || isSavingSelection}
              className="w-[280px]"
            >
              <option value="__auto__">Automatic (most video memory)</option>
              {gpuOptions.map((gpu) => (
                <option key={gpu.name} value={gpu.name}>
                  {gpu.name} — {gpu.vram_gb.toFixed(1)} GB{gpu.is_shared_memory ? ' shared' : ''}
                </option>
              ))}
            </Select>
          </SettingsRow>
        )}

        {hardwareInfo ? (
          <SettingsRow title="Graphics card" description="The adapter Studio uses to run models.">
            <span className="max-w-[320px] truncate text-[13px] text-[#e8e4dc]" title={hardwareInfo.gpu_name}>
              {hardwareInfo.gpu_name}
            </span>
          </SettingsRow>
        ) : (
          !isDetecting && (
            <div className="py-8">
              <p className="text-[13px] text-[#e8e4dc]">Studio couldn’t read your hardware.</p>
              <p className="mt-1 text-[12px] text-[#a09d96]">Detect again, or keep going — tuning still works with default limits.</p>
            </div>
          )
        )}
      </SettingsGroup>
      {hardwareInfo && (
        <div className="mt-5">
          <StatStrip
            items={[
              { label: 'Video memory', value: `${hardwareInfo.vram_gb.toFixed(1)} GB`, hint: hardwareInfo.is_shared_memory ? 'Shared with the system' : undefined },
              { label: 'System memory', value: `${hardwareInfo.ram_gb.toFixed(1)} GB` },
              { label: 'CPU cores', value: hardwareInfo.cpu_cores },
              { label: 'Comfortable model size', value: ceiling > 0 ? `~${ceiling}B` : '<1B', hint: 'At 4-bit, with room for context' },
            ]}
          />
        </div>
      )}
    </Section>
  );
}
