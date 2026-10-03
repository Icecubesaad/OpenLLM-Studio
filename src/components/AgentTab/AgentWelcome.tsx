import type { ReactNode } from 'react';
import { AgentIdentity } from './AgentIdentity';

const STARTER_PROMPTS = [
  'Explain how this project is organised and how to run it',
  'Review my uncommitted changes and point out problems',
  'Add tests for the module with the least coverage',
];

interface AgentWelcomeProps {
  projectName: string;
  hasModels: boolean;
  modelsLoading?: boolean;
  onPickPrompt: (text: string) => void;
  /** The (possibly disabled) composer; it stays mounted so its handlers keep working. */
  composer: ReactNode;
}

/** First-run state for an open project with no conversation yet: one clear action per situation. */
export function AgentWelcome({ projectName, hasModels, modelsLoading, onPickPrompt, composer }: AgentWelcomeProps) {
  const needsModel = !hasModels && !modelsLoading;
  return (
    <div className="absolute inset-0 overflow-y-auto" data-testid="agent-welcome">
      <div className="mx-auto flex min-h-full w-full max-w-[800px] flex-col justify-center px-4 py-10">
        <AgentIdentity status="idle" size={64} />
        <h1 className="mt-4 font-display text-[32px] font-semibold leading-[1.1] tracking-[-0.03em] text-[#eef3f8]">
          {needsModel ? 'Add a model to get started' : 'What should the agent work on?'}
        </h1>
        <p className="mt-2 max-w-[560px] text-[14px] leading-relaxed text-[#8d9cac]">
          {needsModel ? (
            'The agent needs a model to think with. Download an open model to run it on this machine, or connect an API key to use a hosted one.'
          ) : (
            <>
              It works inside <span className="font-mono text-[13px] text-[#d6dfe9]">{projectName}</span> on this machine and asks before it runs anything risky.
            </>
          )}
        </p>

        {needsModel && (
          <div className="mt-5 flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={() => window.dispatchEvent(new CustomEvent('navigate-to-library'))}
              className="rounded-[10px] bg-[#f7a41d] px-4 py-2 text-[13px] font-medium text-[#1b1203] transition-colors hover:bg-[#e0920f] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#f7a41d]"
            >
              Add a model
            </button>
            <button
              type="button"
              onClick={() => window.dispatchEvent(new CustomEvent('navigate-to-settings'))}
              className="rounded-[10px] border border-[rgba(214,228,243,0.12)] px-4 py-2 text-[13px] font-medium text-[#d6dfe9] transition-colors hover:bg-[rgba(214,228,243,0.06)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#f7a41d]"
            >
              Connect an API key
            </button>
          </div>
        )}

        <div className="mt-6">{composer}</div>

        {hasModels && (
          <ul className="mt-6 divide-y divide-[rgba(214,228,243,0.07)] border-y border-[rgba(214,228,243,0.07)]">
            {STARTER_PROMPTS.map((prompt) => (
              <li key={prompt}>
                <button
                  type="button"
                  onClick={() => onPickPrompt(prompt)}
                  className="w-full px-1 py-2.5 text-left text-[13px] text-[#8d9cac] transition-colors hover:bg-[rgba(214,228,243,0.04)] hover:text-[#eef3f8] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#f7a41d]"
                >
                  {prompt}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
