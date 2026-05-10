import { CustomTitleBar } from '../components/CustomTitleBar';
import { CodingWindow } from '../components/CodingWindow';
import { useAppStore } from '../store/appStore';

export function CodingPage() {
  const {
    installedModels,
    openRouterApiKey, openRouterModel,
    claudeApiKey, claudeModel,
    openAiApiKey, openAiModel,
  } = useAppStore();

  const localModels = installedModels.map((m) => m.name);
  const cloudModels: string[] = [];
  if (openRouterApiKey) cloudModels.push(openRouterModel);
  if (claudeApiKey) cloudModels.push(claudeModel);
  if (openAiApiKey) cloudModels.push(openAiModel);

  const availableModels = [...localModels, ...cloudModels];

  return (
    <div className="flex flex-col h-full min-h-0 bg-[#0A0A0A]">
      <CustomTitleBar />
      <div className="flex-1 overflow-hidden">
        <CodingWindow availableModels={availableModels} />
      </div>
    </div>
  );
}
