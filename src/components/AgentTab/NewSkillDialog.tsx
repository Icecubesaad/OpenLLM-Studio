import { useState, useCallback, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { createGlobalSkill, writeWorkspaceFile } from '../../lib/coding/tauri';

export type SkillScope = 'global' | 'project';

export interface NewSkillDialogProps {
  workspaceRoot: string;
  open: boolean;
  onClose: () => void;
  /** Default scope when the dialog opens. Browse modal prefers global. */
  defaultScope?: SkillScope;
  onCreated?: (skillId: string, scope: SkillScope) => void;
}

function slugify(input: string): string {
  return input
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
}

function buildSkillTemplate(name: string, description: string): string {
  const safeName = name.trim() || 'New Skill';
  const safeDesc = description.trim() || 'Describe what this skill teaches the agent.';
  return `---\nname: ${safeName}\ndescription: ${safeDesc}\n---\n\n# ${safeName}\n\n${safeDesc}\n\nAdd the conventions, examples, and guidance the agent should follow when this skill is active.\n`;
}

export function NewSkillDialog({
  workspaceRoot,
  open,
  onClose,
  defaultScope = 'global',
  onCreated,
}: NewSkillDialogProps) {
  const [id, setId] = useState('');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [scope, setScope] = useState<SkillScope>(defaultScope);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [success, setSuccess] = useState<string | null>(null);

  const reset = useCallback(() => {
    setId('');
    setName('');
    setDescription('');
    setScope(defaultScope);
    setError(null);
    setBusy(false);
    setSuccess(null);
  }, [defaultScope]);

  useEffect(() => {
    if (open) {
      setId('');
      setName('');
      setDescription('');
      setScope(defaultScope);
      setError(null);
      setBusy(false);
      setSuccess(null);
    }
  }, [open, defaultScope]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) {
        reset();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, busy, onClose, reset]);

  const handleCreate = async () => {
    const skillId = slugify(id || name);
    if (!skillId) {
      setError('Enter a skill id or name (letters/numbers).');
      return;
    }
    if (scope === 'project' && !workspaceRoot?.trim()) {
      setError('Open a project first to create a project skill, or choose Global.');
      return;
    }
    setBusy(true);
    setError(null);
    setSuccess(null);
    try {
      const body = buildSkillTemplate(name || skillId, description);
      if (scope === 'global') {
        await createGlobalSkill(skillId, name || skillId, description, body);
      } else {
        const skillPath = `.openllm/skills/${skillId}/SKILL.md`;
        await writeWorkspaceFile(skillPath, body, workspaceRoot);
      }
      const where =
        scope === 'global'
          ? 'global skills library'
          : 'this project (.openllm/skills)';
      setSuccess(`Skill "${skillId}" created in ${where}. You can say: use the ${skillId} skill to …`);
      onCreated?.(skillId, scope);
      // Brief success state so the user sees confirmation, then close.
      window.setTimeout(() => {
        reset();
        onClose();
      }, 1400);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg || 'Failed to create skill');
      setBusy(false);
    }
  };

  if (!open) return null;
  if (typeof document === 'undefined') return null;

  return createPortal(
    <div
      className="fixed inset-0 z-[200] flex items-center justify-center bg-black/55 p-4"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !busy) {
          reset();
          onClose();
        }
      }}
    >
      <div
        className="w-[480px] max-w-[92vw] flex flex-col rounded-xl border border-[rgba(250,249,245,0.08)] bg-[#1a1a18] shadow-2xl overflow-hidden"
        role="dialog"
        aria-modal="true"
        aria-labelledby="new-skill-title"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-4 h-[46px] border-b border-[rgba(250,249,245,0.06)] flex-shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <span id="new-skill-title" className="text-[13px] font-medium text-[#faf9f5]">
              New skill
            </span>
            <span className="text-[10px] text-[#6c6a64] truncate">
              {scope === 'global'
                ? 'global library (all projects)'
                : '.openllm/skills/<id>/SKILL.md'}
            </span>
          </div>
          <button
            type="button"
            onClick={() => {
              reset();
              onClose();
            }}
            className="click-scale p-1.5 rounded text-[#a09d96] hover:text-white hover:bg-[#252320] transition-colors"
            title="Close"
            aria-label="Close"
          >
            <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
              <path d="M18 6L6 18M6 6l12 12" />
            </svg>
          </button>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-3">
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => setScope('global')}
              disabled={busy}
              className={`flex-1 px-2 py-1.5 rounded-lg text-[11px] font-medium border transition-colors ${
                scope === 'global'
                  ? 'bg-[#C15F3C]/15 text-[#C15F3C] border-[#C15F3C]/30'
                  : 'bg-[rgba(250,249,245,0.04)] text-[#a09d96] border-[rgba(250,249,245,0.08)]'
              }`}
            >
              Global (recommended)
            </button>
            <button
              type="button"
              onClick={() => setScope('project')}
              disabled={busy || !workspaceRoot?.trim()}
              className={`flex-1 px-2 py-1.5 rounded-lg text-[11px] font-medium border transition-colors ${
                scope === 'project'
                  ? 'bg-[#C15F3C]/15 text-[#C15F3C] border-[#C15F3C]/30'
                  : 'bg-[rgba(250,249,245,0.04)] text-[#a09d96] border-[rgba(250,249,245,0.08)]'
              }`}
              title={!workspaceRoot?.trim() ? 'Open a project first' : undefined}
            >
              This project only
            </button>
          </div>
          <p className="text-[11px] text-[#6c6a64] leading-relaxed">
            Global skills are available in every project. Tell the agent e.g.{' '}
            <span className="text-[#C15F3C] font-mono">use the api-conventions skill to review this PR</span>.
          </p>
          <label className="block">
            <span className="text-[11px] text-[#6c6a64]">Skill id (slug)</span>
            <input
              type="text"
              value={id}
              onChange={(e) => setId(e.target.value)}
              placeholder="e.g. api-conventions"
              autoFocus
              disabled={busy || !!success}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  void handleCreate();
                }
              }}
              className="mt-1 w-full px-2 py-1.5 rounded-lg bg-[#1a1a19] border border-[rgba(250,249,245,0.08)] text-[12px] text-[#e8e4dc] outline-none focus:border-[#C15F3C] disabled:opacity-60"
            />
          </label>
          <label className="block">
            <span className="text-[11px] text-[#6c6a64]">Display name</span>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. API Conventions"
              disabled={busy || !!success}
              className="mt-1 w-full px-2 py-1.5 rounded-lg bg-[#1a1a19] border border-[rgba(250,249,245,0.08)] text-[12px] text-[#e8e4dc] outline-none focus:border-[#C15F3C] disabled:opacity-60"
            />
          </label>
          <label className="block">
            <span className="text-[11px] text-[#6c6a64]">Description</span>
            <textarea
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="What should the agent do when this skill is active?"
              rows={3}
              disabled={busy || !!success}
              className="mt-1 w-full px-2 py-1.5 rounded-lg bg-[#1a1a19] border border-[rgba(250,249,245,0.08)] text-[12px] text-[#e8e4dc] outline-none focus:border-[#C15F3C] resize-none disabled:opacity-60"
            />
          </label>
          {error && (
            <div className="px-3 py-2 rounded-md bg-[#3a1f1f] border border-[#7a3030] text-[11px] text-[#ffb4b4] font-mono break-words">
              {error}
            </div>
          )}
          {success && (
            <div className="px-3 py-2 rounded-md bg-[rgba(95,211,179,0.10)] border border-[rgba(95,211,179,0.3)] text-[11px] text-[#b4ffcd] break-words">
              {success}
            </div>
          )}
        </div>

        <div className="px-4 py-2 border-t border-[rgba(250,249,245,0.06)] flex items-center justify-end gap-2 flex-shrink-0">
          <button
            type="button"
            onClick={() => {
              reset();
              onClose();
            }}
            disabled={busy}
            className="click-scale px-3 py-1.5 rounded-lg text-[12px] font-medium bg-[rgba(250,249,245,0.06)] text-[#a09d96] hover:bg-[rgba(250,249,245,0.10)] transition-colors disabled:opacity-50"
          >
            {success ? 'Close' : 'Cancel'}
          </button>
          <button
            type="button"
            onClick={() => void handleCreate()}
            disabled={busy || !!success || (scope === 'project' && !workspaceRoot?.trim())}
            className="click-scale px-3 py-1.5 rounded-lg text-[12px] font-medium bg-[#C15F3C]/15 text-[#C15F3C] hover:bg-[#C15F3C]/25 border border-[#C15F3C]/20 disabled:opacity-50"
          >
            {busy ? 'Creating…' : success ? 'Created' : 'Create skill'}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
