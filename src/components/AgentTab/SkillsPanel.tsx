import { useEffect, useState } from 'react';
import { discoverSkills, type Skill as DiscoveredSkill } from '../../lib/coding/skills';
import { listWorkspaceFiles } from '../../lib/coding/tauri';

export interface Skill {
  id: string;
  name: string;
  description: string;
  source: 'vendor' | 'project';
}

interface SkillsPanelProps {
  workspaceRoot: string;
  /** Skill ids the user has turned OFF. All other discovered skills are active. */
  disabledIds: string[];
  onToggleSkill?: (id: string) => void;
  /** Bump this (e.g. after creating/adding/importing a skill) to force a
   *  re-discovery. Without it, the panel only refreshes when `workspaceRoot`
   *  changes — so a skill created in the same workspace would be invisible. */
  refreshKey?: number;
  /** Open the global skills browser (import / create / add to project). */
  onBrowseGlobalSkills?: () => void;
  /** Open the new-skill authoring dialog. */
  onNewSkill?: () => void;
}

export function SkillsPanel({
  workspaceRoot,
  disabledIds,
  onToggleSkill,
  refreshKey,
  onBrowseGlobalSkills,
  onNewSkill,
}: SkillsPanelProps) {
  const [skills, setSkills] = useState<Skill[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [hasLegacySkills, setHasLegacySkills] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setSkills([]);
    setHasLegacySkills(false);

    async function load() {
      try {
        const discovered = await discoverSkills({ workspaceRoot });
        if (cancelled) return;

        const sorted = discovered
          .map((s: DiscoveredSkill) => ({
            id: s.id,
            name: s.name,
            description: s.description,
            source: 'project' as const,
          }))
          .sort((a, b) => a.name.localeCompare(b.name));
        setSkills(sorted);

        // S0 migration notice: if the user still has the old .kimchi/skills
        // layout and nothing was discovered under .openllm/skills, surface it.
        try {
          const legacy = await listWorkspaceFiles('.kimchi/skills', workspaceRoot);
          if (!cancelled) {
            setHasLegacySkills(legacy.length > 0 && sorted.length === 0);
          }
        } catch {
          if (!cancelled) setHasLegacySkills(false);
        }
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : String(err));
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    }

    load();
    return () => {
      cancelled = true;
    };
  }, [workspaceRoot, refreshKey, reloadKey]);

  if (loading) {
    return (
      <div className="flex items-center justify-center h-full text-[12px] text-[#627181]">
        <div className="flex items-center gap-2">
          <svg className="w-4 h-4 animate-spin" fill="none" viewBox="0 0 24 24">
            <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3" />
            <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v4a4 4 0 00-4 4H4z" />
          </svg>
          Loading skills…
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex flex-col items-center justify-center h-full px-6 text-center">
        <div className="w-12 h-12 rounded-xl bg-[rgba(224,112,112,0.06)] flex items-center justify-center mb-3">
          <SkillsIcon className="w-5 h-5 text-[#e07070]" />
        </div>
        <p className="text-[13px] text-[#8d9cac] mb-1.5">Failed to load skills</p>
        <p className="text-[11px] text-[#627181] max-w-[220px] break-words">{error}</p>
        <button
          type="button"
          onClick={() => setReloadKey((key) => key + 1)}
          className="mt-3 px-3 py-1.5 rounded-lg bg-[rgba(214,228,243,0.06)] text-[11px] font-medium text-[#8d9cac] hover:text-[#eef3f8] hover:bg-[rgba(214,228,243,0.1)] transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#f7a41d]"
        >
          Retry
        </button>
      </div>
    );
  }

  if (skills.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center h-full px-6 text-center">
        <div className="w-12 h-12 rounded-xl bg-[rgba(214,228,243,0.03)] flex items-center justify-center mb-3">
          <SkillsIcon className="w-5 h-5 text-[#627181]" />
        </div>
        <p className="text-[13px] text-[#627181] mb-1.5">No skills in this project.</p>
        <p className="text-[11px] text-[#627181] max-w-[220px] mb-3">
          Create or import global skills, then add them to the project. Prompt with{' '}
          <span className="font-mono text-[#627181]">use the skill-id skill to…</span>
        </p>
        <div className="flex flex-col gap-1.5 w-full max-w-[200px]">
          {onBrowseGlobalSkills && (
            <button
              type="button"
              onClick={onBrowseGlobalSkills}
              className="px-3 py-1.5 rounded-[10px] text-[12px] font-medium bg-[#f7a41d] text-[#1b1203] hover:bg-[#e0920f] transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#f7a41d]"
            >
              Browse skills
            </button>
          )}
          {onNewSkill && (
            <button
              type="button"
              onClick={onNewSkill}
              className="px-3 py-1.5 rounded-[10px] text-[12px] font-medium text-[#d6dfe9] border border-[rgba(214,228,243,0.12)] hover:bg-[rgba(214,228,243,0.06)] transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#f7a41d]"
            >
              New skill
            </button>
          )}
        </div>
      </div>
    );
  }

  const selectedSet = new Set(disabledIds);

  return (
    <div className="h-full overflow-y-auto p-2">
      {(onBrowseGlobalSkills || onNewSkill) && (
        <div className="flex gap-1.5 mb-2 px-1">
          {onBrowseGlobalSkills && (
            <button
              type="button"
              onClick={onBrowseGlobalSkills}
              className="flex-1 px-2 py-1 rounded-md text-[10px] font-medium bg-[rgba(214,228,243,0.05)] text-[#8d9cac] border border-[rgba(214,228,243,0.08)] hover:text-[#d6dfe9]"
            >
              Import / browse
            </button>
          )}
          {onNewSkill && (
            <button
              type="button"
              onClick={onNewSkill}
              className="flex-1 px-2 py-1 rounded-md text-[10px] font-medium bg-[#f7a41d]/12 text-[#f7a41d] border border-[#f7a41d]/20"
            >
              + New
            </button>
          )}
        </div>
      )}
      {hasLegacySkills && (
        <div className="px-2 py-1.5 mb-1 text-[11px] text-[#E0A85F] bg-[rgba(224,168,95,0.08)] rounded-lg leading-[1.4]">
          Found skills in the old <span className="font-mono">.kimchi/skills</span>. Move them to{' '}
          <span className="font-mono">.openllm/skills</span> to use them.
        </div>
      )}
      <ul className="space-y-1">
        {skills.map((skill) => {
          const isSelected = selectedSet.has(skill.id);
          return (
            <li key={skill.id}>
              <button
                type="button"
                onClick={() => onToggleSkill?.(skill.id)}
                aria-pressed={!isSelected}
                aria-label={`${isSelected ? 'Enable' : 'Disable'} skill ${skill.name}`}
                className={`w-full flex items-start gap-2 px-2 py-2 rounded-lg text-left border transition-colors ${
                  isSelected
                    ? 'bg-[rgba(224,112,112,0.06)] border-[rgba(224,112,112,0.18)] hover:bg-[rgba(224,112,112,0.10)]'
                    : 'bg-[rgba(122,192,144,0.06)] border-[rgba(122,192,144,0.18)] hover:bg-[rgba(122,192,144,0.10)]'
                }`}
                title={skill.description}
              >
                <div className="flex-shrink-0 pt-0.5">
                  <div
                    className={`w-4 h-4 rounded flex items-center justify-center border ${
                      isSelected
                        ? 'bg-[#e07070] border-[#e07070]'
                        : 'bg-[#5fd3b3] border-[#5fd3b3]'
                    }`}
                  >
                    {isSelected ? (
                      <svg className="w-3 h-3 text-[#101820]" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={3}>
                        <path strokeLinecap="round" strokeLinejoin="round" d="M6 6l12 12M18 6L6 18" />
                      </svg>
                    ) : (
                      <svg className="w-3 h-3 text-[#101820]" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={3}>
                        <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                      </svg>
                    )}
                  </div>
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className={`text-[12px] font-medium truncate ${
                      isSelected ? 'text-[#d6dfe9] line-through decoration-[#e07070]' : 'text-[#d6dfe9]'
                    }`}>
                      {skill.name}
                    </span>
                    <span
                      className={`text-[11px] px-1.5 py-0.5 rounded-full font-medium ${
                        skill.source === 'vendor'
                          ? 'bg-[rgba(122,192,144,0.10)] text-[#5fd3b3]'
                          : 'bg-[rgba(224,168,95,0.10)] text-[#E0A85F]'
                      }`}
                    >
                      {skill.source}
                    </span>
                    <span className={`text-[11px] px-1.5 py-0.5 rounded-full font-medium ${
                      isSelected ? 'bg-[rgba(224,112,112,0.12)] text-[#e07070]' : 'bg-[rgba(122,192,144,0.10)] text-[#5fd3b3]'
                    }`}>
                      {isSelected ? 'Off' : 'On'}
                    </span>
                  </div>
                  <p className="text-[11px] text-[#627181] leading-[1.4] mt-0.5 line-clamp-2">
                    {skill.description}
                  </p>
                </div>
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export function SkillsIcon({ className = 'w-4 h-4' }: { className?: string }) {
  return (
    <svg className={className} fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.5}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M12 14l9-5-9-5-9 5 9 5z" />
      <path strokeLinecap="round" strokeLinejoin="round" d="M12 14l6.16-3.422a12.083 12.083 0 01.665 6.479A11.952 11.952 0 0012 20.055a11.952 11.952 0 00-6.824-2.998 12.078 12.078 0 01.665-6.479L12 14z" />
    </svg>
  );
}
