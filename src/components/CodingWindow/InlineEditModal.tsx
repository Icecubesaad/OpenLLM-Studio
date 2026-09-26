// A2: Cmd+K inline edit modal.
// Sends the active file's content (or just the selection) + an instruction
// to the model with a tightly-scoped system prompt that asks for replacement
// code. The result stays in a reviewable diff until the user explicitly
// applies it.

import { useEffect, useRef, useState } from 'react';
import { codingAgentChat, readWorkspaceFile, writeWorkspaceFile } from '../../lib/coding/tauri';
import { DiffViewer } from './DiffViewer';

interface InlineEditModalProps {
  workspaceRoot: string;
  filePath: string;
  selection: string; // empty string if no selection
  selectedModel: string;
  apiKey?: string | null;
  /** Current unsaved editor buffer, when the file has not been saved yet. */
  currentContent?: string;
  onClose: () => void;
  onApplied?: (path: string) => void;
  /** Keep an edit against a dirty buffer in the editor instead of writing over it. */
  onContentApplied?: (path: string, content: string) => void;
}

/** Build the proposed file content without mutating the workspace. */
export function applyInlineReplacement(
  original: string,
  selection: string,
  replacement: string,
): string | null {
  if (!selection.trim()) return replacement;
  const index = original.indexOf(selection);
  if (index === -1) return null;
  return original.slice(0, index) + replacement + original.slice(index + selection.length);
}

const SYSTEM = `You are a precise inline code editor. The user will give you a target file (or selected snippet) and a transformation instruction. Output ONLY the new code that should replace the target. Do NOT include explanation, markdown fences, or commentary. Preserve indentation. Match the surrounding code style.`;

