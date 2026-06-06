// A2: Cmd+K inline edit modal.
// Sends the active file's content (or just the selection) + an instruction
// to the model with a tightly-scoped system prompt that asks for a unified
// search/replace pair, then applies the result via the existing edit_file
// tool. Bypasses the agent loop — single round-trip, much faster.

import { useEffect, useRef, useState } from 'react';
import { codingAgentChat, readWorkspaceFile, writeWorkspaceFile } from '../../lib/coding/tauri';

interface InlineEditModalProps {
  workspaceRoot: string;
  filePath: string;
  selection: string; // empty string if no selection
  selectedModel: string;
  apiKey?: string | null;
  onClose: () => void;
  onApplied?: (path: string) => void;
}

const SYSTEM = `You are a precise inline code editor. The user will give you a target file (or selected snippet) and a transformation instruction. Output ONLY the new code that should replace the target. Do NOT include explanation, markdown fences, or commentary. Preserve indentation. Match the surrounding code style.`;

export function InlineEditModal({
  workspaceRoot,
  filePath,
  selection,
  selectedModel,
  apiKey,
  onClose,
  onApplied,
}: InlineEditModalProps) {
  const [instruction, setInstruction] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const apply = async () => {
    if (!instruction.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      const original = await readWorkspaceFile(filePath, workspaceRoot);
      const target = selection.trim() ? selection : original;

      const messages = [
        { role: 'system', content: SYSTEM },
        {
          role: 'user',
          content: `File: ${filePath}\n\n--- TARGET ---\n${target}\n--- END TARGET ---\n\nInstruction: ${instruction}\n\nReturn ONLY the new code that should replace the target.`,
        },
      ];

      const result = await codingAgentChat(selectedModel, messages, undefined, apiKey ?? null, null, false);
      let replacement = result.content || '';
      // Strip leading/trailing fence if the model added one despite instructions.
      replacement = replacement
        .replace(/^```[a-zA-Z0-9_-]*\n?/, '')
        .replace(/\n?```\s*$/, '')
        .trim();
      if (!replacement) {
        setError('Model returned no replacement text.');
        setBusy(false);
        return;
      }

      // If a selection was used, splice it back into the original; otherwise
      // overwrite the whole file.
      let updated: string;
      if (selection.trim()) {
        const idx = original.indexOf(selection);
        if (idx === -1) {
          setError('Original selection no longer found in file. Re-select and retry.');
          setBusy(false);
          return;
        }
        updated = original.slice(0, idx) + replacement + original.slice(idx + selection.length);
      } else {
        updated = replacement;
      }

      await writeWorkspaceFile(filePath, updated, workspaceRoot);
      onApplied?.(filePath);
      onClose();
    } catch (err) {
      setError(`Failed: ${err}`);
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 bg-black/60 flex items-start justify-center z-50 pt-[15vh]"
      onClick={onClose}
    >
      <div
        className="bg-[#1f1e1b] border border-[rgba(250,249,245,0.07)] rounded-xl p-4 w-[560px] shadow-2xl animate-rise-in"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between mb-3">
          <h3 className="text-sm font-semibold text-white">
            Edit {selection.trim() ? 'selection' : 'file'} with AI
          </h3>
          <span className="text-[10px] text-[#6c6a64] font-mono">
            {filePath.split(/[\\/]/).pop()}
          </span>
        </div>
        <textarea
          ref={inputRef}
          value={instruction}
          onChange={(e) => setInstruction(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
              e.preventDefault();
              apply();
            }
          }}
          placeholder="What should I change? (Ctrl+Enter to run)"
          className="w-full bg-[#141413] border border-[rgba(250,249,245,0.10)] text-white text-[13px] rounded-lg px-3 py-2 focus:outline-none focus:border-[#C15F3C] placeholder-[#555] resize-none"
          rows={3}
          disabled={busy}
        />
        {error && <div className="text-[11px] text-red-400 mt-2">{error}</div>}
        <div className="flex items-center justify-between mt-3">
          <span className="text-[10px] text-[#6c6a64]">
            {selection.trim() ? `${selection.length} chars selected` : 'no selection — whole file'}
          </span>
          <div className="flex gap-2">
            <button
              onClick={onClose}
              disabled={busy}
              className="click-scale px-3 py-1.5 text-[12px] rounded-lg bg-[#252320] hover:bg-[#2c2a26] text-[#e8e4dc] transition-colors disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              onClick={apply}
              disabled={busy || !instruction.trim()}
              className="click-scale px-3 py-1.5 text-[12px] rounded-lg bg-[#C15F3C] hover:bg-[#A84E2F] text-white transition-colors disabled:opacity-50"
            >
              {busy ? 'Editing…' : 'Apply'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
