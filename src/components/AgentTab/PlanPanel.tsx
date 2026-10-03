import { useCallback, useEffect, useState } from 'react';
import { MarkdownContent } from '../CodingWindow/AgentChatPanel';
import type { PlanState, PlanStepState } from '../../lib/coding/agentRunner';
import { OPENLLM_PLANS_DIR } from '../../lib/coding/planPaths';
import { listWorkspaceFiles, readWorkspaceFile } from '../../lib/coding/tauri';

export interface PlanPanelProps {
  workspaceRoot: string;
  planRefreshKey?: number;
  /** Live plan for the active chat (from the runner). */
  plan?: PlanState | null;
}

export interface DiskPlanEntry {
  path: string;
  name: string;
  title: string;
  content: string;
}

/**
 * Plan panel lists every plan under `.openllm/plans/` and shows the selected
 * document. The active chat's live plan is preferred when present.
 */
export function PlanPanel({ workspaceRoot, planRefreshKey, plan }: PlanPanelProps) {
  const [diskPlans, setDiskPlans] = useState<DiskPlanEntry[]>([]);
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadDiskPlans = useCallback(async () => {
    if (!workspaceRoot) {
      setDiskPlans([]);
      setError(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const files = await listWorkspaceFiles(OPENLLM_PLANS_DIR, workspaceRoot);
      const mdFiles = files
        .filter((f) => f.type !== 'directory' && f.name?.toLowerCase().endsWith('.md'))
        .map((f) => ({
          path: f.path || `${OPENLLM_PLANS_DIR}/${f.name}`,
          name: f.name,
        }));

      const entries: DiskPlanEntry[] = [];
      for (const file of mdFiles) {
        try {
          const content = await readWorkspaceFile(file.path, workspaceRoot);
          if (!content?.trim()) continue;
          const titleMatch = content.match(/^#\s+(.+)$/m);
          entries.push({
            path: file.path.replace(/\\/g, '/'),
            name: file.name,
            title: titleMatch ? titleMatch[1].trim() : file.name.replace(/\.md$/i, ''),
            content,
          });
        } catch {
          /* skip unreadable */
        }
      }
      // Newest-looking last write first: reverse name sort is a reasonable default.
      entries.sort((a, b) => a.title.localeCompare(b.title));
      setDiskPlans(entries);
    } catch (err) {
      setDiskPlans([]);
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [workspaceRoot]);

  useEffect(() => {
    void loadDiskPlans();
  }, [loadDiskPlans, planRefreshKey, plan?.documentContent]);

  // Prefer live plan content when the agent just wrote one.
  const liveContent = plan?.documentContent?.trim() ? plan.documentContent : null;
  const liveTitle = (() => {
    if (!liveContent) return null;
    const m = liveContent.match(/^#\s+(.+)$/m);
    return m ? m[1].trim() : plan?.goal || 'Current plan';
  })();

  // Keep selection in sync: prefer live, else first disk plan.
  useEffect(() => {
    if (liveContent) {
      setSelectedPath('__live__');
      return;
    }
    if (diskPlans.length > 0) {
      setSelectedPath((prev) => {
        if (prev && prev !== '__live__' && diskPlans.some((p) => p.path === prev)) {
          return prev;
        }
        return diskPlans[0].path;
      });
    } else {
      setSelectedPath(null);
    }
  }, [liveContent, diskPlans]);

  const selectedDisk = diskPlans.find((p) => p.path === selectedPath) || null;
  const displayContent =
    selectedPath === '__live__' && liveContent
      ? liveContent
      : selectedDisk?.content || liveContent;

  const hasAny = Boolean(displayContent) || diskPlans.length > 0;

  if (error && !liveContent) {
    return (
      <div className="flex flex-col items-center justify-center h-full px-6 text-center">
        <div className="w-12 h-12 rounded-xl bg-[rgba(224,112,112,0.06)] flex items-center justify-center mb-3">
          <PlanIcon className="w-5 h-5 text-[#E07070]" />
        </div>
        <p className="text-[13px] text-[#8d9cac] mb-1.5">Failed to load plans</p>
        <p className="text-[11px] text-[#627181] max-w-[240px] break-words">{error}</p>
        <button
          type="button"
          onClick={() => void loadDiskPlans()}
          className="mt-3 px-3 py-1.5 rounded-lg bg-[rgba(214,228,243,0.06)] text-[11px] font-medium text-[#8d9cac] hover:text-[#eef3f8] hover:bg-[rgba(214,228,243,0.1)] transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#f7a41d]"
        >
          Retry
        </button>
      </div>
    );
  }

  if (loading && !hasAny) {
    return (
      <div className="flex items-center justify-center h-full gap-2 text-[12px] text-[#627181]">
        <svg className="w-4 h-4 animate-spin" fill="none" viewBox="0 0 24 24" aria-hidden="true">
          <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3" />
          <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v4a4 4 0 00-4 4H4z" />
        </svg>
        Loading plans…
      </div>
    );
  }

  if (!hasAny && !loading) {
    return (
      <div className="flex flex-col items-center justify-center h-full px-6 text-center">
        <div className="w-12 h-12 rounded-xl bg-[rgba(214,228,243,0.03)] flex items-center justify-center mb-3">
          <PlanIcon className="w-5 h-5 text-[#3e4a59]" />
        </div>
        <p className="text-[13px] text-[#627181] mb-1.5">No plans yet</p>
        <p className="text-[11px] text-[#3e4a59] max-w-[240px]">
          Plans written in Plan mode appear here from{' '}
          <span className="font-mono text-[#627181]">{OPENLLM_PLANS_DIR}/</span>.
        </p>
      </div>
    );
  }

  return (
    <div className="h-full flex flex-col bg-[#090e14] min-h-0">
      {/* Plan list — every file under .openllm/plans */}
      <div className="shrink-0 border-b border-[rgba(214,228,243,0.06)] max-h-[40%] overflow-y-auto">
        <div className="px-3 py-2 flex items-center gap-2">
          <span className="text-[10px] font-semibold text-[#627181] tracking-[0.12em] uppercase">
            Plans
          </span>
          <span className="text-[10px] text-[#3e4a59] font-mono">
            ({diskPlans.length + (liveContent && !diskPlans.some((p) => p.content === liveContent) ? 1 : 0)})
          </span>
        </div>
        <div className="px-1.5 pb-2 space-y-0.5">
          {liveContent && (
            <button
              type="button"
              onClick={() => setSelectedPath('__live__')}
              className={`w-full text-left px-2.5 py-1.5 rounded-lg text-[12px] transition-colors ${
                selectedPath === '__live__'
                  ? 'bg-[rgba(247,164,29,0.12)] text-[#d6dfe9]'
                  : 'text-[#8d9cac] hover:bg-[rgba(214,228,243,0.04)]'
              }`}
            >
              <div className="font-medium truncate">{liveTitle || 'Current plan'}</div>
              <div className="text-[10px] text-[#627181] font-mono truncate">this chat</div>
            </button>
          )}
          {diskPlans.map((entry) => (
            <button
              key={entry.path}
              type="button"
              onClick={() => setSelectedPath(entry.path)}
              className={`w-full text-left px-2.5 py-1.5 rounded-lg text-[12px] transition-colors ${
                selectedPath === entry.path
                  ? 'bg-[rgba(247,164,29,0.12)] text-[#d6dfe9]'
                  : 'text-[#8d9cac] hover:bg-[rgba(214,228,243,0.04)]'
              }`}
            >
              <div className="font-medium truncate">{entry.title}</div>
              <div className="text-[10px] text-[#627181] font-mono truncate">{entry.name}</div>
            </button>
          ))}
          {loading && diskPlans.length === 0 && (
            <p className="px-2.5 py-1 text-[11px] text-[#627181]">Loading plans…</p>
          )}
        </div>
      </div>

      {/* Selected plan body */}
      <div className="flex-1 min-h-0 overflow-y-auto p-4">
        {displayContent ? (
          <MarkdownContent content={displayContent} />
        ) : (
          <p className="text-[12px] text-[#627181]">Select a plan to view it.</p>
        )}
      </div>
    </div>
  );
}

export function parsePlanFromMarkdown(content: string): PlanState | null {
  if (!content) return null;
  const lines = content.split('\n');
  const steps: PlanStepState[] = [];
  let goal: string | undefined;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    const headingMatch = line.match(/^#{1,2}\s+(.+)$/);
    if (headingMatch && !goal) {
      goal = headingMatch[1].trim();
      continue;
    }

    const checkMatch = line.match(/^[-*]\s*\[([ xX/])\]\s*(.+)$/);
    if (checkMatch) {
      steps.push({
        description: checkMatch[2].trim(),
        done: checkMatch[1].toLowerCase() === 'x',
      });
      continue;
    }

    const numberedCheckMatch = line.match(/^\d+\.\s*\[([ xX/])\]\s*(.+)$/);
    if (numberedCheckMatch) {
      steps.push({
        description: numberedCheckMatch[2].trim(),
        done: numberedCheckMatch[1].toLowerCase() === 'x',
      });
    }
  }

  if (steps.length === 0) return null;
  return { goal, steps };
}

function PlanIcon({ className = 'w-4 h-4' }: { className?: string }) {
  return (
    <svg className={className} fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.5}>
      <path
        strokeLinecap="round"
        strokeLinejoin="round"
        d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2m-6 9l2 2 4-4"
      />
    </svg>
  );
}

export default PlanPanel;
