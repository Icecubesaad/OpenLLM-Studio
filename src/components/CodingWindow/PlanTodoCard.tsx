import {
  isTodoDone,
  isTodoInProgress,
  normalizeTodoItems,
  stripTodoMarker,
} from '../../lib/coding/todoMarkers';

function Spinner({ className = '' }: { className?: string }) {
  return (
    <svg className={`animate-spin ${className}`} fill="none" viewBox="0 0 24 24" aria-hidden="true">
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
  const done = isTodoDone(item);
  const inProgress = isTodoInProgress(item);
  return { text: stripTodoMarker(item), done, inProgress };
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
    todoItems = normalizeTodoItems(items).map(parseTodoItem);
  } else if (rawArgs?.items !== undefined) {
    todoItems = normalizeTodoItems(rawArgs.items).map(parseTodoItem);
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
      className={`panel overflow-hidden my-3 max-w-full ${onClick ? 'cursor-pointer hover:border-canvas-hairline-strong transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-coral' : ''}`}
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
      <div className="flex items-center gap-2.5 px-4 py-3">
        <svg className="w-4 h-4 text-ink-muted" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2m-6 9l2 2 4-4" />
        </svg>
        <span className="text-[13.5px] font-semibold text-ink">
          Todos ({doneCount}/{totalCount} complete)
        </span>
        {allDone && !isFailed && (
          <span className="rounded-[6px] border border-canvas-hairline px-2 py-0.5 text-[11.5px] font-medium text-ink-muted">
            Done
          </span>
        )}
        {isInProgress && <Spinner className="w-3 h-3 text-ink-muted ml-auto" />}
        {!isInProgress && allDone && !isFailed && (
          <svg className="w-3 h-3 text-ink-muted ml-auto" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
          </svg>
        )}
        {!isInProgress && !allDone && status === 'completed' && !isFailed && (
          <svg className="w-3 h-3 text-ink-muted ml-auto" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
          </svg>
        )}
        {isFailed && (
          <svg className="w-3 h-3 text-ink-muted ml-auto" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
          </svg>
        )}
      </div>
      <div className="px-4 pb-4 pt-0.5 space-y-2.5">
        {todoItems.map((item, i) => (
          <div key={i} className="flex items-start gap-2.5">
            <span className={`flex-shrink-0 w-5 h-5 mt-0.5 rounded-full flex items-center justify-center text-[11px] ${
              item.done
                ? 'border border-canvas-hairline-strong text-ink-soft'
                : item.inProgress
                ? 'border border-canvas-hairline-strong text-ink-muted'
                : 'border border-canvas-hairline text-transparent'
            }`}>
              {item.done ? (
                <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2.5} aria-hidden="true">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                </svg>
              ) : null}
            </span>
            <span className={`text-[13.5px] leading-relaxed ${
              item.done
                ? 'text-ink-muted line-through decoration-ink-faint'
                : item.inProgress
                ? 'text-ink-soft font-medium'
                : 'text-ink-muted'
            }`}>
              {item.text}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}
