import type { PlanState, PlanStepState } from '../../lib/coding/agentRunner';

export interface TasksPanelProps {
  workspaceRoot: string;
  planRefreshKey?: number;
  /** Live checklist for the active chat only — never workspace-global task files. */
  plan?: PlanState | null;
  onToggleStep?: (index: number) => void;
}

export function TasksPanel({ plan, onToggleStep }: TasksPanelProps) {
  const steps =
    plan?.status === 'completed'
      ? (plan.steps ?? []).map((s) => ({ ...s, done: true }))
      : plan?.steps ?? [];

  if (!plan || steps.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center h-full px-6 text-center">
        <div className="w-12 h-12 rounded-xl bg-[rgba(250,249,245,0.03)] flex items-center justify-center mb-3">
          <svg className="w-5 h-5 text-[#4a4844]" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2m-6 9l2 2 4-4" />
          </svg>
        </div>
        <p className="text-[13px] text-[#6c6a64] mb-1.5">No tasks for this chat</p>
        <p className="text-[11px] text-[#4a4844] max-w-[220px]">
          When the agent uses <span className="font-mono text-[#6c6a64]">todowrite</span>, its checklist for this conversation appears here.
        </p>
      </div>
    );
  }

  const doneCount = steps.filter((s) => s.done).length;
  const isCompleted =
    plan.status === 'completed' || (steps.length > 0 && doneCount === steps.length);

  return (
    <div className="h-full overflow-y-auto p-3 space-y-3 bg-[#111110]">
      {plan.goal && (
        <div className="text-[13px] font-semibold text-[#e8e4dc] mt-2 mb-1">{plan.goal}</div>
      )}
      <div className="flex items-center gap-2 text-[10px] text-[#4a4844]">
        <span>
          {doneCount} of {steps.length} completed
        </span>
        {isCompleted && (
          <span className="text-[10px] font-medium px-1.5 py-0.5 rounded bg-[rgba(122,192,144,0.15)] text-[#7AC090]">
            Done
          </span>
        )}
      </div>

      <div className="space-y-2 mt-2">
        <div className="text-[11px] font-semibold text-[#a09d96] uppercase tracking-wider mb-2">
          This chat
        </div>
        {steps.map((step, index) => (
          <PlanStepRow
            key={index}
            step={step}
            onToggle={onToggleStep ? () => onToggleStep(index) : undefined}
          />
        ))}
      </div>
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
          step.done ? 'text-[#6c6a64] line-through' : 'text-[#e8e4dc]'
        }`}
      >
        {step.description}
      </span>
    </div>
  );
}
