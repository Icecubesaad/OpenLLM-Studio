import { CustomTitleBar } from '../components/CustomTitleBar';
import { CodingWindow } from '../components/CodingWindow';
import { useAppStore } from '../store/appStore';
import { useCloudModels } from '../hooks/useCloudModels';
import type { CategorizedModels } from '../hooks/useCloudModels';

export function CodingPage() {
  const {
    installedModels,
    openRouterApiKey,
    claudeApiKey,
    openAiApiKey,
  } = useAppStore();

  const localModels = installedModels.map((m) => m.name);
  const { models } = useCloudModels(openRouterApiKey, openAiApiKey, claudeApiKey, localModels);

  return (
    <div className="flex flex-col h-full min-h-0 bg-[#0A0A0A]">
      <CustomTitleBar />
      <div className="flex-1 overflow-hidden">
        <CodingWindow categorizedModels={models} />
      </div>
    </div>
  );
}

export type { CategorizedModels };
