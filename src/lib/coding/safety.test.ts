import { describe, it, expect } from 'vitest';
import {
  redactSecrets,
  parseAgentsMd,
  checkTrustBoundary,
  defaultSafetyPolicy,
  type AgentSafetyPolicy,
} from './safety';

describe('redactSecrets', () => {
  it('redacts OpenAI-style API keys', () => {
    const text = 'key is sk-abc123def456ghi789jkl012mno345pqr678stu';
    expect(redactSecrets(text)).toContain('[REDACTED_OPENAI_KEY]');
  });

  it('redacts Bearer tokens', () => {
    const text = 'Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIiwibmFtZSI6IkpvaG4gRG9lIiwiaWF0IjoxNTE2MjM5MDIyfQ.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c';
    expect(redactSecrets(text)).toContain('[REDACTED_BEARER_TOKEN]');
  });

  it('redacts GitHub personal access tokens', () => {
    const text = 'ghp_1234567890abcdefghijklmnopqrstuvwxyz';
    expect(redactSecrets(text)).toContain('[REDACTED_GITHUB_TOKEN]');
  });

  it('redacts AWS access key IDs', () => {
    const text = 'AKIAIOSFODNN7EXAMPLE';
    expect(redactSecrets(text)).toContain('[REDACTED_AWS_KEY]');
  });

  it('redacts private key blocks', () => {
    const text = '-----BEGIN OPENSSH PRIVATE KEY-----\nabc123\n-----END OPENSSH PRIVATE KEY-----';
    expect(redactSecrets(text)).toContain('[REDACTED_PRIVATE_KEY]');
  });

  it('redacts provider keys that contain hyphens and underscores', () => {
    const body = 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-AbCdEfGhIjKlMnOpQrStUvWx';
    expect(redactSecrets(`ANTHROPIC_API_KEY=sk-ant-api03-${body}`)).toBe('ANTHROPIC_API_KEY=[REDACTED_ANTHROPIC_KEY]');
    expect(redactSecrets(`key sk-proj-${body}`)).toBe('key [REDACTED_OPENAI_KEY]');
    expect(redactSecrets(`sk-or-v1-${'a1b2c3d4'.repeat(8)}`)).toBe('[REDACTED_OPENROUTER_KEY]');
  });

  it('redacts Hugging Face, Google and fine-grained GitHub tokens', () => {
    expect(redactSecrets(`token hf_${'AbCd1234'.repeat(4)}`)).toBe('token [REDACTED_HUGGINGFACE_TOKEN]');
    expect(redactSecrets(`AIza${'Sy'.repeat(17)}A`)).toBe('[REDACTED_GOOGLE_API_KEY]');
    expect(redactSecrets(`github_pat_11ABCDEFG0123456789_${'abcdefghij'.repeat(3)}`)).toBe('[REDACTED_GITHUB_TOKEN]');
    expect(redactSecrets(`ghs_${'a1b2c3d4e'.repeat(4)}`)).toBe('[REDACTED_GITHUB_TOKEN]');
  });

  it('redacts only the credentials of a URL with embedded user:password', () => {
    expect(redactSecrets('git clone https://deploy:hunter2hunter2@example.com/org/repo.git'))
      .toBe('git clone https://[REDACTED_BASIC_AUTH]@example.com/org/repo.git');
  });

  it('does not redact label:identifier text such as exception names', () => {
    const text = 'error:ConnectionRefusedErrorException while dialing localhost';
    expect(redactSecrets(text)).toBe(text);
  });

  it('does not redact short non-secret strings', () => {
    const text = 'hello world test 123';
    expect(redactSecrets(text)).toBe(text);
  });

  it('does not redact long filenames in git status output', () => {
    // Regression: the generic api_key catch-all matched the 34-char stem of
    // AGENTIC_TAB_FINAL_AUDIT_2026-07-18.md, turning a git_status tool result
    // into "[REDACTED_API_KEY].md". Filenames must never be redacted.
    const text = ' M AGENTIC_TAB_FINAL_AUDIT_2026-07-18.md\n?? .research/';
    const out = redactSecrets(text);
    expect(out).toBe(text);
    expect(out).not.toContain('[REDACTED_API_KEY]');
  });

  it('does not redact 40-char git commit hashes', () => {
    // Regression: the generic aws_secret catch-all matched exactly-40-char
    // hex SHA-1 commit hashes, turning "git log" output into
    // "[REDACTED_AWS_SECRET]". Commit hashes must not be redacted.
    const text = 'commit 05a29056d512d913396a0bf4e1b6441e5650bac9 (HEAD -> opencode-parity)';
    const out = redactSecrets(text);
    expect(out).toBe(text);
    expect(out).not.toContain('[REDACTED_AWS_SECRET]');
  });

  it('still redacts a labeled generic api key assignment', () => {
    const text = 'api_key: abcdefghijklmnopqrstuvwxyz0123456789xyz';
    expect(redactSecrets(text)).toContain('[REDACTED_API_KEY]');
  });

  it('still redacts a labeled aws secret access key', () => {
    const text = 'aws_secret_access_key = ABCDEFGHIJKLMNOPQRSTUVWXYZ1234567890abcd';
    expect(redactSecrets(text)).toContain('[REDACTED_AWS_SECRET]');
  });
});

