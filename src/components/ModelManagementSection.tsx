import { useModels } from '../hooks/useModels';
import { useModelDelete } from '../hooks/useModelDelete';
import { LoadingSpinner } from './LoadingSpinner';
import { SettingsGroup, SettingsRow, GroupHeader } from './settings/SettingsKit';

export function ModelManagementSection() {
  const { installedModels, isLoading, error, refreshModels } = useModels();
  const { deleteModel, isDeleting } = useModelDelete(refreshModels);

  const handleDelete = async (modelName: string) => {
    await deleteModel(modelName);
  };

  return (
    <div>
      <GroupHeader eyebrow="management" title="Model Management" hint="Remove models you no longer need to free up disk space" />

      {error && (
        <div className="mb-4 p-3 bg-[rgba(250,249,245,0.03)] border border-[rgba(250,249,245,0.1)] rounded-lg">
          <p className="text-xs text-[#a09d96]">{error}</p>
        </div>
      )}

      {isLoading ? (
        <div className="flex items-center justify-center py-6">
          <LoadingSpinner size="lg" color="coral" />
        </div>
      ) : installedModels.length === 0 ? (
        <div className="py-8 text-center">
          <div className="w-12 h-12 bg-[rgba(250,249,245,0.04)] rounded-xl flex items-center justify-center mx-auto mb-3 border border-[rgba(250,249,245,0.08)]">
            <svg className="w-6 h-6 text-[#a09d96]" fill="none" stroke="currentColor" strokeWidth={1.5} viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" d="M20 13V6a2 2 0 00-2-2H6a2 2 0 00-2 2v7m16 0v5a2 2 0 01-2 2H6a2 2 0 01-2-2v-5m16 0h-2.586a1 1 0 00-.707.293l-2.414 2.414a1 1 0 01-.707.293h-3.172a1 1 0 01-.707-.293l-2.414-2.414A1 1 0 006.586 13H4" />
            </svg>
          </div>
          <p className="text-sm text-[#a09d96]">Nothing here yet — your models will show up after your first download</p>
          <p className="text-xs text-[#6c6a64] mt-1 mb-4">Head to Models → Search, or run the Model Wizard to get set up</p>
          <button
            type="button"
            onClick={() => window.dispatchEvent(new CustomEvent('navigate-to-library'))}
            className="px-4 py-2 bg-[#C15F3C] hover:bg-[#A84E2F] text-white rounded-lg text-xs font-medium transition-colors"
          >
            Browse models
          </button>
        </div>
      ) : (
        <SettingsGroup>
          {installedModels.map((model) => {
            const sizeInGB = model.size / (1024 * 1024 * 1024);
            const sizeDisplay = sizeInGB >= 1
              ? `${sizeInGB.toFixed(1)} GB`
              : `${(model.size / (1024 * 1024)).toFixed(0)} MB`;
            const modifiedDate = new Date(model.modified_at).toLocaleDateString('en-US', {
              month: 'short',
              day: 'numeric',
              year: 'numeric',
            });

            return (
              <SettingsRow
                key={model.name}
                title={<span className="truncate">{model.name}{model.source === 'external' && <span className="ml-2 px-1.5 py-0.5 bg-[rgba(250,249,245,0.03)] border border-[rgba(250,249,245,0.06)] rounded text-[10px] text-[#6c6a64]">external</span>}</span>}
                description={<span className="font-mono">{sizeDisplay} · {modifiedDate}</span>}
              >
                {model.source === 'external' ? (
                  <button
                    disabled
                    className="h-8 px-3 text-xs font-medium text-[#6c6a64] rounded-lg opacity-50 cursor-not-allowed"
                    title="External models are managed in Settings > External Model Directories"
                  >
                    External
                  </button>
                ) : (
                  <button
                    onClick={() => handleDelete(model.name)}
                    disabled={isDeleting}
                    className="h-8 px-3 text-xs font-medium text-[#E07070] hover:bg-[rgba(224,112,112,0.1)] rounded-lg transition-colors disabled:opacity-50"
                  >
                    Delete
                  </button>
                )}
              </SettingsRow>
            );
          })}
        </SettingsGroup>
      )}
    </div>
  );
}
