import { useLoadedModel } from '../hooks/useLoadedModel';
import { formatBytes } from '../lib/utils';

export function ModelStatusIndicator() {
  const { loadedModel, isLoading } = useLoadedModel();

  const statusText = isLoading
    ? 'Checking loaded model'
    : loadedModel
      ? loadedModel.name
      : 'No model loaded';

  const statusMeta = isLoading
    ? 'Status'
    : loadedModel
      ? formatBytes(loadedModel.size)
      : 'Idle';

  return (
    <div className="flex min-w-[240px] items-center justify-end gap-2 rounded-lg border border-[#2A2A2A] bg-[#111111] px-3 py-2 text-sm">
      <span className={`h-2 w-2 flex-shrink-0 rounded-full transition-colors ${loadedModel ? 'bg-[#5a9a6e]' : 'bg-[#6B6B6B]'}`} />
      <span
        className={`${loadedModel ? 'text-white' : 'text-[#D0CBC0]'} truncate font-medium`}
        title={loadedModel ? loadedModel.name : 'No model loaded'}
      >
        {statusText}
      </span>
      <span className="flex-shrink-0 text-xs text-[#8B877E]">
        {statusMeta}
      </span>
    </div>
  );
}
