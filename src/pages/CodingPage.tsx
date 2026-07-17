import { useEffect } from 'react';
import { CustomTitleBar } from '../components/CustomTitleBar';
import { CodingWindow } from '../components/CodingWindow';
import { useAppStore } from '../store/appStore';
import { useCloudModels } from '../hooks/useCloudModels';
import { listProjects } from '../lib/coding/tauri';
import type { CategorizedModels } from '../hooks/useCloudModels';

export function CodingPage() {
  const installedModels = useAppStore((s) => s.installedModels);
  const openRouterApiKey = useAppStore((s) => s.openRouterApiKey);
  const claudeApiKey = useAppStore((s) => s.claudeApiKey);
  const openAiApiKey = useAppStore((s) => s.openAiApiKey);
  const setActiveMainTab = useAppStore((s) => s.setActiveMainTab);
  const workspaceRoot = useAppStore((s) => s.workspaceRoot);
  const setWorkspaceRoot = useAppStore((s) => s.setWorkspaceRoot);

  // Restore the most recently opened project when landing on the coding page
  // without an active workspace, so the agent workspace is ready immediately.
  // The store also hydrates from localStorage (openllm-last-workspace-root);
  // this effect is the DB-backed fallback when that key is absent (e.g. a
  // fresh install or a cleared cache).
  useEffect(() => {
    if (workspaceRoot) return;
    listProjects()
      .then((projects) => {
        if (projects.length === 0) return;
        const latest = [...projects].sort(
          (a, b) => new Date(b.last_opened_at).getTime() - new Date(a.last_opened_at).getTime()
        )[0];
        setWorkspaceRoot(latest.workspace_root);
        setActiveMainTab('agent');
      })
      .catch(() => {
        /* non-fatal: user can open a project manually */
      });
  }, [workspaceRoot, setWorkspaceRoot, setActiveMainTab]);

  const localModels = installedModels.map((m) => m.name);
  const { models } = useCloudModels(openRouterApiKey, openAiApiKey, claudeApiKey, localModels);

  return (
    <div className="flex flex-col h-full min-h-0 bg-[#0A0A0A]">
      {/* Title bar no longer exposes the Editor/Agent switch — the agentic
          tab is the sole workspace. The editor tab code stays mounted in
          CodingWindow (hidden) for future reuse. */}
      <CustomTitleBar />
      <div className="flex-1 overflow-hidden">
        <CodingWindow categorizedModels={models} />
      </div>
    </div>
  );
}

export type { CategorizedModels };
