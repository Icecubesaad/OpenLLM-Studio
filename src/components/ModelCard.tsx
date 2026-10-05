import type { CuratedModel } from '../lib/constants';

interface ModelCardProps {
  model: CuratedModel;
  isInstalled: boolean;
  downloadProgress?: { status: string; percentage: number; isDownloading: boolean };
  onDownload: (modelName: string) => void;
  onDelete: (modelName: string) => void;
  onUseInChat?: (modelName: string) => void;
}

export function ModelCard({ model, isInstalled, downloadProgress, onDownload, onDelete, onUseInChat }: ModelCardProps) {
  const isDownloading = downloadProgress?.isDownloading || false;

  const handleUseInChat = () => {
    if (onUseInChat) {
      onUseInChat(model.name);
    } else {
      localStorage.setItem('selected-model', model.name);
      window.dispatchEvent(new CustomEvent('navigate-to-chat', { detail: { model: model.name } }));
    }
  };

  return (
    <div className="rounded-[10px] border border-[rgba(250,249,245,0.07)] bg-[#1f1e1b] p-5">
      <div className="mb-3 flex items-baseline justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2">
          <h3 className="truncate font-semibold text-[#faf9f5]">{model.displayName}</h3>
          {isInstalled && (
            <span className="rounded-md bg-[#7ac090]/10 px-2 py-0.5 text-[12px] text-[#7ac090]">Installed</span>
          )}
        </div>
        <span className="font-mono text-[12px] tabular-nums text-[#a09d96]">{model.parameters}</span>
      </div>

      <p className="mb-4 line-clamp-2 text-[13px] text-[#a09d96]">{model.description}</p>
      <p className="mb-4 font-mono text-[12px] tabular-nums text-[#e8e4dc]">{model.size}</p>

      {isDownloading ? (
        <div>
          <div className="mb-2 flex items-center justify-between text-[12px]">
            <span className="text-[#a09d96]">{downloadProgress?.status}</span>
            <span className="font-mono tabular-nums text-[#C15F3C]">{downloadProgress?.percentage}%</span>
          </div>
          <div className="h-1 w-full overflow-hidden rounded-full bg-[#302d29]">
            <div className="h-1 rounded-full bg-[#C15F3C] transition-[width] duration-300" style={{ width: `${downloadProgress?.percentage || 0}%` }} />
          </div>
        </div>
      ) : (
        <div className="flex gap-2">
          {isInstalled ? (
            <>
              <button
                type="button"
                onClick={() => onDelete(model.name)}
                className="flex-1 rounded-md border border-[rgba(250,249,245,0.12)] px-4 py-2 text-[13px] text-[#e8e4dc] transition-colors hover:text-[#e07070] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#C15F3C]"
              >
                Delete
              </button>
              <button
                type="button"
                onClick={handleUseInChat}
                className="rounded-md bg-[#C15F3C] px-4 py-2 text-[13px] font-medium text-[#ffffff] transition-colors hover:bg-[#A84E2F] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#D47A5A]"
                title="Use in chat"
                aria-label="Use in chat"
              >
                Use in chat
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={() => onDownload(model.name)}
              className="w-full rounded-md bg-[#C15F3C] px-4 py-2 text-[13px] font-medium text-[#ffffff] transition-colors hover:bg-[#A84E2F] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#D47A5A]"
            >
              Download
            </button>
          )}
        </div>
      )}
    </div>
  );
}
