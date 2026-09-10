import { useState, useEffect, useMemo } from 'react';

export interface CloudModelInfo {
  id: string;
  name: string;
  provider: 'openrouter' | 'openai' | 'claude' | 'ninerouter';
}

/** Local OpenAI-compatible proxy (9router). Override via env at build time. */
export const NINEROUTER_BASE_URL = 'http://localhost:20128/v1';

export interface CategorizedModels {
  local: string[];
  openrouter: CloudModelInfo[];
  openai: CloudModelInfo[];
  claude: CloudModelInfo[];
  ninerouter: CloudModelInfo[];
}

export function useCloudModels(
  openRouterKey: string | null,
  openAiKey: string | null,
  claudeKey: string | null,
  localModels: string[]
): { models: CategorizedModels; loading: boolean } {
  const [openRouterModels, setOpenRouterModels] = useState<CloudModelInfo[]>([]);
  const [openAiModels, setOpenAiModels] = useState<CloudModelInfo[]>([]);
  const [claudeModels, setClaudeModels] = useState<CloudModelInfo[]>([]);
  const [nineRouterModels, setNineRouterModels] = useState<CloudModelInfo[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    let cancelled = false;

    const fetchAll = async () => {
      setLoading(true);

      const promises: Promise<void>[] = [
        fetchOpenRouterModels().then((models) => {
          if (!cancelled) setOpenRouterModels(models);
        }),
        // 9router is a local proxy — always probe it, no key required.
        fetchNineRouterModels().then((models) => {
          if (!cancelled) setNineRouterModels(models);
        }),
      ];

      if (openAiKey) {
        promises.push(
          fetchOpenAiModels(openAiKey).then((models) => {
            if (!cancelled) setOpenAiModels(models);
          })
        );
      } else {
        if (!cancelled) setOpenAiModels([]);
      }

      if (claudeKey) {
        promises.push(
          fetchClaudeModels(claudeKey).then((models) => {
            if (!cancelled) setClaudeModels(models);
          })
        );
      } else {
        if (!cancelled) setClaudeModels([]);
      }

      await Promise.allSettled(promises);
      if (!cancelled) setLoading(false);
    };

    fetchAll();

    return () => { cancelled = true; };
  }, [openRouterKey, openAiKey, claudeKey]);

  // Stabilize the returned object so components like AgentTab don't re-render
  // on every parent render when the model list hasn't actually changed.
  const localModelsKey = useMemo(() => localModels.join(','), [localModels]);
  const models = useMemo(
    () => ({
      local: localModels,
      openrouter: openRouterModels,
      openai: openAiModels,
      claude: claudeModels,
      ninerouter: nineRouterModels,
    }),
    [localModelsKey, openRouterModels, openAiModels, claudeModels, nineRouterModels]
  );

  return {
    models,
    loading,
  };
}

async function fetchNineRouterModels(): Promise<CloudModelInfo[]> {
  try {
    const res = await fetch(`${NINEROUTER_BASE_URL}/models`);
    if (!res.ok) return [];
    const data = await res.json();
    return (data.data || []).map((m: { id: string; name?: string }) => ({
      id: m.id,
      name: m.name || m.id,
      provider: 'ninerouter' as const,
    }));
  } catch {
    // Proxy offline — the section just stays empty.
    return [];
  }
}

async function fetchOpenRouterModels(): Promise<CloudModelInfo[]> {
  try {
    const res = await fetch('https://openrouter.ai/api/v1/models');
    if (!res.ok) return [];
    const data = await res.json();
    return (data.data || []).map((m: { id: string; name?: string }) => ({
      id: m.id,
      name: m.name || m.id,
      provider: 'openrouter' as const,
    }));
  } catch {
    return [];
  }
}

async function fetchOpenAiModels(apiKey: string): Promise<CloudModelInfo[]> {
  try {
    const res = await fetch('https://api.openai.com/v1/models', {
      headers: { Authorization: `Bearer ${apiKey}` },
    });
    if (!res.ok) return [];
    const data = await res.json();
    return (data.data || [])
      .filter((m: { id: string }) =>
        m.id.startsWith('gpt-') || m.id.startsWith('o1-') || m.id.startsWith('o3-')
      )
      .map((m: { id: string }) => ({
        id: m.id,
        name: m.id,
        provider: 'openai' as const,
      }));
  } catch {
    return [];
  }
}

async function fetchClaudeModels(apiKey: string): Promise<CloudModelInfo[]> {
  try {
    const res = await fetch('https://api.anthropic.com/v1/models', {
      headers: {
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
      },
    });
    if (!res.ok) return [];
    const data = await res.json();
    return (data.data || []).map((m: { id: string; name?: string }) => ({
      id: m.id,
      name: m.name || m.id,
      provider: 'claude' as const,
    }));
  } catch {
    return [];
  }
}
