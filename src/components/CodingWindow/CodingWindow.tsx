import { AgentTab } from '../AgentTab/AgentTab';
import { AgentErrorBoundary } from './AgentErrorBoundary';
import { useAppStore } from '../../store/appStore';
import type { CategorizedModels } from '../../hooks/useCloudModels';

interface CodingWindowProps {
  categorizedModels: CategorizedModels;
  /** True while the model catalog is still loading — passed to AgentTab so it
   *  doesn't flash "no models" before the first fetch resolves. */
  modelsLoading?: boolean;
}

/**
 * The agentic workspace is the sole surface (Codex-style). The legacy
 * editor pane — activity bar, file explorer, Monaco editor, side panels,
 * inline-edit modal — was removed: AgentTab owns project switching, the
 * MCP page, the terminal, sessions, and its own empty state.
 */
export function CodingWindow({ categorizedModels, modelsLoading }: CodingWindowProps) {
  const rawWorkspaceRoot = useAppStore((s) => s.workspaceRoot);
  const workspaceReady = useAppStore((s) => s.workspaceReady);
  // Only surface a workspace once hydration finished — AgentTab renders its
  // own "open a folder" state for null.
  const workspaceRoot = workspaceReady ? rawWorkspaceRoot : null;

  return (
    <div className="flex flex-col h-full min-h-0 bg-[#0b1118] text-[#d6dfe9] overflow-hidden">
      <AgentErrorBoundary>
        <AgentTab workspaceRoot={workspaceRoot} categorizedModels={categorizedModels} modelsLoading={modelsLoading} />
      </AgentErrorBoundary>
    </div>
  );
}
