import { useEffect, useState, useCallback, useMemo } from 'react';
import { readWorkspaceFile, writeWorkspaceFile } from '../../lib/coding/tauri';
import { MEMORY_PATH } from '../../lib/coding/memory';
import {
  getMemoryStore,
  subscribeMemoryChange,
  type MemoryFact,
} from '../../lib/coding/memoryStore';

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

type MemoryTab = 'recalled' | 'notes';

export function MemoryPanel({ workspaceRoot }: MemoryPanelProps) {
  // Default to the editable notes, then switch to the agent's remembered facts
  // once we know there are any. That keeps the panel useful on a fresh project
  // (nothing remembered yet) while surfacing agent memory when it exists.
  const [tab, setTab] = useState<MemoryTab>('notes');
  const [tabPinnedByUser, setTabPinnedByUser] = useState(false);

  const selectTab = useCallback((next: MemoryTab) => {
    setTabPinnedByUser(true);
    setTab(next);
  }, []);

  // ── Notes (.openllm/memory.md) — human-authored, editable ──
  const [content, setContent] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [lastSavedAt, setLastSavedAt] = useState<Date | null>(null);

  // ── Agent memory (.openllm/memory.json knowledge graph) — written by the
  // memory_store / memory_forget tools. Previously this panel only read
  // memory.md, so everything the agent remembered was invisible here.
  const [facts, setFacts] = useState<MemoryFact[]>([]);
  const [factsLoading, setFactsLoading] = useState(true);
  const [factsError, setFactsError] = useState<string | null>(null);
  const [factQuery, setFactQuery] = useState('');
  const [forgettingId, setForgettingId] = useState<string | null>(null);

  const loadFacts = useCallback(async () => {
    if (!workspaceRoot || !workspaceRoot.trim()) {
      setFacts([]);
      setFactsLoading(false);
      return;
    }
    setFactsLoading(true);
    setFactsError(null);
    try {
      // A fresh store instance each time so we never serve a stale cache.
      const all = await getMemoryStore(workspaceRoot).recallAll(500);
      setFacts(all);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      // No memory.json yet is the normal first-run state, not an error.
      setFacts([]);
      if (!isBenignMemoryLoadError(message)) setFactsError(message);
    } finally {
      setFactsLoading(false);
    }
  }, [workspaceRoot]);

  useEffect(() => {
    void loadFacts();
    // Live-update while the agent is running: memory_store emits on every write.
    return subscribeMemoryChange(() => {
      void loadFacts();
    });
  }, [loadFacts]);

  // Reveal agent memory automatically the first time we learn it is non-empty,
  // unless the user has already picked a tab themselves.
  useEffect(() => {
    if (!tabPinnedByUser && facts.length > 0) setTab('recalled');
  }, [facts.length, tabPinnedByUser]);

  const handleForget = useCallback(
    async (id: string) => {
      const fact = facts.find((f) => f.id === id);
      const label = fact ? `"${fact.entity} ${fact.relation} ${fact.observation}"`.slice(0, 120) : 'this memory';
      if (!window.confirm(`Forget ${label}? This cannot be undone.`)) return;
      setForgettingId(id);
      try {
        await getMemoryStore(workspaceRoot).forgetById(id);
        // forgetById emits a change event, which reloads via the subscription.
      } catch (err) {
        setFactsError(err instanceof Error ? err.message : String(err));
      } finally {
        setForgettingId(null);
      }
    },
    [workspaceRoot, facts],
  );

  const filteredFacts = useMemo(() => {
    const q = factQuery.trim().toLowerCase();
    if (!q) return facts;
    return facts.filter((f) =>
      `${f.entity} ${f.relation} ${f.observation} ${f.tags.join(' ')}`.toLowerCase().includes(q),
    );
  }, [facts, factQuery]);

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

  return (
    <div className="w-full h-full flex flex-col bg-[#090e14] min-w-0">
      {/* Header — normalized to the 40px inspector sub-panel header */}
      <div className="flex-shrink-0 flex items-center justify-between gap-2 px-3 h-10 border-b border-[rgba(214,228,243,0.05)] min-w-0">
        <div
          className="flex items-center gap-0.5 p-0.5 rounded-lg bg-[rgba(214,228,243,0.03)] min-w-0"
          role="tablist"
          aria-label="Memory sections"
        >
          <TabButton
            active={tab === 'recalled'}
            onClick={() => selectTab('recalled')}
            label="Agent memory"
            count={facts.length}
            controls="memory-panel-recalled"
          />
          <TabButton
            active={tab === 'notes'}
            onClick={() => selectTab('notes')}
            label="Notes"
            dot={dirty}
            controls="memory-panel-notes"
          />
        </div>
        {tab === 'notes' && (
          <div className="flex items-center gap-2 flex-shrink-0">
            {dirty && <span className="text-[10px] text-[#d4a017]">Unsaved</span>}
            {lastSavedAt && !dirty && (
              <span className="text-[10px] text-[#627181]">
                Saved {lastSavedAt.toLocaleTimeString()}
              </span>
            )}
            <button
              type="button"
              onClick={handleSave}
              disabled={saving || !dirty}
              className="flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-medium rounded-lg bg-[rgba(122,192,144,0.12)] text-[#5fd3b3] hover:bg-[rgba(122,192,144,0.18)] disabled:opacity-40 disabled:cursor-not-allowed border border-[rgba(122,192,144,0.18)] transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#f7a41d]"
            >
              {saving && (
                <svg className="w-3 h-3 animate-spin" fill="none" viewBox="0 0 24 24" aria-hidden="true">
                  <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                  <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v4a4 4 0 00-4 4H4z" />
                </svg>
              )}
              Save
            </button>
          </div>
        )}
      </div>

      {/* ── Agent memory tab ── */}
      {tab === 'recalled' && (
        <div id="memory-panel-recalled" role="tabpanel" className="flex-1 min-h-0 flex flex-col min-w-0">
          {facts.length > 0 && (
            <div className="flex-shrink-0 px-3 pt-2.5">
              <input
                type="search"
                value={factQuery}
                onChange={(e) => setFactQuery(e.target.value)}
                placeholder="Filter remembered facts…"
                aria-label="Filter remembered facts"
                className="w-full px-2.5 py-1.5 rounded-lg bg-[rgba(214,228,243,0.03)] border border-[rgba(214,228,243,0.08)] text-[12px] text-[#d6dfe9] placeholder:text-[#627181] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#f7a41d]"
              />
            </div>
          )}

          <div className="flex-1 min-h-0 overflow-y-auto p-2 space-y-1.5">
            {factsLoading && facts.length === 0 ? (
              <div className="flex items-center justify-center h-full gap-2 text-[12px] text-[#627181]">
                <Spinner />
                Loading agent memory…
              </div>
            ) : factsError ? (
              <div className="m-1 rounded-lg border border-[rgba(224,112,112,0.2)] bg-[rgba(224,112,112,0.05)] p-3">
                <p className="text-[12px] text-[#E07070] mb-1">Failed to load agent memory</p>
                <p className="text-[11px] text-[#8d9cac] break-words">{factsError}</p>
                <button
                  type="button"
                  onClick={() => void loadFacts()}
                  className="mt-2 px-2.5 py-1 text-[11px] font-medium rounded-md bg-[rgba(214,228,243,0.06)] text-[#8d9cac] hover:text-[#eef3f8] transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#f7a41d]"
                >
                  Retry
                </button>
              </div>
            ) : filteredFacts.length === 0 ? (
              <div className="flex flex-col items-center justify-center h-full px-6 text-center">
                <div className="w-12 h-12 rounded-xl bg-[rgba(214,228,243,0.03)] flex items-center justify-center mb-3">
                  <MemoryIcon className="w-5 h-5 text-[#627181]" />
                </div>
                <p className="text-[13px] text-[#8d9cac] mb-1.5">
                  {facts.length === 0 ? 'Nothing remembered yet' : 'No facts match that filter'}
                </p>
                {facts.length === 0 && (
                  <p className="text-[11px] text-[#627181] max-w-[240px]">
                    When the agent calls{' '}
                    <span className="font-mono text-[#8d9cac]">memory_store</span>, the facts it
                    remembers across sessions appear here.
                  </p>
                )}
              </div>
            ) : (
              filteredFacts.map((fact) => (
                <FactRow
                  key={fact.id}
                  fact={fact}
                  busy={forgettingId === fact.id}
                  onForget={() => void handleForget(fact.id)}
                />
              ))
            )}
          </div>
        </div>
      )}

      {/* ── Notes tab ── */}
      {tab === 'notes' && (
        <div id="memory-panel-notes" role="tabpanel" className="flex-1 min-h-0 flex flex-col min-w-0">
          {loading ? (
            <div className="flex items-center justify-center h-full gap-2 text-[12px] text-[#627181]">
              <Spinner />
              Loading memory…
            </div>
          ) : error ? (
            <div className="flex flex-col items-center justify-center h-full px-6 text-center">
              <div className="w-12 h-12 rounded-xl bg-[rgba(224,112,112,0.06)] flex items-center justify-center mb-3">
                <MemoryIcon className="w-5 h-5 text-[#E07070]" />
              </div>
              <p className="text-[13px] text-[#8d9cac] mb-1.5">Failed to load memory</p>
              <p className="text-[11px] text-[#627181] max-w-[220px] break-words">{error}</p>
            </div>
          ) : (
            <div className="flex-1 min-h-0 p-3">
              <textarea
                value={content}
                onChange={(e) => {
                  setContent(e.target.value);
                  setDirty(true);
                }}
                aria-label="Project memory notes"
                placeholder="Add notes, preferences, and project context the agent should remember across sessions."
                className="w-full h-full resize-none rounded-lg bg-[rgba(214,228,243,0.02)] border border-[rgba(214,228,243,0.08)] p-3 text-[13px] leading-[1.5] text-[#8d9cac] placeholder:text-[#627181] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#f7a41d] focus:border-[rgba(122,192,144,0.35)] transition-colors"
                spellCheck={false}
              />
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function TabButton({
  active,
  onClick,
  label,
  count,
  dot,
  controls,
}: {
  active: boolean;
  onClick: () => void;
  label: string;
  count?: number;
  dot?: boolean;
  controls: string;
}) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={active}
      aria-controls={controls}
      onClick={onClick}
      className={`flex items-center gap-1.5 px-2 py-1 rounded-md text-[11px] font-medium transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#f7a41d] ${
        active
          ? 'bg-[rgba(247,164,29,0.16)] text-[#d6dfe9]'
          : 'text-[#8d9cac] hover:text-[#eef3f8] hover:bg-[rgba(214,228,243,0.04)]'
      }`}
    >
      <span className="truncate">{label}</span>
      {count !== undefined && count > 0 && (
        <span className="text-[10px] font-mono tabular-nums text-[#627181]">{count}</span>
      )}
      {dot && <span className="w-1.5 h-1.5 rounded-full bg-[#d4a017]" aria-label="unsaved changes" />}
    </button>
  );
}

function FactRow({
  fact,
  busy,
  onForget,
}: {
  fact: MemoryFact;
  busy: boolean;
  onForget: () => void;
}) {
  const when = (() => {
    const d = new Date(fact.timestamp);
    return Number.isNaN(d.getTime()) ? fact.timestamp : d.toLocaleDateString();
  })();

  return (
    <div className="group rounded-lg border border-[rgba(214,228,243,0.06)] bg-[rgba(214,228,243,0.015)] px-2.5 py-2 min-w-0">
      <div className="flex items-start gap-2 min-w-0">
        <div className="flex-1 min-w-0">
          <div className="flex items-baseline gap-1.5 min-w-0 flex-wrap">
            <span className="text-[12px] font-medium text-[#d6dfe9] break-words">{fact.entity}</span>
            <span className="text-[11px] font-mono text-[#f7a41d]">{fact.relation}</span>
          </div>
          <p className="mt-0.5 text-[12px] leading-[1.45] text-[#8d9cac] break-words">
            {fact.observation}
          </p>
          <div className="mt-1 flex items-center gap-1.5 flex-wrap">
            <span className="text-[10px] font-mono text-[#627181]">{when}</span>
            {fact.tags.map((t) => (
              <span
                key={t}
                className="text-[10px] px-1.5 py-0.5 rounded bg-[rgba(214,228,243,0.05)] text-[#8d9cac]"
              >
                {t}
              </span>
            ))}
          </div>
        </div>
        <button
          type="button"
          onClick={onForget}
          disabled={busy}
          aria-label={`Forget: ${fact.entity} ${fact.relation}`}
          title="Forget this fact"
          className="flex-shrink-0 p-1 rounded-md text-[#627181] opacity-0 group-hover:opacity-100 focus-visible:opacity-100 hover:text-[#E07070] hover:bg-[rgba(224,112,112,0.08)] disabled:opacity-40 transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#f7a41d]"
        >
          {busy ? (
            <Spinner className="w-3.5 h-3.5" />
          ) : (
            <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.75} aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
            </svg>
          )}
        </button>
      </div>
    </div>
  );
}

function Spinner({ className = 'w-4 h-4' }: { className?: string }) {
  return (
    <svg className={`${className} animate-spin`} fill="none" viewBox="0 0 24 24" aria-hidden="true">
      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3" />
      <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v4a4 4 0 00-4 4H4z" />
    </svg>
  );
}

export function MemoryIcon({ className = 'w-4 h-4' }: { className?: string }) {
  return (
    <svg className={className} fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.5}>
      <path
        strokeLinecap="round"
        strokeLinejoin="round"
        d="M12 6.042A8.967 8.967 0 006 3.75c-1.052 0-2.062.18-3 .512v14.25A8.987 8.987 0 016 18c2.305 0 4.408.867 6 2.292m0-14.25a8.966 8.966 0 016-2.292c1.052 0 2.062.18 3 .512v14.25A8.987 8.987 0 0018 18a8.967 8.967 0 00-6 2.292m0-14.25v14.25"
      />
    </svg>
  );
}

export default MemoryPanel;
