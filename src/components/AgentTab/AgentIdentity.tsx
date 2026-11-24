export type AgentStatus = 'idle' | 'working' | 'error';

interface AgentIdentityProps {
  status: AgentStatus;
  size?: 32 | 64 | 96;
}

/**
 * The agent's mark: a plain geometric monogram in one stroke, tinted to the
 * brand coral. State follows the real run flag; the caller adds its own cue
 * for errors.
 */
export function AgentIdentity({ status, size = 32 }: AgentIdentityProps) {
  return (
    <span
      className="inline-flex shrink-0 items-center justify-center text-coral"
      style={{ width: size, height: size }}
      data-testid="agent-identity"
      data-status={status}
    >
      <svg
        className="h-full w-full"
        viewBox="0 0 32 32"
        fill="none"
        stroke="currentColor"
        strokeWidth={1.75}
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <rect x="3.5" y="3.5" width="25" height="25" rx="7" />
        <path d="M11 22l5-12 5 12" />
        <path d="M13 18h6" />
      </svg>
    </span>
  );
}
