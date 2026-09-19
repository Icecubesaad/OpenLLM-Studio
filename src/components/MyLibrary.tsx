import { useModels } from '../hooks/useModels';
import { useModelDelete } from '../hooks/useModelDelete';
import { useModelDownload } from '../hooks/useModelDownload';
import { useHfDownload } from '../hooks/useHfDownload';
import { ErrorBanner } from './ErrorBanner';
import { LoadingSpinner } from './LoadingSpinner';
import { formatBytes, formatSpeed } from '../lib/utils';

export function MyLibrary() {
  const { installedModels, isLoading, error, refreshModels } = useModels();
  const { deleteModel, error: deleteError } = useModelDelete(refreshModels);
  const { downloads } = useModelDownload(refreshModels);
  const { cancelDownload } = useHfDownload();

  const handleUseInChat = (modelName: string) => {
    localStorage.setItem('selected-model', modelName);
    window.dispatchEvent(new CustomEvent('navigate-to-chat', { detail: { model: modelName } }));
  };

  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-full">
        <LoadingSpinner size="lg" color="coral" />
      </div>
    );
  }

  const downloadingModels = Array.from(downloads.entries()).filter(
    ([_, progress]) => progress.isDownloading,
  );

  return (
    <div className="p-8 max-w-7xl mx-auto">
      {(error || deleteError) && (
        <div className="mb-6">
          <ErrorBanner message={error || deleteError || ''} onRetry={refreshModels} />
        </div>
      )}

      {downloadingModels.length > 0 && (
        <div className="mb-10">
          <div className="flex items-center gap-3 mb-4">
            <div className="w-1.5 h-1.5 bg-[#C15F3C] rounded-full animate-pulse" />
            <h2 className="font-display text-xl tracking-display text-[#e8e4dc]">Downloading</h2>
            <span className="text-[11px] text-[#6c6a64] font-mono">
              {downloadingModels.length} {downloadingModels.length === 1 ? 'model' : 'models'}
            </span>
          </div>

          <div className="space-y-3">
            {downloadingModels.map(([modelName, progress]) => (
              <div
                key={modelName}
                className="bg-[#1f1e1b] rounded-xl p-5 border border-[rgba(250,249,245,0.07)]"
              >
                <div className="flex items-center justify-between mb-3 gap-3">
                  <div className="flex items-center gap-3 min-w-0 flex-1">
                    <div className="w-9 h-9 rounded-md bg-[rgba(193,95,60,0.12)] flex items-center justify-center flex-shrink-0">
                      <svg className="w-4 h-4 text-[#C15F3C] animate-pulse" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
                      </svg>
                    </div>
                    <div className="min-w-0 flex-1">
                      <h3 className="text-[#e8e4dc] font-medium truncate font-mono text-sm">{modelName}</h3>
                      <p className="text-[#a09d96] text-xs capitalize">{progress.status}</p>
                      <p className="text-[#6c6a64] text-[11px] mt-1 font-mono">
                        {typeof progress.downloadedBytes === 'number' && typeof progress.totalBytes === 'number' && progress.totalBytes > 0
                          ? `${formatBytes(progress.downloadedBytes)} / ${formatBytes(progress.totalBytes)}`
                          : 'Preparing…'}
                        {typeof progress.speedMbps === 'number' && progress.speedMbps > 0
                          ? ` · ${formatSpeed(progress.speedMbps)}`
                          : ''}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 flex-shrink-0">
                    <span className="text-[#C15F3C] font-medium tabular-nums text-sm font-mono">{progress.percentage}%</span>
                    <button
                      onClick={() => cancelDownload(modelName).catch(() => {})}
                      className="p-1.5 rounded-lg text-[#6c6a64] hover:text-[#C15F3C] hover:bg-[#252320] transition-colors"
                      title="Cancel download"
                      aria-label="Cancel download"
                    >
                      <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                      </svg>
                    </button>
                  </div>
                </div>

                <div className="w-full bg-[#1a1a18] rounded-full h-1 overflow-hidden">
                  <div
                    className="bg-[#C15F3C] h-full rounded-full transition-all duration-300"
                    style={{ width: `${progress.percentage}%` }}
                  />
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      <div>
        <div className="flex items-center justify-between mb-4">
          <div className="flex items-center gap-3">
            <h2 className="font-display text-xl tracking-display text-[#e8e4dc]">My Models</h2>
            <span className="px-2.5 py-0.5 bg-[#1f1e1b] border border-[rgba(250,249,245,0.07)] rounded-full text-[11px] text-[#a09d96] font-mono">
              {installedModels.length}
            </span>
          </div>
          <button
            onClick={refreshModels}
            className="text-[#6c6a64] hover:text-[#e8e4dc] transition-colors p-2 rounded-lg hover:bg-[#1f1e1b]"
            title="Refresh"
            aria-label="Refresh models"
          >
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
            </svg>
          </button>
        </div>

        {installedModels.length === 0 ? (
          <div className="bg-[#1f1e1b] border border-dashed border-[rgba(250,249,245,0.12)] rounded-2xl p-14 text-center">
            <div className="w-16 h-16 bg-[rgba(193,95,60,0.12)] rounded-2xl flex items-center justify-center mx-auto mb-5 border border-[rgba(193,95,60,0.24)]">
              <svg className="w-8 h-8 text-[#C15F3C]" fill="none" stroke="currentColor" strokeWidth={1.5} viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" d="M20 13V6a2 2 0 00-2-2H6a2 2 0 00-2 2v7m16 0v5a2 2 0 01-2 2H6a2 2 0 01-2-2v-5m16 0h-2.586a1 1 0 00-.707.293l-2.414 2.414a1 1 0 01-.707.293h-3.172a1 1 0 01-.707-.293l-2.414-2.414A1 1 0 006.586 13H4" />
              </svg>
            </div>
            <h3 className="text-[#e8e4dc] font-semibold text-base mb-1.5">Get your first model</h3>
            <p className="text-[#a09d96] text-sm max-w-sm mx-auto mb-5">
              The <span className="text-[#C15F3C] font-medium">Search</span> tab has free models ready to download, or let the <span className="text-[#C15F3C] font-medium">Model Wizard</span> pick one for your hardware.
            </p>
            <div className="flex items-center justify-center gap-2.5">
              <button
                type="button"
                onClick={() => window.dispatchEvent(new CustomEvent('openllm:show-model-search'))}
                className="px-5 py-2.5 bg-[#C15F3C] hover:bg-[#A84E2F] text-white rounded-lg text-xs font-medium transition-colors"
              >
                Search models
              </button>
              <button
                type="button"
                onClick={() => window.dispatchEvent(new CustomEvent('openllm:show-model-wizard'))}
                className="px-5 py-2.5 bg-[#252320] hover:bg-[#2A2A30] border border-[rgba(250,249,245,0.07)] text-[#e8e4dc] rounded-lg text-xs font-medium transition-colors"
              >
                Model Wizard
              </button>
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {installedModels.map((model) => {
              const sizeInGB = (model.size / (1024 * 1024 * 1024)).toFixed(1);
              const modifiedDate = new Date(model.modified_at).toLocaleDateString('en-US', {
                month: 'short',
                day: 'numeric',
                year: 'numeric',
              });

              return (
                <div
                  key={model.name}
                  className="bg-[#1f1e1b] rounded-xl p-5 border border-[rgba(250,249,245,0.07)] hover:border-[rgba(250,249,245,0.15)] hover:bg-[#252320] transition-all"
                >
                  <div className="flex items-start justify-between gap-3 mb-4">
                    <div className="flex-1 min-w-0">
                      <h3 className="text-[#e8e4dc] font-semibold truncate mb-1">{model.name}</h3>
                      <div className="flex items-center gap-2 text-[11px] text-[#6c6a64] font-mono">
                        <span>{sizeInGB} GB</span>
                        <span>·</span>
                        <span>{modifiedDate}</span>
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    {model.source === 'external' ? (
                      <button
                        disabled
                        className="flex-1 px-3 py-2 bg-[#1a1a18] border border-[rgba(250,249,245,0.05)] text-[#6c6a64] text-xs rounded-lg opacity-50 cursor-not-allowed"
                        title="External models are managed in Settings > External Model Directories"
                      >
                        External
                      </button>
                    ) : (
                      <button
                        onClick={() => deleteModel(model.name)}
                        className="flex-1 px-3 py-2 bg-[#1a1a18] hover:bg-[#252320] border border-[rgba(250,249,245,0.07)] text-[#e8e4dc] text-xs rounded-lg transition-colors"
                      >
                        Delete
                      </button>
                    )}
                    <button
                      onClick={() => handleUseInChat(model.name)}
                      className="px-4 py-2 bg-[#C15F3C] hover:bg-[#A84E2F] text-white text-xs font-medium rounded-lg transition-colors"
                      title="Use in chat"
                    >
                      Use in chat
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
