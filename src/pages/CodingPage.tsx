import { CustomTitleBar } from '../components/CustomTitleBar';
import { CodingWindow } from '../components/CodingWindow';
import { useAppStore } from '../store/appStore';

export function CodingPage() {
  const { installedModels, openRouterApiKey, openRouterModel } = useAppStore();
  const localModels = installedModels.map((m) => m.name);
  const availableModels = openRouterApiKey
    ? [...localModels, openRouterModel, 'qwen/qwen3-30b-a3b']
    : localModels;

  return (
    <div className="flex flex-col h-full min-h-0 bg-[#0A0A0A]">
      <CustomTitleBar />
      <div className="flex-1 overflow-hidden">
        <CodingWindow availableModels={availableModels} />
      </div>
    </div>
  );
}
