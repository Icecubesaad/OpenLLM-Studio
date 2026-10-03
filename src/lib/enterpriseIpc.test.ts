import { describe, it, expect } from 'vitest';
import { fromWire, toWire, parseDomainList, isValidHttpUrl, isLikelyEmail } from './enterpriseIpc';

describe('enterprise IPC case adapters', () => {
  it('reads snake_case structs from Rust as camelCase', () => {
    const view = fromWire<{ updateChannel: string; checkIntervalHours: number }>({ update_channel: 'beta', check_interval_hours: 12 });
    expect(view).toEqual({ updateChannel: 'beta', checkIntervalHours: 12 });
  });

  it('sends both key styles so serde (snake_case) and the browser mock (camelCase) both work', () => {
    const wire = toWire({ providerType: 'oidc', issuerUrl: 'https://idp.example' }) as Record<string, unknown>;
    expect(wire.provider_type).toBe('oidc');
    expect(wire.providerType).toBe('oidc');
    expect(wire.issuer_url).toBe('https://idp.example');
  });

  it('never rewrites user-defined keys in the group-to-plan map', () => {
    const read = fromWire<{ groupTierMapping: Record<string, string> }>({ group_tier_mapping: { eng_admins: 'team' } });
    expect(read.groupTierMapping).toEqual({ eng_admins: 'team' });
    const wire = toWire({ groupTierMapping: { eng_admins: 'team' } }) as { group_tier_mapping: Record<string, string> };
    expect(Object.keys(wire.group_tier_mapping)).toEqual(['eng_admins']);
  });

  it('recurses into nested structs and arrays', () => {
    const read = fromWire<{ autoUpdate: { requireAdminApproval: boolean }; modelPaths: string[] }>({
      auto_update: { require_admin_approval: true },
      model_paths: ['/a'],
    });
    expect(read.autoUpdate.requireAdminApproval).toBe(true);
    expect(read.modelPaths).toEqual(['/a']);
  });
});

describe('input helpers', () => {
  it('splits domain lists on commas and whitespace', () => {
    expect(parseDomainList('okta.com, mycompany.com  corp.local')).toEqual(['okta.com', 'mycompany.com', 'corp.local']);
  });

  it('validates URLs and emails', () => {
    expect(isValidHttpUrl('https://proxy:8443')).toBe(true);
    expect(isValidHttpUrl('proxy:8443')).toBe(false);
    expect(isValidHttpUrl('ftp://x')).toBe(false);
    expect(isLikelyEmail('a@b.co')).toBe(true);
    expect(isLikelyEmail('a@b')).toBe(false);
  });
});
