import { useState, useEffect } from 'react';
import { invoke } from '@tauri-apps/api/core';

interface UsageStats {
  total_completions: number;
  total_prompt_tokens: number;
  total_completion_tokens: number;
  total_tokens: number;
  total_duration_ms: number;
  total_cost_cents: number;
}

interface UsageByMember {
  user_id: string;
  completions: number;
  total_tokens: number;
  total_cost_cents: number;
  last_active: string | null;
}

interface UsageByModel {
  model_name: string;
  completions: number;
  total_tokens: number;
  total_cost_cents: number;
}

export function TeamUsage() {
  const [stats, setStats] = useState<UsageStats | null>(null);
  const [byMember, setByMember] = useState<UsageByMember[]>([]);
  const [byModel, setByModel] = useState<UsageByModel[]>([]);
  const [loading, setLoading] = useState(true);
  const [period, setPeriod] = useState<'all' | 'today' | 'week' | 'month'>('all');

  useEffect(() => {
    const load = async () => {
      setLoading(true);
      try {
        const [s, m, mod] = await Promise.all([
          invoke<UsageStats>('get_usage_stats', { query: null }),
          invoke<UsageByMember[]>('get_usage_by_member'),
          invoke<UsageByModel[]>('get_usage_by_model'),
        ]);
        setStats(s);
        setByMember(m);
        setByModel(mod);
      } catch { /* empty */ } finally { setLoading(false); }
    };
    load();
    const interval = setInterval(load, 30_000);
    return () => clearInterval(interval);
  }, [period]);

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
          <h2 className="font-display text-2xl tracking-display text-[#e8e4dc]">Usage &amp; Analytics</h2>
          <p className="text-sm text-[#a09d96] mt-1">Per-member token tracking, model usage, and cost attribution.</p>
        </div>
        <div className="flex gap-1 bg-[#252320] rounded-lg border border-[rgba(250,249,245,0.07)] p-0.5">
          {(['all', 'today', 'week', 'month'] as const).map(p => (
            <button key={p} onClick={() => setPeriod(p)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${period === p ? 'bg-[#C15F3C] text-white' : 'text-[#6c6a64] hover:text-[#e8e4dc]'}`}>
              {p === 'all' ? 'All Time' : p.charAt(0).toUpperCase() + p.slice(1)}
            </button>
          ))}
        </div>
      </div>

      {/* Summary Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <SummaryCard label="Total Completions" value={loading ? '…' : fmtTokens(stats?.total_completions ?? 0)} />
        <SummaryCard label="Total Tokens" value={loading ? '…' : fmtTokens(stats?.total_tokens ?? 0)} sub={`${fmtTokens(stats?.total_prompt_tokens ?? 0)} prompt · ${fmtTokens(stats?.total_completion_tokens ?? 0)} completion`} />
        <SummaryCard label="Total Time" value={loading ? '…' : fmtDuration(stats?.total_duration_ms ?? 0)} />
        <SummaryCard label="Cloud Cost" value={loading ? '…' : fmtCost(stats?.total_cost_cents ?? 0)} />
      </div>

      {/* By Member */}
      <div className="bg-[#1f1e1b] rounded-xl border border-[rgba(250,249,245,0.07)] overflow-hidden">
        <div className="px-5 py-4 border-b border-[rgba(250,249,245,0.05)]">
          <h3 className="text-base font-medium text-[#faf9f5]">Usage by Member</h3>
        </div>
        {loading ? (
          <div className="p-8 text-center"><p className="text-sm text-[#6c6a64]">Loading...</p></div>
        ) : byMember.length === 0 ? (
          <div className="p-8 text-center"><p className="text-sm text-[#6c6a64]">No usage data yet. Start using the agent to see metrics.</p></div>
        ) : (
          <table className="w-full">
            <thead>
              <tr className="border-b border-[rgba(250,249,245,0.05)]">
                <th className="text-left px-5 py-3 text-[11px] font-medium text-[#6c6a64] uppercase">User</th>
                <th className="text-right px-5 py-3 text-[11px] font-medium text-[#6c6a64] uppercase">Completions</th>
                <th className="text-right px-5 py-3 text-[11px] font-medium text-[#6c6a64] uppercase">Tokens</th>
                <th className="text-right px-5 py-3 text-[11px] font-medium text-[#6c6a64] uppercase">Cost</th>
                <th className="text-right px-5 py-3 text-[11px] font-medium text-[#6c6a64] uppercase">Last Active</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[rgba(250,249,245,0.05)]">
              {byMember.map(m => (
                <tr key={m.user_id} className="hover:bg-[rgba(250,249,245,0.03)] transition-colors">
                  <td className="px-5 py-3"><span className="text-sm text-[#e8e4dc]">{m.user_id === 'unknown' ? 'Local User' : m.user_id}</span></td>
                  <td className="px-5 py-3 text-right font-mono text-sm text-[#e8e4dc]">{m.completions}</td>
                  <td className="px-5 py-3 text-right font-mono text-sm text-[#e8e4dc]">{fmtTokens(m.total_tokens)}</td>
                  <td className="px-5 py-3 text-right font-mono text-sm text-[#e8e4dc]">{fmtCost(m.total_cost_cents)}</td>
                  <td className="px-5 py-3 text-right text-xs text-[#6c6a64]">{m.last_active ? m.last_active.slice(0, 10) : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {/* By Model */}
      <div className="bg-[#1f1e1b] rounded-xl border border-[rgba(250,249,245,0.07)] overflow-hidden">
        <div className="px-5 py-4 border-b border-[rgba(250,249,245,0.05)]">
          <h3 className="text-base font-medium text-[#faf9f5]">Usage by Model</h3>
        </div>
        {loading ? (
          <div className="p-8 text-center"><p className="text-sm text-[#6c6a64]">Loading...</p></div>
        ) : byModel.length === 0 ? (
          <div className="p-8 text-center"><p className="text-sm text-[#6c6a64]">No data yet.</p></div>
        ) : (
          <table className="w-full">
            <thead>
              <tr className="border-b border-[rgba(250,249,245,0.05)]">
                <th className="text-left px-5 py-3 text-[11px] font-medium text-[#6c6a64] uppercase">Model</th>
                <th className="text-right px-5 py-3 text-[11px] font-medium text-[#6c6a64] uppercase">Completions</th>
                <th className="text-right px-5 py-3 text-[11px] font-medium text-[#6c6a64] uppercase">Tokens</th>
                <th className="text-right px-5 py-3 text-[11px] font-medium text-[#6c6a64] uppercase">Cost</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[rgba(250,249,245,0.05)]">
              {byModel.map(m => (
                <tr key={m.model_name} className="hover:bg-[rgba(250,249,245,0.03)] transition-colors">
                  <td className="px-5 py-3"><span className="text-sm text-[#e8e4dc]">{m.model_name === 'unknown' ? 'Unknown' : m.model_name}</span></td>
                  <td className="px-5 py-3 text-right font-mono text-sm text-[#e8e4dc]">{m.completions}</td>
                  <td className="px-5 py-3 text-right font-mono text-sm text-[#e8e4dc]">{fmtTokens(m.total_tokens)}</td>
                  <td className="px-5 py-3 text-right font-mono text-sm text-[#e8e4dc]">{fmtCost(m.total_cost_cents)}</td>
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
    <div className="bg-[#1f1e1b] rounded-xl border border-[rgba(250,249,245,0.07)] p-5">
      <p className="text-2xl font-semibold text-[#faf9f5] font-mono">{value}</p>
      <p className="text-xs text-[#6c6a64] mt-1">{label}</p>
      {sub && <p className="text-[10px] text-[#6c6a64] mt-0.5">{sub}</p>}
    </div>
  );
}
