import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import type { UsageStats, UsageByMember, UsageByModel, TeamBillingStats } from '../../lib/types';
import { getTeamBillingStats } from '../../lib/tauri';
import { Notice, PageHeader, Section, StatStrip, TableShell, TextInput, tdClass, thClass } from '../settings/SettingsKit';
import { shortDate, useAdminData } from './teamKit';

interface UsageData {
  stats: UsageStats;
  byMember: UsageByMember[];
  byModel: UsageByModel[];
  period: TeamBillingStats | null;
}

const fmtTokens = (n: number) => {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return n.toString();
};

const fmtDuration = (ms: number) => {
  const sec = Math.floor(ms / 1000);
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ${sec % 60}s`;
  return `${Math.floor(min / 60)}h ${min % 60}m`;
};

/** Cloud spend is tracked in cents; local models cost nothing, so zero reads as a dash. */
const fmtCost = (cents: number) => (cents > 0 ? `$${(cents / 100).toFixed(2)}` : '—');

export function TeamUsage() {
  const [billingPeriod, setBillingPeriod] = useState(() => {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  });

  const { data, loading, error, reload } = useAdminData<UsageData>(async () => {
    const [stats, byMember, byModel] = await Promise.all([
      invoke<UsageStats>('get_usage_stats', { query: null }),
      invoke<UsageByMember[]>('get_usage_by_member'),
      invoke<UsageByModel[]>('get_usage_by_model'),
    ]);
    let period: TeamBillingStats | null = null;
    try {
      period = await getTeamBillingStats(billingPeriod);
    } catch {
      period = null;
    }
    return { stats, byMember, byModel, period };
  }, [billingPeriod]);

  useEffect(() => {
    const id = setInterval(() => void reload(), 30_000);
    return () => clearInterval(id);
  }, [reload]);

  const initial = loading && !data;
  const show = (v: string | number) => (initial ? '…' : v);
  const stats = data?.stats;

  return (
    <div>
      <PageHeader
        title="Usage"
        description="Tokens and cloud spend by member and model. Local models are free, so only cloud providers add to cost."
      />

      {error && (
        <div className="mb-4">
          <Notice tone="danger" title={data ? 'Couldn’t refresh usage' : 'Couldn’t load usage'}>
            {error}
          </Notice>
        </div>
      )}

      <StatStrip
        items={[
          { label: 'Completions', value: show(fmtTokens(stats?.total_completions ?? 0)) },
          {
            label: 'Tokens',
            value: show(fmtTokens(stats?.total_tokens ?? 0)),
            hint: stats ? `${fmtTokens(stats.total_prompt_tokens)} in, ${fmtTokens(stats.total_completion_tokens)} out` : undefined,
          },
          { label: 'Time generating', value: show(fmtDuration(stats?.total_duration_ms ?? 0)) },
          { label: 'Cloud cost', value: show(fmtCost(stats?.total_cost_cents ?? 0)) },
        ]}
      />

      <Section
        id="period"
        title="By month"
        description="Usage and estimated cloud cost for one calendar month."
        action={
          <TextInput
            type="month"
            aria-label="Month"
            value={billingPeriod}
            onChange={(e) => e.target.value && setBillingPeriod(e.target.value)}
            className="w-[160px]"
          />
        }
      >
        {data && data.period === null ? (
          <p className="border-y border-[rgba(214,228,243,0.07)] py-4 text-[13px] text-[#8d9cac]">Monthly figures aren’t available right now.</p>
        ) : (
          <StatStrip
            items={[
              { label: 'Active users', value: show(data?.period?.active_users ?? 0) },
              { label: 'Completions', value: show(fmtTokens(data?.period?.total_completions ?? 0)) },
              { label: 'Tokens', value: show(fmtTokens(data?.period?.total_tokens ?? 0)) },
              { label: 'Cloud cost', value: show(fmtCost(data?.period?.estimated_cost_cents ?? 0)), hint: 'Estimated from provider rates' },
            ]}
          />
        )}
      </Section>

      <Section id="by-member" title="By member">
        {data && data.byMember.length === 0 ? (
          <p className="border-y border-[rgba(214,228,243,0.07)] py-4 text-[13px] text-[#8d9cac]">No usage yet. Numbers appear after the first agent or chat run.</p>
        ) : (
          <TableShell caption="Usage by member">
            <thead>
              <tr className="border-b border-[rgba(214,228,243,0.07)]">
                <th className={thClass}>Member</th>
                <th className={`${thClass} text-right`}>Completions</th>
                <th className={`${thClass} text-right`}>Tokens</th>
                <th className={`${thClass} text-right`}>Cloud cost</th>
                <th className={`${thClass} text-right`}>Last active</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[rgba(214,228,243,0.06)]">
              {initial ? (
                <tr>
                  <td className={tdClass} colSpan={5}>
                    Loading…
                  </td>
                </tr>
              ) : (
                data?.byMember.map((m) => (
                  <tr key={m.user_id}>
                    <td className={tdClass}>{m.user_id === 'unknown' ? 'This computer' : m.user_id}</td>
                    <td className={`${tdClass} text-right font-mono tabular-nums`}>{m.completions}</td>
                    <td className={`${tdClass} text-right font-mono tabular-nums`}>{fmtTokens(m.total_tokens)}</td>
                    <td className={`${tdClass} text-right font-mono tabular-nums`}>{fmtCost(m.total_cost_cents)}</td>
                    <td className={`${tdClass} text-right tabular-nums text-[#8d9cac]`}>{shortDate(m.last_active)}</td>
                  </tr>
                ))
              )}
            </tbody>
          </TableShell>
        )}
      </Section>

      <Section id="by-model" title="By model">
        {data && data.byModel.length === 0 ? (
          <p className="border-y border-[rgba(214,228,243,0.07)] py-4 text-[13px] text-[#8d9cac]">No model usage yet.</p>
        ) : (
          <TableShell caption="Usage by model">
            <thead>
              <tr className="border-b border-[rgba(214,228,243,0.07)]">
                <th className={thClass}>Model</th>
                <th className={`${thClass} text-right`}>Completions</th>
                <th className={`${thClass} text-right`}>Tokens</th>
                <th className={`${thClass} text-right`}>Cloud cost</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[rgba(214,228,243,0.06)]">
              {initial ? (
                <tr>
                  <td className={tdClass} colSpan={4}>
                    Loading…
                  </td>
                </tr>
              ) : (
                data?.byModel.map((m) => (
                  <tr key={m.model_name}>
                    <td className={`${tdClass} font-mono text-[12px]`}>{m.model_name === 'unknown' ? 'Unknown' : m.model_name}</td>
                    <td className={`${tdClass} text-right font-mono tabular-nums`}>{m.completions}</td>
                    <td className={`${tdClass} text-right font-mono tabular-nums`}>{fmtTokens(m.total_tokens)}</td>
                    <td className={`${tdClass} text-right font-mono tabular-nums`}>{fmtCost(m.total_cost_cents)}</td>
                  </tr>
                ))
              )}
            </tbody>
          </TableShell>
        )}
      </Section>
    </div>
  );
}
