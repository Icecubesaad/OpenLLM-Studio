import { useState, useEffect } from 'react';
import { useAppStore } from '../store/appStore';
import { getTeamEnforcementConfig } from '../lib/tauri';
import type { TeamEnforcementConfig } from '../lib/types';

export function EnvironmentVariablesSection() {
  const {
    openRouterApiKey,
    claudeApiKey,
    openAiApiKey,
    setOpenRouterApiKey,
    setClaudeApiKey,
    setOpenAiApiKey,
  } = useAppStore();

  const [enforcementConfig, setEnforcementConfig] = useState<TeamEnforcementConfig | null>(null);

  useEffect(() => {
    let cancelled = false;
    getTeamEnforcementConfig()
      .then((config) => {
        if (!cancelled) {
          setEnforcementConfig(config);
        }
      })
      .catch(() => {
        // Leave config null on error so the UI stays usable.
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const isBlocked = enforcementConfig?.force_local_only === true;

  return (
    <div className="bg-[#1C1C1C] border border-[#2A2A2A] rounded-lg p-6 space-y-6">
      <div>
        <h2 className="text-white font-semibold text-lg mb-4">Cloud Model API Keys</h2>

        {isBlocked && (
          <div className="px-3 py-2 bg-[#C15F3C]/10 border border-[#C15F3C]/20 rounded mb-4">
            <p className="text-[#B1ADA1] text-sm">
              Cloud model API keys are disabled by your team policy (local-only mode).
            </p>
          </div>
        )}

        <div className="space-y-4">
          <div>
            <label htmlFor="openrouter-api-key" className="text-xs font-medium text-[#a09d96] block mb-2">
              OpenRouter API Key
            </label>
            <input
              id="openrouter-api-key"
              type="password"
              value={openRouterApiKey ?? ''}
              onChange={(e) => setOpenRouterApiKey(e.target.value || null)}
              disabled={isBlocked}
              placeholder="sk-or-..."
              className="w-full bg-[#1f1e1b] border border-[rgba(250,249,245,0.07)] rounded px-3 py-2 text-sm text-[#faf9f5] placeholder-[#6c6a64] disabled:opacity-50 disabled:cursor-not-allowed"
            />
          </div>

          <div>
            <label htmlFor="claude-api-key" className="text-xs font-medium text-[#a09d96] block mb-2">
              Claude API Key
            </label>
            <input
              id="claude-api-key"
              type="password"
              value={claudeApiKey ?? ''}
              onChange={(e) => setClaudeApiKey(e.target.value || null)}
              disabled={isBlocked}
              placeholder="sk-ant-..."
              className="w-full bg-[#1f1e1b] border border-[rgba(250,249,245,0.07)] rounded px-3 py-2 text-sm text-[#faf9f5] placeholder-[#6c6a64] disabled:opacity-50 disabled:cursor-not-allowed"
            />
          </div>

          <div>
            <label htmlFor="openai-api-key" className="text-xs font-medium text-[#a09d96] block mb-2">
              OpenAI API Key
            </label>
            <input
              id="openai-api-key"
              type="password"
              value={openAiApiKey ?? ''}
              onChange={(e) => setOpenAiApiKey(e.target.value || null)}
              disabled={isBlocked}
              placeholder="sk-..."
              className="w-full bg-[#1f1e1b] border border-[rgba(250,249,245,0.07)] rounded px-3 py-2 text-sm text-[#faf9f5] placeholder-[#6c6a64] disabled:opacity-50 disabled:cursor-not-allowed"
            />
          </div>
        </div>
      </div>

      <div>
        <h2 className="text-white font-semibold text-lg mb-4">Runtime Notes</h2>

        <div className="space-y-4">
          <div className="px-3 py-2 bg-[#C15F3C]/10 border border-[#C15F3C]/20 rounded">
            <p className="text-[#B1ADA1] text-sm">
              OpenLLM Studio now runs on its own embedded llama.cpp runtime. These defaults are tuned automatically for standalone desktop use.
            </p>
          </div>

          <div className="py-3 border-b border-[#2A2A2A]">
            <div className="flex justify-between items-start mb-2">
              <div className="flex-1">
                <h3 className="text-white font-medium">Parallel Slots</h3>
                <p className="text-[#B1ADA1] text-sm mt-1">
                  Request parallelism stays conservative so laptops do not thrash RAM or VRAM during active chats.
                </p>
              </div>
              <span className="text-[#C15F3C] font-mono text-sm">Auto</span>
            </div>
            <p className="text-[#B1ADA1] text-xs">
              This favors stable interactive performance over raw concurrency.
            </p>
          </div>

          <div className="py-3 border-b border-[#2A2A2A]">
            <div className="flex justify-between items-start mb-2">
              <div className="flex-1">
                <h3 className="text-white font-medium">Loaded Models</h3>
                <p className="text-[#B1ADA1] text-sm mt-1">
                  The app keeps one active model loaded at a time to avoid memory spikes when switching between conversations.
                </p>
              </div>
              <span className="text-[#C15F3C] font-mono text-sm">1</span>
            </div>
            <p className="text-[#B1ADA1] text-xs">
              This keeps the standalone experience predictable across low-memory and high-memory machines.
            </p>
          </div>

          <div className="py-3">
            <div className="flex justify-between items-start mb-2">
              <div className="flex-1">
                <h3 className="text-white font-medium">Flash Attention</h3>
                <p className="text-[#B1ADA1] text-sm mt-1">
                  Controlled via Optimization Settings. It can reduce VRAM usage with little or no quality impact.
                </p>
              </div>
              <span className="text-[#C15F3C] font-mono text-sm">Configurable</span>
            </div>
            <p className="text-[#B1ADA1] text-xs">
              Runtime changes apply the next time a model is started.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
