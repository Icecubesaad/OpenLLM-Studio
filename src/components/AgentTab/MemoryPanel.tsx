import { useEffect, useState, useCallback } from 'react';
import { readWorkspaceFile, writeWorkspaceFile } from '../../lib/coding/tauri';
import { MEMORY_PATH } from '../../lib/coding/memory';

interface MemoryPanelProps {
  workspaceRoot: string;
}

/**
 * Treat missing / unreadable-but-expected-empty memory as an empty editor so
 * the panel is usable on first open (agent often never creates memory.md yet).
 * Real permission / IO failures still surface as errors.
 */
export function isBenignMemoryLoadError(message: string): boolean {
  const m = message.toLowerCase();
  return (
    m.includes('not found') ||
    m.includes('no such file') ||
    m.includes('does not exist') ||
    m.includes('enoent') ||
    m.includes('cannot find') ||
    m.includes('path is outside workspace root') ||
    m.includes('path is invalid') ||
    m.includes('invalid path') ||
    m.includes('path is not a file') ||
    // Common when .openllm/memory.md has never been created and path validation
    // fails before a clean "not found" on Windows/OneDrive paths.
    m.includes('invalid workspace root')
  );
}

const memoryDraftKey = (root: string) => `openllm.memoryDraft.v1:${root.trim().toLowerCase()}`;

export function MemoryPanel({ workspaceRoot }: MemoryPanelProps) {
  const [content, setContent] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [lastSavedAt, setLastSavedAt] = useState<Date | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setContent('');
    setDirty(false);
    setLastSavedAt(null);

    if (!workspaceRoot || !workspaceRoot.trim()) {
      setLoading(false);
      setError('No project open');
      return;
    }

    // UX-20: restore sessionStorage draft if the user left unsaved edits.
    let draft: string | null = null;
    try {
      draft = sessionStorage.getItem(memoryDraftKey(workspaceRoot));
    } catch {
      draft = null;
    }

    readWorkspaceFile(MEMORY_PATH, workspaceRoot)
      .then((text) => {
        if (cancelled) return;
        if (draft != null && draft !== text) {
          setContent(draft);
          setDirty(true);
        } else {
          setContent(text);
        }
      })
      .catch((err) => {
        if (cancelled) return;
        const message = err instanceof Error ? err.message : String(err);
        if (isBenignMemoryLoadError(message)) {
          // Empty editor — user can type and Save to create .openllm/memory.md.
          if (draft != null && draft !== '') {
            setContent(draft);
            setDirty(true);
          } else {
            setContent('');
          }
          setError(null);
        } else {
          setError(message);
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [workspaceRoot]);

  // UX-20: warn on tab close / refresh while dirty; keep a sessionStorage draft.
  useEffect(() => {
    if (!dirty || !workspaceRoot) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    try {
      sessionStorage.setItem(memoryDraftKey(workspaceRoot), content);
    } catch {
      /* quota / private mode */
    }
    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload);
    };
  }, [dirty, content, workspaceRoot]);

  const handleSave = useCallback(async () => {
    setSaving(true);
    setError(null);
    try {
      await writeWorkspaceFile(MEMORY_PATH, content, workspaceRoot);
      setDirty(false);
      setLastSavedAt(new Date());
      try {
        sessionStorage.removeItem(memoryDraftKey(workspaceRoot));
      } catch {
        /* ignore */
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  }, [content, workspaceRoot]);

  if (loading) {
    return (
      <div className="flex items-center justify-center h-full text-[12px] text-[#4a4844]">
        <div className="flex items-center gap-2">
          <svg className="w-4 h-4 animate-spin" fill="none" viewBox="0 0 24 24">
            <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3" />
            <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v4a4 4 0 00-4 4H4z" />
          </svg>
          Loading memory…
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex flex-col items-center justify-center h-full px-6 text-center">
        <div className="w-12 h-12 rounded-xl bg-[rgba(224,112,112,0.06)] flex items-center justify-center mb-3">
          <MemoryIcon className="w-5 h-5 text-[#E07070]" />
        </div>
        <p className="text-[13px] text-[#6c6a64] mb-1.5">Failed to load memory</p>
        <p className="text-[11px] text-[#4a4844] max-w-[220px]">{error}</p>
      </div>
    );
  }

  return (
    <div className="w-full h-full flex flex-col bg-[#111110]">
      <div className="flex-shrink-0 flex items-center justify-between px-3 py-2 border-b border-[rgba(250,249,245,0.05)]">
        <div className="flex items-center gap-2 min-w-0">
          <MemoryIcon className="w-4 h-4 text-[#6c6a64]" />
          <span className="text-[12px] font-medium text-[#e8e4dc] truncate">Project memory</span>
        </div>
        <div className="flex items-center gap-2 flex-shrink-0">
          {dirty && (
            <span className="text-[10px] text-[#E0A85F]">Unsaved</span>
          )}
          {lastSavedAt && !dirty && (
            <span className="text-[10px] text-[#4a4844]">
              Saved {lastSavedAt.toLocaleTimeString()}
            </span>
          )}
          <button
            type="button"
            onClick={handleSave}
            disabled={saving || !dirty}
            className="flex items-center gap-1.5 px-3 py-1.5 text-[12px] font-medium rounded-lg bg-[rgba(122,192,144,0.12)] text-[#7AC090] hover:bg-[rgba(122,192,144,0.18)] disabled:opacity-40 disabled:cursor-not-allowed border border-[rgba(122,192,144,0.18)] transition-all duration-150"
          >
            {saving && (
              <svg className="w-3 h-3 animate-spin" fill="none" viewBox="0 0 24 24">
                <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v4a4 4 0 00-4 4H4z" />
              </svg>
            )}
            Save
          </button>
        </div>
      </div>
      <div className="flex-1 min-h-0 p-3">
        <textarea
          value={content}
          onChange={(e) => {
            setContent(e.target.value);
            setDirty(true);
          }}
          placeholder="Add notes, preferences, and project context the agent should remember across sessions."
          className="w-full h-full resize-none rounded-lg bg-[rgba(250,249,245,0.02)] border border-[rgba(250,249,245,0.08)] p-3 text-[13px] leading-[1.5] text-[#B1ADA1] placeholder:text-[#4a4844] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#C15F3C] focus:border-[rgba(122,192,144,0.35)] focus:ring-1 focus:ring-[rgba(122,192,144,0.15)] transition-colors"
          spellCheck={false}
        />
      </div>
    </div>
  );
}

export function MemoryIcon({ className = 'w-4 h-4' }: { className?: string }) {
  return (
    <svg className={className} fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.5}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
    </svg>
  );
}
