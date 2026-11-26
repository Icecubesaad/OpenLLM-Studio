import type { Project } from '../../lib/coding/tauri';
import { AGENT_CAPABILITIES, AGENT_STARTERS } from './AgentWelcome';

interface AgentNoProjectProps {
  onOpenFolder: () => void;
  recentProjects: Project[];
  onSelectProject: (root: string) => void;
}

const focusRing = 'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-coral';

/** Nothing open yet: the same empty-state anatomy as an open project — one
 *  statement, factual capabilities, one primary action, and four concrete
 *  starters — plus a quiet way back into recent projects. */
export function AgentNoProject({ onOpenFolder, recentProjects, onSelectProject }: AgentNoProjectProps) {
  const recent = recentProjects.slice(0, 4);
  return (
    <div className="flex min-w-0 flex-1 flex-col overflow-hidden" data-testid="agent-no-project">
      <div className="mx-auto flex h-full w-full max-w-[720px] flex-col justify-center px-6 py-10">
        <h1 className="text-[34px] font-semibold leading-[1.1] tracking-[-0.025em] text-ink">
          Open a folder to start
        </h1>
        <p className="mt-3 max-w-[62ch] text-[15px] leading-[1.6] text-ink-muted">
          The agent reads, edits and tests code in the folder you choose. Code and models stay on this machine.
        </p>

        <div className="mt-6 flex flex-wrap items-center gap-2 border-t border-canvas-hairline pt-5" aria-label="Agent capabilities">
          {AGENT_CAPABILITIES.map((capability) => (
            <span key={capability} className="rounded-[6px] border border-canvas-hairline px-2.5 py-1 text-[12.5px] font-medium text-ink-muted">
              {capability}
            </span>
          ))}
        </div>

        <div className="mt-7">
          <button
            type="button"
            onClick={onOpenFolder}
            className={`rounded-[8px] bg-coral px-5 py-2.5 text-[14px] font-semibold text-canvas transition-colors hover:bg-coral-strong ${focusRing}`}
          >
            Open folder
          </button>
        </div>

        <section className="mt-8 border-t border-canvas-hairline pt-4" aria-label="Starter prompts">
          <h2 className="mb-1 px-0.5 text-[12px] font-medium text-ink-muted">Try a task</h2>
          <p className="mb-2.5 px-0.5 text-[11.5px] text-ink-faint">Open a folder to run these.</p>
          <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {AGENT_STARTERS.map((starter) => (
              <li key={starter.prompt}>
                <button
                  type="button"
                  disabled
                  className={`flex h-full w-full cursor-not-allowed flex-col items-start gap-1 rounded-[8px] border border-canvas-hairline bg-canvas-inset px-3.5 py-3 text-left opacity-60 ${focusRing}`}
                >
                  <span className="text-[13px] font-medium text-ink-dim">{starter.title}</span>
                  <span className="text-[12px] leading-snug text-ink-dim">{starter.description}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>

        {recent.length > 0 && (
          <section className="mt-8 border-t border-canvas-hairline pt-4" aria-label="Recent projects">
            <h2 className="mb-2 px-0.5 text-[11px] font-medium text-ink-faint">Recent projects</h2>
            <ul className="grid grid-cols-1 gap-x-6 sm:grid-cols-2">
              {recent.map((project) => (
                <li key={project.workspace_root}>
                  <button
                    type="button"
                    onClick={() => onSelectProject(project.workspace_root)}
                    className={`flex w-full min-w-0 flex-col gap-0.5 rounded-[6px] px-1 py-1.5 text-left transition-colors hover:bg-canvas-elevated ${focusRing}`}
                  >
                    <span className="truncate text-[13px] font-medium text-ink">{project.name}</span>
                    <span className="truncate font-mono text-[11.5px] text-ink-faint" title={project.workspace_root}>
                      {project.workspace_root}
                    </span>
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
