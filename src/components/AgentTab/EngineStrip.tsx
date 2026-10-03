import { useEffect, useMemo, useState } from 'react';
import { invoke } from '../../lib/tauriInvoke';
import { formatTokens } from './ContextDial';

interface UsageRecentRecord {
  model_name: string;
  completion_tokens: number;
  duration_ms: number | null;
}

const QUANT_RE = /(?:^|[-_.:@])((?:i?q\d(?:_[a-z0-9]+)*)|(?:[bf]f?16)|(?:f32)|(?:fp8)|(?:int[48]))$/i;

/** Splits "qwen2.5-coder:7b-instruct-q4_K_M" into a readable name and its quantization (when the id carries one). */
export function parseModelIdentity(modelId: string): { name: string; quant: string | null } {
  const tail = modelId.includes('/') ? modelId.slice(modelId.lastIndexOf('/') + 1) : modelId;
  const withoutExt = tail.replace(/\.gguf$/i, '');
  const m = withoutExt.match(QUANT_RE);
  if (!m) return { name: withoutExt, quant: null };
  const name = withoutExt.slice(0, withoutExt.length - m[0].length) || withoutExt;
  return { name, quant: m[1].toUpperCase() };
}

/** Recent generation speed for a model from the usage log (tokens ÷ seconds over its last few turns). */
export function recentTokensPerSecond(records: UsageRecentRecord[], modelId: string): number | null {
  const wanted = modelId.toLowerCase();
  const turns = records
    .filter((r) => r.model_name && r.model_name.toLowerCase() === wanted)
    .filter((r) => (r.duration_ms ?? 0) > 0 && r.completion_tokens > 0)
    .slice(0, 5);
  if (turns.length === 0) return null;
  const tokens = turns.reduce((n, r) => n + r.completion_tokens, 0);
  const seconds = turns.reduce((n, r) => n + (r.duration_ms ?? 0), 0) / 1000;
  return seconds > 0 ? tokens / seconds : null;
}

/** Re-reads the usage log whenever the model changes or a turn finishes. */
function useRecentSpeed(modelId: string, running: boolean): number | null {
  const [tps, setTps] = useState<number | null>(null);
  useEffect(() => {
    if (!modelId || running) return;
    let cancelled = false;
    invoke<UsageRecentRecord[]>('get_usage_recent', { limit: 40 })
      .then((rows) => {
        if (!cancelled) setTps(Array.isArray(rows) ? recentTokensPerSecond(rows, modelId) : null);
      })
      .catch(() => {
        if (!cancelled) setTps(null);
      });
    return () => {
      cancelled = true;
    };
  }, [modelId, running]);
  return tps;
}

interface EngineStripProps {
  modelId: string;
  isLocal: boolean;
  usedTokens: number;
  budget: number;
  /** True while a turn is streaming; speed is re-read once it ends. */
  running?: boolean;
}

/**
 * One line of live telemetry for the active model: name, quantization,
 * recent speed and context fill. Fields we cannot know are left out.
 */
export function EngineStrip({ modelId, isLocal, usedTokens, budget, running = false }: EngineStripProps) {
  const identity = useMemo(() => parseModelIdentity(modelId), [modelId]);
  const tps = useRecentSpeed(modelId, running);
  const pct = budget > 0 ? Math.min(100, Math.max(0, (usedTokens / budget) * 100)) : 0;
  const tone = pct >= 85 ? 'text-[#e07070]' : pct >= 70 ? 'text-[#e6d25a]' : 'text-[#8d9cac]';
  const bar = pct >= 85 ? 'bg-[#e07070]' : pct >= 70 ? 'bg-[#e6d25a]' : 'bg-[#f7a41d]';
  if (!identity.name) return null;

  const divider = <span aria-hidden="true" className="h-3 w-px shrink-0 bg-[rgba(214,228,243,0.12)]" />;

  return (
    <div
      data-testid="engine-strip"
      className="flex min-w-0 items-center gap-x-2.5 overflow-hidden whitespace-nowrap font-mono text-[11px] tabular-nums text-[#627181]"
    >
      <span className="flex min-w-0 items-center gap-1.5">
        {isLocal && (
          <span
            className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#5fd3b3]"
            title="Runs on this machine"
            aria-label="Runs on this machine"
            role="img"
          />
        )}
        <span className="truncate text-[#d6dfe9]" title={modelId}>
          {identity.name}
        </span>
      </span>
      {identity.quant && (
        <>
          {divider}
          <span className="shrink-0">{identity.quant}</span>
        </>
      )}
      {tps !== null && (
        <>
          {divider}
          <span className="shrink-0" title="Average speed over recent turns">
            {tps >= 100 ? Math.round(tps) : tps.toFixed(1)} tok/s
          </span>
        </>
      )}
      {budget > 0 && (
        <>
          {divider}
          <span
            className={`flex shrink-0 items-center gap-1.5 ${tone}`}
            title={`Context: about ${usedTokens.toLocaleString()} of ${budget.toLocaleString()} tokens (estimate)`}
          >
            <span aria-hidden="true" className="h-[3px] w-8 overflow-hidden rounded-full bg-[rgba(214,228,243,0.10)]">
              <span className={`block h-full rounded-full ${bar}`} style={{ width: `${Math.max(2, pct)}%` }} />
            </span>
            <span>
              {formatTokens(usedTokens)} / {formatTokens(budget)}
            </span>
          </span>
        </>
      )}
    </div>
  );
}
