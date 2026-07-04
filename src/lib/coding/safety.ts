/**
 * Safety — secret redaction and AGENTS.md trust-boundary parser.
 *
 * Prevents secrets from leaking into model context/logs and enforces
 * project-level trust boundaries declared in AGENTS.md.
 */

export interface TrustBoundary {
  /** Description of the boundary (e.g., "never write to .env"). */
  description: string;
  /** Tool names or patterns this rule applies to. Empty means all tools. */
  tools?: string[];
  /** Path patterns this rule protects. */
  paths?: string[];
  /** Required trust tier to execute actions matching this boundary. */
  requiredTier?: 'read-only' | 'workspace-write' | 'network' | 'dangerous';
  /** If true, actions matching this boundary are always blocked. */
  block?: boolean;
}

export interface AgentSafetyPolicy {
  boundaries: TrustBoundary[];
  untrustedSources: string[];
  requireApprovalFor: string[];
}

// Common secret patterns. These are conservative regexes; false positives are
// acceptable because the replacement text is clearly marked.
const SECRET_PATTERNS: Array<{ name: string; regex: RegExp }> = [
  { name: 'api_key', regex: /\b[A-Za-z0-9_\-]{20,60}\b/g },
  { name: 'bearer_token', regex: /\bBearer\s+[A-Za-z0-9_\-\.]{20,}\b/gi },
  { name: 'basic_auth', regex: /\b[A-Za-z0-9_\-]+:[A-Za-z0-9_\-]{20,}\b/g },
  { name: 'private_key', regex: /-----BEGIN (RSA |EC |DSA |OPENSSH )?PRIVATE KEY-----[\s\S]{0,2000}?-----END (RSA |EC |DSA |OPENSSH )?PRIVATE KEY-----/gi },
  { name: 'aws_key', regex: /\bAKIA[0-9A-Z]{16}\b/g },
  { name: 'github_token', regex: /\bghp_[A-Za-z0-9]{36}\b/g },
  { name: 'slack_token', regex: /\bxox[baprs]-[A-Za-z0-9\-]{10,}\b/g },
  { name: 'openai_key', regex: /\bsk-[a-zA-Z0-9]{20,60}\b/g },
  { name: 'anthropic_key', regex: /\bsk-ant-[a-zA-Z0-9]{20,80}\b/g },
  { name: 'aws_secret', regex: /\b[A-Za-z0-9/+=]{40}\b/g },
];

/**
 * Redact likely secrets from a string. Replaces matches with a placeholder
 * that includes the secret type but not the value.
 */
export function redactSecrets(text: string): string {
  let result = text;
  for (const { name, regex } of SECRET_PATTERNS) {
    result = result.replace(regex, `[REDACTED_${name.toUpperCase()}]`);
  }
  return result;
}

/**
 * Parse an AGENTS.md file into a structured safety policy.
 *
 * Recognized sections:
 * - `# Trust boundaries` or `## Trust boundaries` followed by bullet rules.
 * - `# Untrusted sources` or `## Untrusted sources`.
 * - `# Require approval for` or `## Require approval for`.
 *
 * Each boundary bullet may contain:
 * - "block" or "never" to set block=true.
 * - "read-only", "workspace-write", "network", or "dangerous" for requiredTier.
 * - tool names in backticks or quotes.
 * - paths in backticks or quotes.
 */
export function parseAgentsMd(content: string): AgentSafetyPolicy {
  const policy: AgentSafetyPolicy = {
    boundaries: [],
    untrustedSources: [],
    requireApprovalFor: [],
  };

  const lines = content.split('\n');
  let section: 'boundaries' | 'untrusted' | 'approval' | null = null;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    const lower = line.toLowerCase();

    if (line.startsWith('#')) {
      if (lower.includes('trust')) section = 'boundaries';
      else if (lower.includes('untrusted')) section = 'untrusted';
      else if (lower.includes('approval')) section = 'approval';
      else section = null;
      continue;
    }

    if (!line || !line.startsWith('-')) {
      continue;
    }

    const item = line.replace(/^-\s*/, '');

    if (section === 'boundaries') {
      const boundary: TrustBoundary = { description: item };
      const itemLower = item.toLowerCase();
      if (itemLower.includes('block') || itemLower.includes('never')) {
        boundary.block = true;
      }
      for (const tier of ['read-only', 'workspace-write', 'network', 'dangerous'] as const) {
        if (itemLower.includes(tier)) {
          boundary.requiredTier = tier;
        }
      }
      const toolMatches = item.match(/`([^`]+)`/g) || item.match(/"([^"]+)"/g) || [];
      boundary.tools = toolMatches.map((m) => m.slice(1, -1));
      const pathMatches = item.match(/`(?:\.\/)?([^`]+)`/g) || [];
      boundary.paths = pathMatches.map((m) => m.slice(1, -1));
      if (boundary.tools.length === 0) delete boundary.tools;
      if (boundary.paths.length === 0) delete boundary.paths;
      policy.boundaries.push(boundary);
    } else if (section === 'untrusted') {
      policy.untrustedSources.push(item);
    } else if (section === 'approval') {
      policy.requireApprovalFor.push(item);
    }
  }

  return policy;
}

/**
 * Check whether a tool call and target path violate a trust boundary.
 * Returns the first matching boundary or null.
 */
export function checkTrustBoundary(
  policy: AgentSafetyPolicy,
  toolName: string,
  path?: string,
): TrustBoundary | null {
  for (const boundary of policy.boundaries) {
    const toolMatch = !boundary.tools || boundary.tools.length === 0 || boundary.tools.some((t) => toolName.includes(t));
    const pathMatch = !boundary.paths || boundary.paths.length === 0 || (path && boundary.paths.some((p) => path.includes(p)));
    if (toolMatch && pathMatch) {
      return boundary;
    }
  }
  return null;
}

/**
 * Default safety policy used when no AGENTS.md is present.
 */
export function defaultSafetyPolicy(): AgentSafetyPolicy {
  return {
    boundaries: [
      {
        description: 'Never write to .env files or files containing secrets',
        paths: ['.env', '.env.', 'secrets'],
        requiredTier: 'dangerous',
        block: false,
      },
    ],
    untrustedSources: ['webfetch', 'websearch'],
    requireApprovalFor: ['run_command', 'delete_path', 'rename_path'],
  };
}
