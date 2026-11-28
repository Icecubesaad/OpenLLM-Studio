import type { ReactNode } from 'react';

/** Shared empty-state anatomy: factual capabilities and concrete starters. */
export const AGENT_CAPABILITIES = ['Plans the work', 'Writes the code', 'Shows every diff'] as const;

export const AGENT_STARTERS = [
  {
    title: 'Understand this project',
    description: 'Map the code and how to run it.',
    prompt: 'Explain how this project is organised and how to run it',
  },
  {
    title: 'Review uncommitted work',
    description: 'Find problems in local changes.',
    prompt: 'Review my uncommitted changes and point out problems',
  },
  {
    title: 'Add missing tests',
    description: 'Cover the least-tested module.',
    prompt: 'Add tests for the module with the least coverage',
  },
  {
    title: 'Trace a request',
    description: 'Follow a request through the code.',
    prompt: 'Find the code that handles a request and explain the flow',
  },
] as const;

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
  const focusRing = 'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-coral';
  return (
    <div className="absolute inset-0 overflow-y-auto" data-testid="agent-welcome">
      <div className="mx-auto flex min-h-full w-full max-w-[720px] flex-col justify-center px-6 py-10">
        <h1 className="text-[34px] font-semibold leading-[1.1] tracking-[-0.025em] text-ink">
          {needsModel ? 'The agent needs a model' : 'What should the agent work on?'}
        </h1>
        <p className="mt-3 max-w-[62ch] text-[15px] leading-[1.6] text-ink-muted">
          {needsModel ? (
            'Download an open model to run it here, or connect an API key to use a hosted one.'
          ) : (
            <>
              It works inside <span className="font-mono text-[13px] text-ink-soft">{projectName}</span> on this
              machine and asks before it runs anything risky.
            </>
          )}
        </p>

        <div className="mt-6 flex flex-wrap items-center gap-2 border-t border-canvas-hairline pt-5" aria-label="Agent capabilities">
          {AGENT_CAPABILITIES.map((capability) => (
            <span key={capability} className="rounded-[6px] border border-canvas-hairline px-2.5 py-1 text-[12.5px] font-medium text-ink-muted">
              {capability}
            </span>
          ))}
        </div>

        {needsModel && (
          <div className="mt-7 flex flex-wrap items-center gap-x-7 gap-y-3">
            <button
              type="button"
              onClick={() => window.dispatchEvent(new CustomEvent('navigate-to-library'))}
              className={`rounded-[8px] bg-coral px-4 py-2.5 text-[13px] font-semibold text-canvas transition-colors hover:bg-coral-strong disabled:opacity-40 ${focusRing}`}
            >
              Add a model
            </button>
            <button
              type="button"
              onClick={() => window.dispatchEvent(new CustomEvent('navigate-to-settings'))}
              className={`text-[13px] text-ink-muted transition-colors hover:text-ink ${focusRing}`}
            >
              Connect an API key
            </button>
          </div>
        )}

        <div className="mt-7">{composer}</div>

        {hasModels && (
          <section className="mt-6 border-t border-canvas-hairline pt-4" aria-label="Starter prompts">
            <h2 className="mb-2.5 px-0.5 text-[11px] font-medium text-ink-faint">Try a task</h2>
            <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {AGENT_STARTERS.map((starter) => (
                <li key={starter.prompt}>
                  <button
                    type="button"
                    onClick={() => onPickPrompt(starter.prompt)}
                    className={`flex h-full w-full flex-col items-start gap-1 rounded-[8px] border border-canvas-hairline bg-canvas-surface px-3.5 py-3 text-left transition-colors hover:bg-canvas-elevated ${focusRing}`}
                  >
                    <span className="text-[13px] font-medium text-ink">{starter.title}</span>
                    <span className="text-[12px] leading-snug text-ink-muted">{starter.description}</span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </div>
  );
}
