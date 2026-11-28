import { describe, it, expect } from 'vitest';
import { deriveStatus, normalizeLicense, parseTier, tierAtLeast, planNeededFor, formatSeats } from './licenseState';

const DAY = 86400;
const now = 1_800_000_000;

describe('normalizeLicense', () => {
  it('reads the snake_case shape the Rust backend actually serializes', () => {
    const info = normalizeLicense({ tier: 'team', email: 'a@b.co', activated_at: 5, expires_at: 99, offline_until: 77, seat_limit: 25 });
    expect(info).toEqual({ tier: 'team', email: 'a@b.co', activatedAt: 5, expiresAt: 99, offlineUntil: 77, seatLimit: 25 });
  });

  it('also accepts the camelCase shape and capitalised tiers', () => {
    const info = normalizeLicense({ tier: 'Enterprise', email: null, activatedAt: 1, expiresAt: null, offlineUntil: 2, seatLimit: 9999 });
    expect(info?.tier).toBe('enterprise');
    expect(info?.offlineUntil).toBe(2);
    expect(info?.seatLimit).toBe(9999);
  });

  it('treats missing data as no license and unknown tiers as free', () => {
    expect(normalizeLicense(null)).toBeNull();
    expect(parseTier('platinum')).toBe('free');
    expect(normalizeLicense({ tier: 'pro' })?.seatLimit).toBe(1);
  });
});

describe('deriveStatus', () => {
  const base = { tier: 'pro' as const, email: null, activatedAt: now - DAY, expiresAt: null, offlineUntil: null, seatLimit: 1 };

  it('is free when nothing was ever activated', () => {
    expect(deriveStatus(null, now)).toEqual({ kind: 'free' });
    expect(deriveStatus({ ...base, tier: 'free' }, now)).toEqual({ kind: 'free' });
  });

  it('is active when the next deadline is far away', () => {
    expect(deriveStatus({ ...base, offlineUntil: now + 10 * DAY }, now)).toEqual({ kind: 'active' });
  });

  it('warns when the offline grace is about to end', () => {
    const s = deriveStatus({ ...base, offlineUntil: now + 3 * DAY }, now);
    expect(s).toMatchObject({ kind: 'renewal-due', daysLeft: 3, reason: 'offline' });
  });

  it('prefers the sooner of subscription end and offline grace', () => {
    const s = deriveStatus({ ...base, expiresAt: now + 2 * DAY, offlineUntil: now + 12 * DAY }, now);
    expect(s).toMatchObject({ kind: 'renewal-due', daysLeft: 2, reason: 'expires' });
  });

  it('reports a lapsed licence when the backend downgraded to free but kept the dates', () => {
    expect(deriveStatus({ ...base, tier: 'free', expiresAt: now - DAY }, now)).toMatchObject({ kind: 'lapsed', reason: 'expired' });
    expect(deriveStatus({ ...base, tier: 'free', offlineUntil: now - DAY }, now)).toMatchObject({ kind: 'lapsed', reason: 'offline' });
  });
});

describe('plan helpers', () => {
  it('orders tiers', () => {
    expect(tierAtLeast('team', 'pro')).toBe(true);
    expect(tierAtLeast('pro', 'team')).toBe(false);
  });

  it('maps gated features to the plan that unlocks them', () => {
    expect(planNeededFor('sso')).toBe('enterprise');
    expect(planNeededFor('cluster_mode')).toBe('team');
    expect(planNeededFor('cloud_providers')).toBe('pro');
    expect(planNeededFor('something_new')).toBe('pro');
  });

  it('describes seat limits', () => {
    expect(formatSeats(1)).toBe('1 seat');
    expect(formatSeats(25)).toBe('25 seats');
    expect(formatSeats(9999)).toBe('Unlimited seats');
  });
});
