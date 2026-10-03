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
    <div className="rounded-[10px] border border-[rgba(214,228,243,0.07)] bg-[#151e27] p-5">
      <div className="mb-3 flex items-baseline justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2">
          <h3 className="truncate font-semibold text-[#eef3f8]">{model.displayName}</h3>
          {isInstalled && (
            <span className="rounded-md bg-[#5fd3b3]/10 px-2 py-0.5 text-[12px] text-[#5fd3b3]">Installed</span>
          )}
        </div>
        <span className="font-mono text-[12px] tabular-nums text-[#8d9cac]">{model.parameters}</span>
      </div>

      <p className="mb-4 line-clamp-2 text-[13px] text-[#8d9cac]">{model.description}</p>
      <p className="mb-4 font-mono text-[12px] tabular-nums text-[#d6dfe9]">{model.size}</p>

      {isDownloading ? (
        <div>
          <div className="mb-2 flex items-center justify-between text-[12px]">
            <span className="text-[#8d9cac]">{downloadProgress?.status}</span>
            <span className="font-mono tabular-nums text-[#f7a41d]">{downloadProgress?.percentage}%</span>
          </div>
          <div className="h-1 w-full overflow-hidden rounded-full bg-[#243040]">
            <div className="h-1 rounded-full bg-[#f7a41d] transition-[width] duration-300" style={{ width: `${downloadProgress?.percentage || 0}%` }} />
          </div>
        </div>
      ) : (
        <div className="flex gap-2">
          {isInstalled ? (
            <>
              <button
                type="button"
                onClick={() => onDelete(model.name)}
                className="flex-1 rounded-md border border-[rgba(214,228,243,0.12)] px-4 py-2 text-[13px] text-[#d6dfe9] transition-colors hover:text-[#e07070] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#f7a41d]"
              >
                Delete
              </button>
              <button
                type="button"
                onClick={handleUseInChat}
                className="rounded-md bg-[#f7a41d] px-4 py-2 text-[13px] font-medium text-[#1b1203] transition-colors hover:bg-[#e0920f] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#ffc15e]"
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
              className="w-full rounded-md bg-[#f7a41d] px-4 py-2 text-[13px] font-medium text-[#1b1203] transition-colors hover:bg-[#e0920f] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#ffc15e]"
            >
              Download
            </button>
          )}
        </div>
      )}
    </div>
  );
}
