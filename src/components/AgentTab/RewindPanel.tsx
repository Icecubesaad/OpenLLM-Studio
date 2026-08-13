import { useState } from 'react';
import type { RewindPoint } from '../../lib/coding/rewindStore';

interface RewindPanelProps {
  /** Rewind points for the active session, newest first. */
  rewindPoints: RewindPoint[];
  /** Restore the session to a point (files + conversation). */
  onRewindTo: (pointId: string) => void;
  /** Snapshot the workspace now (manual checkpoint). */
  onCreateCheckpoint?: () => void;
  /** Whether a rewind is currently in flight. */
  busy?: boolean;
}

function formatTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

/**
 * Rewind panel — Codex-style session checkpoints. Every turn snapshots the
 * working tree (git stash, zero worktree impact); rewinding restores files and
 * truncates the conversation back to the chosen point.
 */
export function RewindPanel({
  rewindPoints,
  onRewindTo,
  onCreateCheckpoint,
  busy = false,
}: RewindPanelProps) {
  const [confirmId, setConfirmId] = useState<string | null>(null);

  return (
    <div className="h-full flex flex-col overflow-hidden">
      <div className="px-3 pt-3 pb-2 border-b border-[rgba(250,249,245,0.05)]">
        <p className="text-[12px] text-[#a09d96] leading-relaxed">
          A checkpoint is snapshotted automatically at the start of every turn.
          Rewinding restores your files and rolls the conversation back to that
          point.
        </p>
        {onCreateCheckpoint && (
          <button
            type="button"
            onClick={onCreateCheckpoint}
            disabled={busy}
            className="mt-2.5 flex items-center gap-1.5 px-2.5 py-1.5 text-[11px] text-[#e8e4dc] bg-[#C15F3C]/25 hover:bg-[#C15F3C]/40 border border-[#C15F3C]/40 rounded-md transition-colors disabled:opacity-40 disabled:cursor-not-allowed focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#C15F3C]"
          >
            <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M12 4v16m8-8H4" />
            </svg>
            Checkpoint now
          </button>
        )}
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto p-2 space-y-1">
        {rewindPoints.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-full px-6 text-center">
            <div className="w-12 h-12 rounded-xl bg-[rgba(250,249,245,0.03)] flex items-center justify-center mb-3">
              <svg className="w-5 h-5 text-[#6c6a64]" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.5}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M12.066 11.2a1 1 0 000 1.6l5.334 4A1 1 0 0019 16V8a1 1 0 00-1.6-.8l-5.333 4zM6 8v8m3-9H5a1 1 0 00-1 1v7a1 1 0 001 1h4a1 1 0 001-1V9a1 1 0 00-1-1z" />
              </svg>
            </div>
            <p className="text-[13px] text-[#6c6a64] mb-1.5">No checkpoints yet.</p>
            <p className="text-[11px] text-[#4a4844] max-w-[220px] mb-3">
              Send a message and a checkpoint is created automatically at the
              start of the turn.
            </p>
            {onCreateCheckpoint && (
              <button
                type="button"
                onClick={onCreateCheckpoint}
                className="px-3 py-1.5 text-[12px] text-[#a09d96] bg-[rgba(250,249,245,0.04)] border border-[rgba(250,249,245,0.08)] rounded-md hover:text-[#e8e4dc] hover:bg-[rgba(250,249,245,0.08)] transition-colors"
              >
                Snapshot current state
              </button>
            )}
          </div>
        ) : (
          rewindPoints.map((p) => (
            <div
              key={p.id}
              className="rounded-lg border border-[rgba(250,249,245,0.06)] bg-[rgba(250,249,245,0.02)] p-2.5 hover:border-[rgba(250,249,245,0.12)] transition-colors"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-[12px] text-[#e8e4dc] truncate" title={p.label}>
                    {p.label}
                  </p>
                  <p className="text-[10px] text-[#6c6a64] font-mono mt-0.5">
                    {formatTime(p.timestamp)}
                    <span className="mx-1.5 text-[#4a4844]">·</span>
                    {p.checkpoint.type === 'git' ? 'git stash' : 'fs snapshot'}
                  </p>
                </div>
                {confirmId === p.id ? (
                  <div className="flex items-center gap-1 flex-shrink-0">
                    <button
                      type="button"
                      onClick={() => {
                        setConfirmId(null);
                        onRewindTo(p.id);
                      }}
                      disabled={busy}
                      className="px-2 py-1 text-[10px] font-medium text-[#1a1a18] bg-[#E07070] hover:bg-[#E88A8A] rounded-md transition-colors disabled:opacity-40"
                    >
                      Confirm
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmId(null)}
                      disabled={busy}
                      className="px-2 py-1 text-[10px] text-[#a09d96] hover:text-[#e8e4dc] rounded-md transition-colors"
                    >
                      Cancel
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmId(p.id)}
                    disabled={busy}
                    className="flex items-center gap-1 px-2 py-1 text-[10px] text-[#a09d96] hover:text-[#e8e4dc] bg-[rgba(250,249,245,0.04)] hover:bg-[rgba(250,249,245,0.08)] rounded-md transition-colors flex-shrink-0 disabled:opacity-40"
                    title="Restore files and roll the conversation back to this checkpoint"
                  >
                    <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2}>
                      <path strokeLinecap="round" strokeLinejoin="round" d="M3 12a9 9 0 109-9 9.75 9.75 0 00-6.74 2.74L3 8" />
                      <path strokeLinecap="round" strokeLinejoin="round" d="M3 3v5h5" />
                    </svg>
                    Rewind
                  </button>
                )}
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