describe('parseAgentsMd', () => {
  it('parses trust boundaries with block, tier, tools, and paths', () => {
    const markdown = `
# Trust boundaries
- block writes to ".env" and ".env.*" files with dangerous tier
- never run \`rm -rf\` commands
- require workspace-write for \`write_workspace_file\` touching \`src/\`
    `;
    const policy = parseAgentsMd(markdown);
    expect(policy.boundaries).toHaveLength(3);
    expect(policy.boundaries[0].block).toBe(true);
    expect(policy.boundaries[0].requiredTier).toBe('dangerous');
    expect(policy.boundaries[1].block).toBe(true);
    expect(policy.boundaries[2].requiredTier).toBe('workspace-write');
  });

  it('parses untrusted sources', () => {
    const markdown = `
# Untrusted sources
- websearch
- webfetch
    `;
    const policy = parseAgentsMd(markdown);
    expect(policy.untrustedSources).toEqual(['websearch', 'webfetch']);
  });

  it('parses approval requirements', () => {
    const markdown = `
# Require approval for
- run_command
- delete_path
    `;
    const policy = parseAgentsMd(markdown);
    expect(policy.requireApprovalFor).toEqual(['run_command', 'delete_path']);
  });

  it('returns empty policy for empty content', () => {
    const policy = parseAgentsMd('');
    expect(policy.boundaries).toEqual([]);
    expect(policy.untrustedSources).toEqual([]);
    expect(policy.requireApprovalFor).toEqual([]);
  });
});

describe('checkTrustBoundary', () => {
  const policy: AgentSafetyPolicy = {
    boundaries: [
      {
        description: 'Never write to .env',
        paths: ['.env'],
        requiredTier: 'dangerous',
        block: true,
      },
      {
        description: 'Require approval for rm',
        tools: ['rm'],
        requiredTier: 'dangerous',
      },
    ],
    untrustedSources: [],
    requireApprovalFor: [],
  };

  it('matches a path boundary', () => {
    const boundary = checkTrustBoundary(policy, 'write_workspace_file', '.env.local');
    expect(boundary).not.toBeNull();
    expect(boundary?.block).toBe(true);
  });

  it('matches a tool boundary', () => {
    const boundary = checkTrustBoundary(policy, 'rm_rf');
    expect(boundary).not.toBeNull();
    expect(boundary?.tools).toContain('rm');
  });

  it('returns null when nothing matches', () => {
    const boundary = checkTrustBoundary(policy, 'read_workspace_file', 'src/main.ts');
    expect(boundary).toBeNull();
  });
});

describe('defaultSafetyPolicy', () => {
  it('includes a default .env boundary', () => {
    const policy = defaultSafetyPolicy();
    expect(policy.boundaries.length).toBeGreaterThan(0);
    expect(policy.boundaries[0].paths?.some((p) => p.includes('.env'))).toBe(true);
  });

  it('marks web sources as untrusted', () => {
    const policy = defaultSafetyPolicy();
    expect(policy.untrustedSources).toContain('webfetch');
    expect(policy.untrustedSources).toContain('websearch');
  });

  it('requires approval for dangerous tools', () => {
    const policy = defaultSafetyPolicy();
    expect(policy.requireApprovalFor).toContain('run_command');
  });
});

describe('parseAgentsMd bullet styles', () => {
  it('reads boundaries written with *, + and numbered bullets', () => {
    const markdown = [
      '## Trust boundaries',
      '* Never write to `.env`',
      '+ Block `run_command` in `prod/`',
      '1. Never touch `secrets/`',
    ].join('\n');
    const policy = parseAgentsMd(markdown);
    expect(policy.boundaries).toHaveLength(3);
    expect(policy.boundaries.every((b) => b.block)).toBe(true);
  });
});
