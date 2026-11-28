import { describe, it, expect } from 'vitest';
import { isLicenseGateError, detectGateFeature, gateReason } from './licenseGate';

describe('isLicenseGateError', () => {
  it('detects require_feature errors (higher tier)', () => {
    expect(
      isLicenseGateError('This feature requires a higher tier. Current: free. Feature: agent_sessions'),
    ).toBe(true);
    expect(
      isLicenseGateError('This feature requires a higher tier. Current: free. Feature: cloud_providers'),
    ).toBe(true);
  });

  it('detects usage-cap errors from check_usage', () => {
    expect(
      isLicenseGateError("You've used all 3 agent sessions this month. Upgrade to Pro for unlimited sessions."),
    ).toBe(true);
    expect(
      isLicenseGateError('MCP server limit reached. Your current tier allows 2 active servers. Upgrade to Pro for unlimited servers.'),
    ).toBe(true);
  });

  it('returns false for genuine failures', () => {
    expect(isLicenseGateError('OpenRouter API key is required for cloud models.')).toBe(false);
    expect(isLicenseGateError('File not found: src/main.ts')).toBe(false);
    expect(isLicenseGateError('Network error: connection refused')).toBe(false);
  });
});

describe('detectGateFeature', () => {
  it('maps agent_sessions errors to the right key', () => {
    expect(detectGateFeature('This feature requires a higher tier. Current: free. Feature: agent_sessions')).toBe('agent_sessions');
    expect(detectGateFeature("You've used all 3 agent sessions this month. Upgrade to Pro for unlimited sessions.")).toBe('agent_sessions');
  });

  it('maps mcp_servers and cloud_providers errors', () => {
    expect(detectGateFeature('MCP server limit reached. Your current tier allows 2 active servers. Upgrade to Pro for unlimited servers.')).toBe('mcp_servers');
    expect(detectGateFeature('This feature requires a higher tier. Current: free. Feature: cloud_providers')).toBe('cloud_providers');
  });

  it('defaults to agent_sessions for a generic higher-tier error', () => {
    expect(detectGateFeature('This feature requires a higher tier. Current: free.')).toBe('agent_sessions');
  });
});

describe('gateReason', () => {
  it('returns the message for gate errors', () => {
    const msg = "You've used all 3 agent sessions this month. Upgrade to Pro for unlimited sessions.";
    expect(gateReason(msg)).toBe(msg);
  });

  it('returns null for non-gate errors', () => {
    expect(gateReason('Network error: connection refused')).toBeNull();
  });
});
