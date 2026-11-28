/**
 * Auto-review — automated risk review for high-risk agent escalations.
 *
 * A lightweight, deterministic reviewer that acts as a second line of defense
 * before bothering the user with an approval prompt. Future versions can
 * delegate to a separate LLM call via the subagent system.
 */

export type AutoReviewVerdict = 'allow' | 'deny' | 'escalate';

export interface AutoReviewRequest {
  toolName: string;
  command?: string;
  path?: string;
  risk: 'read-only' | 'workspace-write' | 'network' | 'dangerous';
  userIntent?: string;
}

const BLOCKED_SUBSTRINGS = [
  'rm -rf /',
  'rm -rf *',
  'format C:',
  'mkfs',
  'dd if=/dev/zero of=/',
  'drop table',
  'drop database',
  'delete from',
  'shutdown',
  'reboot',
  'poweroff',
];

const BLOCKED_PATH_SUBSTRINGS = ['.env', 'id_rsa', 'private_key', 'secrets.json'];

/**
 * Review an escalation request and return a verdict.
 *
 * - Blocks known destructive command/path patterns outright.
 * - Allows read-only actions without escalation.
 * - Escalates network and dangerous actions to the user.
 */
export function autoReviewEscalation(request: AutoReviewRequest): {
  verdict: AutoReviewVerdict;
  reason: string;
} {
  const { command, path, risk } = request;

  // Block destructive commands regardless of tier.
  if (command) {
    const lower = command.toLowerCase();
    for (const pattern of BLOCKED_SUBSTRINGS) {
      if (lower.includes(pattern.toLowerCase())) {
        return { verdict: 'deny', reason: `Auto-review blocked destructive pattern: ${pattern}` };
      }
    }
  }

  // Block sensitive paths.
  if (path) {
    const lower = path.toLowerCase();
    for (const pattern of BLOCKED_PATH_SUBSTRINGS) {
      if (lower.includes(pattern.toLowerCase())) {
        return { verdict: 'deny', reason: `Auto-review blocked sensitive path: ${pattern}` };
      }
    }
  }

  // Read-only and simple workspace writes can be allowed automatically when the
  // session is in auto mode, but here we still escalate workspace writes to keep
  // the default cautious. Read-only is always allowed.
  if (risk === 'read-only') {
    return { verdict: 'allow', reason: 'Read-only action approved by auto-review' };
  }

  if (risk === 'workspace-write' && !command && !path?.includes('.env')) {
    return { verdict: 'allow', reason: 'Low-risk workspace write approved by auto-review' };
  }

  return { verdict: 'escalate', reason: 'High-risk action requires human approval' };
}
