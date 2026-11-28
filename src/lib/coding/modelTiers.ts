export type ModelCapabilityTier = 'limited' | 'standard' | 'full' | 'cloud';

// 9router local-proxy model ids (oc/* free tier, cl/*, b-prod/*). These are
// frontier-class cloud models behind the proxy — never "limited", even when
// the id contains :free or -lite style suffixes.
const NINEROUTER_PREFIXES = ['oc/', 'cl/', 'b-prod/'];

export function isNinerouterModel(value: string): boolean {
  const normalized = value.toLowerCase();
  return NINEROUTER_PREFIXES.some((p) => normalized.includes(p));
}

const CLOUD_PROVIDERS = new Set(['openai', 'anthropic', 'google']);

/**
 * Default subagent context floor, in tokens, used when no reliable
 * context-window metadata is available.
 */
export const DEFAULT_SUBAGENT_CTX_BUDGET = 32768;

/** Known context-window sizes (in tokens) for common model families. */
const CONTEXT_WINDOW_BY_MODEL: Record<string, number> = {
  // Anthropic Claude
  'claude-3-opus': 200000,
  'claude-3-sonnet': 200000,
  'claude-3-haiku': 200000,
  'claude-3-5-sonnet': 200000,
  'claude-3-5-haiku': 200000,
  'claude-3.5-sonnet': 200000,
  'claude-3.5-haiku': 200000,
  'claude-4': 200000,
  // OpenAI
  'gpt-4': 128000,
  'gpt-4o': 128000,
  'gpt-4o-mini': 128000,
  'gpt-3.5-turbo': 16385,
  'o1': 128000,
  'o3': 128000,
  // Google
  'gemini-1.5': 128000,
  'gemini-2': 128000,
  'gemini-pro': 128000,
  // Common local / quantized families (conservative defaults)
  'llama-3.1': 128000,
  'llama-3.2': 128000,
  'llama-3': 8192,
  'mixtral': 32768,
  'qwen2.5': 32768,
  'phi-4': 16384,
  'deepseek': 65536,
};

function normalizeModelId(modelName: string | null | undefined): string {
  return (modelName ?? '').toLowerCase().replace(/[_:/]/g, '-');
}

/**
 * Extract a context-window hint from strings like "128k", "32K",
 * or "1M" embedded in a model identifier.
 */
function parseContextWindowHint(modelName: string): number | null {
  const normalized = normalizeModelId(modelName);
  const match = normalized.match(/(\d+(?:\.\d+)?)\s*(k|m)\b/);
  if (!match) return null;
  const value = parseFloat(match[1]);
  const unit = match[2];
  if (unit === 'm') return Math.round(value * 1000000);
  return Math.round(value * 1000);
}

/**
 * Return a model-aware output cap for tool results.
 *
 * Cloud-hosted models and large-context local models (>=128K) get a
 * 30K character cap so less middle content is dropped. Smaller or
 * unknown models keep the conservative 15K default.
 */
export function getOutputCapForModel(modelName?: string): number {
  if (!modelName) return 15000;
  const normalized = normalizeModelId(modelName);
  if (hasCloudProvider(normalized)) return 30000;
  if (
    normalized.includes('claude') ||
    normalized.includes('gpt') ||
    normalized.includes('gemini')
  ) {
    return 30000;
  }
  if (getSubagentContextBudget(normalized) >= 128000) return 30000;
  return 15000;
}

/**
 * Return a model-aware context budget for subagents.
 *
 * Looks up known model families, parses explicit context-window hints
 * (e.g. "my-model-128k"), and falls back to provider heuristics for
 * cloud models. When no reliable metadata is available, returns the
 * 32K floor (`DEFAULT_SUBAGENT_CTX_BUDGET`).
 */
