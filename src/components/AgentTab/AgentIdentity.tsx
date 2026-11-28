export type AgentStatus = 'idle' | 'working' | 'error';

interface AgentIdentityProps {
  status: AgentStatus;
  size?: number;
}

/**
 * The agent's mark: a small single-stroke SVG at text size. The container keeps
 * its status attributes so callers can read state; the visual stays neutral and
 * quiet, with state carried by the surrounding text.
 */
export function AgentIdentity({ status, size = 18 }: AgentIdentityProps) {
  return (
    <span
      className="inline-flex shrink-0 items-center justify-center text-ink-muted"
      style={{ width: size, height: size }}
      data-testid="agent-identity"
      data-status={status}
    >
      <svg
        className="h-full w-full"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth={1.6}
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M5 19 12 5l7 14" />
        <path d="M8.5 14h7" />
      </svg>
    </span>
  );
}
