import { AgentIdentity } from './AgentIdentity';
import type { Project } from '../../lib/coding/tauri';

interface AgentNoProjectProps {
  onOpenFolder: () => void;
  recentProjects: Project[];
  onSelectProject: (root: string) => void;
}

/** Nothing open yet: one action (open a folder), plus a way back into recent projects. */
export function AgentNoProject({ onOpenFolder, recentProjects, onSelectProject }: AgentNoProjectProps) {
  const recent = recentProjects.slice(0, 4);
  return (
    <div className="flex flex-1 items-center overflow-y-auto" data-testid="agent-no-project">
      <div className="mx-auto w-full max-w-[560px] px-6 py-10">
        <AgentIdentity status="idle" size={64} />
        <h1 className="mt-4 font-display text-[32px] font-semibold leading-[1.1] tracking-[-0.03em] text-[#eef3f8]">
          Open a folder to start
        </h1>
        <p className="mt-2 text-[14px] leading-relaxed text-[#8d9cac]">
          The agent reads, edits and tests code inside the folder you choose. Your code and your models stay on this machine.
        </p>
        <button
          type="button"
          onClick={onOpenFolder}
          className="mt-5 rounded-[10px] bg-[#f7a41d] px-4 py-2 text-[13px] font-medium text-[#1b1203] transition-colors hover:bg-[#e0920f] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#f7a41d]"
        >
          Open folder
        </button>

        {recent.length > 0 && (
          <div className="mt-8">
            <h2 className="text-[12px] font-medium text-[#627181]">Recent projects</h2>
            <ul className="mt-2 divide-y divide-[rgba(214,228,243,0.07)] border-y border-[rgba(214,228,243,0.07)]">
              {recent.map((project) => (
                <li key={project.workspace_root}>
                  <button
                    type="button"
                    onClick={() => onSelectProject(project.workspace_root)}
                    className="flex w-full items-baseline justify-between gap-4 px-1 py-2.5 text-left transition-colors hover:bg-[rgba(214,228,243,0.04)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#f7a41d]"
                  >
                    <span className="shrink-0 text-[13px] text-[#eef3f8]">{project.name}</span>
                    <span className="min-w-0 truncate font-mono text-[11px] text-[#627181]" title={project.workspace_root}>
                      {project.workspace_root}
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