export function getSubagentContextBudget(modelName: string): number {
  const normalized = normalizeModelId(modelName);

  for (const [prefix, window] of Object.entries(CONTEXT_WINDOW_BY_MODEL)) {
    if (normalized.includes(prefix)) {
      return Math.max(DEFAULT_SUBAGENT_CTX_BUDGET, window);
    }
  }

  const hint = parseContextWindowHint(normalized);
  if (hint) {
    return Math.max(DEFAULT_SUBAGENT_CTX_BUDGET, hint);
  }

  if (hasCloudProvider(normalized)) {
    if (normalized.includes('claude')) return 200000;
    if (normalized.includes('gpt') || normalized.includes('o1') || normalized.includes('o3')) {
      return 128000;
    }
    if (normalized.includes('gemini')) return 128000;
  }

  return DEFAULT_SUBAGENT_CTX_BUDGET;
}

/**
 * Extract a parameter count (in billions) from strings like "7B",
 * "1.5B", or model IDs like "qwen2.5-3b-instruct".
 */
function parseBillionCount(value: string): number | null {
  const normalized = value.toLowerCase().replace(/_/g, '-');
  const match = normalized.match(/(\d+(?:\.\d+)?)\s*[b]\b/);
  if (match) {
    return parseFloat(match[1]);
  }
  // Match size or version pattern without explicit 'b' (e.g. "ling-3.0-flash-fin:free" -> 3.0)
  const numMatch = normalized.match(/(?:^|[/:_-])(?:[a-z]+-)?(\d+(?:\.\d+)?)(?:-flash|-mini|-lite|-nano|-fin|\b)/);
  if (numMatch) {
    const parsed = parseFloat(numMatch[1]);
    if (!isNaN(parsed) && parsed > 0 && parsed <= 70) {
      return parsed;
    }
  }
  return null;
}

function hasCloudProvider(value: string): boolean {
  const normalized = value.toLowerCase();
  return Array.from(CLOUD_PROVIDERS).some((provider) => {
    // Match as a standalone token/prefix: "openai:gpt-4o", "google/gemma",
    // or a plain provider slug.
    const escaped = provider.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(`(?:^|[/:_-])${escaped}(?:$|[/:_-])|^${escaped}$`);
    return regex.test(normalized);
  });
}

function tierFromBillionCount(billions: number): ModelCapabilityTier {
  if (billions <= 3) return 'limited';
  if (billions >= 7 && billions <= 14) return 'standard';
  if (billions >= 32) return 'full';
  return 'standard';
}

/**
 * Infer a capability tier for the selected model.
 *
 * Parses the parameter count from `selectedModel.parameters` (e.g. "3B")
 * or from a model identifier such as `name`, `id`, or `model`. Cloud-hosted
 * models from OpenAI, Anthropic, or Google are always classified as `cloud`.
 * Falls back to `standard` when no size can be determined.
 */
export function inferModelTier(selectedModel: unknown): ModelCapabilityTier {
  if (typeof selectedModel === 'string') {
    // 9router proxy models are full cloud models — classify before the
    // :free/-lite suffix check below, which would otherwise demote them.
    if (isNinerouterModel(selectedModel)) return 'cloud';
    if (hasCloudProvider(selectedModel)) return 'cloud';
    const billions = parseBillionCount(selectedModel);
    if (billions !== null) return tierFromBillionCount(billions);
    const norm = selectedModel.toLowerCase();
    if (norm.includes(':free') || norm.includes('flash-fin') || norm.includes('-lite') || norm.includes('-nano')) {
      return 'limited';
    }
    return 'standard';
  }

  if (selectedModel && typeof selectedModel === 'object') {
    const modelRecord = selectedModel as Record<string, unknown>;

    const provider = String(modelRecord.provider ?? '');
    if (provider && CLOUD_PROVIDERS.has(provider.toLowerCase())) {
      return 'cloud';
    }
    // 9router catalog entries carry provider: 'ninerouter' — same rule.
    if (provider && provider.toLowerCase() === 'ninerouter') {
      return 'cloud';
    }

    const parameters = modelRecord.parameters;
    if (typeof parameters === 'string') {
      const billions = parseBillionCount(parameters);
      if (billions !== null) {
        return tierFromBillionCount(billions);
      }
    }

    const modelId =
      typeof modelRecord.name === 'string'
        ? modelRecord.name
        : typeof modelRecord.id === 'string'
          ? modelRecord.id
          : typeof modelRecord.model === 'string'
            ? modelRecord.model
            : null;

    if (modelId) {
      if (isNinerouterModel(modelId)) return 'cloud';
      if (hasCloudProvider(modelId)) return 'cloud';
      const billions = parseBillionCount(modelId);
      if (billions !== null) {
        return tierFromBillionCount(billions);
      }
      const norm = modelId.toLowerCase();
      if (norm.includes(':free') || norm.includes('flash-fin') || norm.includes('-lite') || norm.includes('-nano')) {
        return 'limited';
      }
    }
  }

  return 'standard';
}

