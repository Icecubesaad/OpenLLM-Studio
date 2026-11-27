/**
 * Licence state, derived from what the Rust LicenseManager actually returns.
 *
 * `get_license_info` / `activate_license` serialise `LicenseInfo` with serde
 * defaults — snake_case keys (`expires_at`, `offline_until`, `seat_limit`) and a
 * lower-case tier — while the TypeScript wrapper declares camelCase. This module
 * accepts both so the UI never reads `undefined` for expiry or seats.
 *
 * The backend downgrades an expired or offline-lapsed licence to Free but keeps
 * `expires_at` / `offline_until` on the record, which is how "lapsed" is told
 * apart from "never activated".
 */

/** sessionStorage key used to open Settings on a specific tab (set before navigating). */
export const SETTINGS_TAB_HANDOFF_KEY = 'openllm-settings-tab';

/** sessionStorage key used to open a specific ADOPT sub-section under Settings → Team & Enterprise.
 *  SettingsPage, CommandPalette and ProofRail still mirror this literal; keep all copies in sync. */
export const SETTINGS_ADOPT_HANDOFF_KEY = 'openllm-settings-adopt-section';

export type PlanTier = 'free' | 'pro' | 'team' | 'enterprise';

export interface LicenseSnapshot {
  tier: PlanTier;
  email: string | null;
  /** Unix seconds. */
  activatedAt: number | null;
  /** Subscription end (Unix seconds), when the licence server reported one. */
  expiresAt: number | null;
  /** Offline grace end (Unix seconds): the licence must be re-checked by then. */
  offlineUntil: number | null;
  seatLimit: number;
}

export type LicenseStatus =
  | { kind: 'free' }
  | { kind: 'active' }
  | { kind: 'renewal-due'; daysLeft: number; by: number; reason: 'expires' | 'offline' }
  | { kind: 'lapsed'; reason: 'expired' | 'offline'; at: number };

export const PLAN_LABEL: Record<PlanTier, string> = {
  free: 'Free',
  pro: 'Pro',
  team: 'Team',
  enterprise: 'Enterprise',
};

const TIER_RANK: Record<PlanTier, number> = { free: 0, pro: 1, team: 2, enterprise: 3 };

/** Seat counts at or above this are the backend's "no practical limit". */
export const UNLIMITED_SEATS = 9999;
/** Warn this many days before a licence needs renewing. */
export const RENEWAL_WARNING_DAYS = 5;

export function tierAtLeast(tier: PlanTier, required: PlanTier): boolean {
  return TIER_RANK[tier] >= TIER_RANK[required];
}

export function parseTier(value: unknown): PlanTier {
  const v = typeof value === 'string' ? value.toLowerCase() : '';
  return v === 'pro' || v === 'team' || v === 'enterprise' ? v : 'free';
}

function num(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export function normalizeLicense(raw: unknown): LicenseSnapshot | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const pick = (snake: string, camel: string) => (r[snake] !== undefined ? r[snake] : r[camel]);
  const seats = num(pick('seat_limit', 'seatLimit'));
  return {
    tier: parseTier(r.tier),
    email: typeof r.email === 'string' && r.email ? r.email : null,
    activatedAt: num(pick('activated_at', 'activatedAt')),
    expiresAt: num(pick('expires_at', 'expiresAt')),
    offlineUntil: num(pick('offline_until', 'offlineUntil')),
    seatLimit: seats !== null && seats > 0 ? seats : 1,
  };
}

export function deriveStatus(info: LicenseSnapshot | null, nowSec = Math.floor(Date.now() / 1000)): LicenseStatus {
  if (!info) return { kind: 'free' };

  if (info.tier === 'free') {
    if (info.expiresAt !== null && info.expiresAt <= nowSec) return { kind: 'lapsed', reason: 'expired', at: info.expiresAt };
    if (info.offlineUntil !== null && info.offlineUntil <= nowSec) return { kind: 'lapsed', reason: 'offline', at: info.offlineUntil };
    return { kind: 'free' };
  }

  const candidates: Array<{ at: number; reason: 'expires' | 'offline' }> = [];
  if (info.expiresAt !== null) candidates.push({ at: info.expiresAt, reason: 'expires' });
  if (info.offlineUntil !== null) candidates.push({ at: info.offlineUntil, reason: 'offline' });
  const next = candidates.sort((a, b) => a.at - b.at)[0];
  if (next) {
    const daysLeft = Math.max(0, Math.ceil((next.at - nowSec) / 86400));
    if (daysLeft <= RENEWAL_WARNING_DAYS) return { kind: 'renewal-due', daysLeft, by: next.at, reason: next.reason };
  }
  return { kind: 'active' };
}

