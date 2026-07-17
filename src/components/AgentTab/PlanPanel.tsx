import { useEffect, useState } from 'react';
import { readWorkspaceFile } from '../../lib/coding/tauri';
import { MarkdownContent } from '../CodingWindow/AgentChatPanel';
import type { PlanState, PlanStepState } from '../../lib/coding/agentRunner';

export interface PlanPanelProps {
  workspaceRoot: string;
  planRefreshKey?: number;
  plan?: PlanState | null;
}

export function PlanPanel({ workspaceRoot, planRefreshKey, plan }: PlanPanelProps) {
  const [fileContent, setFileContent] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    // Prefer live document content from the agent runner when available.
    if (plan?.documentContent) {
      setFileContent(plan.documentContent);
      setLoading(false);
      return;
    }

    let cancelled = false;
    setLoading(true);

    // Plan document only — never load TODO.md/task.md here (those leak old
    // workspace checklists into the Plan/Tasks UI as if they were this chat).
    const candidates = ['plan.md', '.openllm/plan.md', 'PLAN.md'];

    (async () => {
      for (const file of candidates) {
        try {
          const content = await readWorkspaceFile(file, workspaceRoot);
          if (!cancelled && content) {
            setFileContent(content);
            setLoading(false);
            return;
          }
        } catch {
          // try next
        }
      }
      if (!cancelled) {
        setFileContent(null);
        setLoading(false);
      }
    })();

    return () => { cancelled = true; };
  }, [workspaceRoot, planRefreshKey, plan?.documentContent]);

  if (loading) {
    return (
      <div className="flex items-center justify-center h-full text-[12px] text-[#4a4844]">
        <div className="flex items-center gap-2">
          <svg className="w-4 h-4 animate-spin" fill="none" viewBox="0 0 24 24">
            <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3" />
            <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v4a4 4 0 00-4 4H4z" />
          </svg>
          Loading plan…
        </div>
      </div>
    );
  }

  if (!fileContent || fileContent.trim().length === 0) {
    return (
      <div className="flex flex-col items-center justify-center h-full px-6 text-center">
        <div className="w-12 h-12 rounded-xl bg-[rgba(250,249,245,0.03)] flex items-center justify-center mb-3">
          <PlanIcon className="w-5 h-5 text-[#4a4844]" />
        </div>
        <p className="text-[13px] text-[#6c6a64] mb-1.5">No plan document found</p>
        <p className="text-[11px] text-[#4a4844] max-w-[200px]">
          Create a <span className="font-mono text-[#6c6a64]">plan.md</span> in your project root to document architecture and goals.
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
