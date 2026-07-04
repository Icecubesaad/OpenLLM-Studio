import { CustomTitleBar } from '../components/CustomTitleBar';
import { CodingWindow } from '../components/CodingWindow';
import { MainTabSwitch } from '../components/MainTabSwitch';
import { useAppStore } from '../store/appStore';
import { useCloudModels } from '../hooks/useCloudModels';
import type { CategorizedModels } from '../hooks/useCloudModels';

export function CodingPage() {
  const installedModels = useAppStore((s) => s.installedModels);
  const openRouterApiKey = useAppStore((s) => s.openRouterApiKey);
  const claudeApiKey = useAppStore((s) => s.claudeApiKey);
  const openAiApiKey = useAppStore((s) => s.openAiApiKey);
  const activeMainTab = useAppStore((s) => s.activeMainTab);
  const setActiveMainTab = useAppStore((s) => s.setActiveMainTab);

  const localModels = installedModels.map((m) => m.name);
  const { models } = useCloudModels(openRouterApiKey, openAiApiKey, claudeApiKey, localModels);

  return (
    <div className="flex flex-col h-full min-h-0 bg-[#0A0A0A]">
      <CustomTitleBar center={<MainTabSwitch active={activeMainTab} onChange={setActiveMainTab} />} />
      <div className="flex-1 overflow-hidden">
        <CodingWindow categorizedModels={models} />
      </div>
    </div>
  );
}

export type { CategorizedModels };
