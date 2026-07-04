/**
 * ModelRouter — multi-provider model routing with strategies and fallback.
 *
 * Providers register themselves with metadata and an execution callback. The
 * router picks a provider/model pair based on the request (strategy, tags,
 * budget) and falls back to the next best option if the call fails.
 */

export interface ModelInfo {
  id: string;
  name: string;
  capabilities: string[];
  /** Estimated cost per 1k input tokens in USD. */
  costPer1kInput: number;
  /** Estimated cost per 1k output tokens in USD. */
  costPer1kOutput: number;
  contextWindow: number;
}

export interface ModelProvider {
  name: string;
  models: ModelInfo[];
  /** Execute a chat/completion request. Should throw on hard failure. */
  execute(request: RoutedRequest): Promise<ModelResponse>;
  /** Optional health check. Return false to skip this provider. */
  isHealthy?(): boolean | Promise<boolean>;
}

export interface RoutedRequest {
  messages: Array<{ role: string; content: string }>;
  strategy?: RoutingStrategy;
  preferredModel?: string;
  /** Selected model passed through by the router to the provider. */
  model?: string;
  requiredCapabilities?: string[];
  maxBudgetPer1kInput?: number;
  temperature?: number;
  maxTokens?: number;
}

export interface RoutedChoice {
  provider: string;
  model: string;
  reason: string;
}

export interface ModelResponse {
  content: string;
  inputTokens: number;
  outputTokens: number;
  model: string;
  provider: string;
}

export interface TelemetryEntry {
  provider: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  estimatedCostUsd: number;
  latencyMs: number;
  success: boolean;
  error?: string;
  timestamp: string;
}

export type RoutingStrategy = 'default' | 'cost' | 'capability' | 'latency';

export class ModelRouter {
  /** Registry of provider-name -> provider implementation. */
  private providerRegistry: Map<string, ModelProvider> = new Map();
  /** Recent failure counts per provider. */
  private failureCounts: Map<string, number> = new Map();
  /** Recent call timestamps per provider for latency-based routing. */
  private recentLatencies: Map<string, number[]> = new Map();
  /** Cost telemetry log. */
  private telemetry: TelemetryEntry[] = [];
  private maxTelemetryEntries = 1000;

  registerProvider(provider: ModelProvider): void {
    this.providerRegistry.set(provider.name, provider);
  }

  unregisterProvider(name: string): void {
    this.providerRegistry.delete(name);
  }

  listProviders(): string[] {
    return Array.from(this.providerRegistry.keys());
  }

  getTelemetry(): TelemetryEntry[] {
    return this.telemetry.slice();
  }

  clearTelemetry(): void {
    this.telemetry = [];
  }

  private estimateCost(model: ModelInfo, inputTokens: number, outputTokens: number): number {
    return (inputTokens / 1000) * model.costPer1kInput + (outputTokens / 1000) * model.costPer1kOutput;
  }

  private async healthyProviders(): Promise<ModelProvider[]> {
    const providers = Array.from(this.providerRegistry.values());
    const results = await Promise.all(
      providers.map(async (p) => {
        if (p.isHealthy) {
          try {
            return (await p.isHealthy()) ? p : null;
          } catch {
            return null;
          }
        }
        return p;
      })
    );
    return results.filter((p): p is ModelProvider => p !== null);
  }

  private candidateModels(providers: ModelProvider[], request: RoutedRequest): Array<{ provider: string; model: ModelInfo }> {
    const candidates: Array<{ provider: string; model: ModelInfo }> = [];
    for (const provider of providers) {
      for (const model of provider.models) {
        if (request.maxBudgetPer1kInput !== undefined && model.costPer1kInput > request.maxBudgetPer1kInput) {
          continue;
        }
        if (request.requiredCapabilities && request.requiredCapabilities.length > 0) {
          const hasAll = request.requiredCapabilities.every((cap) => model.capabilities.includes(cap));
          if (!hasAll) continue;
        }
        candidates.push({ provider: provider.name, model });
      }
    }
    return candidates;
  }

  private scoreCandidate(
    candidate: { provider: string; model: ModelInfo },
    request: RoutedRequest,
  ): number {
    const failures = this.failureCounts.get(candidate.provider) ?? 0;
    const latencies = this.recentLatencies.get(candidate.provider) ?? [];
    const avgLatency = latencies.length > 0
      ? latencies.reduce((a, b) => a + b, 0) / latencies.length
      : 1000;

    const strategy = request.strategy ?? 'default';
    switch (strategy) {
      case 'cost':
        // Lower cost is better; penalize failures and high latency lightly.
        return 1000 - candidate.model.costPer1kInput * 100 - failures * 50 - avgLatency * 0.1;
      case 'latency':
        return 1000 - avgLatency - failures * 100;
      case 'capability':
        // Prefer models with more matching capabilities, then lower failures.
        return (request.requiredCapabilities?.length ?? 0) * 100 - failures * 50;
      case 'default':
      default:
        // Balanced: prefer low failures, then low cost, then low latency.
        return 1000 - failures * 100 - candidate.model.costPer1kInput * 10 - avgLatency * 0.05;
    }
  }

