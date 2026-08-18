import { detectProvider as detectCloudProvider, OPENROUTER_MODELS, CLAUDE_MODELS, OPENAI_MODELS } from './cloudModels';

export type ModelProvider = 'local' | 'openrouter' | 'openai' | 'claude';

export interface ModelOption {
  id: string;
  name?: string;
  provider: ModelProvider;
  description?: string;
}

export function detectProvider(modelId: string | null | undefined): ModelProvider {
  if (!modelId) return 'local';
  if (modelId.includes('/') || modelId.startsWith('claude') || modelId.startsWith('gpt-') || modelId.startsWith('o1-') || modelId.startsWith('o3-')) {
    return detectCloudProvider(modelId) as ModelProvider;
  }
  return 'local';
}

export function getModelDisplayName(modelId: string | null | undefined): string {
  if (!modelId) return 'Select model';
  const allModels = [...OPENROUTER_MODELS, ...CLAUDE_MODELS, ...OPENAI_MODELS];
  const found = allModels.find(m => m.id === modelId);
  if (found) return found.name;
  
  const parts = modelId.split('/');
  return parts[parts.length - 1] || modelId;
}
