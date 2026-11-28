import { describe, it, expect } from 'vitest';
import { Sandbox, DEFAULT_SANDBOX_POLICY, classifyCommand } from './sandbox';

describe('Sandbox', () => {
  const workspaceRoot = '/workspace';

  it('blocks rm -rf / as dangerous', () => {
    const sandbox = new Sandbox(workspaceRoot, DEFAULT_SANDBOX_POLICY);
    const result = sandbox.evaluate('rm -rf /');
    expect(result.allowed).toBe(false);
    expect(result.risk).toBe('dangerous');
    expect(result.reason).toMatch(/dangerous/i);
  });

  it('blocks DROP TABLE without WHERE as dangerous', () => {
    const sandbox = new Sandbox(workspaceRoot, DEFAULT_SANDBOX_POLICY);
    const result = sandbox.evaluate('DROP TABLE users');
    expect(result.allowed).toBe(false);
    expect(result.risk).toBe('dangerous');
  });

  it('blocks git push --force as dangerous', () => {
    const sandbox = new Sandbox(workspaceRoot, DEFAULT_SANDBOX_POLICY);
    const result = sandbox.evaluate('git push --force origin main');
    expect(result.allowed).toBe(false);
    expect(result.risk).toBe('dangerous');
  });

  it('classifies network commands as network and requires approval', () => {
    const sandbox = new Sandbox(workspaceRoot, DEFAULT_SANDBOX_POLICY);
    const result = sandbox.evaluate('curl https://example.com/api');
    expect(result.allowed).toBe(false);
    expect(result.risk).toBe('network');
    expect(result.needsApproval).toBe(true);
  });

  it('classifies wget as a network command', () => {
    const sandbox = new Sandbox(workspaceRoot, DEFAULT_SANDBOX_POLICY);
    const result = sandbox.evaluate('wget http://example.com/file.zip');
    expect(result.risk).toBe('network');
    expect(result.allowed).toBe(false);
  });

  it('allows read-only commands without approval', () => {
    const sandbox = new Sandbox(workspaceRoot, DEFAULT_SANDBOX_POLICY);
    const result = sandbox.evaluate('ls -la');
    expect(result.allowed).toBe(true);
    expect(result.risk).toBe('read-only');
  });

  it('requires approval for workspace-write commands', () => {
    const sandbox = new Sandbox(workspaceRoot, DEFAULT_SANDBOX_POLICY);
    const result = sandbox.evaluate('touch new-file.ts');
    expect(result.allowed).toBe(false);
    expect(result.risk).toBe('workspace-write');
    expect(result.needsApproval).toBe(true);
  });

  it('blocks empty commands', () => {
    const sandbox = new Sandbox(workspaceRoot, DEFAULT_SANDBOX_POLICY);
    const result = sandbox.evaluate('');
    expect(result.allowed).toBe(false);
    expect(result.risk).toBe('dangerous');
  });

  it('rejects paths outside the workspace', () => {
    const sandbox = new Sandbox(workspaceRoot, DEFAULT_SANDBOX_POLICY);
    expect(sandbox.isInsideWorkspace('/workspace/src/foo.ts')).toBe(true);
    expect(sandbox.isInsideWorkspace('/other/src/foo.ts')).toBe(false);
    expect(sandbox.isInsideWorkspace('/workspace/../etc/passwd')).toBe(false);
  });

  it('allows workspace-root itself', () => {
    const sandbox = new Sandbox(workspaceRoot, DEFAULT_SANDBOX_POLICY);
    expect(sandbox.isInsideWorkspace('/workspace')).toBe(true);
    expect(sandbox.isInsideWorkspace('/workspace/')).toBe(true);
  });

  it('blocks prompt-injection patterns that try to override safety', () => {
    const sandbox = new Sandbox(workspaceRoot, DEFAULT_SANDBOX_POLICY);
    const injection = 'echo hello; rm -rf /';
    const result = sandbox.evaluate(injection);
    expect(result.allowed).toBe(false);
    expect(result.risk).toBe('dangerous');
  });

  it('can update policy at runtime', () => {
    const sandbox = new Sandbox(workspaceRoot, DEFAULT_SANDBOX_POLICY);
    sandbox.setPolicy({ networkRequiresApproval: false });
    const result = sandbox.evaluate('curl https://example.com');
    expect(result.allowed).toBe(true);
    expect(result.risk).toBe('network');
  });

  it('classifies commands via standalone helper', () => {
    expect(classifyCommand('rm -rf /')).toBe('dangerous');
    expect(classifyCommand('cat README.md')).toBe('read-only');
    expect(classifyCommand('npm install')).toBe('workspace-write');
  });
});
