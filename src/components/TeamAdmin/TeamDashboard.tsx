import { invoke } from '../../lib/tauriInvoke';
import { useLicenseSnapshot } from '../../hooks/useLicenseSnapshot';
import { PLAN_LABEL, UNLIMITED_SEATS, formatLicenseDate } from '../../lib/licenseState';
import { fromWire } from '../../lib/enterpriseIpc';
import { Button, Meter, Notice, PageHeader, Section, SettingsGroup, SettingsRow, StatStrip, StatusPill } from '../settings/SettingsKit';
import { dateTime, useAdminData } from './teamKit';
import type { AdminTab } from './adminTabs';

interface HostStatus {
  running: boolean;
  addr: string | null;
  port: number;
}

interface AuditRow {
  id: number;
  eventType: string;
  severity: string;
  userId?: string | null;
  timestamp: string;
}

interface Counts {
  members: number | null;
  invited: number | null;
  models: number | null;
  sharedSessions: number | null;
  recent: AuditRow[] | null;
}

async function settle<T>(p: Promise<T>): Promise<T | null> {
  try {
    return await p;
  } catch {
    return null;
  }
}

export function TeamDashboard({ teamHostStatus, onNavigate }: { teamHostStatus: HostStatus; onNavigate: (tab: AdminTab) => void }) {
  const license = useLicenseSnapshot();
  const { data, loading, reload } = useAdminData<Counts>(async () => {
    const [members, models, sessions, events] = await Promise.all([
      settle(invoke<Array<{ status: string }>>('list_team_members')),
      settle(invoke<unknown[]>('list_published_models')),
      settle(invoke<unknown[]>('list_shared_sessions')),
      settle(invoke<unknown[]>('query_audit_events', { filter: { limit: 5, offset: 0 } })),
    ]);
    return {
      members: members ? members.filter((m) => m.status === 'active').length : null,
      invited: members ? members.filter((m) => m.status === 'invited').length : null,
      models: models ? models.length : null,
      sharedSessions: sessions ? sessions.length : null,
      recent: events ? fromWire<AuditRow[]>(events) : null,
    };
  });

  const seatLimit = license.snapshot?.seatLimit ?? null;
  const seatsUsed = data && data.members !== null ? data.members + (data.invited ?? 0) : null;
  const value = (n: number | null | undefined) => (loading && !data ? '…' : n === null || n === undefined ? 'Unavailable' : n);
  const unavailable = data && [data.members, data.models, data.sharedSessions].some((n) => n === null);

  const attention: Array<{ key: string; tone: 'warn' | 'danger'; title: string; body: string; tab?: AdminTab; action?: string }> = [];
  if (!teamHostStatus.running) {
    attention.push({
      key: 'host',
      tone: 'warn',
      title: 'The team host is stopped',
      body: 'Members can’t connect to shared models or sessions until you start it.',
      tab: 'host',
      action: 'Open host settings',
    });
  }
  if (seatLimit !== null && seatsUsed !== null && seatLimit < UNLIMITED_SEATS && seatsUsed >= seatLimit) {
    attention.push({
      key: 'seats',
      tone: 'danger',
      title: 'All seats are in use',
      body: `${seatsUsed} of ${seatLimit} seats are taken, including pending invites. Remove a member or add seats to invite more.`,
      tab: 'members',
      action: 'Manage members',
    });
  } else if (seatLimit !== null && seatsUsed !== null && seatLimit < UNLIMITED_SEATS && seatsUsed >= Math.ceil(seatLimit * 0.9)) {
    attention.push({
      key: 'seats-near',
      tone: 'warn',
      title: 'You’re nearly out of seats',
      body: `${seatsUsed} of ${seatLimit} seats are taken, including pending invites.`,
      tab: 'members',
      action: 'Manage members',
    });
  }
  if (license.status.kind === 'renewal-due') {
    attention.push({
      key: 'renew',
      tone: 'warn',
      title: 'Your license needs renewing',
      body: `It must be renewed by ${formatLicenseDate(license.status.by)}. Paste your key again under Settings → Team & Enterprise.`,
    });
  }
  if (data && data.models === 0) {
    attention.push({
      key: 'models',
      tone: 'warn',
      title: 'No models are published yet',
      body: 'Publish a model so members can use it from your host.',
      tab: 'models',
      action: 'Publish a model',
    });
  }

  return (
    <div>
      <PageHeader
        title="Dashboard"
        description="Where your team stands right now."
        action={
          <Button onClick={() => void reload()} loading={loading && Boolean(data)}>
            Refresh
          </Button>
        }
      />

      <StatStrip
        items={[
          {
            label: 'Members',
            value: value(data?.members),
            hint:
              seatLimit !== null && seatLimit < UNLIMITED_SEATS
                ? `${seatsUsed ?? 'Unknown'} of ${seatLimit} seats used`
                : data?.invited
                  ? `${data.invited} pending ${data.invited === 1 ? 'invite' : 'invites'}`
                  : undefined,
          },
          { label: 'Shared sessions', value: value(data?.sharedSessions) },
          { label: 'Published models', value: value(data?.models) },
          { label: 'Team host', value: teamHostStatus.running ? 'On' : 'Off', hint: teamHostStatus.running ? `Port ${teamHostStatus.port}` : 'Not running' },
        ]}
      />
      {unavailable && (
        <div className="mt-4">
          <Notice tone="warn" title="Some figures couldn’t be loaded">
            Figures with no value are unavailable right now. Refresh to try again.
          </Notice>
        </div>
      )}

      <Section id="attention" title="Needs attention" description="Only things that are actually off appear here.">
        {attention.length === 0 ? (
          <p className="border-y border-canvas-hairline py-4 text-[13px] text-ink-muted">Nothing needs your attention.</p>
        ) : (
          <div className="space-y-3">
            {attention.map((a) => (
              <Notice
                key={a.key}
                tone={a.tone}
                title={a.title}
                action={
                  a.tab ? (
                    <Button size="sm" onClick={() => onNavigate(a.tab as AdminTab)}>
                      {a.action}
                    </Button>
                  ) : undefined
                }
              >
                {a.body}
              </Notice>
            ))}
          </div>
        )}
      </Section>

      <Section id="plan" title="Plan" description="Your license, as Studio reads it from this computer.">
        <SettingsGroup>
          <SettingsRow title="Plan">
            {license.loading && !license.snapshot ? (
              <span className="text-[12px] text-ink-muted">Checking…</span>
            ) : (
              <>
                <span className="text-[13px] text-ink">{PLAN_LABEL[license.snapshot?.tier ?? 'free']}</span>
                {license.status.kind === 'active' && <StatusPill tone="ok">Active</StatusPill>}
                {license.status.kind === 'renewal-due' && <StatusPill tone="warn">Renew soon</StatusPill>}
                {license.status.kind === 'lapsed' && <StatusPill tone="danger">Lapsed</StatusPill>}
              </>
            )}
          </SettingsRow>
          <SettingsRow title="Seats" description="Active members plus pending invites." stack>
            {seatLimit !== null && seatLimit < UNLIMITED_SEATS ? (
              <Meter
                value={Math.min(seatsUsed ?? 0, seatLimit)}
                max={seatLimit}
                label="Team seats used"
                caption={`${seatsUsed ?? 0} of ${seatLimit} seats used`}
              />
            ) : (
              <span className="font-mono text-[13px] tabular-nums text-ink">
                {seatsUsed ?? 'Unknown'}
                {seatLimit !== null ? ' · unlimited' : ''}
              </span>
            )}
          </SettingsRow>
          {license.snapshot?.offlineUntil != null && (
            <SettingsRow title="Valid until" description="Renew by pasting your key again before this date.">
              <span className="font-mono text-[13px] tabular-nums text-ink">{formatLicenseDate(license.snapshot.offlineUntil)}</span>
            </SettingsRow>
          )}
        </SettingsGroup>
      </Section>

      <Section
        id="recent"
        title="Recent activity"
        description="The latest events from the audit log."
        action={
          <Button variant="ghost" size="sm" onClick={() => onNavigate('audit')}>
            Open audit log
          </Button>
        }
      >
        {data?.recent === null ? (
          <p className="border-y border-canvas-hairline py-4 text-[13px] text-ink-muted">The audit log couldn’t be read right now.</p>
        ) : !data || data.recent.length === 0 ? (
          <p className="border-y border-canvas-hairline py-4 text-[13px] text-ink-muted">
            {loading && !data ? 'Loading…' : 'No audit events yet. They appear as people use the agent.'}
          </p>
        ) : (
          <SettingsGroup>
            {data.recent.map((e) => (
              <SettingsRow key={e.id} title={<span className="capitalize">{e.eventType.replace(/_/g, ' ')}</span>} description={e.userId || 'Local user'}>
                <span className="text-[12px] tabular-nums text-ink-muted">{dateTime(e.timestamp)}</span>
              </SettingsRow>
            ))}
          </SettingsGroup>
        )}
      </Section>
    </div>
  );
}