/**
 * Return the list of tool names that should be exposed for a given capability
 * tier. Smaller local models get a restricted allowlist to reduce errors.
 */
export function getToolAllowlist(tier: ModelCapabilityTier): string[] {
  const limited = [
    'read_file',
    'list_directory',
    'grep',
    'search_code',
    'apply_patch',
    'todowrite',
    'attempt_completion',
  ];

  const standard = [
    ...limited,
    'edit_file',
    'write_file',
    'run_command',
    'run_tests',
    // Code intelligence + git (read-only / low-risk)
    'search_codebase',
    'find_symbol',
    'get_callers',
    'get_callees',
    'get_implementations',
    'blast_radius',
    'git_status',
    'git_diff',
    // Subagent orchestration. Standard (7–14B) local agents must be able to
    // run the same preflight the system prompt requires: two independent
    // discovery tasks in a batch, then synthesize a plan. The derived child
    // session IDs in runBatchSubagents prevent the batch from serializing on
    // the parent mutex; model-server capacity is governed by the existing
    // batch cap (max 3), not by silently removing the capability.
    'task',
    'batch_task',
    'check_subagent',
    'list_subagents',
    'wait_tasks',
  ];

  const full = [
    ...standard,
    'batch_patch',
    'start_process',
    'kill_process',
    'monitor',
    'delete_path',
    'rename_path',
    'create_directory',
    // ── Subagent orchestration ──
    // `batch_task`, `check_subagent`, and `list_subagents` were missing from
    // every tier, so filterToolsByModel() stripped them before the model ever
    // saw them. The system prompts and the `task` tool description both tell
    // the agent that batch_task is the PREFERRED way to delegate and that
    // background subagents are polled via check_subagent — none of which was
    // callable. Parallel delegation was silently impossible on every model.
    // (`task` itself comes from the standard tier.)
    'batch_task',
    'check_subagent',
    'list_subagents',
    'wait_tasks',
    'websearch',
    'webfetch',
    'memory_store',
    'memory_recall',
    'memory_forget',
    // Git write ops + checkpoints + skill + MCP discovery
    'git_commit',
    'git_branch',
    'create_checkpoint',
    'undo_checkpoint',
    'skill',
    'search_mcp_tools',
    // glob is in the explore phase set; without it here full-tier local
    // models never receive the tool even though the runner wants to offer it.
    'glob',
  ];

  const cloud = Array.from(
    new Set([
      ...full,
      'lsp',
      'read_process_output',
      'list_processes',
      'glob',
      'memory_store',
      'memory_recall',
      'memory_forget',
    ])
  );

  switch (tier) {
    case 'limited':
      return limited;
    case 'standard':
      return standard;
    case 'full':
      return full;
    case 'cloud':
      return cloud;
    default:
      return standard;
  }
}

/**
 * Filter an array of tool definitions down to the tools allowed for the
 * selected model. Each tool is expected to have `function.name`.
 */
export function filterToolsByModel<T extends { function: { name: string } }>(
  tools: T[],
  selectedModel: unknown
): T[] {
  const tier = inferModelTier(selectedModel);
  const allowed = new Set(getToolAllowlist(tier));
  return tools.filter((tool) => allowed.has(tool.function.name));
}
