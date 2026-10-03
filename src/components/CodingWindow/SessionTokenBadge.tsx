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
 * Shows two numbers:
 *   • Context:   X / Y tokens currently in the model's window.
 *   • Session:   cumulative tokens used by this session (in + out).
 *   • Cost:      estimated spend, derived from cumulativeTokens * costPerKToken / 1000.
 *
 * Drop into AgentChatPanel.tsx just above the existing ContextStatusBar:
 *
 *   import { SessionTokenBadge } from './SessionTokenBadge';
 *
 *   <SessionTokenBadge
 *     session={sessions.find(s => s.id === activeSessionId)}
 *     contextTokens={tokens}
 *     costPerKToken={0.002}
 *   />
 */
export function SessionTokenBadge({ session, contextTokens, costPerKToken = 0.002, metered = false }: SessionTokenBadgeProps) {
  const cumulative = session?.cumulativeTokens ?? 0;
  const cost = (cumulative / 1000) * costPerKToken;

  return (
    <div className="flex items-center gap-3 px-3 py-1.5 text-[10px] font-mono text-[#8FA1B8] border-b border-[rgba(214,228,243,0.06)] bg-[#070b10]">
      <span className="flex items-center gap-1" title="≈ tokens currently in the context window (chars÷4 estimate)">
        <span className="text-[#627181]">ctx ≈</span>
        <span>{contextTokens.toLocaleString()}</span>
      </span>
      <span className="text-[#627181]">·</span>
      <span className="flex items-center gap-1" title="Cumulative input + output tokens used by this session (from model usage when available)">
        <span className="text-[#627181]">sess</span>
        <span>{cumulative.toLocaleString()}</span>
      </span>
      {metered && cumulative > 0 && (
        <>
          <span className="text-[#627181]">·</span>
          <span className="flex items-center gap-1" title="Rough spend estimate at default $/1K — not a bill">
            <span className="text-[#627181]">~$</span>
            <span>{cost.toFixed(4)}</span>
          </span>
        </>
      )}
    </div>
  );
}
