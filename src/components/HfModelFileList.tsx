import type { HfModelFile, HfDownloadProgress, HardwareInfo, Model } from '../lib/types';
import { HfModelFileItem } from './HfModelFileItem';

interface HfModelFileListProps {
  repoId: string;
  files: HfModelFile[];
  hardwareInfo: HardwareInfo | null;
  /** Called to start a download, and again to cancel it while it runs. */
  onDownload: (filename: string) => void;
  downloads: Map<string, HfDownloadProgress>;
  installedModels: Model[];
}

export function HfModelFileList({ repoId, files, hardwareInfo, onDownload, downloads, installedModels }: HfModelFileListProps) {
  if (files.length === 0) {
    return (
      <p className="py-8 text-[13px] text-[#a09d96]">
        This repository has no GGUF files, so it can’t run here. Try another model, or search for one with “GGUF” in its name.
      </p>
    );
  }

  const recommendedQuantization = hardwareInfo ? getRecommendedQuantization(hardwareInfo.vram_gb) : null;
  // Only one file gets the amber button: the first match that fits.
  const recommendedFile = recommendedQuantization
    ? files.find((f) => f.quantization?.includes(recommendedQuantization))?.filename
    : undefined;

  return (
    <ul className="border-t border-[rgba(250,249,245,0.07)]">
      {files.map((file) => {
        const modelName = deriveModelName(repoId, file.filename);
        const isInstalled = installedModels.some((installed) => installed.name === modelName);

        return (
          <HfModelFileItem
            key={file.filename}
            file={file}
            hardwareInfo={hardwareInfo}
            onDownload={() => onDownload(file.filename)}
            downloadProgress={Array.from(downloads.values()).find((d) => d.model_name === modelName)}
            isInstalled={isInstalled}
            recommended={file.filename === recommendedFile}
          />
        );
      })}
    </ul>
  );
}

function getRecommendedQuantization(vramGb: number): string | null {
  if (vramGb >= 10.0) return 'Q6_K';
  if (vramGb >= 6.0) return 'Q5_K_M';
  if (vramGb >= 4.0) return 'Q4_K_M';
  return 'Q3_K_M';
}

function deriveModelName(repoId: string, filename: string): string {
  const baseName = repoId.split('/').pop() || repoId;
  const quantization = filename.match(/Q\d+_K_[MSL]|Q\d+_\d+|Q\d+|F\d+/i)?.[0] || '';
  return `${baseName}-${quantization}`.toLowerCase().replace(/[^a-z0-9-]/g, '-');
}
