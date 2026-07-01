export type ModelCapabilityTier = 'limited' | 'standard' | 'full' | 'cloud';

const CLOUD_PROVIDERS = new Set(['openai', 'anthropic', 'google']);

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
    if (hasCloudProvider(selectedModel)) return 'cloud';
    const billions = parseBillionCount(selectedModel);
    return billions !== null ? tierFromBillionCount(billions) : 'standard';
  }

  if (selectedModel && typeof selectedModel === 'object') {
    const modelRecord = selectedModel as Record<string, unknown>;

    const provider = String(modelRecord.provider ?? '');
    if (provider && CLOUD_PROVIDERS.has(provider.toLowerCase())) {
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
      if (hasCloudProvider(modelId)) return 'cloud';
      const billions = parseBillionCount(modelId);
      if (billions !== null) {
        return tierFromBillionCount(billions);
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
  ];

  const full = [
    ...standard,
    'batch_patch',
    'start_process',
    'kill_process',
    'delete_path',
    'rename_path',
    'create_directory',
    'task',
    'websearch',
    'webfetch',
  ];

  const cloud = Array.from(
    new Set([
      ...full,
      'lsp',
      'read_process_output',
      'list_processes',
      'glob',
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
