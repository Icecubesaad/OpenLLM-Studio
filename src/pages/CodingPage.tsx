import { CustomTitleBar } from '../components/CustomTitleBar';
import { CodingWindow } from '../components/CodingWindow';
import { useAppStore } from '../store/appStore';

export function CodingPage() {
  const { installedModels } = useAppStore();
  const availableModels = installedModels.map((m) => m.name);

  return (
    <div className="flex flex-col h-full min-h-0 bg-[#0A0A0A]">
      <CustomTitleBar />
      <div className="flex-1 overflow-hidden">
        <CodingWindow availableModels={availableModels} />
      </div>
    </div>
  );
}
