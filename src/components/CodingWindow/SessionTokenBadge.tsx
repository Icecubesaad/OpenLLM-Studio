import type { ChatSession } from '../../lib/coding/types';

interface SessionTokenBadgeProps {
  session: ChatSession | undefined;
  /** Tokens currently in the context window (already shown by ContextStatusBar). */
  contextTokens: number;
  /** Rough per-token cost in USD. Only shown for metered (cloud) models —
   *  local runs cost nothing to execute, so no spend figure is displayed. */
  costPerKToken?: number;
  /** True when the active model is billed per token. Local models omit cost. */
  metered?: boolean;
}

/**
 * Small token-usage badge that lives next to the ContextStatusBar.
 *
 * Shows up to three figures in separate columns:
 *   - Context:   X / Y tokens currently in the model's window.
 *   - Session:   cumulative tokens used by this session (in + out).
 *   - Cost:      estimated spend, derived from cumulativeTokens * costPerKToken / 1000.
 */
export function SessionTokenBadge({ session, contextTokens, costPerKToken = 0.002, metered = false }: SessionTokenBadgeProps) {
  const cumulative = session?.cumulativeTokens ?? 0;
  const cost = (cumulative / 1000) * costPerKToken;
  const divider = <span aria-hidden="true" className="h-3 w-px shrink-0 bg-canvas-hairline-strong" />;

  return (
    <div className="flex items-center gap-3 rounded-[6px] border border-canvas-hairline px-3 py-1.5 text-[11.5px] font-mono text-ink-muted">
      <span className="flex items-center gap-1" title="Estimated tokens currently in the context window (chars divided by 4)">
        <span className="text-ink-faint">ctx ~</span>
        <span>{contextTokens.toLocaleString()}</span>
      </span>
      {divider}
      <span className="flex items-center gap-1" title="Cumulative input plus output tokens used by this session (from model usage when available)">
        <span className="text-ink-faint">sess</span>
        <span>{cumulative.toLocaleString()}</span>
      </span>
      {metered && cumulative > 0 && (
        <>
          {divider}
          <span className="flex items-center gap-1" title="Rough spend estimate at the default rate per 1K tokens — not a bill">
            <span className="text-ink-faint">~$</span>
            <span>{cost.toFixed(4)}</span>
          </span>
        </>
      )}
    </div>
  );
}
