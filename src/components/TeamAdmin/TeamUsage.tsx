import { useState, useEffect } from 'react';
import { invoke } from '@tauri-apps/api/core';
import type { UsageStats, UsageByMember, UsageByModel, TeamBillingStats } from '../../lib/types';
import { getTeamBillingStats } from '../../lib/tauri';

export function TeamUsage() {
  const [stats, setStats] = useState<UsageStats | null>(null);
  const [byMember, setByMember] = useState<UsageByMember[]>([]);
  const [byModel, setByModel] = useState<UsageByModel[]>([]);
  const [loading, setLoading] = useState(true);
  const [billing, setBilling] = useState<TeamBillingStats | null>(null);
  const [billingPeriod, setBillingPeriod] = useState(() => {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  });

  useEffect(() => {
    const load = async () => {
      setLoading(true);
      try {
        const [s, m, mod, b] = await Promise.all([
          invoke<UsageStats>('get_usage_stats', { query: null }),
          invoke<UsageByMember[]>('get_usage_by_member'),
          invoke<UsageByModel[]>('get_usage_by_model'),
          getTeamBillingStats(billingPeriod),
        ]);
        setStats(s);
        setByMember(m);
        setByModel(mod);
        setBilling(b);
      } catch { /* empty */ } finally { setLoading(false); }
    };
    load();
    const interval = setInterval(load, 30_000);
    return () => clearInterval(interval);
  }, [billingPeriod]);

  const fmtTokens = (n: number) => {
    if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
    if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
    return n.toString();
  };

  const fmtDuration = (ms: number) => {
    const sec = Math.floor(ms / 1000);
    if (sec < 60) return `${sec}s`;
    const min = Math.floor(sec / 60);
    return `${min}m ${sec % 60}s`;
  };

  const fmtCost = (cents: number) => cents > 0 ? `$${(cents / 100).toFixed(4)}` : '—';

  return (
    <>
      <div className="flex items-center justify-between">
        <div>
          <h2 className="font-display text-2xl tracking-display text-[#d6dfe9]">Usage &amp; Analytics</h2>
          <p className="text-sm text-[#8d9cac] mt-1">Per-member token tracking, model usage, and cost attribution.</p>
        </div>
        <input
          type="month"
          value={billingPeriod}
          onChange={(e) => setBillingPeriod(e.target.value)}
          className="px-3 py-1.5 bg-[#1c2733] border border-[rgba(214,228,243,0.08)] rounded-lg text-xs text-[#d6dfe9] focus:border-[#f7a41d] outline-none"
        />
      </div>

      {/* Summary Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <SummaryCard label="Total Completions" value={loading ? '…' : fmtTokens(stats?.total_completions ?? 0)} />
        <SummaryCard label="Total Tokens" value={loading ? '…' : fmtTokens(stats?.total_tokens ?? 0)} sub={`${fmtTokens(stats?.total_prompt_tokens ?? 0)} prompt · ${fmtTokens(stats?.total_completion_tokens ?? 0)} completion`} />
        <SummaryCard label="Total Time" value={loading ? '…' : fmtDuration(stats?.total_duration_ms ?? 0)} />
        <SummaryCard label="Cloud Cost" value={loading ? '…' : fmtCost(stats?.total_cost_cents ?? 0)} />
      </div>

      {/* Billing Summary */}
      <div className="bg-[#151e27] rounded-xl border border-[rgba(214,228,243,0.07)] p-5 space-y-4">
        <div className="flex items-center justify-between">
          <h3 className="text-base font-medium text-[#eef3f8]">Billing Summary</h3>
        </div>
        <div className="grid grid-cols-2 lg:grid-cols-3 gap-4">
          <SummaryCard label="Seats" value={loading ? '…' : String(billing?.seats ?? 0)} />
          <SummaryCard label="Active Users" value={loading ? '…' : String(billing?.active_users ?? 0)} />
          <SummaryCard label="Period Tokens" value={loading ? '…' : fmtTokens(billing?.total_tokens ?? 0)} />
          <SummaryCard label="Compute Cost" value={loading ? '…' : fmtCost(billing?.estimated_cost_cents ?? 0)} />
          <SummaryCard label="Seat Cost" value={loading ? '…' : fmtCost(billing?.seat_cost_cents ?? 0)} />
          <SummaryCard label="Total Due" value={loading ? '…' : fmtCost(billing?.total_due_cents ?? 0)} />
        </div>
      </div>

      {/* By Member */}
      <div className="bg-[#151e27] rounded-xl border border-[rgba(214,228,243,0.07)] overflow-hidden">
        <div className="px-5 py-4 border-b border-[rgba(214,228,243,0.05)]">
          <h3 className="text-base font-medium text-[#eef3f8]">Usage by Member</h3>
        </div>
        {loading ? (
          <div className="p-8 text-center"><p className="text-sm text-[#627181]">Loading...</p></div>
        ) : byMember.length === 0 ? (
          <div className="p-8 text-center"><p className="text-sm text-[#627181]">No usage data yet. Start using the agent to see metrics.</p></div>
        ) : (
          <table className="w-full">
            <thead>
              <tr className="border-b border-[rgba(214,228,243,0.05)]">
                <th className="text-left px-5 py-3 text-[11px] font-medium text-[#627181] uppercase">User</th>
                <th className="text-right px-5 py-3 text-[11px] font-medium text-[#627181] uppercase">Completions</th>
                <th className="text-right px-5 py-3 text-[11px] font-medium text-[#627181] uppercase">Tokens</th>
                <th className="text-right px-5 py-3 text-[11px] font-medium text-[#627181] uppercase">Cost</th>
                <th className="text-right px-5 py-3 text-[11px] font-medium text-[#627181] uppercase">Last Active</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[rgba(214,228,243,0.05)]">
              {byMember.map(m => (
                <tr key={m.user_id} className="hover:bg-[rgba(214,228,243,0.03)] transition-colors">
                  <td className="px-5 py-3"><span className="text-sm text-[#d6dfe9]">{m.user_id === 'unknown' ? 'Local User' : m.user_id}</span></td>
                  <td className="px-5 py-3 text-right font-mono text-sm text-[#d6dfe9]">{m.completions}</td>
                  <td className="px-5 py-3 text-right font-mono text-sm text-[#d6dfe9]">{fmtTokens(m.total_tokens)}</td>
                  <td className="px-5 py-3 text-right font-mono text-sm text-[#d6dfe9]">{fmtCost(m.total_cost_cents)}</td>
                  <td className="px-5 py-3 text-right text-xs text-[#627181]">{m.last_active ? m.last_active.slice(0, 10) : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {/* By Model */}
      <div className="bg-[#151e27] rounded-xl border border-[rgba(214,228,243,0.07)] overflow-hidden">
        <div className="px-5 py-4 border-b border-[rgba(214,228,243,0.05)]">
          <h3 className="text-base font-medium text-[#eef3f8]">Usage by Model</h3>
        </div>
        {loading ? (
          <div className="p-8 text-center"><p className="text-sm text-[#627181]">Loading...</p></div>
        ) : byModel.length === 0 ? (
          <div className="p-8 text-center"><p className="text-sm text-[#627181]">No data yet.</p></div>
        ) : (
          <table className="w-full">
            <thead>
              <tr className="border-b border-[rgba(214,228,243,0.05)]">
                <th className="text-left px-5 py-3 text-[11px] font-medium text-[#627181] uppercase">Model</th>
                <th className="text-right px-5 py-3 text-[11px] font-medium text-[#627181] uppercase">Completions</th>
                <th className="text-right px-5 py-3 text-[11px] font-medium text-[#627181] uppercase">Tokens</th>
                <th className="text-right px-5 py-3 text-[11px] font-medium text-[#627181] uppercase">Cost</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[rgba(214,228,243,0.05)]">
              {byModel.map(m => (
                <tr key={m.model_name} className="hover:bg-[rgba(214,228,243,0.03)] transition-colors">
                  <td className="px-5 py-3"><span className="text-sm text-[#d6dfe9]">{m.model_name === 'unknown' ? 'Unknown' : m.model_name}</span></td>
                  <td className="px-5 py-3 text-right font-mono text-sm text-[#d6dfe9]">{m.completions}</td>
                  <td className="px-5 py-3 text-right font-mono text-sm text-[#d6dfe9]">{fmtTokens(m.total_tokens)}</td>
                  <td className="px-5 py-3 text-right font-mono text-sm text-[#d6dfe9]">{fmtCost(m.total_cost_cents)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </>
  );
}

function SummaryCard({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="bg-[#151e27] rounded-xl border border-[rgba(214,228,243,0.07)] p-5">
      <p className="text-2xl font-semibold text-[#eef3f8] font-mono">{value}</p>
      <p className="text-xs text-[#627181] mt-1">{label}</p>
      {sub && <p className="text-[10px] text-[#627181] mt-0.5">{sub}</p>}
    </div>
  );
}
