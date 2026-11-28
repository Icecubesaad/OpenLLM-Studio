import { describe, expect, it } from 'vitest';
import type { PermissionView } from '../../lib/enterpriseIpc';
import {
  PERSONAS,
  allowedPersonas,
  daysUntil,
  formatCount,
  formatDate,
  hasCapability,
  isPersonaAllowed,
} from './personaModel';

function permission(role: PermissionView['role'], permissions: string[]): PermissionView {
  return { role, permissions, actor: null, enforceSso: false };
}

describe('personaModel', () => {
  it('defines exactly seven personas with unique ids', () => {
    expect(PERSONAS).toHaveLength(7);
    expect(new Set(PERSONAS.map((persona) => persona.id)).size).toBe(7);
  });

  it('shows every persona to owner and admin (full RBAC matrix)', () => {
    for (const role of ['owner', 'admin'] as const) {
      expect(allowedPersonas(permission(role, []))).toHaveLength(7);
    }
  });

  it('role-gates viewer personas by the granted permission strings', () => {
    const viewer = allowedPersonas(permission('viewer', ['audit:read', 'fleet:task_read']));
    const ids = viewer.map((persona) => persona.id);
    expect(ids).toContain('ciso');
    expect(ids).toContain('platform');
    expect(ids).toContain('business');
    expect(ids).not.toContain('grc');
    expect(ids).not.toContain('it-admin');
    expect(ids).not.toContain('developer');
    expect(ids).not.toContain('agent');
  });

  it('accepts browser-mock permission aliases', () => {
    const member = permission('member', ['gateway:write', 'fleet:read']);
    expect(hasCapability(member.permissions, 'gateway:keys')).toBe(true);
    expect(hasCapability(member.permissions, 'fleet:read')).toBe(true);
    expect(hasCapability(member.permissions, 'compliance:export')).toBe(false);
  });

  it('fails closed with no permission data, except the ungated business view', () => {
    expect(allowedPersonas(null).map((persona) => persona.id)).toEqual(['business']);
    expect(isPersonaAllowed(PERSONAS[0], null)).toBe(false);
  });

  it('formats counts and dates without inventing values', () => {
    expect(formatCount(1234)).toBe('1,234');
    expect(formatDate('2026-11-23T00:00:00Z')).toBe('23 Nov 2026');
    expect(formatDate('')).toBe('Not set');
    expect(formatDate('not-a-date')).toBe('Not set');
  });

  it('computes whole days to expiry, including overdue values', () => {
    const now = Date.parse('2026-11-23T00:00:00Z');
    expect(daysUntil('2026-11-25T12:00:00Z', now)).toBe(3);
    expect(daysUntil('2026-11-20T00:00:00Z', now)).toBe(-3);
    expect(daysUntil('bad', now)).toBeNull();
  });
});