export function InlineEditModal({
  workspaceRoot,
  filePath,
  selection,
  selectedModel,
  apiKey,
  currentContent,
  onClose,
  onApplied,
  onContentApplied,
}: InlineEditModalProps) {
  const [instruction, setInstruction] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<{ original: string; updated: string } | null>(null);
  const [applied, setApplied] = useState<{ original: string; updated: string } | null>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, onClose]);

  const handleClose = () => {
    if (busy) return;
    onClose();
  };

  const generatePreview = async () => {
    if (!instruction.trim() || busy || preview || applied) return;
    setBusy(true);
    setError(null);
    try {
      const original = currentContent ?? await readWorkspaceFile(filePath, workspaceRoot);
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

      const updated = applyInlineReplacement(original, selection, replacement);
      if (updated === null) {
        setError('Original selection no longer found in file. Re-select and retry.');
        setBusy(false);
        return;
      }

      setPreview({ original, updated });
      setBusy(false);
    } catch (err) {
      setError(`Failed: ${err}`);
      setBusy(false);
    }
  };

  const confirmApply = async () => {
    if (!preview || busy) return;
    setBusy(true);
    setError(null);
    try {
      if (currentContent !== undefined) {
        if (currentContent !== preview.original) {
          setError('The unsaved editor buffer changed while this preview was open. Generate a new preview before applying.');
          setBusy(false);
          return;
        }
        onContentApplied?.(filePath, preview.updated);
      } else {
        const current = await readWorkspaceFile(filePath, workspaceRoot);
        if (current !== preview.original) {
          setError('The file changed while this preview was open. Generate a new preview before applying.');
          setBusy(false);
          return;
        }
        await writeWorkspaceFile(filePath, preview.updated, workspaceRoot);
      }
      setApplied(preview);
      setPreview(null);
      if (currentContent === undefined) onApplied?.(filePath);
      setBusy(false);
    } catch (err) {
      setError(`Failed to apply change: ${err}`);
      setBusy(false);
    }
  };

  const backToInstruction = () => {
    if (busy) return;
    setError(null);
    setPreview(null);
  };

  const undoApplied = async () => {
    if (!applied || busy) return;
    setBusy(true);
    setError(null);
    try {
      if (currentContent !== undefined) {
        if (currentContent !== applied.updated) {
          setError('The unsaved editor buffer changed after the inline edit. Undo was not applied to avoid overwriting newer work.');
          setBusy(false);
          return;
        }
        onContentApplied?.(filePath, applied.original);
      } else {
        const current = await readWorkspaceFile(filePath, workspaceRoot);
        if (current !== applied.updated) {
          setError('The file changed after the inline edit. Undo was not applied to avoid overwriting newer work.');
          setBusy(false);
          return;
        }
        await writeWorkspaceFile(filePath, applied.original, workspaceRoot);
      }
      setApplied(null);
      if (currentContent === undefined) onApplied?.(filePath);
      setBusy(false);
    } catch (err) {
      setError(`Failed to undo change: ${err}`);
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 bg-black/60 flex items-start justify-center z-50 pt-[15vh]"
      onClick={handleClose}
    >
      <div
        className="bg-[#1f1e1b] border border-[rgba(250,249,245,0.07)] rounded-xl p-4 w-[560px] shadow-2xl animate-rise-in"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between mb-3">
          <h3 className="text-sm font-semibold text-white">
            {applied ? 'Inline edit applied' : preview ? 'Review proposed inline edit' : `Edit ${selection.trim() ? 'selection' : 'file'} with AI`}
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
              generatePreview();
            }
          }}
          placeholder="What should I change? (Ctrl+Enter to run)"
          className="w-full bg-[#141413] border border-[rgba(250,249,245,0.10)] text-white text-[13px] rounded-lg px-3 py-2 focus:outline-none focus:border-[#C15F3C] placeholder-[#555] resize-none"
          rows={3}
          disabled={busy || !!preview || !!applied}
        />
        {preview && (
          <div className="mt-3 overflow-hidden rounded-lg border border-[rgba(250,249,245,0.08)]">
            <div className="border-b border-[rgba(250,249,245,0.08)] bg-[#252320] px-3 py-2 text-[11px] text-[#B1ADA1]">
              Nothing has been written yet. Review the proposed change before applying it.
            </div>
            <div className="max-h-[40vh] overflow-auto">
              <DiffViewer oldText={preview.original} newText={preview.updated} contextLines={2} />
            </div>
          </div>
        )}
        {applied && (
          <div className="mt-3 rounded-lg border border-[rgba(122,192,144,0.30)] bg-[rgba(122,192,144,0.08)] px-3 py-2 text-[11px] text-[#A8D8B8]" role="status">
            The change was applied. You can undo it while the file is unchanged.
          </div>
        )}
        {error && <div className="text-[11px] text-red-400 mt-2">{error}</div>}
        <div className="flex items-center justify-between mt-3">
          <span className="text-[10px] text-[#6c6a64]">
            {applied ? 'workspace updated' : preview ? 'review before writing' : selection.trim() ? `${selection.length} chars selected` : 'no selection — whole file'}
          </span>
          <div className="flex gap-2">
            <button
              onClick={preview ? backToInstruction : handleClose}
              disabled={busy}
              className="click-scale px-3 py-1.5 text-[12px] rounded-lg bg-[#252320] hover:bg-[#2c2a26] text-[#e8e4dc] transition-colors disabled:opacity-50"
            >
              {applied ? 'Done' : preview ? 'Back' : 'Cancel'}
            </button>
            {preview ? (
              <button
                onClick={confirmApply}
                disabled={busy}
                className="click-scale px-3 py-1.5 text-[12px] rounded-lg bg-[#C15F3C] hover:bg-[#A84E2F] text-white transition-colors disabled:opacity-50"
              >
                {busy ? 'Applying…' : 'Apply change'}
              </button>
            ) : applied ? (
              <button
                onClick={undoApplied}
                disabled={busy}
                className="click-scale px-3 py-1.5 text-[12px] rounded-lg bg-[#252320] hover:bg-[#2c2a26] text-[#e8e4dc] transition-colors disabled:opacity-50"
              >
                {busy ? 'Undoing…' : 'Undo change'}
              </button>
            ) : (
              <button
                onClick={generatePreview}
                disabled={busy || !instruction.trim()}
                className="click-scale px-3 py-1.5 text-[12px] rounded-lg bg-[#C15F3C] hover:bg-[#A84E2F] text-white transition-colors disabled:opacity-50"
              >
                {busy ? 'Generating…' : 'Preview change'}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