export function formatLicenseDate(unixSeconds: number | null): string {
  if (unixSeconds === null) return '—';
  return new Date(unixSeconds * 1000).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

export function formatSeats(limit: number): string {
  return limit >= UNLIMITED_SEATS ? 'Unlimited seats' : `${limit} ${limit === 1 ? 'seat' : 'seats'}`;
}

/** What each plan includes — mirrors `LicenseTier::features()` in license_manager.rs. */
export const PLAN_INCLUDES: Record<PlanTier, string[]> = {
  free: ['Local models and the coding agent', '3 agent sessions a month', '2 active MCP servers'],
  pro: [
    'Unlimited agent sessions',
    'Unlimited MCP servers',
    'Cloud model providers',
    'Compliance exports',
    'Semantic code search',
  ],
  team: [
    'Everything in Pro',
    'Team admin dashboard',
    'Shared model registry and sessions',
    'Settings enforcement',
    'Usage reporting',
    'GPU cluster mode',
  ],
  enterprise: [
    'Everything in Team',
    'Single sign-on (OIDC)',
    'Air-gap mode',
    'Proxy and auto-update controls',
    'Custom report templates',
  ],
};

/** One-line explanations for the plan rows. No claim beyond what the plan actually includes. */
export const PLAN_INCLUDE_DETAILS: Record<string, string> = {
  'Local models and the coding agent': 'Runs on this computer.',
  '3 agent sessions a month': 'Three agent sessions each month.',
  '2 active MCP servers': 'Two tool servers at a time.',
  'Unlimited agent sessions': 'No monthly session cap.',
  'Unlimited MCP servers': 'Connect as many tool servers as you need.',
  'Cloud model providers': 'Use OpenRouter, OpenAI and Claude keys.',
  'Compliance exports': 'Export GDPR and HIPAA reports.',
  'Semantic code search': 'Find code by meaning, not just text.',
  'Everything in Pro': 'All Pro features are included.',
  'Team admin dashboard': 'Manage members, models and policy.',
  'Shared model registry and sessions': 'One model catalog and shared chats for the team.',
  'Settings enforcement': 'Set rules that every member follows.',
  'Usage reporting': 'See activity across the team.',
  'GPU cluster mode': 'Pool GPUs across machines.',
  'Single sign-on (OIDC)': 'Sign in with your company identity provider.',
  'Air-gap mode': 'Restrict the app to an allow-list of domains.',
  'Proxy and auto-update controls': 'Manage network access and updates.',
  'Custom report templates': 'Shape exports to your own format.',
};

/** Short value statement shown above a plan's row list. */
export function planValueSummary(plan: PlanTier): string {
  switch (plan) {
    case 'free': return 'Local models, a coding agent and three sessions a month.';
    case 'pro': return 'Unlimited sessions, cloud providers and compliance exports.';
    case 'team': return 'Everything in Pro, plus team admin, shared models and usage reporting.';
    case 'enterprise': return 'Everything in Team, plus single sign-on, air-gap mode and deployment controls.';
  }
}

/** Plain-language names for the feature keys the backend uses in gate errors. */
export const FEATURE_COPY: Record<string, { title: string; desc: string; needs: PlanTier }> = {
  agent_sessions: {
    title: 'You’ve used this month’s free agent sessions',
    desc: 'The Free plan includes 3 agent sessions a month. Pro removes the limit.',
    needs: 'pro',
  },
  mcp_servers: {
    title: 'More MCP servers need Pro',
    desc: 'The Free plan runs up to 2 MCP servers at a time. Pro removes the limit.',
    needs: 'pro',
  },
  cloud_providers: {
    title: 'Cloud providers need Pro',
    desc: 'The Free plan uses local models only. Pro adds OpenRouter, OpenAI and Claude.',
    needs: 'pro',
  },
  compliance_export: {
    title: 'Compliance exports need Pro',
    desc: 'GDPR and HIPAA exports are included with Pro and above.',
    needs: 'pro',
  },
  team_dashboard: {
    title: 'Team admin needs the Team plan',
    desc: 'Manage members, shared models, usage and the audit log from one place.',
    needs: 'team',
  },
  cluster_mode: {
    title: 'GPU cluster mode needs the Team plan',
    desc: 'Pool GPUs across machines on your network to run larger models.',
    needs: 'team',
  },
  sso: {
    title: 'Single sign-on needs Enterprise',
    desc: 'Sign in with your company identity provider instead of separate passwords.',
    needs: 'enterprise',
  },
  air_gap: {
    title: 'Air-gap mode needs Enterprise',
    desc: 'Restrict the app to an allow-list of domains for regulated environments.',
    needs: 'enterprise',
  },
  it_admin: {
    title: 'IT deployment controls need Enterprise',
    desc: 'Push deployment config, control updates and export Windows policy templates.',
    needs: 'enterprise',
  },
};

/** Which plan a feature key needs, falling back to Pro for unknown keys. */
export function planNeededFor(feature: string | null | undefined): PlanTier {
  return (feature && FEATURE_COPY[feature]?.needs) || 'pro';
}

export function checkoutTierFor(plan: PlanTier): 'pro' | 'team' | 'enterprise' {
  return plan === 'free' ? 'pro' : plan;
}
