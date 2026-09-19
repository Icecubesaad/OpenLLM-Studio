import { CustomTitleBar } from '../components/CustomTitleBar';
import { CodingWindow } from '../components/CodingWindow';
import { useAppStore } from '../store/appStore';
import { useCloudModels } from '../hooks/useCloudModels';
import type { CategorizedModels } from '../hooks/useCloudModels';

export function CodingPage() {
  const installedModels = useAppStore((s) => s.installedModels);
  const openRouterApiKey = useAppStore((s) => s.openRouterApiKey);
  const claudeApiKey = useAppStore((s) => s.claudeApiKey);
  const openAiApiKey = useAppStore((s) => s.openAiApiKey);

  // Intentionally do NOT auto-open the latest DB project when workspaceRoot is
  // null. That path re-opened projects the user had just deleted (delete clears
  // DB + last-workspace, then this effect pulled the same folder back from
  // listProjects / race with upsert). Workspace is only set by explicit open
  // or by openllm-last-workspace-root hydration in the store.

  const localModels = installedModels.map((m) => m.name);
  const { models, loading: modelsLoading } = useCloudModels(openRouterApiKey, openAiApiKey, claudeApiKey, localModels);

  return (
    <div className="flex flex-col h-full min-h-0 bg-[#0A0A0A]">
      {/* Title bar no longer exposes the Editor/Agent switch — the agentic
          tab is the sole workspace. The editor tab code stays mounted in
          CodingWindow (hidden) for future reuse. */}
      <CustomTitleBar />
      <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
        <CodingWindow categorizedModels={models} modelsLoading={modelsLoading} />
      </div>
    </div>
  );
}

export type { CategorizedModels };
