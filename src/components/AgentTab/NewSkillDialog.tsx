import { useState, useCallback, useEffect } from 'react';
import { writeWorkspaceFile } from '../../lib/coding/tauri';

export interface NewSkillDialogProps {
  workspaceRoot: string;
  open: boolean;
  onClose: () => void;
  onCreated?: (skillId: string) => void;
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

export function NewSkillDialog({ workspaceRoot, open, onClose, onCreated }: NewSkillDialogProps) {
  const [id, setId] = useState('');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const reset = useCallback(() => {
    setId('');
    setName('');
    setDescription('');
    setError(null);
    setBusy(false);
  }, []);

  // Reset form each time the dialog opens so previous draft/error state is gone.
  useEffect(() => {
    if (open) {
      setId('');
      setName('');
      setDescription('');
      setError(null);
      setBusy(false);
    }
  }, [open]);

  const handleCreate = async () => {
    if (!workspaceRoot?.trim()) {
      setError('Open a project first — skills are written under the project’s .openllm/skills folder.');
      return;
    }
    const skillId = slugify(id || name);
    if (!skillId) {
      setError('Enter a skill id or name (letters/numbers).');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      // writeWorkspaceFile creates parent dirs (.openllm/skills/<id>/) itself.
      const skillPath = `.openllm/skills/${skillId}/SKILL.md`;
      await writeWorkspaceFile(
        skillPath,
        buildSkillTemplate(name, description),
        workspaceRoot,
      );
      onCreated?.(skillId);
      reset();
      onClose();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg || 'Failed to create skill');
      setBusy(false);
    }
  };

  if (!open) return null;

  return (
    <div className="absolute inset-0 z-[60] flex items-center justify-center bg-black/50">
      <div
        className="w-[480px] max-w-[92vw] flex flex-col rounded-xl border border-[rgba(250,249,245,0.08)] bg-[#111110] shadow-2xl overflow-hidden"
        role="dialog"
        aria-labelledby="new-skill-title"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-4 h-[46px] border-b border-[rgba(250,249,245,0.06)] flex-shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <span id="new-skill-title" className="text-[13px] font-medium text-[#faf9f5]">
              New skill
            </span>
            <span className="text-[10px] text-[#6c6a64] truncate">
              writes to <span className="font-mono">.openllm/skills/&lt;id&gt;/SKILL.md</span>
            </span>
          </div>
          <button
            type="button"
            onClick={() => {
              reset();
              onClose();
            }}
            className="click-scale p-1.5 rounded text-[#a09d96] hover:text-white hover:bg-[#2A2A2A] transition-colors"
            title="Close"
            aria-label="Close"
          >
            <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
              <path d="M18 6L6 18M6 6l12 12" />
            </svg>
          </button>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-3">
          {!workspaceRoot?.trim() && (
            <div className="px-3 py-2 rounded-md bg-[#3a2a1a] border border-[#7a5030] text-[11px] text-[#ffd4a8]">
              No project is open. Open a project first, then create a skill.
            </div>
          )}
          <label className="block">
            <span className="text-[11px] text-[#6c6a64]">Skill id (slug)</span>
            <input
              type="text"
              value={id}
              onChange={(e) => setId(e.target.value)}
              placeholder="e.g. api-conventions"
              autoFocus
              className="mt-1 w-full px-2 py-1.5 rounded-lg bg-[#1a1a19] border border-[rgba(250,249,245,0.08)] text-[12px] text-[#e8e4dc] outline-none focus:border-[#C15F3C]"
            />
          </label>
          <label className="block">
            <span className="text-[11px] text-[#6c6a64]">Display name</span>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. API Conventions"
              className="mt-1 w-full px-2 py-1.5 rounded-lg bg-[#1a1a19] border border-[rgba(250,249,245,0.08)] text-[12px] text-[#e8e4dc] outline-none focus:border-[#C15F3C]"
            />
          </label>
          <label className="block">
            <span className="text-[11px] text-[#6c6a64]">Description</span>
            <textarea
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="What should the agent do when this skill is active?"
              rows={3}
              className="mt-1 w-full px-2 py-1.5 rounded-lg bg-[#1a1a19] border border-[rgba(250,249,245,0.08)] text-[12px] text-[#e8e4dc] outline-none focus:border-[#C15F3C] resize-none"
            />
          </label>
          {error && (
            <div className="px-3 py-2 rounded-md bg-[#3a1f1f] border border-[#7a3030] text-[11px] text-[#ffb4b4] font-mono break-words">
              {error}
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
            className="click-scale px-3 py-1.5 rounded-lg text-[12px] font-medium bg-[rgba(250,249,245,0.06)] text-[#a09d96] hover:bg-[rgba(250,249,245,0.10)] transition-colors"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => void handleCreate()}
            disabled={busy || !workspaceRoot?.trim()}
            className="click-scale px-3 py-1.5 rounded-lg text-[12px] font-medium bg-[#C15F3C]/15 text-[#C15F3C] hover:bg-[#C15F3C]/25 border border-[#C15F3C]/20 disabled:opacity-50"
          >
            {busy ? 'Creating…' : 'Create skill'}
          </button>
        </div>
      </div>
    </div>
  );
}
