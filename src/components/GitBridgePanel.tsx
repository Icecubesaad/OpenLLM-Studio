import { useState, useEffect } from 'react';
import {
  gitGetStatus,
  gitCreateBranch,
  gitCommitChanges,
  gitPushBranch,
  gitPullBranch,
  gitCreatePullRequest,
} from '../lib/tauri';

export function GitBridgePanel({ workspaceRoot }: { workspaceRoot: string }) {
  const [status, setStatus] = useState('');
  const [branchName, setBranchName] = useState('');
  const [commitMessage, setCommitMessage] = useState('');
  const [prTitle, setPrTitle] = useState('');
  const [prBody, setPrBody] = useState('');
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadStatus = async () => {
    try {
      const s = await gitGetStatus(workspaceRoot);
      setStatus(s || 'No changes');
    } catch (e) {
      setError(String(e));
    }
  };

  useEffect(() => {
    loadStatus();
  }, [workspaceRoot]);

  const run = async (label: string, fn: () => Promise<string>) => {
    setLoading(true);
    setError(null);
    setResult(null);
    try {
      const res = await fn();
      setResult(`${label}: ${res}`);
      await loadStatus();
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="h-full flex flex-col bg-[#1a1a18] text-[#e8e4dc]">
      <div className="px-4 py-3 border-b border-[rgba(250,249,245,0.06)]">
        <h2 className="text-sm font-semibold">Git Bridge</h2>
        <p className="text-[11px] text-[#6c6a64] mt-0.5">Branch, commit, push, and open PRs.</p>
      </div>

      <div className="flex-1 overflow-y-auto p-4 space-y-4">
        {error && <div className="rounded-lg bg-red-900/10 border border-red-800/30 p-2 text-xs text-red-400">{error}</div>}
        {result && <div className="rounded-lg bg-emerald-900/10 border border-emerald-800/30 p-2 text-xs text-emerald-400">{result}</div>}

        <div className="rounded-lg bg-[#252320] border border-[rgba(250,249,245,0.06)] p-3">
          <p className="text-[11px] text-[#a09d96] mb-1">Status</p>
          <pre className="text-[11px] font-mono text-[#e8e4dc] whitespace-pre-wrap">{status}</pre>
          <button onClick={loadStatus} disabled={loading} className="mt-2 text-[11px] px-2 py-1 rounded bg-[#C15F3C] text-white disabled:opacity-50">Refresh</button>
        </div>

        <div className="space-y-2">
          <label className="text-[11px] text-[#a09d96]">Branch name</label>
          <input value={branchName} onChange={(e) => setBranchName(e.target.value)} placeholder="feature/my-change" className="w-full px-3 py-2 bg-[#1a1a18] border border-[rgba(250,249,245,0.08)] rounded-lg text-xs text-[#e8e4dc] focus:border-[#C15F3C] outline-none" />
          <div className="flex gap-2">
            <button onClick={() => run('Branch created', () => gitCreateBranch({ workspace_root: workspaceRoot, branch_name: branchName, base_branch: 'main' }))} disabled={loading || !branchName} className="flex-1 py-1.5 rounded-lg bg-[#C15F3C] text-white text-xs font-medium disabled:opacity-50">Create Branch</button>
            <button onClick={() => run('Pushed', () => gitPushBranch({ workspace_root: workspaceRoot, remote_name: 'origin', branch_name: branchName }))} disabled={loading || !branchName} className="flex-1 py-1.5 rounded-lg bg-[#252320] border border-[rgba(250,249,245,0.08)] text-[#e8e4dc] text-xs font-medium disabled:opacity-50">Push</button>
          </div>
        </div>

        <div className="space-y-2">
          <label className="text-[11px] text-[#a09d96]">Commit message</label>
          <input value={commitMessage} onChange={(e) => setCommitMessage(e.target.value)} placeholder="feat: ..." className="w-full px-3 py-2 bg-[#1a1a18] border border-[rgba(250,249,245,0.08)] rounded-lg text-xs text-[#e8e4dc] focus:border-[#C15F3C] outline-none" />
          <button onClick={() => run('Committed', () => gitCommitChanges({ workspace_root: workspaceRoot, message: commitMessage }))} disabled={loading || !commitMessage} className="w-full py-1.5 rounded-lg bg-[#252320] border border-[rgba(250,249,245,0.08)] text-[#e8e4dc] text-xs font-medium disabled:opacity-50">Commit All</button>
        </div>

        <div className="space-y-2">
          <label className="text-[11px] text-[#a09d96]">Pull from main</label>
          <button onClick={() => run('Pulled', () => gitPullBranch({ workspace_root: workspaceRoot, remote_name: 'origin', branch_name: 'main' }))} disabled={loading} className="w-full py-1.5 rounded-lg bg-[#252320] border border-[rgba(250,249,245,0.08)] text-[#e8e4dc] text-xs font-medium disabled:opacity-50">Pull origin/main</button>
        </div>

        <div className="space-y-2">
          <label className="text-[11px] text-[#a09d96]">Pull request</label>
          <input value={prTitle} onChange={(e) => setPrTitle(e.target.value)} placeholder="PR title" className="w-full px-3 py-2 bg-[#1a1a18] border border-[rgba(250,249,245,0.08)] rounded-lg text-xs text-[#e8e4dc] focus:border-[#C15F3C] outline-none" />
          <textarea value={prBody} onChange={(e) => setPrBody(e.target.value)} placeholder="PR body" rows={3} className="w-full px-3 py-2 bg-[#1a1a18] border border-[rgba(250,249,245,0.08)] rounded-lg text-xs text-[#e8e4dc] focus:border-[#C15F3C] outline-none resize-none" />
          <button onClick={() => run('PR created', () => gitCreatePullRequest({ workspace_root: workspaceRoot, title: prTitle, body: prBody, head_branch: branchName, base_branch: 'main' }))} disabled={loading || !prTitle || !branchName} className="w-full py-1.5 rounded-lg bg-[#C15F3C] text-white text-xs font-medium disabled:opacity-50">Create Pull Request</button>
        </div>
      </div>
    </div>
  );
}
