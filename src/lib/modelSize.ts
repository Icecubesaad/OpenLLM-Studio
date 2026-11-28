/**
 * Estimate the VRAM (in GB) required to load/run a model.
 *
 * The estimate is intentionally rough: it first tries to parse a human-readable
 * size string (e.g. "5.4 GB", "1.9GB"), then falls back to parsing parameter
 * counts from the model id/name (e.g. "llama3.3:70b", "qwen2.5:3b").
 */
export function estimateModelVramGb(modelId: string, sizeHint?: string | number): number {
  // 1. Use an explicit numeric size hint if provided (bytes).
  if (typeof sizeHint === 'number' && sizeHint > 0) {
    return sizeHint / (1024 * 1024 * 1024);
  }

  // 2. Try to parse a size string like "5.4 GB", "1.9GB", "397 MB".
  if (typeof sizeHint === 'string') {
    const parsed = parseSizeString(sizeHint);
    if (parsed > 0) {
      return parsed;
    }
  }

  // 3. Fall back to parameter-count heuristics from the model id/name.
  const params = parseParameterCount(modelId);
  if (params > 0) {
    // Rough rule of thumb for GGUF-quantized models: ~0.8 GB per billion params.
    return params * 0.8;
  }

  // Unknown: return a conservative sentinel so callers can decide what to do.
  return 0;
}

function parseSizeString(value: string): number {
  const normalized = value.toLowerCase().replace(/\s+/g, '');
  const match = normalized.match(/^([0-9]+(?:\.[0-9]+)?)(gb|mb|tb)$/);
  if (!match) return 0;

  const amount = parseFloat(match[1]);
  const unit = match[2];

  switch (unit) {
    case 'tb':
      return amount * 1024;
    case 'gb':
      return amount;
    case 'mb':
      return amount / 1024;
    default:
      return 0;
  }
}

function parseParameterCount(modelId: string): number {
  const normalized = modelId.toLowerCase();

  // Look for patterns like "70b", "7b", "0.5b", "1.5b", "14b" anywhere in the string.
  const match = normalized.match(/(\d+(?:\.\d+)?)b/);
  if (match) {
    return parseFloat(match[1]);
  }

  // Common shorthand sizes from Ollama-style tags.
  if (normalized.includes(':0.5b') || normalized.includes('-0.5b')) return 0.5;
  if (normalized.includes(':1b') || normalized.includes('-1b')) return 1;
  if (normalized.includes(':1.5b') || normalized.includes('-1.5b')) return 1.5;
  if (normalized.includes(':2b') || normalized.includes('-2b')) return 2;
  if (normalized.includes(':3b') || normalized.includes('-3b')) return 3;
  if (normalized.includes(':7b') || normalized.includes('-7b')) return 7;
  if (normalized.includes(':8b') || normalized.includes('-8b')) return 8;
  if (normalized.includes(':9b') || normalized.includes('-9b')) return 9;
  if (normalized.includes(':14b') || normalized.includes('-14b')) return 14;
  if (normalized.includes(':22b') || normalized.includes('-22b')) return 22;
  if (normalized.includes(':70b') || normalized.includes('-70b')) return 70;

  return 0;
}

/**
 * Format a GB value for display, keeping it compact.
 */
export function formatVramGb(gb: number): string {
  if (gb >= 100) return `${gb.toFixed(0)} GB`;
  if (gb >= 10) return `${gb.toFixed(1)} GB`;
  return `${gb.toFixed(2)} GB`;
}
