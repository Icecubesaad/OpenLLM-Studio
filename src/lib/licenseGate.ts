/**
 * License-gate error detection for the P1-3 upgrade path.
 *
 * The Rust backend surfaces subscription errors as plain strings (e.g.
 * "This feature requires a higher tier. Current: free. Feature: agent_sessions"
 * from require_feature, or "You've used all 3 agent sessions this month…" from
 * check_usage). The frontend maps those strings back to a feature key so the
 * UpgradeModal can show the right copy and the user lands in Settings.
 *
 * While gating is disabled (OPENLLM_ENFORCE_GATING unset) no such error can
 * fire, so this helper existing is harmless — it only triggers when the backend
 * actually enforces.
 */

export type GateFeature = 'agent_sessions' | 'mcp_servers' | 'cloud_providers' | 'compliance_export';

const FEATURE_KEYWORDS: Array<{ key: GateFeature; patterns: RegExp[] }> = [
  {
    key: 'agent_sessions',
    patterns: [
      /feature:\s*agent_sessions/i,
      /used all \d+ agent sessions this month/i,
      /agent sessions? (cap|limit|quota)/i,
      /unlimited agent sessions/i,
    ],
  },
  {
    key: 'mcp_servers',
    patterns: [
      /feature:\s*mcp_servers/i,
      /mcp server limit reached/i,
      /active servers/i,
    ],
  },
  {
    key: 'cloud_providers',
    patterns: [/feature:\s*cloud_providers/i, /cloud provider support/i],
  },
  {
    key: 'compliance_export',
    patterns: [/feature:\s*compliance_export/i, /compliance export/i],
  },
];

/** True when a Rust error string is a license gate (not a real failure). */
export function isLicenseGateError(message: string): boolean {
  return detectGateFeature(message) !== null;
}

/** Map a Rust gate error string to the UpgradeModal feature key (or null). */
export function detectGateFeature(message: string): GateFeature | null {
  const lower = message.toLowerCase();
  if (!/higher tier|requires a higher tier|upgrade to pro|upgrade for/i.test(message) &&
      !/used all \d+ .* this month/i.test(lower)) {
    return null;
  }
  for (const { key, patterns } of FEATURE_KEYWORDS) {
    if (patterns.some((p) => p.test(message))) {
      return key;
    }
  }
  // Generic higher-tier error without a specific feature keyword.
  return 'agent_sessions';
}

/** Extract a human-readable upgrade reason from the error, if it is a gate. */
export function gateReason(message: string): string | null {
  if (!isLicenseGateError(message)) return null;
  // Trim to the first sentence-ish chunk (Rust messages are single-line).
  return message.length > 160 ? `${message.slice(0, 157)}…` : message;
}
