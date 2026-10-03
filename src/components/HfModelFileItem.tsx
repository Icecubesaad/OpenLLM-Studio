import type { HfModelFile, HfDownloadProgress, HardwareInfo } from '../lib/types';
import { formatBytes, getCompatibilityBadge, formatSpeed, formatETA } from '../lib/utils';

interface HfModelFileItemProps {
  file: HfModelFile;
  hardwareInfo: HardwareInfo | null;
  /** Starts the download, or cancels it when one is already running for this file. */
  onDownload: () => void;
  downloadProgress?: HfDownloadProgress;
  isInstalled?: boolean;
  recommended?: boolean;
}

const FIT = {
  compatible: { label: 'Fits in GPU memory', cls: 'text-[#5fd3b3]' },
  marginal: { label: 'Runs on CPU, slower', cls: 'text-[#e6d25a]' },
  incompatible: { label: 'Too large for this computer', cls: 'text-[#e07070]' },
} as const;

export function HfModelFileItem({ file, hardwareInfo, onDownload, downloadProgress, isInstalled = false, recommended = false }: HfModelFileItemProps) {
  const isDownloading = !!downloadProgress;
  const fitKey = hardwareInfo ? getCompatibilityBadge(file.estimated_ram_gb, hardwareInfo.vram_gb, hardwareInfo.ram_gb) : null;
  const fit = fitKey ? FIT[fitKey] : null;
  const pct = downloadProgress ? Math.max(0, Math.min(100, downloadProgress.percentage)) : 0;

  return (
    <li className="grid items-center gap-x-6 gap-y-2 border-b border-[rgba(214,228,243,0.07)] py-3.5 md:grid-cols-[minmax(0,1fr)_220px]">
      <div className="min-w-0">
        <p className="truncate font-mono text-[13px] text-[#eef3f8]" title={file.filename}>{file.filename}</p>
        <p className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-0.5 text-[12px] text-[#627181]">
          <span className="font-mono tabular-nums text-[#d6dfe9]">{formatBytes(file.size)}</span>
          {file.quantization && <span className="font-mono text-[#ffc15e]">{file.quantization}</span>}
          <span className="font-mono tabular-nums">About {file.estimated_ram_gb.toFixed(1)} GB of memory</span>
          {fit && <span className={fit.cls}>{fit.label}</span>}
          {recommended && !isInstalled && <span className="text-[#f7a41d]">Recommended for your hardware</span>}
        </p>
      </div>

      <div className="min-w-0">
        {isInstalled ? (
          <p className="flex items-center gap-2 text-[13px] text-[#5fd3b3] md:justify-end">
            <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2} aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg>
            Installed
          </p>
        ) : isDownloading ? (
          <div>
            <div className="flex items-center gap-3">
              <div
                className="h-1 flex-1 overflow-hidden rounded-full bg-[#243040]"
                role="progressbar"
                aria-valuenow={Math.round(pct)}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-label={`Download progress for ${file.filename}`}
              >
                <div className="h-full rounded-full bg-[#f7a41d] transition-[width] duration-300" style={{ width: `${pct}%` }} />
              </div>
              <span className="font-mono text-[12px] tabular-nums text-[#d6dfe9]">{pct.toFixed(0)}%</span>
              <button
                type="button"
                onClick={onDownload}
                className="rounded-md px-2 py-1 text-[12px] text-[#8d9cac] transition-colors hover:bg-[rgba(224,112,112,0.12)] hover:text-[#e07070] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#f7a41d]"
                aria-label={`Cancel download of ${file.filename}`}
              >
                Cancel
              </button>
            </div>
            <p className="mt-1 font-mono text-[11px] tabular-nums text-[#627181]">
              {downloadProgress.status && !['downloading', 'starting', 'resuming'].includes(downloadProgress.status)
                ? downloadProgress.status
                : `${formatBytes(downloadProgress.bytes_downloaded)} of ${formatBytes(downloadProgress.total_bytes)}${downloadProgress.speed_mbps > 0 ? `, ${formatSpeed(downloadProgress.speed_mbps)}` : ''}${downloadProgress.eta_seconds ? `, ${formatETA(downloadProgress.eta_seconds)} left` : ''}`}
            </p>
          </div>
        ) : (
          <button
            type="button"
            onClick={onDownload}
            className={`rounded-md px-3.5 py-1.5 text-[13px] font-medium transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 md:float-right ${
              recommended
                ? 'bg-[#f7a41d] text-[#1b1203] hover:bg-[#e0920f] focus-visible:outline-[#ffc15e]'
                : 'border border-[rgba(214,228,243,0.14)] text-[#eef3f8] hover:bg-[#1c2733] focus-visible:outline-[#f7a41d]'
            }`}
            aria-label={`Download ${file.filename}`}
          >
            Download
          </button>
        )}
      </div>
    </li>
  );
}