  /**
   * Pick the best provider/model for a request without executing it.
   */
  async route(request: RoutedRequest): Promise<RoutedChoice | null> {
    const providers = await this.healthyProviders();
    if (providers.length === 0) return null;

    let candidates = this.candidateModels(providers, request);
    if (candidates.length === 0) return null;

    if (request.preferredModel) {
      const preferred = candidates.find((c) => c.model.id === request.preferredModel || c.model.name === request.preferredModel);
      if (preferred) {
        return { provider: preferred.provider, model: preferred.model.id, reason: 'preferred' };
      }
    }

    candidates = candidates
      .map((c) => ({ ...c, score: this.scoreCandidate(c, request) }))
      .sort((a, b) => b.score - a.score);

    const best = candidates[0];
    return {
      provider: best.provider,
      model: best.model.id,
      reason: request.strategy ?? 'default',
    };
  }

  /**
   * Execute a request, falling back through providers on failure.
   */
  async complete(request: RoutedRequest): Promise<ModelResponse> {
    const start = Date.now();
    const errors: string[] = [];
    let lastAttempt: { provider: string; model: string } | null = null;

    const providers = await this.healthyProviders();
    let candidates = this.candidateModels(providers, request);
    if (candidates.length === 0) {
      throw new Error('No model providers available for this request.');
    }

    if (request.preferredModel) {
      const preferredIdx = candidates.findIndex((c) => c.model.id === request.preferredModel || c.model.name === request.preferredModel);
      if (preferredIdx > 0) {
        const [preferred] = candidates.splice(preferredIdx, 1);
        candidates.unshift(preferred);
      }
    }

    // Sort remaining by score.
    candidates = candidates
      .map((c) => ({ ...c, score: this.scoreCandidate(c, request) }))
      .sort((a, b) => b.score - a.score);

    for (const candidate of candidates) {
      const provider = this.providerRegistry.get(candidate.provider);
      if (!provider) continue;

      lastAttempt = { provider: candidate.provider, model: candidate.model.id };
      const attemptStart = Date.now();
      try {
        const response = await provider.execute({ ...request, model: candidate.model.id });
        const latencyMs = Date.now() - attemptStart;
        this.recordLatency(candidate.provider, latencyMs);
        // Reset failure count on success so transient errors don't permanently blacklist.
        this.failureCounts.delete(candidate.provider);
        this.recordTelemetry({
          provider: candidate.provider,
          model: candidate.model.id,
          inputTokens: response.inputTokens,
          outputTokens: response.outputTokens,
          estimatedCostUsd: this.estimateCost(candidate.model, response.inputTokens, response.outputTokens),
          latencyMs,
          success: true,
          timestamp: new Date().toISOString(),
        });
        return { ...response, provider: candidate.provider, model: response.model || candidate.model.id };
      } catch (err) {
        const latencyMs = Date.now() - attemptStart;
        this.recordLatency(candidate.provider, latencyMs);
        const message = err instanceof Error ? err.message : String(err);
        errors.push(`${candidate.provider}/${candidate.model.id}: ${message}`);
        this.failureCounts.set(candidate.provider, (this.failureCounts.get(candidate.provider) ?? 0) + 1);
        this.recordTelemetry({
          provider: candidate.provider,
          model: candidate.model.id,
          inputTokens: 0,
          outputTokens: 0,
          estimatedCostUsd: 0,
          latencyMs,
          success: false,
          error: message,
          timestamp: new Date().toISOString(),
        });
        // Continue to next candidate for fallback.
      }
    }

    throw new Error(
      `All model providers failed (${Date.now() - start}ms). Last attempt: ${lastAttempt?.provider ?? 'none'}/${lastAttempt?.model ?? 'none'}. Errors:\n${errors.join('\n')}`
    );
  }

  private recordLatency(provider: string, latencyMs: number): void {
    const list = this.recentLatencies.get(provider) ?? [];
    list.push(latencyMs);
    if (list.length > 20) list.shift();
    this.recentLatencies.set(provider, list);
  }

  private recordTelemetry(entry: TelemetryEntry): void {
    this.telemetry.push(entry);
    if (this.telemetry.length > this.maxTelemetryEntries) {
      this.telemetry.shift();
    }
  }
}

let defaultRouter: ModelRouter | null = null;

export function getDefaultModelRouter(): ModelRouter {
  if (!defaultRouter) {
    defaultRouter = new ModelRouter();
  }
  return defaultRouter;
}
