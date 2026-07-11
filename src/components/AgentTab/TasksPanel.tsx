import { useEffect, useState } from 'react';
import { readWorkspaceFile } from '../../lib/coding/tauri';
import { parsePlanFromMarkdown } from './PlanPanel';
import type { PlanState, PlanStepState } from '../../lib/coding/agentRunner';

export interface TasksPanelProps {
  workspaceRoot: string;
  planRefreshKey?: number;
  plan?: PlanState | null;
  onToggleStep?: (index: number) => void;
}

export function TasksPanel({ workspaceRoot, planRefreshKey, plan, onToggleStep }: TasksPanelProps) {
  const [fileContent, setFileContent] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (plan) {
      setLoading(false);
      return;
    }

    let cancelled = false;
    setLoading(true);

    const candidates = ['task.md', 'plan.md', '.openllm/task.md', 'TODO.md'];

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
  }, [workspaceRoot, planRefreshKey, plan]);

  const displayPlan = plan ?? parsePlanFromMarkdown(fileContent ?? '');

  if (loading && !plan) {
    return (
      <div className="flex items-center justify-center h-full text-[12px] text-[#4a4844]">
        <div className="flex items-center gap-2">
          <svg className="w-4 h-4 animate-spin" fill="none" viewBox="0 0 24 24">
            <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3" />
            <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v4a4 4 0 00-4 4H4z" />
          </svg>
          Loading tasks…
        </div>
      </div>
    );
  }

  if (!displayPlan || displayPlan.steps.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center h-full px-6 text-center">
        <div className="w-12 h-12 rounded-xl bg-[rgba(250,249,245,0.03)] flex items-center justify-center mb-3">
          <svg className="w-5 h-5 text-[#4a4844]" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2m-6 9l2 2 4-4" />
          </svg>
        </div>
        <p className="text-[13px] text-[#6c6a64] mb-1.5">No tasks found</p>
        <p className="text-[11px] text-[#4a4844] max-w-[200px]">
          Create a <span className="font-mono text-[#6c6a64]">task.md</span> in your project root to track actionable work.
        </p>
      </div>
    );
  }

  const doneCount = displayPlan.steps.filter((s) => s.done).length;

  return (
    <div className="h-full overflow-y-auto p-3 space-y-3 bg-[#111110]">
      {displayPlan.goal && (
        <div className="text-[13px] font-semibold text-[#e8e4dc] mt-2 mb-1">{displayPlan.goal}</div>
      )}
      <div className="text-[10px] text-[#4a4844]">
        {doneCount} of {displayPlan.steps.length} completed
      </div>
      {displayPlan.steps.map((step, index) => (
        <PlanStepRow
          key={index}
          step={step}
          onToggle={onToggleStep ? () => onToggleStep(index) : undefined}
        />
      ))}
    </div>
  );
}

function PlanStepRow({ step, onToggle }: { step: PlanStepState; onToggle?: () => void }) {
  return (
    <div
      className={`flex items-start gap-2 py-0.5 group ${onToggle ? 'cursor-pointer' : ''}`}
      onClick={onToggle}
      role={onToggle ? 'button' : undefined}
      aria-pressed={step.done}
    >
      <div
        className={`w-4 h-4 rounded flex items-center justify-center flex-shrink-0 mt-0.5 border ${
          step.done
            ? 'bg-[#7AC090]/20 border-[#7AC090]/30'
            : 'border-[rgba(250,249,245,0.12)] bg-[rgba(250,249,245,0.03)]'
        }`}
      >
        {step.done && (
          <svg
            className="w-2.5 h-2.5 text-[#7AC090]"
            fill="none"
            stroke="currentColor"
            viewBox="0 0 24 24"
            strokeWidth={3}
          >
            <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
          </svg>
        )}
      </div>
      <span
        className={`text-[12px] leading-[1.4] ${
          step.done ? 'text-[#6c6a64] line-through' : 'text-[#a09d96]'
        }`}
      >
        {step.description}
      </span>
    </div>
  );
}
