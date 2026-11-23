/**
 * Persona definitions and role gating.
 *
 * The gating is deliberately explicit: a persona is shown only when the signed
 * in user holds one of the capabilities it needs. Owner/Admin hold the full
 * permission matrix (see rbac.rs::permission_matrix), so they see everything;
 * other roles are checked against the strings returned by `rbac_my_permissions`.
 * Aliases cover the browser-mock permission vocabulary as well as the Rust one.
 */
import type { PermissionView } from '../../lib/enterpriseIpc';

export type PersonaId = 'ciso' | 'grc' | 'it-admin' | 'platform' | 'developer' | 'business' | 'agent';

export interface PersonaDefinition {
  id: PersonaId;
  label: string;
  description: string;
  /** Capabilities that grant access. An empty list means every signed-in user. */
  capabilities: string[];
}

export const PERSONAS: PersonaDefinition[] = [
  { id: 'ciso', label: 'CISO', description: 'Posture, audit chain and ungated commands', capabilities: ['audit:read'] },
  { id: 'grc', label: 'Compliance / GRC', description: 'Evidence coverage and scheduled exports', capabilities: ['compliance:export'] },
  { id: 'it-admin', label: 'IT admin', description: 'Seats, SSO/SCIM, reviews and access queue', capabilities: ['seat:manage'] },
  { id: 'platform', label: 'Platform engineer', description: 'Providers, discovery and deployment bundles', capabilities: ['fleet:read'] },
  { id: 'developer', label: 'Developer', description: 'Sandbox and production keys, usage and test call', capabilities: ['gateway:keys'] },
  { id: 'business', label: 'Business user', description: 'Use-case intake and starter kits', capabilities: [] },
  { id: 'agent', label: 'Agent / NHI', description: 'Registered agents, owners and expiry', capabilities: ['access:read'] },
];

/** Capability → permission strings accepted from either backend or browser mock. */
const CAPABILITY_ALIASES: Record<string, string[]> = {
  'audit:read': ['audit:read', 'audit:view', 'audit:list'],
  'compliance:export': ['compliance:export', 'compliance:write'],
  'seat:manage': ['seat:manage', 'seat:write'],
  'fleet:read': ['fleet:task_read', 'fleet:read'],
  'gateway:keys': ['gateway:key_manage', 'gateway:write', 'gateway:read'],
  'access:read': ['access:read', 'seat:manage', 'seat:write'],
};

export function hasCapability(granted: string[], capability: string): boolean {
  const accepted = CAPABILITY_ALIASES[capability] ?? [capability];
  return granted.some((permission) => accepted.includes(permission));
}

export function isPersonaAllowed(persona: PersonaDefinition, permission: PermissionView | null): boolean {
  if (persona.capabilities.length === 0) return true;
  if (!permission) return false;
  if (permission.role === 'owner' || permission.role === 'admin') return true;
  return persona.capabilities.some((capability) => hasCapability(permission.permissions, capability));
}

export function allowedPersonas(permission: PermissionView | null): PersonaDefinition[] {
  return PERSONAS.filter((persona) => isPersonaAllowed(persona, permission));
}

/** Stable, locale-independent number formatting for metric cells. */
export function formatCount(value: number): string {
  return new Intl.NumberFormat('en-US').format(Math.round(value));
}

/** Dates are RFC3339 strings from the backend; never invent a value for empty. */
export function formatDate(iso: string | null | undefined): string {
  if (!iso) return 'Not set';
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return 'Not set';
  return new Intl.DateTimeFormat('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(parsed);
}

/** Whole days from `nowMs` to an expiry. Negative means overdue. */
export function daysUntil(iso: string, nowMs: number): number | null {
  const parsed = new Date(iso).getTime();
  if (!iso || Number.isNaN(parsed)) return null;
  return Math.ceil((parsed - nowMs) / 86_400_000);
}
