import { BotAvatar } from 'bot-avatars';
import { usePrefersReducedMotion } from '../brand/motion';

export type AgentStatus = 'idle' | 'working' | 'error';

interface AgentIdentityProps {
  status: AgentStatus;
  size?: 32 | 64 | 96;
}

/**
 * The agent's face. State follows the real run flag; the library has no error
 * pose, so a failed turn shows the idle bot and the caller adds its own cue.
 */
export function AgentIdentity({ status, size = 32 }: AgentIdentityProps) {
  const reduced = usePrefersReducedMotion();
  return (
    <span
      className="inline-flex shrink-0 items-center justify-center"
      style={{ width: size, height: size }}
      data-testid="agent-identity"
      data-status={status}
    >
      <BotAvatar type="mech" size={size} state={status === 'working' ? 'working' : 'default'} paused={reduced} />
    </span>
  );
}
