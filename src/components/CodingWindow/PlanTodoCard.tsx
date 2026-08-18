function Spinner({ className = '' }: { className?: string }) {
  return (
    <svg className={`animate-spin ${className}`} fill="none" viewBox="0 0 24 24">
      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
      <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
    </svg>
  );
}

function parseTodoItemsFromResult(resultContent?: string): string[] {
  if (!resultContent) return [];
  const lines = resultContent.split('\n');
  const items: string[] = [];
  let inList = false;
  for (const line of lines) {
    if (/^\s*\d+\.\s+\[[x •.\-]\]/.test(line)) {
      inList = true;
      items.push(line.replace(/^\s*\d+\.\s+/, '').trim());
    } else if (inList && !line.trim()) {
      break;
    }
  }
  return items;
}

interface TodoItem {
  text: string;
  done: boolean;
  inProgress: boolean;
}

function parseTodoItem(item: string): TodoItem {
  const done = /^\[x\]/i.test(item);
  const inProgress = /^\[•\]/.test(item) || /^\[\.\]/.test(item) || /^\[-\]/.test(item);
  const text = item
    .replace(/^\[x\]\s*/i, '')
    .replace(/^\[•\]\s*/, '')
    .replace(/^\[\.\]\s*/, '')
    .replace(/^\[-\]\s*/, '')
    .replace(/^\[\s\]\s*/i, '');
  return { text, done, inProgress };
}

interface PlanTodoCardProps {
  items?: string[];
  rawArgs?: Record<string, unknown>;
  status?: 'pending' | 'executing' | 'completed' | 'failed';
  resultContent?: string;
  /** Plan lifecycle from the runner (all tasks done / attempt_completion). */
  planStatus?: 'active' | 'completed';
  onClick?: () => void;
}

export function PlanTodoCard({ items, rawArgs, status, resultContent, planStatus, onClick }: PlanTodoCardProps) {
  let todoItems: TodoItem[] = [];

  if (items && items.length > 0) {
    todoItems = items.map(parseTodoItem);
  } else if (rawArgs?.items && typeof rawArgs.items === 'string') {
    const rawStr = rawArgs.items as string;
    // Detect newline-separated checkbox items vs comma-separated
    const hasNewlineSeparation = /\n\s*\[[ x•.\-]\]/i.test(rawStr);
    let raw: string[];
    if (hasNewlineSeparation) {
      raw = rawStr.split('\n').map((s: string) => s.trim()).filter(Boolean);
    } else {
      // Split on commas only when followed by a checkbox marker
      raw = rawStr.split(/,\s*(?=\[[ x•.\-]\])/i).map((s: string) => s.trim()).filter(Boolean);
    }
    todoItems = raw.map(parseTodoItem);
  } else if (resultContent) {
    const parsed = parseTodoItemsFromResult(resultContent);
    todoItems = parsed.map(parseTodoItem);
  }

  if (todoItems.length === 0) return null;

  // When plan/tasks are marked completed at the runner level, show all items done.
  if (planStatus === 'completed' && todoItems.length > 0) {
    todoItems = todoItems.map((t) => ({ ...t, done: true, inProgress: false }));
  }

  const doneCount = todoItems.filter((t) => t.done).length;
  const totalCount = todoItems.length;
  const isInProgress = status === 'pending' || status === 'executing';
  const isFailed = status === 'failed';
  const allDone = planStatus === 'completed' || (totalCount > 0 && doneCount === totalCount);

  return (
    <div
      className={`rounded-xl border border-[rgba(250,249,245,0.08)] bg-[#1a1a18] overflow-hidden my-1.5 max-w-full ${onClick ? 'cursor-pointer hover:border-[rgba(250,249,245,0.15)] transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#C15F3C]' : ''}`}
      onClick={onClick}
      role={onClick ? 'button' : undefined}
      tabIndex={onClick ? 0 : undefined}
      aria-label={onClick ? `Open tasks: ${doneCount} of ${totalCount} complete` : undefined}
      onKeyDown={onClick ? (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          onClick();
        }
      } : undefined}
    >
      <div className="flex items-center gap-2 px-3 py-2 border-b border-[rgba(250,249,245,0.05)] bg-[#1f1e1b]">
        <svg className="w-3.5 h-3.5 text-[#C15F3C]" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2m-6 9l2 2 4-4" />
        </svg>
        <span className="text-[11px] font-semibold text-[#e8e4dc]">
          Todos ({doneCount}/{totalCount} complete)
        </span>
        {allDone && !isFailed && (
          <span className="text-[10px] font-medium px-1.5 py-0.5 rounded bg-[rgba(122,192,144,0.15)] text-[#7AC090]">
            Done
          </span>
        )}
        {isInProgress && <Spinner className="w-3 h-3 text-[#C15F3C] ml-auto" />}
        {!isInProgress && allDone && !isFailed && (
          <svg className="w-3 h-3 text-[#7AC090] ml-auto" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
          </svg>
        )}
        {!isInProgress && !allDone && status === 'completed' && !isFailed && (
          <svg className="w-3 h-3 text-[#7AC090] ml-auto" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
          </svg>
        )}
        {isFailed && (
          <svg className="w-3 h-3 text-[#E07070] ml-auto" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
          </svg>
        )}
      </div>
      <div className="p-3 space-y-1.5">
        {todoItems.map((item, i) => (
          <div key={i} className="flex items-start gap-2.5">
            <span className={`flex-shrink-0 w-4 h-4 mt-0.5 rounded flex items-center justify-center text-[10px] ${
              item.done
                ? 'bg-[rgba(122,192,144,0.15)] text-[#7AC090]'
                : item.inProgress
                ? 'bg-[rgba(193,95,60,0.15)] text-[#C15F3C]'
                : 'border border-[rgba(250,249,245,0.15)] text-transparent'
            }`}>
              {item.done ? '✓' : item.inProgress ? '•' : ''}
            </span>
            <span className={`text-[12px] leading-relaxed ${
              item.done
                ? 'text-[#6c6a64] line-through'
                : item.inProgress
                ? 'text-[#e8e4dc] font-medium'
                : 'text-[#a09d96]'
            }`}>
              {item.text}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}
