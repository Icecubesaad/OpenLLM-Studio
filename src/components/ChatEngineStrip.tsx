import type { InferenceMetrics } from '../lib/types';
import type { ModelProvider } from '../lib/modelOptions';
import { getModelDisplayName } from '../lib/modelOptions';
import { parseQuantizationType } from '../lib/utils';

const PROVIDER_NAMES: Record<ModelProvider, string> = {
  local: 'On this computer',
  openrouter: 'Via OpenRouter',
  openai: 'Via OpenAI',
  claude: 'Via Anthropic',
};

interface ChatEngineStripProps {
  modelId: string;
  provider: ModelProvider;
  metrics?: InferenceMetrics | null;
}

/** One line of telemetry for the active model, in mono tabular numerals. */
export function ChatEngineStrip({ modelId, provider, metrics }: ChatEngineStripProps) {
  if (!modelId) return null;
  // GGUF names usually carry their quantization already; only add it when they do not.
  const rawQuant = provider === 'local' ? parseQuantizationType(modelId) : null;
  const normalize = (v: string) => v.toLowerCase().replace(/[^a-z0-9]/g, '');
  const quant = rawQuant && !normalize(modelId).includes(normalize(rawQuant)) ? rawQuant : null;
  const parts: string[] = [];
  if (quant) parts.push(quant);
  if (metrics && metrics.tokens_per_second > 0) parts.push(`${metrics.tokens_per_second.toFixed(1)} tok/s`);

  return (
    <div className="flex min-w-0 items-center gap-2 font-mono text-[11px] tabular-nums text-[#6c6a64]" aria-label="Active model">
      <span
        className={`h-1.5 w-1.5 shrink-0 rounded-full ${provider === 'local' ? 'bg-[#7ac090]' : 'bg-[#6c6a64]'}`}
        aria-hidden="true"
      />
      <span className="truncate text-[#a09d96]" title={modelId}>{getModelDisplayName(modelId)}</span>
      <span className="h-3 w-px shrink-0 bg-[rgba(250,249,245,0.12)]" aria-hidden="true" />
      <span className="shrink-0">{PROVIDER_NAMES[provider]}</span>
      {parts.map((p) => (
        <span key={p} className="flex shrink-0 items-center gap-2">
          <span className="h-3 w-px bg-[rgba(250,249,245,0.12)]" aria-hidden="true" />
          {p}
        </span>
      ))}
    </div>
  );
}
