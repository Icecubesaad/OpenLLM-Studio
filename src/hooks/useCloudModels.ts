import { useState, useEffect, useMemo } from 'react';
import { NINEROUTER_PROXY_BASE_URL } from '../lib/coding/ninerouterKey';

export interface CloudModelInfo {
  id: string;
  name: string;
  provider: 'openrouter' | 'openai' | 'claude' | 'ninerouter';
}

/** Local OpenAI-compatible proxy (9router). Single source: ninerouterKey.ts. */
export const NINEROUTER_BASE_URL = NINEROUTER_PROXY_BASE_URL;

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
    const ctrl = new AbortController();
    let cancelled = false;
    // Catalog fetches must never hang the composer: cap the whole batch.
    // Offline proxy / slow networks settle via abort → helpers return [].
    const timer = setTimeout(() => ctrl.abort(), 15000);

    const fetchAll = async () => {
      setLoading(true);
      const signal = ctrl.signal;

      const promises: Promise<void>[] = [
        fetchOpenRouterModels(signal).then((models) => {
          if (!cancelled) setOpenRouterModels(models);
        }),
        // 9router is a local proxy — always probe it, no key required.
        // Offline → [] (section stays empty, not an error).
        fetchNineRouterModels(signal).then((models) => {
          if (!cancelled) setNineRouterModels(models);
        }),
      ];

      if (openAiKey) {
        promises.push(
          fetchOpenAiModels(openAiKey, signal).then((models) => {
            if (!cancelled) setOpenAiModels(models);
          })
        );
      } else {
        if (!cancelled) setOpenAiModels([]);
      }

      if (claudeKey) {
        promises.push(
          fetchClaudeModels(claudeKey, signal).then((models) => {
            if (!cancelled) setClaudeModels(models);
          })
        );
      } else {
        if (!cancelled) setClaudeModels([]);
      }

      await Promise.allSettled(promises);
      clearTimeout(timer);
      if (!cancelled) setLoading(false);
    };

    fetchAll();

    return () => { cancelled = true; clearTimeout(timer); ctrl.abort(); };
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

async function fetchNineRouterModels(signal: AbortSignal): Promise<CloudModelInfo[]> {
  try {
    // The proxy is optional (local dev tool). When it is down, Chrome logs a
    // red ERR_CONNECTION_REFUSED for every probe — back off so the console
    // stays readable and the network sees one attempt per minute at most.
    const downUntil = nineRouterDownUntil();
    if (Date.now() < downUntil) return [];
    const res = await fetch(`${NINEROUTER_BASE_URL}/models`, { signal });
    if (!res.ok) {
      markNineRouterDown();
      return [];
    }
    const data = await res.json();
    markNineRouterUp();
    return (data.data || []).map((m: { id: string; name?: string }) => ({
      id: m.id,
      name: m.name || m.id,
      provider: 'ninerouter' as const,
    }));
  } catch {
    markNineRouterDown();
    return [];
  }
}

let nineRouterCooldownUntil = 0;
function nineRouterDownUntil(): number {
  return nineRouterCooldownUntil;
}
function markNineRouterDown(): void {
  nineRouterCooldownUntil = Date.now() + 60_000;
}
function markNineRouterUp(): void {
  nineRouterCooldownUntil = 0;
}

async function fetchOpenRouterModels(signal: AbortSignal): Promise<CloudModelInfo[]> {
  try {
    // Public catalog endpoint — no key required (key only gates inference).
    const res = await fetch('https://openrouter.ai/api/v1/models', { signal });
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

async function fetchOpenAiModels(apiKey: string, signal: AbortSignal): Promise<CloudModelInfo[]> {
  try {
    const res = await fetch('https://api.openai.com/v1/models', {
      headers: { Authorization: `Bearer ${apiKey}` },
      signal,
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

async function fetchClaudeModels(apiKey: string, signal: AbortSignal): Promise<CloudModelInfo[]> {
  try {
    const res = await fetch('https://api.anthropic.com/v1/models', {
      headers: {
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
        // The webview is a browser origin; Anthropic rejects its CORS
        // preflight (and the model list comes back empty) without this.
        'anthropic-dangerous-direct-browser-access': 'true',
      },
      signal,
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
