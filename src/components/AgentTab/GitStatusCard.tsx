import { useCallback, useEffect, useState } from 'react';
import { createBranch, runGitCommand, openExternalUrl } from '../../lib/coding/tauri';
import { parseGitStatus, parseGitBranch, type GitStatus, type GitBranch } from '../../lib/coding/gitTools';
import { LoadingSpinner } from '../LoadingSpinner';
import { useAppStore } from '../../store/appStore';

interface GitStatusCardProps {
  workspaceRoot: string;
  onOpenDiff?: (path: string, oldPath?: string) => void;
  gitRefreshKey?: number;
  /** Called after a successful checkout/create so the parent can sync its
   *  branch pill + bump gitRefreshKey. Without this the composer's pill goes
   *  stale after an inspector checkout. */
  onBranchChange?: (branch: string) => void;
}

interface StatusEntry {
  path: string;
  oldPath?: string;
  status: 'modified' | 'added' | 'deleted' | 'untracked' | 'renamed' | 'conflicted';
  label: string;
  color: string;
}

export function GitStatusCard({ workspaceRoot, onOpenDiff, gitRefreshKey, onBranchChange }: GitStatusCardProps) {
  const addToast = useAppStore((s) => s.addToast);
  const [gitStatus, setGitStatus] = useState<GitStatus | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [commitMessage, setCommitMessage] = useState('');
  const [committing, setCommitting] = useState(false);
  const [pushing, setPushing] = useState(false);
  const [inlineError, setInlineError] = useState<string | null>(null);
  const [pulling, setPulling] = useState(false);
  const [branchMenuOpen, setBranchMenuOpen] = useState(false);
  const [branches, setBranches] = useState<GitBranch[]>([]);
  const [branchLoading, setBranchLoading] = useState(false);
  const [branchCreateMode, setBranchCreateMode] = useState(false);
  const [createBranchLoading, setCreateBranchLoading] = useState(false);
  const [newBranchName, setNewBranchName] = useState('');
  const [branchError, setBranchError] = useState<string | null>(null);
  const [remoteUrl, setRemoteUrl] = useState<string | null>(null);
  const [remoteLoading, setRemoteLoading] = useState(false);
  const [initLoading, setInitLoading] = useState(false);

  const isNotARepo = error?.toLowerCase().includes('not a git repository') ?? false;

  const refreshStatus = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const output = await runGitCommand(workspaceRoot, ['status', '--porcelain=v1', '-b']);
      setGitStatus(parseGitStatus(output));
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const isGitNotFound =
        message.toLowerCase().includes('not found') ||
        message.toLowerCase().includes('no such file') ||
        message.toLowerCase().includes('program');
      if (isGitNotFound) {
        setError('Git is not installed or not in your PATH. Install git to enable version control.');
      } else {
        setError(`Failed to load git status: ${message}`);
      }
    } finally {
      setLoading(false);
    }
  }, [workspaceRoot]);

  useEffect(() => {
    refreshStatus();
  }, [refreshStatus, gitRefreshKey]);

  const handleCommit = useCallback(async () => {
    const message = commitMessage.trim();
    if (!message) {
      setInlineError('Please enter a commit message.');
      return;
    }
    // UX-18: stage only paths currently shown in status — never `git add -A`,
    // which silently picks up stray artifacts (dist/, *.stackdump, etc.).
    const status = gitStatus;
    if (!status) {
      setInlineError('No git status loaded.');
      return;
    }
    const trackedPaths = [
      ...status.added,
      ...status.modified,
      ...status.deleted,
      ...status.renamed.map((r) => r.newPath),
      ...status.conflicted,
    ];
    const untrackedPaths = [...status.untracked];
    let pathsToStage = [...trackedPaths];
    if (untrackedPaths.length > 0) {
      const sample = untrackedPaths.slice(0, 5).join('\n  ');
      const more =
        untrackedPaths.length > 5 ? `\n  …and ${untrackedPaths.length - 5} more` : '';
      const includeUntracked = window.confirm(
        `Stage ${untrackedPaths.length} untracked file(s)?\n\n  ${sample}${more}\n\n` +
          'Cancel stages only already-tracked changes (safer).',
      );
      if (includeUntracked) {
        pathsToStage = [...pathsToStage, ...untrackedPaths];
      }
    }
    // Dedupe + drop empties.
    pathsToStage = Array.from(new Set(pathsToStage.map((p) => p.trim()).filter(Boolean)));
    if (pathsToStage.length === 0) {
      setInlineError('Nothing to commit. Select or include untracked files first.');
      return;
    }

    setInlineError(null);
    setCommitting(true);
    try {
      // Stage in chunks — Windows command-line length limits can bite on huge trees.
      const CHUNK = 40;
      for (let i = 0; i < pathsToStage.length; i += CHUNK) {
        const chunk = pathsToStage.slice(i, i + CHUNK);
        await runGitCommand(workspaceRoot, ['add', '--', ...chunk]);
      }
      await runGitCommand(workspaceRoot, ['commit', '-m', message]);
      addToast(`Committed ${pathsToStage.length} path(s)`, 'success');
      setCommitMessage('');
      await refreshStatus();
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : String(err);
      setError(`Commit failed: ${errorMessage}`);
      addToast(`Commit failed: ${errorMessage}`, 'error');
    } finally {
      setCommitting(false);
    }
  }, [commitMessage, gitStatus, refreshStatus, workspaceRoot, addToast]);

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

  const handlePull = useCallback(async () => {
    setPulling(true);
    try {
      await runGitCommand(workspaceRoot, ['pull']);
      addToast('Pulled latest changes', 'success');
      await refreshStatus();
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : String(err);
      setError(`Pull failed: ${errorMessage}`);
      addToast(`Pull failed: ${errorMessage}`, 'error');
    } finally {
      setPulling(false);
    }
  }, [refreshStatus, workspaceRoot, addToast]);

  const handleInitRepo = useCallback(async () => {
    setInitLoading(true);
    try {
      await runGitCommand(workspaceRoot, ['init']);
      addToast('Git repository initialized', 'success');
      await refreshStatus();
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : String(err);
      setError(`Init failed: ${errorMessage}`);
      addToast(`Init failed: ${errorMessage}`, 'error');
    } finally {
      setInitLoading(false);
    }
  }, [refreshStatus, workspaceRoot, addToast]);

  const loadBranches = useCallback(async () => {
    setBranchLoading(true);
    try {
      const output = await runGitCommand(workspaceRoot, ['branch', '-vv']);
      const parsed = parseGitBranch(output);
      setBranches(parsed.branches);
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : String(err);
      addToast(`Failed to load branches: ${errorMessage}`, 'error');
    } finally {
      setBranchLoading(false);
    }
  }, [workspaceRoot, addToast]);

  const switchBranch = useCallback(async (branchName: string) => {
    try {
      await runGitCommand(workspaceRoot, ['checkout', branchName]);
      addToast(`Switched to ${branchName}`, 'success');
      onBranchChange?.(branchName);
      await refreshStatus();
      setBranchMenuOpen(false);
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : String(err);
      addToast(`Checkout failed: ${errorMessage}`, 'error');
    }
  }, [refreshStatus, workspaceRoot, addToast, onBranchChange]);

  const handleCreateBranch = useCallback(async () => {
    const name = newBranchName.trim();
    if (!name) {
      setBranchError('Please enter a branch name.');
      return;
    }
    if (createBranchLoading) return;

    setBranchError(null);
    setCreateBranchLoading(true);
    try {
      await createBranch(workspaceRoot, name);
      addToast(`Created and switched to ${name}`, 'success');
      onBranchChange?.(name);
      setNewBranchName('');
      setBranchMenuOpen(false);
      await refreshStatus();
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : String(err);
      setBranchError(errorMessage);
    } finally {
      setCreateBranchLoading(false);
    }
  }, [newBranchName, createBranchLoading, refreshStatus, workspaceRoot, addToast, onBranchChange]);

  const startBranchCreation = useCallback(() => {
    setNewBranchName('');
    setBranchError(null);
    setBranchCreateMode(true);
  }, []);

  const cancelBranchCreation = useCallback(() => {
    setNewBranchName('');
    setBranchError(null);
    setBranchCreateMode(false);
  }, []);

  const openRemote = useCallback(async () => {
    if (remoteUrl) {
      openExternalUrl(remoteUrl);
      return;
    }
    setRemoteLoading(true);
    try {
      const raw = await runGitCommand(workspaceRoot, ['remote', 'get-url', 'origin']);
      const url = normalizeGitRemoteUrl(raw.trim()) ?? raw.trim();
      setRemoteUrl(url);
      openExternalUrl(url);
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : String(err);
      addToast(`No remote configured: ${errorMessage}`, 'error');
    } finally {
      setRemoteLoading(false);
    }
  }, [remoteUrl, workspaceRoot, addToast]);

  const entries: StatusEntry[] = [];

  if (gitStatus) {
    for (const path of gitStatus.added) {
      entries.push({ path, status: 'added', label: 'A', color: '#5fd3b3' });
    }
    for (const path of gitStatus.modified) {
      entries.push({ path, status: 'modified', label: 'M', color: '#E0A85F' });
    }
    for (const path of gitStatus.deleted) {
      entries.push({ path, status: 'deleted', label: 'D', color: '#f7a41d' });
    }
    for (const entry of gitStatus.renamed) {
      entries.push({ path: entry.newPath, oldPath: entry.oldPath, status: 'renamed', label: 'R', color: '#6FA8D3' });
    }
    for (const path of gitStatus.conflicted) {
      entries.push({ path, status: 'conflicted', label: 'C', color: '#D96C6C' });
    }
    for (const path of gitStatus.untracked) {
      entries.push({ path, status: 'untracked', label: '?', color: '#8d9cac' });
    }
  }

  return (
    <div className="flex flex-col h-full bg-transparent">
      <div className="flex items-center justify-between px-4 h-11 border-b border-[rgba(214,228,243,0.06)]">
        <div className="flex items-center gap-3">
          <span className="text-[13px] font-medium text-[#eef3f8]">Git</span>
          {gitStatus && (
            <div className="relative">
              <button
                onClick={() => {
                  setBranchMenuOpen((open) => !open);
                  if (!branchMenuOpen) {
                    void loadBranches();
                  }
                }}
                disabled={branchLoading}
                className="flex items-center gap-1.5 px-2 py-1 rounded-md text-[11px] text-[#8d9cac] hover:text-[#eef3f8] hover:bg-[rgba(214,228,243,0.06)] transition-colors disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#f7a41d]"
                title="Switch branch"
                aria-label="Switch branch"
              >
                <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} viewBox="0 0 24 24">
                  <circle cx="12" cy="12" r="3" />
                  <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z" />
                </svg>
                <span className="font-mono truncate max-w-[120px]" title={gitStatus.branch}>
                  {gitStatus.branch}
                </span>
                {(gitStatus.ahead > 0 || gitStatus.behind > 0) && (
                  <span className="text-[#627181]">
                    {gitStatus.ahead > 0 && `+${gitStatus.ahead}`}
                    {gitStatus.ahead > 0 && gitStatus.behind > 0 && ' / '}
                    {gitStatus.behind > 0 && `-${gitStatus.behind}`}
                  </span>
                )}
                <svg className={`w-3 h-3 transition-transform ${branchMenuOpen ? 'rotate-180' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
                </svg>
              </button>
              {branchMenuOpen && (
                <div className="absolute left-0 top-full mt-1 z-20 min-w-[180px] max-h-[240px] overflow-y-auto bg-[#101820] border border-[rgba(214,228,243,0.10)] rounded-lg shadow-xl py-1">
                  {branchCreateMode ? (
                    <div className="px-3 py-2 space-y-1.5">
                      <input
                        autoFocus
                        type="text"
                        value={newBranchName}
                        onChange={(e) => {
                          setNewBranchName(e.target.value);
                          if (branchError) setBranchError(null);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            void handleCreateBranch();
                          } else if (e.key === 'Escape') {
                            cancelBranchCreation();
                          }
                        }}
                        placeholder="Branch name"
                        disabled={createBranchLoading}
                        className="w-full px-2 py-1 text-[12px] bg-[#0b1118] border border-[rgba(214,228,243,0.08)] rounded-md text-[#eef3f8] placeholder-[#627181] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#f7a41d] focus:border-[rgba(214,228,243,0.18)] disabled:opacity-50"
                      />
                      {branchError && (
                        <div className="text-[10px] text-[#f7a41d]">{branchError}</div>
                      )}
                    </div>
                  ) : (
                    <>
                      <button
                        onClick={startBranchCreation}
                        className="w-full text-left px-3 py-1.5 text-[12px] text-[#8d9cac] hover:bg-[rgba(214,228,243,0.06)] hover:text-[#eef3f8] transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#f7a41d] flex items-center gap-1.5"
                      >
                        <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2}>
                          <path strokeLinecap="round" strokeLinejoin="round" d="M12 4v16m8-8H4" />
                        </svg>
                        <span>Create branch</span>
                      </button>
                      <div className="my-1 border-t border-[rgba(214,228,243,0.08)]" />
                      {branchLoading ? (
                        <div className="px-3 py-2 flex items-center gap-2 text-[11px] text-[#627181]">
                          <LoadingSpinner size="sm" color="gray" />
                          Loading branches…
                        </div>
                      ) : branches.length === 0 ? (
                        <div className="px-3 py-2 text-[11px] text-[#627181]">No branches found</div>
                      ) : (
                        branches.map((branch) => (
                          <button
                            key={branch.name}
                            onClick={() => switchBranch(branch.name)}
                            disabled={branch.current}
                            className={`w-full text-left px-3 py-1.5 text-[12px] transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#f7a41d] ${
                              branch.current
                                ? 'bg-[rgba(247,164,29,0.12)] text-[#eef3f8] cursor-default'
                                : 'text-[#8d9cac] hover:bg-[rgba(214,228,243,0.06)] hover:text-[#eef3f8]'
                            }`}
                          >
                            <span className="font-mono">{branch.name}</span>
                            {branch.remote && <span className="ml-2 text-[10px] text-[#627181]">{branch.remote}</span>}
                          </button>
                        ))
                      )}
                    </>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
        {gitStatus && (
          <button
            onClick={openRemote}
            disabled={remoteLoading}
            title="Open remote repository"
            className="flex items-center gap-1.5 px-2 py-1 rounded-md text-[11px] text-[#627181] hover:text-[#eef3f8] hover:bg-[rgba(214,228,243,0.06)] transition-colors disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#f7a41d]"
          >
            <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2}>
              <circle cx="12" cy="12" r="10" />
              <line x1="2" y1="12" x2="22" y2="12" />
              <path strokeLinecap="round" strokeLinejoin="round" d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" />
            </svg>
            {remoteLoading ? 'Opening…' : 'Remote'}
          </button>
        )}
      </div>

      <div className="flex-1 overflow-y-auto p-4">
        {loading && !gitStatus && (
          <div className="flex items-center justify-center py-8">
            <LoadingSpinner size="sm" color="gray" />
          </div>
        )}

        {error && (
          <div className="mb-4 p-3 rounded-lg bg-[#f7a41d]/10 border border-[#f7a41d]/20 text-[12px] text-[#DE7356]">
            <div className="mb-2">{error}</div>
            {isNotARepo && (
              <button
                onClick={handleInitRepo}
                disabled={initLoading}
                className="px-3 py-1.5 rounded-lg bg-[#f7a41d] text-[#1b1203] text-[11px] font-medium hover:bg-[#e0920f] disabled:opacity-50 transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#f7a41d]"
              >
                {initLoading ? 'Initializing…' : 'Initialize Git repository'}
              </button>
            )}
          </div>
        )}

        {gitStatus && entries.length === 0 && !loading && (
          <div className="flex flex-col items-center justify-center py-8 text-center">
            <svg className="w-8 h-8 text-[#4a4a48] mb-2" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} viewBox="0 0 24 24">
              <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
              <polyline points="14 2 14 8 20 8" />
              <path d="M9 15l2 2 4-4" />
            </svg>
            <span className="text-[12px] text-[#627181]">No changes</span>
          </div>
        )}

        {entries.length > 0 && (
          <div className="space-y-1 mb-4">
            {entries.map((entry) => (
              <button
                key={`${entry.status}:${entry.path}`}
                type="button"
                onClick={() => entry.oldPath ? onOpenDiff?.(entry.path, entry.oldPath) : onOpenDiff?.(entry.path)}
                disabled={!onOpenDiff}
                className={`w-full flex items-center gap-2 px-2 py-1.5 rounded-md text-left transition-colors ${
                  onOpenDiff ? 'hover:bg-[rgba(214,228,243,0.05)] cursor-pointer' : 'cursor-default'
                }`}
                title={onOpenDiff ? `View diff: ${entry.path}` : entry.status}
              >
                <span
                  className="flex-shrink-0 w-5 text-[10px] font-semibold font-mono text-center"
                  style={{ color: entry.color }}
                >
                  {entry.label}
                </span>
                <span className="text-[11px] text-[#8d9cac] truncate font-mono" title={entry.oldPath ? `${entry.oldPath} -> ${entry.path}` : entry.path}>
                  {entry.oldPath ? `${entry.oldPath} -> ${entry.path}` : entry.path}
                </span>
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="p-4 border-t border-[rgba(214,228,243,0.06)] space-y-3">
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
            className="w-full px-3 py-2 text-[12px] bg-[#0b1118] border border-[rgba(214,228,243,0.08)] rounded-lg text-[#eef3f8] placeholder-[#627181] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#f7a41d] focus:border-[rgba(214,228,243,0.18)] disabled:opacity-50 transition-colors"
          />
          {inlineError && (
            <div className="text-[11px] text-[#f7a41d]">{inlineError}</div>
          )}
        </div>

        <div className="flex gap-2">
          <button
            onClick={handleCommit}
            disabled={committing || pushing || entries.length === 0}
            className="flex-1 px-3 py-1.5 text-[12px] font-medium rounded-lg bg-[#f7a41d] text-[#1b1203] hover:bg-[#e0920f] disabled:opacity-50 disabled:cursor-not-allowed transition-colors flex items-center justify-center gap-1.5 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#f7a41d]"
          >
            {committing && <LoadingSpinner size="sm" color="dark" />}
            <span>Commit</span>
          </button>
          <button
            onClick={handlePull}
            disabled={committing || pushing || pulling}
            className="flex-1 px-3 py-1.5 text-[12px] font-medium rounded-lg bg-[rgba(214,228,243,0.06)] text-[#eef3f8] hover:bg-[rgba(214,228,243,0.10)] disabled:opacity-50 disabled:cursor-not-allowed transition-colors flex items-center justify-center gap-1.5 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#f7a41d]"
          >
            {pulling && <LoadingSpinner size="sm" color="gray" />}
            <span>Pull</span>
          </button>
          <button
            onClick={handlePush}
            disabled={committing || pushing || pulling}
            className="flex-1 px-3 py-1.5 text-[12px] font-medium rounded-lg bg-[rgba(214,228,243,0.06)] text-[#eef3f8] hover:bg-[rgba(214,228,243,0.10)] disabled:opacity-50 disabled:cursor-not-allowed transition-colors flex items-center justify-center gap-1.5 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#f7a41d]"
          >
            {pushing && <LoadingSpinner size="sm" color="gray" />}
            <span>Push</span>
          </button>
        </div>
      </div>
    </div>
  );
}

function normalizeGitRemoteUrl(remote: string): string | null {
  if (!remote) return null;
  // git@github.com:owner/repo.git -> https://github.com/owner/repo
  const sshMatch = remote.match(/^git@github\.com:([^/]+)\/(.+?)(?:\.git)?$/);
  if (sshMatch) {
    return `https://github.com/${sshMatch[1]}/${sshMatch[2]}`;
  }
  // https://github.com/owner/repo.git -> https://github.com/owner/repo
  if (remote.startsWith('https://github.com/')) {
    return remote.replace(/\.git$/, '');
  }
  return null;
}
