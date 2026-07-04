import { useCallback, useEffect, useState } from 'react';
import { runGitCommand } from '../../lib/coding/tauri';
import { parseGitStatus, type GitStatus } from '../../lib/coding/gitTools';
import { LoadingSpinner } from '../LoadingSpinner';
import { useAppStore } from '../../store/appStore';

interface GitStatusCardProps {
  workspaceRoot: string;
}

interface StatusEntry {
  path: string;
  status: 'modified' | 'added' | 'deleted' | 'untracked' | 'renamed' | 'conflicted';
  label: string;
  color: string;
}

export function GitStatusCard({ workspaceRoot }: GitStatusCardProps) {
  const addToast = useAppStore((s) => s.addToast);
  const [gitStatus, setGitStatus] = useState<GitStatus | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [commitMessage, setCommitMessage] = useState('');
  const [committing, setCommitting] = useState(false);
  const [pushing, setPushing] = useState(false);
  const [inlineError, setInlineError] = useState<string | null>(null);

  const refreshStatus = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const output = await runGitCommand(workspaceRoot, ['status', '--porcelain=v1', '-b']);
      setGitStatus(parseGitStatus(output));
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setError(`Failed to load git status: ${message}`);
      addToast(`Git status failed: ${message}`, 'error');
    } finally {
      setLoading(false);
    }
  }, [workspaceRoot]);

  useEffect(() => {
    refreshStatus();
  }, [refreshStatus]);

  const handleCommit = useCallback(async () => {
    const message = commitMessage.trim();
    if (!message) {
      setInlineError('Please enter a commit message.');
      console.warn('Commit attempted with empty message');
      return;
    }

    setInlineError(null);
    setCommitting(true);
    try {
      await runGitCommand(workspaceRoot, ['add', '-A']);
      await runGitCommand(workspaceRoot, ['commit', '-m', message]);
      addToast('Committed changes', 'success');
      setCommitMessage('');
      await refreshStatus();
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : String(err);
      setError(`Commit failed: ${errorMessage}`);
      addToast(`Commit failed: ${errorMessage}`, 'error');
    } finally {
      setCommitting(false);
    }
  }, [commitMessage, refreshStatus, workspaceRoot, addToast]);

  const handlePush = useCallback(async () => {
    setPushing(true);
    try {
      await runGitCommand(workspaceRoot, ['push']);
      addToast('Pushed to remote', 'success');
      await refreshStatus();
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : String(err);
      setError(`Push failed: ${errorMessage}`);
      addToast(`Push failed: ${errorMessage}`, 'error');
    } finally {
      setPushing(false);
    }
  }, [refreshStatus, workspaceRoot, addToast]);

  const entries: StatusEntry[] = [];

  if (gitStatus) {
    for (const path of gitStatus.added) {
      entries.push({ path, status: 'added', label: 'A', color: '#7AC090' });
    }
    for (const path of gitStatus.modified) {
      entries.push({ path, status: 'modified', label: 'M', color: '#E0A85F' });
    }
    for (const path of gitStatus.deleted) {
      entries.push({ path, status: 'deleted', label: 'D', color: '#C15F3C' });
    }
    for (const path of gitStatus.renamed) {
      entries.push({ path, status: 'renamed', label: 'R', color: '#6FA8D3' });
    }
    for (const path of gitStatus.conflicted) {
      entries.push({ path, status: 'conflicted', label: 'C', color: '#D96C6C' });
    }
    for (const path of gitStatus.untracked) {
      entries.push({ path, status: 'untracked', label: '?', color: '#a09d96' });
    }
  }

  return (
    <div className="flex flex-col h-auto bg-[#1a1a18]">
      <div className="flex items-center justify-between px-4 h-11 border-b border-[rgba(250,249,245,0.06)]">
        <span className="text-[13px] font-medium text-[#faf9f5]">Git</span>
        {gitStatus && (
          <div className="flex items-center gap-2">
            <svg className="w-3.5 h-3.5 text-[#a09d96]" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} viewBox="0 0 24 24">
              <circle cx="12" cy="12" r="3" />
              <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z" />
            </svg>
            <span className="text-[11px] text-[#a09d96] font-mono truncate max-w-[140px]" title={gitStatus.branch}>
              {gitStatus.branch}
            </span>
            {(gitStatus.ahead > 0 || gitStatus.behind > 0) && (
              <span className="text-[10px] text-[#6c6a64]">
                {gitStatus.ahead > 0 && `+${gitStatus.ahead}`}
                {gitStatus.ahead > 0 && gitStatus.behind > 0 && ' / '}
                {gitStatus.behind > 0 && `-${gitStatus.behind}`}
              </span>
            )}
          </div>
        )}
      </div>

      <div className="flex-1 overflow-y-auto p-4">
        {loading && !gitStatus && (
          <div className="flex items-center justify-center py-8">
            <LoadingSpinner size="sm" color="gray" />
          </div>
        )}

        {error && (
          <div className="mb-4 p-3 rounded-lg bg-[#C15F3C]/10 border border-[#C15F3C]/20 text-[12px] text-[#DE7356]">
            {error}
          </div>
        )}

        {gitStatus && entries.length === 0 && !loading && (
          <div className="flex flex-col items-center justify-center py-8 text-center">
            <svg className="w-8 h-8 text-[#4a4a48] mb-2" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} viewBox="0 0 24 24">
              <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
              <polyline points="14 2 14 8 20 8" />
              <path d="M9 15l2 2 4-4" />
            </svg>
            <span className="text-[12px] text-[#6c6a64]">No changes</span>
          </div>
        )}

        {entries.length > 0 && (
          <div className="space-y-1 mb-4">
            {entries.map((entry) => (
              <div
                key={`${entry.status}:${entry.path}`}
                className="flex items-center gap-2 px-2 py-1.5 rounded-md hover:bg-[rgba(250,249,245,0.03)] transition-colors"
                title={entry.status}
              >
                <span
                  className="flex-shrink-0 w-5 text-[10px] font-semibold font-mono text-center"
                  style={{ color: entry.color }}
                >
                  {entry.label}
                </span>
                <span className="text-[11px] text-[#a09d96] truncate font-mono" title={entry.path}>
                  {entry.path}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="p-4 border-t border-[rgba(250,249,245,0.06)] space-y-3">
        <div className="space-y-1.5">
          <input
            type="text"
            value={commitMessage}
            onChange={(e) => {
              setCommitMessage(e.target.value);
              if (inlineError) setInlineError(null);
            }}
            placeholder="Commit message"
            disabled={committing || pushing}
            className="w-full px-3 py-2 text-[12px] bg-[#141413] border border-[rgba(250,249,245,0.08)] rounded-lg text-[#faf9f5] placeholder-[#6c6a64] focus:outline-none focus:border-[rgba(250,249,245,0.18)] disabled:opacity-50 transition-colors"
          />
          {inlineError && (
            <div className="text-[11px] text-[#C15F3C]">{inlineError}</div>
          )}
        </div>

        <div className="flex gap-2">
          <button
            onClick={handleCommit}
            disabled={committing || pushing}
            className="flex-1 px-3 py-1.5 text-[12px] font-medium rounded-lg bg-[#C15F3C] text-white hover:bg-[#A84E2F] disabled:opacity-50 disabled:cursor-not-allowed transition-colors flex items-center justify-center gap-1.5"
          >
            {committing && <LoadingSpinner size="sm" color="dark" />}
            <span>Commit</span>
          </button>
          <button
            onClick={handlePush}
            disabled={committing || pushing}
            className="flex-1 px-3 py-1.5 text-[12px] font-medium rounded-lg bg-[rgba(250,249,245,0.06)] text-[#faf9f5] hover:bg-[rgba(250,249,245,0.10)] disabled:opacity-50 disabled:cursor-not-allowed transition-colors flex items-center justify-center gap-1.5"
          >
            {pushing && <LoadingSpinner size="sm" color="gray" />}
            <span>Push</span>
          </button>
        </div>
      </div>
    </div>
  );
}
