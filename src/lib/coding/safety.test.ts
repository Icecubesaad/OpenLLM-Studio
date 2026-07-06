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

  it('does not redact short non-secret strings', () => {
    const text = 'hello world test 123';
    expect(redactSecrets(text)).toBe(text);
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
