import { useState, useEffect, useCallback } from 'react';
import { createPortal } from 'react-dom';
import {
  listGlobalSkills,
  addGlobalSkillToProject,
  importSkillFromPath,
  migrateLegacySkills,
  openFolderDialog,
  type GlobalSkill,
} from '../../lib/coding/tauri';
import {
  listRemoteSkills,
  installRemoteSkill,
  type RemoteSkillSummary,
} from '../../lib/coding/skillsMarketplace';

export interface SkillsBrowseDialogProps {
  workspaceRoot: string;
  open: boolean;
  onClose: () => void;
  /** Optional: called after a skill is successfully added to the project. */
  onAdded?: (skillId: string) => void;
  /** Optional: opens the "New skill" authoring dialog. */
  onNewSkill?: () => void;
  /** Bump to force-reload the global catalog (e.g. after creating a skill). */
  refreshKey?: number;
  /** Highlight this skill id after create/import. */
  highlightId?: string | null;
}

export function SkillsBrowseDialog({
  workspaceRoot,
  open,
  onClose,
  onAdded,
  onNewSkill,
  refreshKey = 0,
  highlightId = null,
}: SkillsBrowseDialogProps) {
  const [skills, setSkills] = useState<GlobalSkill[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [addedIds, setAddedIds] = useState<Set<string>>(new Set());
  const [busyId, setBusyId] = useState<string | null>(null);
  const [toast, setToast] = useState<{ kind: 'info' | 'error'; message: string } | null>(null);
  const [ghOpen, setGhOpen] = useState(false);
  const [ghRepo, setGhRepo] = useState('');
  const [ghSkills, setGhSkills] = useState<RemoteSkillSummary[] | null>(null);
  const [ghLoading, setGhLoading] = useState(false);
  const [ghError, setGhError] = useState<string | null>(null);
  const [ghInstalling, setGhInstalling] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const list = await listGlobalSkills();
      setSkills(list);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (open) {
      load();
      setAddedIds(new Set());
    }
  }, [open, load, refreshKey]);

  // Escape closes the browser, unless the New skill dialog is stacked above it
  // (that one handles its own Escape).
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || document.getElementById('new-skill-title')) return;
      onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;
  if (typeof document === 'undefined') return null;

  const showToast = (kind: 'info' | 'error', message: string) => {
    setToast({ kind, message });
    window.setTimeout(() => setToast(null), 4000);
  };

  const handleAdd = async (skill: GlobalSkill) => {
    if (busyId) return;
    setBusyId(skill.id);
    setError(null);
    try {
      const dest = await addGlobalSkillToProject(skill.id, workspaceRoot);
      setAddedIds((prev) => new Set(prev).add(skill.id));
      showToast('info', `Added "${skill.name}" to project`);
      onAdded?.(skill.id);
      void dest;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
      showToast('error', msg);
    } finally {
      setBusyId(null);
    }
  };

  const handleImport = async () => {
    try {
      const dir = await openFolderDialog();
      if (!dir) return;
      const id = await importSkillFromPath(dir);
      showToast('info', `Imported "${id}" into global skills`);
      load();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
      showToast('error', msg);
    }
  };

  const handleMigrate = async () => {
    try {
      const n = await migrateLegacySkills();
      showToast('info', n > 0 ? `Migrated ${n} legacy skill(s)` : 'No legacy skills to migrate');
      load();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
      showToast('error', msg);
    }
  };

  const ghOwnerRepo = (): { owner: string; repo: string } | null => {
    const m = /^([\w.-]+)\/([\w.-]+)$/.exec(ghRepo.trim());
    return m ? { owner: m[1], repo: m[2] } : null;
  };

  const handleGhList = async () => {
    const source = ghOwnerRepo();
    if (!source) {
      showToast('error', 'Enter a GitHub repo as owner/repo');
      return;
    }
    setGhLoading(true);
    setGhError(null);
    setGhSkills(null);
    try {
      const list = await listRemoteSkills(source);
      setGhSkills(list);
      if (list.length === 0) setGhError('No skills (SKILL.md files) found in that repo');
    } catch (err) {
      setGhError(err instanceof Error ? err.message : String(err));
    } finally {
      setGhLoading(false);
    }
  };

  const handleGhInstall = async (skill: RemoteSkillSummary) => {
    const source = ghOwnerRepo();
    if (!source) return;
    setGhInstalling(skill.name);
    try {
      const name = await installRemoteSkill(source, skill.skillPath, workspaceRoot);
      showToast('info', `Installed "${name}" into .agents/skills`);
      onAdded?.(name);
      setGhOpen(false);
      setGhRepo('');
      setGhSkills(null);
      setGhError(null);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      showToast('error', msg);
    } finally {
      setGhInstalling(null);
    }
  };

  return createPortal(
    <div className="fixed inset-0 z-[180] flex items-center justify-center bg-black/50 p-4">
      <div role="dialog" aria-modal="true" aria-label="Browse skills" className="w-[560px] max-w-[92vw] max-h-[80vh] flex flex-col rounded-xl border border-[rgba(214,228,243,0.08)] bg-[#101820] shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="flex flex-col gap-2 px-4 py-3 border-b border-[rgba(214,228,243,0.06)] flex-shrink-0">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <FilesIcon className="w-4 h-4 text-[#f7a41d] flex-shrink-0" />
              <h2 className="text-[13px] font-medium text-[#eef3f8]">Skills</h2>
              <span className="text-[10px] text-[#627181] truncate">
                {skills.length} global · project uses <span className="font-mono">.openllm/skills</span>
              </span>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="click-scale p-1.5 rounded text-[#8d9cac] hover:text-white hover:bg-[#1c2733] transition-colors flex-shrink-0"
              title="Close"
              aria-label="Close"
            >
              <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
                <path d="M18 6L6 18M6 6l12 12" />
              </svg>
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {onNewSkill && (
              <button
                type="button"
                onClick={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  onNewSkill();
                }}
                className="click-scale px-2.5 py-1.5 rounded-lg text-[11px] font-medium bg-[#f7a41d]/15 text-[#f7a41d] hover:bg-[#f7a41d]/25 border border-[#f7a41d]/20 transition-colors"
                title="Create a new project skill (.openllm/skills)"
              >
                New skill
              </button>
            )}
            <button
              type="button"
              onClick={() => void handleImport()}
              className="click-scale px-2.5 py-1.5 rounded-lg text-[11px] font-medium bg-[rgba(214,228,243,0.06)] text-[#8d9cac] hover:bg-[rgba(214,228,243,0.12)] border border-[rgba(214,228,243,0.08)] transition-colors"
              title="Import a skill folder (Claude, Hermes, or generic)"
            >
              Import folder
            </button>
            <button
              type="button"
              onClick={() => void handleMigrate()}
              className="click-scale px-2.5 py-1.5 rounded-lg text-[11px] font-medium bg-[rgba(214,228,243,0.06)] text-[#8d9cac] hover:bg-[rgba(214,228,243,0.12)] border border-[rgba(214,228,243,0.08)] transition-colors"
              title="Migrate legacy ~/.kimchi/skills into OpenLLM skills"
            >
              Migrate legacy
            </button>
            <button
              type="button"
              onClick={() => setGhOpen((o) => !o)}
              className={`click-scale px-2.5 py-1.5 rounded-lg text-[11px] font-medium transition-colors ${
                ghOpen
                  ? 'bg-[#f7a41d]/20 text-[#8d9cac] border border-[#f7a41d]/30'
                  : 'bg-[rgba(214,228,243,0.06)] text-[#8d9cac] hover:bg-[rgba(214,228,243,0.12)] border border-[rgba(214,228,243,0.08)]'
              }`}
              title="Add a skill from a GitHub repo into .agents/skills"
            >
              Add from GitHub
            </button>
          </div>
        </div>

        {/* GitHub marketplace — install skills from a repo into .agents/skills */}
        {ghOpen && (
          <div className="px-4 py-3 border-b border-[rgba(214,228,243,0.06)] bg-[rgba(214,228,243,0.02)]">
            <div className="flex items-center gap-2">
              <input
                value={ghRepo}
                onChange={(e) => setGhRepo(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void handleGhList();
                }}
                placeholder="owner/repo (e.g. juliusbrussee/caveman)"
                className="flex-1 min-w-0 px-2.5 py-1.5 rounded-lg bg-[#0b1118] border border-[rgba(214,228,243,0.10)] text-[12px] text-[#d6dfe9] placeholder-[#627181] outline-none focus:border-[#f7a41d]/50"
                aria-label="GitHub repo"
              />
              <button
                type="button"
                onClick={() => void handleGhList()}
                disabled={ghLoading}
                className="click-scale px-3 py-1.5 rounded-lg text-[11px] font-medium bg-[#f7a41d]/15 text-[#f7a41d] hover:bg-[#f7a41d]/25 border border-[#f7a41d]/20 transition-colors disabled:opacity-50"
              >
                {ghLoading ? 'Listing…' : 'List skills'}
              </button>
            </div>
            {ghError && (
              <div className="mt-2 px-3 py-2 rounded-md bg-[#3a1f1f] border border-[#7a3030] text-[11px] text-[#ffb4b4] font-mono break-words">
                {ghError}
              </div>
            )}
            {ghSkills && ghSkills.length > 0 && (
              <ul className="mt-2 space-y-1 max-h-40 overflow-y-auto">
                {ghSkills.map((skill) => (
                  <li key={skill.skillPath} className="flex items-center justify-between gap-2 px-2 py-1.5 rounded-md bg-[rgba(214,228,243,0.03)] border border-[rgba(214,228,243,0.05)]">
                    <span className="text-[12px] text-[#d6dfe9] font-mono truncate">{skill.name}</span>
                    <span className="text-[10px] text-[#627181] font-mono truncate max-w-[45%]">{skill.skillPath}</span>
                    <button
                      type="button"
                      onClick={() => void handleGhInstall(skill)}
                      disabled={ghInstalling === skill.name}
                      className="click-scale px-2 py-1 rounded-md text-[10px] font-medium bg-[rgba(122,192,144,0.15)] text-[#5fd3b3] hover:bg-[rgba(122,192,144,0.25)] border border-[rgba(122,192,144,0.20)] transition-colors disabled:opacity-50 flex-shrink-0"
                    >
                      {ghInstalling === skill.name ? 'Installing…' : 'Install'}
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <p className="mt-2 text-[10px] text-[#627181]">
              Installs into <span className="font-mono">.agents/skills/&lt;name&gt;/</span> and records the source in{' '}
              <span className="font-mono">skills-lock.json</span>.
            </p>
          </div>
        )}

        {/* Body */}
        <div className="flex-1 min-h-0 overflow-y-auto p-2">
          {loading && (
            <div className="flex items-center justify-center h-32 text-[12px] text-[#627181]">
              <svg className="w-4 h-4 animate-spin mr-2" fill="none" viewBox="0 0 24 24">
                <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3" />
                <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v4a4 4 0 00-4 4H4z" />
              </svg>
              Loading skills…
            </div>
          )}

          {!loading && error && (
            <div className="mx-2 mb-2 px-3 py-2 rounded-md bg-[#3a1f1f] border border-[#7a3030] text-[11px] text-[#ffb4b4] font-mono">
              {error}
            </div>
          )}

          {!loading && !error && skills.length === 0 && (
            <div className="flex flex-col items-center justify-center h-40 px-6 text-center">
              <FilesIcon className="w-8 h-8 text-[#627181] mb-3" />
              <p className="text-[13px] text-[#627181] mb-1">No global skills found</p>
              <p className="text-[11px] text-[#627181] max-w-[300px] leading-relaxed">
                Use <span className="text-[#f7a41d] font-medium">New skill</span> to author a global skill the agent
                can use in every project, or Import folder / Migrate legacy.
              </p>
            </div>
          )}

          {!loading && (
            <ul className="space-y-1">
              {skills.map((skill) => {
                const alreadyAdded = addedIds.has(skill.id);
                const busy = busyId === skill.id;
                const highlighted = highlightId === skill.id;
                return (
                  <li
                    key={skill.id}
                    data-skill-id={skill.id}
                    className={`flex items-start gap-2 px-2 py-2 rounded-lg border transition-colors ${
                      highlighted
                        ? 'border-[#f7a41d]/40 bg-[rgba(247,164,29,0.10)]'
                        : 'border-[rgba(214,228,243,0.05)] bg-[rgba(214,228,243,0.02)]'
                    }`}
                  >
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="text-[12px] font-medium text-[#d6dfe9] truncate">
                          {skill.name}
                        </span>
                        {highlighted && (
                          <span className="text-[11px] px-1.5 py-0.5 rounded-full bg-[rgba(122,192,144,0.15)] text-[#5fd3b3] font-medium">
                            just created
                          </span>
                        )}
                        {skill.category ? (
                          <span className="text-[11px] px-1.5 py-0.5 rounded-full bg-[rgba(122,192,144,0.10)] text-[#5fd3b3] font-medium">
                            {skill.category}
                          </span>
                        ) : (
                          <span className="text-[11px] px-1.5 py-0.5 rounded-full bg-[rgba(247,164,29,0.10)] text-[#f7a41d] font-medium">
                            global
                          </span>
                        )}
                      </div>
                      <p className="text-[11px] text-[#627181] leading-[1.4] mt-0.5 line-clamp-2">
                        {skill.description || skill.id}
                      </p>
                      {highlighted && (
                        <p className="text-[10px] text-[#5fd3b3] mt-1 font-mono">
                          Prompt: use the {skill.id} skill to …
                        </p>
                      )}
                    </div>
                    <button
                      type="button"
                      disabled={alreadyAdded || busy}
                      onClick={() => handleAdd(skill)}
                      className={`click-scale flex-shrink-0 flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-medium transition-all ${
                        alreadyAdded
                          ? 'bg-[#5fd3b3]/15 text-[#5fd3b3] cursor-default'
                          : busy
                          ? 'bg-[rgba(214,228,243,0.06)] text-[#627181] cursor-wait'
                          : 'bg-[#f7a41d]/15 text-[#f7a41d] hover:bg-[#f7a41d]/25 border border-[#f7a41d]/20'
                      }`}
                      title={alreadyAdded ? 'Already added' : 'Add to project'}
                    >
                      {alreadyAdded ? (
                        <>
                          <CheckIcon className="w-3 h-3" /> Added
                        </>
                      ) : busy ? (
                        'Adding…'
                      ) : (
                        'Add to project'
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        {/* Footer */}
        <div className="px-4 py-2 border-t border-[rgba(214,228,243,0.06)] flex items-center justify-between flex-shrink-0">
          <span className="text-[10px] text-[#627181]">
            Copies <span className="font-mono">SKILL.md</span> + docs into your project
          </span>
          <button
            type="button"
            onClick={onClose}
            className="click-scale px-3 py-1.5 rounded-lg text-[12px] font-medium bg-[rgba(214,228,243,0.06)] text-[#8d9cac] hover:bg-[rgba(214,228,243,0.10)] transition-colors"
          >
            Done
          </button>
        </div>

        {toast && (
          <div
            className={`absolute bottom-4 left-1/2 -translate-x-1/2 px-4 py-2 rounded-md shadow-2xl border text-[12px] font-mono z-50 ${
              toast.kind === 'error'
                ? 'bg-[#3a1f1f] border-[#7a3030] text-[#ffb4b4]'
                : 'bg-[rgba(95,211,179,0.10)] border-[rgba(95,211,179,0.3)] text-[#a8e0cf]'
            }`}
            role="status"
          >
            {toast.message}
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}

function FilesIcon({ className = 'w-4 h-4' }: { className?: string }) {
  return (
    <svg className={className} fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.5}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M3 7a2 2 0 012-2h4l2 2h8a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2V7z" />
    </svg>
  );
}

function CheckIcon({ className = 'w-3 h-3' }: { className?: string }) {
  return (
    <svg className={className} fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={3}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
    </svg>
  );
}
