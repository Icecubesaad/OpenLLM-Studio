import { MarkdownContent } from '../CodingWindow/AgentChatPanel';
import type { PlanState, PlanStepState } from '../../lib/coding/agentRunner';

export interface PlanPanelProps {
  workspaceRoot: string;
  planRefreshKey?: number;
  /** Live plan for the active chat only. Disk plan.md is intentionally NOT loaded. */
  plan?: PlanState | null;
}

/**
 * Plan panel shows only the active chat's plan document (from the runner).
 * It must never fall back to reading workspace `plan.md` / `.openllm/plan.md` —
 * that made old plans reappear after delete/reimport as if they belonged to
 * a brand-new chat.
 */
export function PlanPanel({ plan }: PlanPanelProps) {
  const fileContent = plan?.documentContent?.trim() ? plan.documentContent : null;

  if (!fileContent) {
    return (
      <div className="flex flex-col items-center justify-center h-full px-6 text-center">
        <div className="w-12 h-12 rounded-xl bg-[rgba(250,249,245,0.03)] flex items-center justify-center mb-3">
          <PlanIcon className="w-5 h-5 text-[#4a4844]" />
        </div>
        <p className="text-[13px] text-[#6c6a64] mb-1.5">No plan for this chat</p>
        <p className="text-[11px] text-[#4a4844] max-w-[220px]">
          When the agent writes a plan in this conversation, it appears here. Older{' '}
          <span className="font-mono text-[#6c6a64]">plan.md</span> files on disk are not shown
          automatically.
        </p>
      </div>
    );
  }

  return (
    <div className="h-full overflow-y-auto p-4 bg-[#111110]">
      <MarkdownContent content={fileContent} />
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
