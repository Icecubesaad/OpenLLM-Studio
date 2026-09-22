import { LoadingSpinner } from './LoadingSpinner';
import type { HardwareInfo } from '../lib/types';

interface HardwareInfoSectionProps {
  hardwareInfo: HardwareInfo | null;
  onRedetect: () => void;
  isDetecting: boolean;
  selectedGpuName?: string | null;
  isSavingSelection?: boolean;
  onSelectGpu?: (gpuName: string | null) => void;
}

function StatCard({ icon, label, value, barWidth, barColor }: { icon: React.ReactNode; label: string; value: React.ReactNode; barWidth?: number; barColor?: string }) {
  return (
    <div className="rounded-2xl border border-[rgba(250,249,245,0.06)] bg-[#1a1917] p-5">
      <div className="flex items-center gap-3 mb-3">
        <div className="w-9 h-9 rounded-lg bg-[#1a1a18] flex items-center justify-center border border-[rgba(250,249,245,0.05)]">
          {icon}
        </div>
        <div>
          <p className="text-[10px] uppercase tracking-widest font-semibold text-[#6c6a64]">{label}</p>
          <div className="text-sm font-medium text-[#e8e4dc] mt-0.5">{value}</div>
        </div>
      </div>
      {barWidth !== undefined && (
        <div className="w-full bg-[#1a1a18] rounded-full h-1">
          <div className={`h-1 rounded-full transition-all ${barColor || 'bg-[#C15F3C]'}`} style={{ width: `${Math.min(barWidth, 100)}%` }} />
        </div>
      )}
    </div>
  );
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
    <div className="bg-[#1f1e1b] rounded-xl border border-[rgba(250,249,245,0.07)] p-6">
      <div className="flex items-center justify-between mb-6">
        <div>
          <>
            <div className="text-[11px] font-mono uppercase tracking-[0.2em] text-[#a09d96]">hardware</div>
            <h3 className="mt-1 font-display text-lg tracking-display text-[#faf9f5]">Hardware Information</h3>
          </>
          <p className="text-xs text-[#6c6a64] mt-0.5 font-mono">System specifications detected</p>
        </div>
        <button
          onClick={onRedetect}
          disabled={isDetecting || isSavingSelection}
          className="px-3 py-2 bg-[#252320] hover:bg-[#2A2A30] border border-[rgba(250,249,245,0.07)] text-[#e8e4dc] rounded-lg text-xs font-medium transition-all disabled:opacity-50 disabled:cursor-not-allowed"
        >
          {isDetecting ? (
            <span className="flex items-center gap-2">
              <svg className="w-3.5 h-3.5 animate-spin" fill="none" viewBox="0 0 24 24"><circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" /><path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" /></svg>
              Detecting...
            </span>
          ) : (
            'Re-detect'
          )}
        </button>
      </div>

      {hardwareInfo && onSelectGpu && gpuOptions.length > 0 && (
        <div className="mb-6 rounded-xl bg-[#252320] border border-[rgba(250,249,245,0.05)] p-4">
          <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
            <div>
              <span className="text-xs font-medium text-[#e8e4dc]">Preferred GPU</span>
              <p className="mt-1 text-[11px] text-[#6c6a64]">Auto chooses the dedicated GPU with the highest VRAM. Pin a specific adapter here.</p>
            </div>
            <select
              value={effectiveSelectedGpu ?? '__auto__'}
              onChange={(e) => onSelectGpu(e.target.value === '__auto__' ? null : e.target.value)}
              disabled={isDetecting || isSavingSelection}
              className="min-w-[260px] rounded-lg bg-[#1a1a18] border border-[rgba(250,249,245,0.07)] px-3 py-2.5 text-xs text-[#e8e4dc] focus:border-[rgba(250,249,245,0.25)] focus:outline-none disabled:cursor-not-allowed disabled:opacity-50 appearance-none"
            >
              <option value="__auto__">Auto (highest VRAM)</option>
              {gpuOptions.map((gpu) => (
                <option key={gpu.name} value={gpu.name}>{gpu.name} — {gpu.vram_gb.toFixed(1)} GB{gpu.is_shared_memory ? ' shared' : ''}</option>
              ))}
            </select>
          </div>
        </div>
      )}

      {isDetecting ? (
        <div className="flex flex-col items-center justify-center py-12">
          <LoadingSpinner size="lg" color="coral" />
          <p className="text-[#6c6a64] text-xs mt-4 font-mono">Detecting hardware...</p>
        </div>
      ) : hardwareInfo ? (
        <div className="grid grid-cols-2 gap-4">
          <StatCard
            icon={<svg className="w-4 h-4 text-[#a09d96]" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 3v2m6-2v2M9 19v2m6-2v2M5 9H3m2 6H3m18-6h-2m2 6h-2M7 19h10a2 2 0 002-2V7a2 2 0 00-2-2H7a2 2 0 00-2 2v10a2 2 0 002 2zM9 9h6v6H9V9z" /></svg>}
            label="GPU"
            value={<span className="text-sm font-medium">{hardwareInfo.gpu_name}</span>}
          />
          <StatCard
            icon={<svg className="w-4 h-4 text-[#a09d96]" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 11H5m14 0a2 2 0 012 2v6a2 2 0 01-2 2H5a2 2 0 01-2-2v-6a2 2 0 012-2m14 0V9a2 2 0 00-2-2M5 11V9a2 2 0 012-2m0 0V5a2 2 0 012-2h6a2 2 0 012 2v2M7 7h10" /></svg>}
            label="VRAM"
            value={<>{hardwareInfo.vram_gb.toFixed(1)} GB{hardwareInfo.is_shared_memory && <span className="ml-1.5 px-1.5 py-0.5 text-[10px] font-medium bg-[rgba(250,249,245,0.04)] text-[#a09d96] rounded-full">shared</span>}</>}
            barWidth={(hardwareInfo.vram_gb / 24) * 100}
          />
          <StatCard
            icon={<svg className="w-4 h-4 text-[#5a9a6e]" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 3v2m6-2v2M9 19v2m6-2v2M5 9H3m2 6H3m18-6h-2m2 6h-2M7 19h10a2 2 0 002-2V7a2 2 0 00-2-2H7a2 2 0 00-2 2v10a2 2 0 002 2z" /></svg>}
            label="System RAM"
            value={<span className="text-sm font-medium">{hardwareInfo.ram_gb.toFixed(1)} GB</span>}
            barWidth={(hardwareInfo.ram_gb / 64) * 100}
            barColor="bg-[#5a9a6e]"
          />
          <StatCard
            icon={<svg className="w-4 h-4 text-[#c49a5c]" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 9l3 3-3 3m5 0h3M5 20h14a2 2 0 002-2V6a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" /></svg>}
            label="CPU Cores"
            value={
              <div className="flex gap-1 mt-1">
                {Array.from({ length: Math.min(hardwareInfo.cpu_cores, 16) }).map((_, i) => (
                  <div key={i} className="w-1.5 h-1.5 rounded-sm bg-[#c49a5c]" />
                ))}
              </div>
            }
          />
        </div>
      ) : (
        <div className="text-center py-12">
          <div className="w-10 h-10 mx-auto mb-4 rounded-xl bg-[#252320] flex items-center justify-center border border-[rgba(250,249,245,0.07)]">
            <svg className="w-5 h-5 text-[#6c6a64]" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 3v2m6-2v2M9 19v2m6-2v2M5 9H3m2 6H3m18-6h-2m2 6h-2M7 19h10a2 2 0 002-2V7a2 2 0 00-2-2H7a2 2 0 00-2 2v10a2 2 0 002 2zM9 9h6v6H9V9z" /></svg>
          </div>
          <p className="text-[#6c6a64] text-xs font-mono">No hardware information available</p>
          <button onClick={onRedetect} className="mt-4 px-4 py-2.5 bg-[#C15F3C] hover:bg-[#A84E2F] text-white rounded-lg text-xs font-medium transition-colors">
            Detect Hardware
          </button>
        </div>
      )}
    </div>
  );
}
