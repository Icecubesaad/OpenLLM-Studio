import { EFFECTIVE_CTX } from './agentConstants';
import { OPENROUTER_MODELS, CLAUDE_MODELS, OPENAI_MODELS } from '../cloudModels';

/**
 * Parse a human context-window spec into a token count.
 *   "1M tokens"   -> 1_000_000
 *   "200K tokens" -> 200_000
 *   "8K tokens"   -> 8_000
 */
export function parseContextWindow(spec: string | undefined | null): number | null {
  if (!spec) return null;
  const m = spec.trim().match(/^(\d+(?:\.\d+)?)\s*([MK])?\s*tokens?$/i);
  if (!m) return null;
  const n = parseFloat(m[1]);
  const unit = m[2]?.toUpperCase();
  if (unit === 'M') return Math.round(n * 1_000_000);
  if (unit === 'K') return Math.round(n * 1_000);
  return Math.round(n);
}

/**
 * Well-known context windows for cloud models whose catalog entry omits a
 * `contextWindow` spec. Keeps the composer/agentic-tab dial honest instead of
 * always showing the conservative 20k local floor.
 */
const KNOWN_WINDOWS: Record<string, number> = {
  'anthropic/claude-sonnet-4': 200_000,
  'anthropic/claude-3.5-sonnet': 200_000,
  'openai/gpt-4o': 128_000,
  'openai/gpt-4o-mini': 128_000,
  'gpt-4o': 128_000,
  'gpt-5-latest': 400_000,
  'gpt-5.4': 400_000,
  'gpt-5.4-mini': 400_000,
};

function buildCloudContextMap(): Record<string, number> {
  const map: Record<string, number> = {};
  for (const m of [...OPENROUTER_MODELS, ...CLAUDE_MODELS, ...OPENAI_MODELS]) {
    const parsed = parseContextWindow(m.contextWindow);
    if (parsed) map[m.id] = parsed;
  }
  for (const [id, win] of Object.entries(KNOWN_WINDOWS)) {
    if (map[id] == null) map[id] = win;
  }
  return map;
}

const CLOUD_CONTEXT_MAP = buildCloudContextMap();

/**
 * The effective context budget for a given model, in tokens.
 *
 * - Cloud models: their real provider context window when known.
 * - Local / unknown models: the local llama.cpp `-c` floor (EFFECTIVE_CTX = 20k).
 *
 * This is what the composer dial and the agentic-tab context display show, so
 * the UI no longer misreports a 200k/1M cloud model as only 20k.
 */
export function getContextBudget(modelId: string | undefined | null): number {
  if (!modelId) return EFFECTIVE_CTX;
  return CLOUD_CONTEXT_MAP[modelId] ?? EFFECTIVE_CTX;
}
