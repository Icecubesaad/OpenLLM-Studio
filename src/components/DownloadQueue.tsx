import type { HfDownloadProgress } from '../lib/types';
import { formatBytes, formatSpeed, formatETA } from '../lib/utils';

interface DownloadQueueProps {
  downloads: Map<string, HfDownloadProgress>;
  onPause: (modelName: string) => void;
  onResume: (modelName: string) => void;
  onCancel: (modelName: string) => void;
}

const ICON_BTN =
  'flex h-8 w-8 items-center justify-center rounded-md text-[#a09d96] transition-colors hover:bg-[rgba(250,249,245,0.07)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#C15F3C]';

export function DownloadQueue({ downloads, onPause, onResume, onCancel }: DownloadQueueProps) {
  const downloadArray = Array.from(downloads.values());

  if (downloadArray.length === 0) {
    return null;
  }

  return (
    <section aria-label="Downloads" className="rounded-[10px] border border-[rgba(250,249,245,0.07)] bg-[#1a1a18]">
      <div className="flex items-baseline justify-between px-4 pb-1 pt-3">
        <h3 className="text-[13px] font-medium text-[#faf9f5]">Downloading</h3>
        <span className="font-mono text-[11px] tabular-nums text-[#6c6a64]">
          {downloadArray.length} {downloadArray.length === 1 ? 'file' : 'files'}
        </span>
      </div>
      <ul>
        {downloadArray.map((download) => (
          <DownloadQueueItem
            key={download.model_name}
            download={download}
            onPause={() => onPause(download.model_name)}
            onResume={() => onResume(download.model_name)}
            onCancel={() => onCancel(download.model_name)}
          />
        ))}
      </ul>
    </section>
  );
}

interface DownloadQueueItemProps {
  download: HfDownloadProgress;
  onPause: () => void;
  onResume: () => void;
  onCancel: () => void;
}

function DownloadQueueItem({ download, onPause, onResume, onCancel }: DownloadQueueItemProps) {
  const isComplete = download.percentage >= 100;
  const status = download.status ?? '';
  const isPaused = status === 'paused';
  // Statuses such as "validating" or "registering" follow the transfer itself.
  const isFinishing = status !== '' && !['downloading', 'resuming', 'starting', 'paused'].includes(status);
  const pct = Math.max(0, Math.min(100, download.percentage));

  return (
    <li className="border-t border-[rgba(250,249,245,0.07)] px-4 py-3 first:border-t-0">
      <div className="flex items-center gap-2">
        <div className="min-w-0 flex-1">
          <p className="truncate font-mono text-[13px] text-[#faf9f5]" title={download.model_name}>
            {download.model_name}
          </p>
          <p className="truncate font-mono text-[11px] text-[#6c6a64]" title={download.filename}>
            {download.filename}
          </p>
        </div>
        <span className="font-mono text-[12px] tabular-nums text-[#e8e4dc]">
          {isFinishing ? status : isPaused ? 'Paused' : `${pct.toFixed(0)}%`}
        </span>
        {!isComplete && !isFinishing && (
          <>
            {isPaused ? (
              <button type="button" onClick={onResume} className={`${ICON_BTN} hover:text-[#7ac090]`} aria-label={`Resume download of ${download.model_name}`} title="Resume">
                <svg className="h-4 w-4" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5.5v13l11-6.5-11-6.5Z" /></svg>
              </button>
            ) : (
              <button type="button" onClick={onPause} className={`${ICON_BTN} hover:text-[#d4a843]`} aria-label={`Pause download of ${download.model_name}`} title="Pause">
                <svg className="h-4 w-4" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z" /></svg>
              </button>
            )}
            <button type="button" onClick={onCancel} className={`${ICON_BTN} hover:text-[#e07070]`} aria-label={`Cancel download of ${download.model_name}`} title="Cancel download">
              <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2} aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" /></svg>
            </button>
          </>
        )}
      </div>

      {!isFinishing && (
        <>
          <div
            className="mt-2 h-1 overflow-hidden rounded-full bg-[#302d29]"
            role="progressbar"
            aria-valuenow={Math.round(pct)}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label={`Download progress for ${download.model_name}`}
          >
            <div className={`h-full rounded-full transition-[width] duration-300 ${isPaused ? 'bg-[#6c6a64]' : 'bg-[#C15F3C]'}`} style={{ width: `${pct}%` }} />
          </div>
          <p className="mt-1.5 font-mono text-[11px] tabular-nums text-[#6c6a64]">
            {download.total_bytes > 0 ? `${formatBytes(download.bytes_downloaded)} of ${formatBytes(download.total_bytes)}` : 'Starting…'}
            {!isPaused && download.speed_mbps > 0 ? `, ${formatSpeed(download.speed_mbps)}` : ''}
            {!isPaused && download.eta_seconds ? `, ${formatETA(download.eta_seconds)} left` : ''}
          </p>
        </>
      )}
    </li>
  );
}
