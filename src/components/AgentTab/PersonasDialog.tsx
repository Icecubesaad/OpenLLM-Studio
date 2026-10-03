import { useEffect, useState } from 'react';
import {
  PERSONA_EMOJI_CHOICES,
  newPersonaId,
  type AgentPersona,
} from '../../lib/coding/personas';

interface PersonasDialogProps {
  open: boolean;
  personas: AgentPersona[];
  /** Persist the given list and close. */
  onSave: (personas: AgentPersona[]) => void;
  onClose: () => void;
}

/**
 * Manage dialog for Agent Personas: create / edit / delete presets.
 *
 * Edits happen on a draft copy; "Done" commits via onSave (the parent
 * persists through the save_personas command). Kept visually consistent
 * with the app's dark theme (#f7a41d accent).
 */
export function PersonasDialog({ open, personas, onSave, onClose }: PersonasDialogProps) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState<AgentPersona | null>(null);

  // Reset to list view whenever the dialog opens.
  useEffect(() => {
    if (open) {
      setEditingId(null);
      setDraft(null);
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const startCreate = () => {
    setDraft({
      id: newPersonaId(),
      name: '',
      emoji: '🤖',
      description: '',
      systemPromptExtra: '',
      createdAt: Date.now(),
    });
    setEditingId('new');
  };

  const startEdit = (persona: AgentPersona) => {
    setDraft({ ...persona });
    setEditingId(persona.id);
  };

  const commit = () => {
    if (!draft) return;
    const name = draft.name.trim();
    if (!name) return;
    const next = personas.some((p) => p.id === draft.id)
      ? personas.map((p) => (p.id === draft.id ? { ...draft, name } : p))
      : [...personas, { ...draft, name }];
    onSave(next);
    setEditingId(null);
    setDraft(null);
  };

  const remove = (id: string) => {
    const persona = personas.find((p) => p.id === id);
    if (persona && !window.confirm(`Delete persona "${persona.name}"? This cannot be undone.`)) {
      return;
    }
    onSave(personas.filter((p) => p.id !== id));
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60"
      role="dialog"
      aria-modal="true"
      aria-label="Manage personas"
      onClick={onClose}
      data-testid="personas-dialog"
    >
      <div
        className="w-[520px] max-w-[92vw] max-h-[80vh] overflow-auto bg-[#101820] border border-[rgba(214,228,243,0.10)] rounded-2xl shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-[rgba(214,228,243,0.06)]">
          <h2 className="text-[14px] font-semibold text-[#eef3f8]">Agent personas</h2>
          <button
            type="button"
            onClick={onClose}
            className="text-[#627181] hover:text-[#eef3f8] transition-colors"
            aria-label="Close personas dialog"
          >
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        {editingId === null ? (
          <div className="p-5">
            {personas.length === 0 && (
              <p className="text-[12px] text-[#627181] mb-4">
                No personas yet. A persona bundles extra system-prompt instructions, a preferred model, and skill disables into one preset.
              </p>
            )}
            <ul className="space-y-1.5">
              {personas.map((persona) => (
                <li
                  key={persona.id}
                  className="flex items-center gap-3 px-3 py-2 rounded-xl border border-[rgba(214,228,243,0.06)] hover:border-[rgba(214,228,243,0.12)] transition-colors"
                >
                  <span className="text-[16px]" aria-hidden>{persona.emoji}</span>
                  <div className="flex-1 min-w-0">
                    <div className="text-[13px] text-[#d6dfe9] truncate">{persona.name}</div>
                    {persona.description && (
                      <div className="text-[11px] text-[#627181] truncate">{persona.description}</div>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => startEdit(persona)}
                    className="px-2 py-1 text-[11px] text-[#8d9cac] hover:text-[#eef3f8] rounded-lg hover:bg-[rgba(214,228,243,0.05)] transition-colors"
                  >
                    Edit
                  </button>
                  <button
                    type="button"
                    onClick={() => remove(persona.id)}
                    className="px-2 py-1 text-[11px] text-[#e07070] hover:text-white rounded-lg hover:bg-[rgba(224,112,112,0.15)] transition-colors"
                    aria-label={`Delete persona ${persona.name}`}
                  >
                    Delete
                  </button>
                </li>
              ))}
            </ul>
            <button
              type="button"
              onClick={startCreate}
              className="mt-4 w-full py-2 text-[12px] font-medium text-[#f7a41d] border border-dashed border-[rgba(247,164,29,0.4)] hover:bg-[rgba(247,164,29,0.08)] rounded-xl transition-colors"
            >
              + New persona
            </button>
          </div>
        ) : (
          draft && (
            <div className="p-5 space-y-4">
              {/* Emoji picker */}
              <div>
                <label className="block text-[11px] font-medium text-[#8d9cac] mb-1.5">Icon</label>
                <div className="flex flex-wrap gap-1">
                  {PERSONA_EMOJI_CHOICES.map((emoji) => (
                    <button
                      key={emoji}
                      type="button"
                      onClick={() => setDraft({ ...draft, emoji })}
                      aria-label={`Choose icon ${emoji}`}
                      aria-pressed={draft.emoji === emoji}
                      className={`w-8 h-8 flex items-center justify-center rounded-lg text-[16px] transition-colors ${
                        draft.emoji === emoji
                          ? 'bg-[rgba(247,164,29,0.18)] ring-1 ring-[#f7a41d]'
                          : 'hover:bg-[rgba(214,228,243,0.05)]'
                      }`}
                    >
                      {emoji}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label htmlFor="persona-name" className="block text-[11px] font-medium text-[#8d9cac] mb-1">Name</label>
                <input
                  id="persona-name"
                  value={draft.name}
                  onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                  placeholder="e.g. Rust reviewer"
                  className="w-full px-3 py-2 text-[12px] text-[#d6dfe9] bg-[#0b1118] border border-[rgba(214,228,243,0.08)] rounded-xl focus:outline-none focus:border-[#f7a41d]"
                />
              </div>

              <div>
                <label htmlFor="persona-description" className="block text-[11px] font-medium text-[#8d9cac] mb-1">Description</label>
                <input
                  id="persona-description"
                  value={draft.description}
                  onChange={(e) => setDraft({ ...draft, description: e.target.value })}
                  placeholder="What is this persona for?"
                  className="w-full px-3 py-2 text-[12px] text-[#d6dfe9] bg-[#0b1118] border border-[rgba(214,228,243,0.08)] rounded-xl focus:outline-none focus:border-[#f7a41d]"
                />
              </div>

              <div>
                <label htmlFor="persona-prompt" className="block text-[11px] font-medium text-[#8d9cac] mb-1">
                  Extra system prompt
                </label>
                <textarea
                  id="persona-prompt"
                  value={draft.systemPromptExtra}
                  onChange={(e) => setDraft({ ...draft, systemPromptExtra: e.target.value })}
                  rows={5}
                  placeholder="Instructions appended to the agent's system prompt when this persona is active…"
                  className="w-full px-3 py-2 text-[12px] font-mono text-[#d6dfe9] bg-[#0b1118] border border-[rgba(214,228,243,0.08)] rounded-xl resize-y focus:outline-none focus:border-[#f7a41d]"
                />
              </div>

              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => { setEditingId(null); setDraft(null); }}
                  className="px-3 py-1.5 text-[12px] text-[#8d9cac] hover:text-[#eef3f8] rounded-lg hover:bg-[rgba(214,228,243,0.05)] transition-colors"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={commit}
                  disabled={!draft.name.trim()}
                  className="px-4 py-1.5 text-[12px] font-medium text-[#1b1203] bg-[#f7a41d] hover:bg-[#a94f30] disabled:opacity-40 disabled:cursor-not-allowed rounded-lg transition-colors"
                >
                  Save persona
                </button>
              </div>
            </div>
          )
        )}
      </div>
    </div>
  );
}
