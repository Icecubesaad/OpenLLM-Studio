import { useEffect, useState } from 'react';
import { listWorkspaceFiles, readWorkspaceFile } from '../../lib/coding/tauri';

export interface Skill {
  id: string;
  name: string;
  description: string;
  source: 'vendor' | 'project';
}

interface SkillsPanelProps {
  workspaceRoot: string;
  selectedIds: string[];
  onToggleSkill?: (id: string) => void;
}

const VENDOR_SKILLS_DIR = '/usr/local/share/kimchi/vendor/superpowers/skills';
const PROJECT_SKILLS_DIR = '.kimchi/skills';

export function SkillsPanel({ workspaceRoot, selectedIds, onToggleSkill }: SkillsPanelProps) {
  const [skills, setSkills] = useState<Skill[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setSkills([]);

    async function load() {
      try {
        const [vendorSkills, projectSkills] = await Promise.all([
          loadVendorSkills(),
          loadProjectSkills(workspaceRoot),
        ]);
        if (cancelled) return;

        const byId = new Map<string, Skill>();
        [...vendorSkills, ...projectSkills].forEach((skill) => {
          byId.set(skill.id, skill);
        });

        const sorted = Array.from(byId.values()).sort((a, b) =>
          a.name.localeCompare(b.name)
        );
        setSkills(sorted);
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
  }, [workspaceRoot]);

  if (loading) {
    return (
      <div className="flex items-center justify-center h-full text-[12px] text-[#4a4844]">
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
          <SkillsIcon className="w-5 h-5 text-[#E07070]" />
        </div>
        <p className="text-[13px] text-[#6c6a64] mb-1.5">Failed to load skills</p>
        <p className="text-[11px] text-[#4a4844] max-w-[220px]">{error}</p>
      </div>
    );
  }

  if (skills.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center h-full px-6 text-center">
        <div className="w-12 h-12 rounded-xl bg-[rgba(250,249,245,0.03)] flex items-center justify-center mb-3">
          <SkillsIcon className="w-5 h-5 text-[#4a4844]" />
        </div>
        <p className="text-[13px] text-[#6c6a64] mb-1.5">No skills found.</p>
        <p className="text-[11px] text-[#4a4844] max-w-[200px]">
          Add skill directories with a <span className="font-mono text-[#6c6a64]">SKILL.md</span> under{' '}
          <span className="font-mono text-[#6c6a64]">.kimchi/skills</span>.
        </p>
      </div>
    );
  }

  const selectedSet = new Set(selectedIds);

  return (
    <div className="h-full overflow-y-auto p-2">
      <ul className="space-y-1">
        {skills.map((skill) => {
          const isSelected = selectedSet.has(skill.id);
          return (
            <li key={skill.id}>
              <button
                type="button"
                onClick={() => onToggleSkill?.(skill.id)}
                className={`w-full flex items-start gap-2 px-2 py-2 rounded-lg text-left border transition-colors ${
                  isSelected
                    ? 'bg-[rgba(122,192,144,0.06)] border-[rgba(122,192,144,0.18)] hover:bg-[rgba(122,192,144,0.10)]'
                    : 'bg-[rgba(250,249,245,0.02)] border-[rgba(250,249,245,0.04)] hover:bg-[rgba(250,249,245,0.04)]'
                }`}
                title={skill.description}
              >
                <div className="flex-shrink-0 pt-0.5">
                  <div
                    className={`w-4 h-4 rounded flex items-center justify-center border ${
                      isSelected
                        ? 'bg-[#7AC090] border-[#7AC090]'
                        : 'border-[rgba(250,249,245,0.16)] bg-[rgba(250,249,245,0.03)]'
                    }`}
                  >
                    {isSelected && (
                      <svg className="w-3 h-3 text-[#111110]" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={3}>
                        <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                      </svg>
                    )}
                  </div>
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="text-[12px] font-medium text-[#e8e4dc] truncate">
                      {skill.name}
                    </span>
                    <span
                      className={`text-[9px] px-1.5 py-0.5 rounded-full font-medium uppercase ${
                        skill.source === 'vendor'
                          ? 'bg-[rgba(122,192,144,0.10)] text-[#7AC090]'
                          : 'bg-[rgba(224,168,95,0.10)] text-[#E0A85F]'
                      }`}
                    >
                      {skill.source}
                    </span>
                  </div>
                  <p className="text-[11px] text-[#6c6a64] leading-[1.4] mt-0.5 line-clamp-2">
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

async function loadVendorSkills(): Promise<Skill[]> {
  try {
    const entries = await listWorkspaceFiles('.', VENDOR_SKILLS_DIR);
    const skills: (Skill | null)[] = await Promise.all(
      entries
        .filter((entry) => entry.type === 'directory')
        .map(async (entry): Promise<Skill | null> => {
          try {
            const content = await readWorkspaceFile(`${entry.name}/SKILL.md`, VENDOR_SKILLS_DIR);
            const frontmatter = parseSkillFrontmatter(content);
            if (!frontmatter.name) return null;
            return {
              id: frontmatter.name,
              name: frontmatter.name,
              description: frontmatter.description ?? '',
              source: 'vendor',
            };
          } catch {
            return null;
          }
        })
    );
    return skills.filter((s): s is Skill => s !== null);
  } catch {
    return [];
  }
}

async function loadProjectSkills(workspaceRoot: string): Promise<Skill[]> {
  try {
    const entries = await listWorkspaceFiles(PROJECT_SKILLS_DIR, workspaceRoot);
    const skills: (Skill | null)[] = await Promise.all(
      entries
        .filter((entry) => entry.type === 'directory')
        .map(async (entry): Promise<Skill | null> => {
          try {
            const content = await readWorkspaceFile(
              `${PROJECT_SKILLS_DIR}/${entry.name}/SKILL.md`,
              workspaceRoot
            );
            const frontmatter = parseSkillFrontmatter(content);
            if (!frontmatter.name) return null;
            return {
              id: frontmatter.name,
              name: frontmatter.name,
              description: frontmatter.description ?? '',
              source: 'project',
            };
          } catch {
            return null;
          }
        })
    );
    return skills.filter((s): s is Skill => s !== null);
  } catch {
    return [];
  }
}

export function parseSkillFrontmatter(content: string): { name?: string; description?: string } {
  const match = content.match(/^---\n([\s\S]*?)\n---/);
  if (!match) return {};

  const lines = match[1].split('\n');
  const result: Record<string, string> = {};

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const separatorIndex = line.indexOf(':');
    if (separatorIndex === -1) continue;

    const key = line.slice(0, separatorIndex).trim();
    let value = line.slice(separatorIndex + 1).trim();

    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }

    result[key] = value;
  }

  return {
    name: result.name,
    description: result.description,
  };
}

export function SkillsIcon({ className = 'w-4 h-4' }: { className?: string }) {
  return (
    <svg className={className} fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.5}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M12 14l9-5-9-5-9 5 9 5z" />
      <path strokeLinecap="round" strokeLinejoin="round" d="M12 14l6.16-3.422a12.083 12.083 0 01.665 6.479A11.952 11.952 0 0012 20.055a11.952 11.952 0 00-6.824-2.998 12.078 12.078 0 01.665-6.479L12 14z" />
    </svg>
  );
}
