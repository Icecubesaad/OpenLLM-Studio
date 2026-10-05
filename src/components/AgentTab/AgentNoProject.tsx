import { AgentIdentity } from './AgentIdentity';
import type { Project } from '../../lib/coding/tauri';

interface AgentNoProjectProps {
  onOpenFolder: () => void;
  recentProjects: Project[];
  onSelectProject: (root: string) => void;
}

const REASSURANCES = ['Runs on this machine', 'Asks before risky commands', 'Local or hosted models'];

function FolderGlyph() {
  return (
    <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.75} aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" d="M3 7v10a2 2 0 002 2h14a2 2 0 002-2V9a2 2 0 00-2-2h-6l-2-2H5a2 2 0 00-2 2z" />
    </svg>
  );
}

/** Nothing open yet: one action (open a folder), plus a way back into recent projects. */
export function AgentNoProject({ onOpenFolder, recentProjects, onSelectProject }: AgentNoProjectProps) {
  const recent = recentProjects.slice(0, 4);
  return (
    <div className="glow-hero relative flex min-w-0 flex-1 overflow-y-auto" data-testid="agent-no-project">
      <div className="relative z-[1] mx-auto flex min-h-full w-full max-w-[600px] flex-col items-center justify-center px-6 py-12 text-center">
        <div className="relative mb-6 flex h-[112px] w-[112px] items-center justify-center rounded-full bg-[radial-gradient(closest-side,rgba(193,95,60,0.28),rgba(193,95,60,0.06)_70%,transparent)]">
          <AgentIdentity status="idle" size={96} />
        </div>
        <h1 className="font-display text-[40px] font-semibold leading-[1.08] tracking-[-0.02em] text-[#faf9f5]">
          Open a folder to start
        </h1>
        <p className="mt-3 max-w-[460px] text-[15px] leading-[1.65] text-[#a09d96]">
          The agent reads, edits and tests code inside the folder you choose. Your code and your models stay on this machine.
        </p>
        <button
          type="button"
          onClick={onOpenFolder}
          className="btn-primary mt-7 !px-6 !py-3 !text-[14.5px] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#C15F3C]"
        >
          <FolderGlyph />
          Open folder
        </button>
        <ul className="mt-5 flex flex-wrap items-center justify-center gap-2" aria-label="What to expect">
          {REASSURANCES.map((label) => (
            <li key={label} className="chip">
              {label}
            </li>
          ))}
        </ul>

        {recent.length > 0 && (
          <div className="mt-10 w-full text-left">
            <h2 className="mb-2.5 px-1 text-[13px] font-semibold text-[#e8e4dc]">Recent projects</h2>
            <ul className="panel space-y-0.5 p-2">
              {recent.map((project) => (
                <li key={project.workspace_root}>
                  <button
                    type="button"
                    onClick={() => onSelectProject(project.workspace_root)}
                    className="row-soft flex w-full items-center gap-3 px-3 py-2.5 text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#C15F3C]"
                  >
                    <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[rgba(193,95,60,0.14)] text-[#D47A5A]">
                      <FolderGlyph />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[14px] font-medium text-[#faf9f5]">{project.name}</span>
                      <span className="block truncate font-mono text-[11.5px] text-[#a09d96]" title={project.workspace_root}>
                        {project.workspace_root}
                      </span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </div>
  );
}
