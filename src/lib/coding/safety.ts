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
const SECRET_PATTERNS: Array<{ name: string; regex: RegExp; group?: number }> = [
  // Most-specific patterns first so they are not swallowed by generic api_key.
  { name: 'private_key', regex: /-----BEGIN (RSA |EC |DSA |OPENSSH )?PRIVATE KEY-----[\s\S]{0,2000}?-----END (RSA |EC |DSA |OPENSSH )?PRIVATE KEY-----/gi },
  { name: 'bearer_token', regex: /\bBearer\s+[A-Za-z0-9_\-\.]{20,}\b/gi },
  { name: 'github_token', regex: /\bgh[pousr]_[A-Za-z0-9]{36,}\b/g },
  { name: 'github_token', regex: /\bgithub_pat_[A-Za-z0-9_]{22,}(?![A-Za-z0-9_])/g },
  { name: 'slack_token', regex: /\bxox[baprs]-[A-Za-z0-9\-]{10,}\b/g },
  // Real provider keys contain `-` and `_` (sk-ant-api03-…, sk-proj-…,
  // sk-or-v1-…), so the character class must allow them.
  { name: 'anthropic_key', regex: /\bsk-ant-[A-Za-z0-9_\-]{20,200}(?![A-Za-z0-9_\-])/g },
  { name: 'openrouter_key', regex: /\bsk-or-v1-[A-Za-z0-9_\-]{32,200}(?![A-Za-z0-9_\-])/g },
  { name: 'openai_key', regex: /\bsk-(?:proj-|svcacct-|admin-)?[A-Za-z0-9_\-]{20,200}(?![A-Za-z0-9_\-])/g },
  { name: 'huggingface_token', regex: /\bhf_[A-Za-z0-9]{30,}\b/g },
  { name: 'google_api_key', regex: /\bAIza[0-9A-Za-z_\-]{35}(?![A-Za-z0-9_\-])/g },
  { name: 'aws_key', regex: /\bAKIA[0-9A-Z]{16}\b/g },
  // Generic catch-alls MUST be gated on a secret-indicating label
  // (e.g. `api_key: ...`, `aws_secret_access_key: ...`) or a URL userinfo
  // position. Ungated patterns redact benign long tokens — filenames, commit
  // hashes, `error:SomeLongExceptionName` — which corrupts tool output. For
  // example, a git_status result listing `AGENTIC_TAB_FINAL_AUDIT_2026-07-18.md` (now in docs/archive)
  // was redacted to `[REDACTED_API_KEY].md`, and 40-char SHA-1 commit hashes
  // were redacted to `[REDACTED_AWS_SECRET]`. See safety.test.ts regression cases.
  { name: 'aws_secret', regex: /\b(?:aws[_-]?secret[_-]?access[_-]?key|secret[_-]?access[_-]?key|aws[_-]?secret)\s*[:=]\s*['"]?[A-Za-z0-9/+=]{40}(?![A-Za-z0-9/+=])['"]?/gi },
  // user:password@host inside a URL — only the credentials are replaced.
  { name: 'basic_auth', regex: /:\/\/([^\s:@\/]+:[^\s@\/]+)@/g, group: 1 },
  { name: 'api_key', regex: /\b(?:api[_-]?key|apikey|secret[_-]?key|access[_-]?token|auth[_-]?token|secret|token)\s*[:=]\s*['"]?[A-Za-z0-9_\-]{20,60}(?![A-Za-z0-9_\-])['"]?/gi },
];

interface RedactionMatch {
  start: number;
  end: number;
  placeholder: string;
}

/**
 * Redact likely secrets from a string. Replaces matches with a placeholder
 * that includes the secret type but not the value.
 *
 * Matches are collected from the original text and applied in a single pass so
 * that earlier placeholders cannot be re-matched by later patterns.
 */
export function redactSecrets(text: string): string {
  const matches: RedactionMatch[] = [];

  for (const { name, regex, group } of SECRET_PATTERNS) {
    const localRegex = new RegExp(regex.source, regex.flags.replace('g', '') + 'g');
    let m: RegExpExecArray | null;
    while ((m = localRegex.exec(text)) !== null) {
      const captured = group !== undefined ? m[group] : undefined;
      const start = captured ? m.index + m[0].indexOf(captured) : m.index;
      const end = captured ? start + captured.length : m.index + m[0].length;
      matches.push({ start, end, placeholder: `[REDACTED_${name.toUpperCase()}]` });
      if (m[0].length === 0) {
        localRegex.lastIndex++;
      }
    }
  }

  if (matches.length === 0) return text;

  // Prefer more-specific (earlier) patterns when ranges overlap.
  matches.sort((a, b) => a.start - b.start || b.end - a.end);
  const merged: RedactionMatch[] = [];
  for (const match of matches) {
    const last = merged[merged.length - 1];
    if (last && match.start < last.end) {
      // Overlapping — keep the existing one (earlier / more specific).
      continue;
    }
    merged.push(match);
  }

  let result = '';
  let cursor = 0;
  for (const match of merged) {
    result += text.slice(cursor, match.start);
    result += match.placeholder;
    cursor = match.end;
  }
  result += text.slice(cursor);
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
      if (lower.includes('untrusted')) section = 'untrusted';
      else if (lower.includes('trust')) section = 'boundaries';
      else if (lower.includes('approval')) section = 'approval';
      else section = null;
      continue;
    }

    // AGENTS.md is hand-written markdown: accept every bullet style, not just
    // `-`, otherwise a boundary written with `*` is silently never enforced.
    const bullet = /^(?:[-*+]|\d+[.)])\s+/;
    if (!line || !bullet.test(line)) {
      continue;
    }

    const item = line.replace(bullet, '');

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
      const pathMatches: string[] = (item.match(/`(?:\.\/)?([^`]+)`/g) || []) as string[];
      const paths = pathMatches.map((m) => m.slice(1, -1));
      const pathSet = new Set(paths);
      // Backtick spans that are already paths should not be double-counted as tools.
      const backtickToolMatches: string[] = (item.match(/`([^`]+)`/g) || []) as string[];
      const toolMatches = backtickToolMatches.filter((m) => !pathSet.has(m.slice(1, -1)));
      const quoteToolMatches: string[] = (item.match(/"([^"]+)"/g) || []) as string[];
      boundary.paths = paths;
      boundary.tools = [...toolMatches, ...quoteToolMatches].map((m) => m.slice(1, -1));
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
