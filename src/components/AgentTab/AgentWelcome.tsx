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

function SparkIcon() {
  return (
    <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.75} aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" d="M12 3v4m0 10v4M3 12h4m10 0h4M6.3 6.3l2.4 2.4m6.6 6.6l2.4 2.4m0-11.4l-2.4 2.4m-6.6 6.6l-2.4 2.4" />
    </svg>
  );
}

/** First-run state for an open project with no conversation yet: one clear action per situation. */
export function AgentWelcome({ projectName, hasModels, modelsLoading, onPickPrompt, composer }: AgentWelcomeProps) {
  const needsModel = !hasModels && !modelsLoading;
  return (
    <div className="glow-hero absolute inset-0 overflow-y-auto" data-testid="agent-welcome">
      <div className="relative z-[1] mx-auto flex min-h-full w-full max-w-[780px] flex-col justify-center px-6 py-10">
        <div className="flex items-center gap-4">
          <span className="flex h-[76px] w-[76px] shrink-0 items-center justify-center rounded-full bg-[radial-gradient(closest-side,rgba(193,95,60,0.26),rgba(193,95,60,0.05)_72%,transparent)]">
            <AgentIdentity status="idle" size={64} />
          </span>
          <div className="min-w-0">
            <h1 className="font-display text-[36px] font-semibold leading-[1.1] tracking-[-0.02em] text-[#faf9f5]">
              {needsModel ? 'Add a model to get started' : 'What should the agent work on?'}
            </h1>
          </div>
        </div>
        <p className="mt-3 max-w-[600px] text-[15px] leading-[1.65] text-[#a09d96]">
          {needsModel ? (
            'The agent needs a model to think with. Download an open model to run it on this machine, or connect an API key to use a hosted one.'
          ) : (
            <>
              It works inside <span className="rounded-md bg-[rgba(250,249,245,0.07)] px-1.5 py-0.5 font-mono text-[13px] text-[#e8e4dc]">{projectName}</span> on this machine and asks before it runs anything risky.
            </>
          )}
        </p>

        {needsModel && (
          <div className="panel-warm mt-6 flex flex-wrap items-center gap-3 p-4">
            <button
              type="button"
              onClick={() => window.dispatchEvent(new CustomEvent('navigate-to-library'))}
              className="btn-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#C15F3C]"
            >
              Add a model
            </button>
            <button
              type="button"
              onClick={() => window.dispatchEvent(new CustomEvent('navigate-to-settings'))}
              className="btn-secondary focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#C15F3C]"
            >
              Connect an API key
            </button>
          </div>
        )}

        <div className="mt-7">{composer}</div>

        {hasModels && (
          <ul className="mt-6 grid gap-2.5" aria-label="Starter prompts">
            {STARTER_PROMPTS.map((prompt) => (
              <li key={prompt}>
                <button
                  type="button"
                  onClick={() => onPickPrompt(prompt)}
                  className="panel-quiet group flex w-full items-center gap-3 px-3.5 py-3 text-left text-[14px] text-[#c0bdb6] transition-colors hover:border-[rgba(193,95,60,0.3)] hover:bg-[rgba(193,95,60,0.09)] hover:text-[#faf9f5] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#C15F3C]"
                >
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[10px] bg-[rgba(250,249,245,0.06)] text-[#D47A5A] transition-colors group-hover:bg-[rgba(193,95,60,0.2)]">
                    <SparkIcon />
                  </span>
                  <span className="min-w-0 flex-1">{prompt}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
