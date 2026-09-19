import { useEffect, useMemo, useState } from 'react';
import {
  approveSubagentWorktreeMerge,
  discardSubagentWorktree,
  subscribeSubagentActivity,
  listSubagentActivities,
  type SubagentActivity,
  type SubagentWorktreeReview,
  type SubagentToolCall,
} from '../../lib/coding/subagents';
import { cn } from '../../lib/utils';

interface SubagentsPanelProps {
  /** Active session ID — only activities for this chat are shown. */
  sessionId?: string | null;
  /** Codex-like drill-in: click a files-read row to open the file. */
  onOpenFile?: (path: string) => void;
}

function formatElapsed(startedAt: number, endedAt?: number): string {
  const seconds = Math.max(0, Math.floor(((endedAt ?? Date.now()) - startedAt) / 1000));
  if (seconds < 60) return `${seconds}s`;
  return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

function statusMeta(status: SubagentActivity['status']) {
  switch (status) {
    case 'running':
      return { label: 'Running', dot: 'bg-[#C15F3C] animate-pulse', text: 'text-[#D38A70]', tint: 'border-[rgba(193,95,60,0.25)] bg-[rgba(193,95,60,0.05)]' };
    case 'starting':
      return { label: 'Starting', dot: 'bg-[rgba(193,95,60,0.6)] animate-pulse', text: 'text-[#D38A70]', tint: 'border-[rgba(193,95,60,0.2)] bg-[rgba(193,95,60,0.03)]' };
    case 'completed':
      return { label: 'Completed', dot: 'bg-[#7AC090]', text: 'text-[#7AC090]', tint: 'border-[rgba(250,249,245,0.07)] bg-[rgba(250,249,245,0.015)]' };
    default:
      return { label: 'Failed', dot: 'bg-[#E07070]', text: 'text-[#E07070]', tint: 'border-[rgba(224,112,112,0.25)] bg-[rgba(224,112,112,0.03)]' };
  }
}

function StatusDot({ status }: { status: SubagentActivity['status'] }) {
  const meta = statusMeta(status);
  return <span className={cn('w-2 h-2 rounded-full flex-shrink-0', meta.dot)} aria-label={meta.label} role="img" />;
}

function ToolCallRow({ call }: { call: SubagentToolCall }) {
  const running = call.status === 'running';
  const failed = call.status === 'error';
  return (
    <div className="flex items-center gap-1.5 text-[11px] font-mono min-w-0">
      {running ? (
        <Spinner className="w-3 h-3 text-[#C15F3C] flex-shrink-0" />
      ) : failed ? (
        <svg className="w-3 h-3 text-[#E07070] flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2} aria-hidden="true"><path strokeLinecap="round" d="m6 6 12 12M18 6 6 18" /></svg>
      ) : (
        <svg className="w-3 h-3 text-[#7AC090] flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2} aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" d="m5 13 4 4L19 7" /></svg>
      )}
      <span className={cn('flex-shrink-0', failed ? 'text-[#E07070]' : running ? 'text-[#D38A70]' : 'text-ink-muted')}>{call.name}</span>
      {call.summary && <span className="text-ink-faint truncate min-w-0" title={call.summary}>{call.summary}</span>}
    </div>
  );
}

function reviewMeta(review: SubagentWorktreeReview) {
  switch (review.status) {
    case 'pending':
      return { label: 'Pending review', text: 'text-[#D38A70]', border: 'border-[rgba(193,95,60,0.25)]', background: 'bg-[rgba(193,95,60,0.05)]' };
    case 'blocked':
      return { label: 'Blocked', text: 'text-[#E07070]', border: 'border-[rgba(224,112,112,0.25)]', background: 'bg-[rgba(224,112,112,0.04)]' };
    case 'merged':
      return { label: 'Merged', text: 'text-[#7AC090]', border: 'border-[rgba(122,192,144,0.2)]', background: 'bg-[rgba(122,192,144,0.04)]' };
    case 'discarded':
      return { label: 'Discarded', text: 'text-ink-muted', border: 'border-[rgba(250,249,245,0.08)]', background: 'bg-[rgba(250,249,245,0.025)]' };
  }
}

function SubagentCard({ activity, onOpenFile }: { activity: SubagentActivity; onOpenFile?: (path: string) => void }) {
  const live = activity.status === 'running' || activity.status === 'starting';
  const [expanded, setExpanded] = useState(live);
  const [reviewAction, setReviewAction] = useState<'merge' | 'discard' | null>(null);
  const [reviewError, setReviewError] = useState<string | null>(null);
  const meta = statusMeta(activity.status);
  const review = activity.worktreeReview;
  const reviewStyle = review ? reviewMeta(review) : null;
  const reviewActionable = review?.status === 'pending' || review?.status === 'blocked';

  useEffect(() => {
    if (live) setExpanded(true);
  }, [live]);

  const runReviewAction = async (action: 'merge' | 'discard') => {
    if (!reviewActionable || reviewAction) return;
    const fileCount = review?.filesChanged.length ?? 0;
    if (!window.confirm(
      action === 'merge'
        ? `Merge ${fileCount} isolated file${fileCount === 1 ? '' : 's'} into the current workspace? Review the changed-file list first.`
        : `Discard ${fileCount} isolated file${fileCount === 1 ? '' : 's'}? This cannot be undone.`,
    )) return;

    setReviewError(null);
    setReviewAction(action);
    try {
      if (action === 'merge') {
        await approveSubagentWorktreeMerge(activity.id);
      } else {
        await discardSubagentWorktree(activity.id);
      }
    } catch (error) {
      setReviewError(error instanceof Error ? error.message : String(error));
    } finally {
      setReviewAction(null);
    }
  };

  return (
    <article className={cn('rounded-card border overflow-hidden transition-colors min-w-0', meta.tint)}>
      <button
        type="button"
        onClick={() => setExpanded((value) => !value)}
        aria-expanded={expanded}
        aria-label={`${expanded ? 'Collapse' : 'Expand'} ${activity.agentName}: ${activity.description}`}
        className="w-full flex items-center gap-2 px-2.5 py-2 text-left min-w-0 hover:bg-[rgba(250,249,245,0.025)] transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#C15F3C]"
      >
        <StatusDot status={activity.status} />
        <span className={cn('flex-shrink-0 px-1.5 py-0.5 rounded-cta border text-[10px] font-mono font-medium', meta.tint, meta.text)}>{activity.agentName}</span>
        <span className="text-[12px] text-ink-muted truncate min-w-0 flex-1">{activity.description}</span>
        {live && <span className="text-[10px] text-[#D38A70] font-mono tabular-nums flex-shrink-0">{activity.step}/{activity.maxSteps}</span>}
        {activity.toolCalls.length > 0 && <span className="text-[10px] text-ink-faint font-mono flex-shrink-0 px-1 py-0.5 rounded bg-[rgba(250,249,245,0.04)]">{activity.toolCalls.length} tools</span>}
        <svg className={cn('w-3 h-3 text-ink-faint flex-shrink-0 transition-transform', expanded && 'rotate-180')} fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2} aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" d="m19 9-7 7-7-7" /></svg>
      </button>

      {expanded && (
        <div className="px-2.5 pb-2.5 space-y-2 min-w-0 border-t border-[rgba(250,249,245,0.06)] pt-2">
          {activity.toolCalls.length > 0 && (
            <section aria-label="Tool calls" className="space-y-1">
              <p className="text-[10px] text-ink-faint uppercase tracking-wide">Tool calls</p>
              <div className="space-y-1 pl-1">{activity.toolCalls.map((call, index) => <ToolCallRow key={`${call.name}-${index}`} call={call} />)}</div>
            </section>
          )}
          {live && activity.currentTool && <div className="flex items-center gap-1.5 text-[11px] text-[#D38A70]"><Spinner className="w-3 h-3" /><span className="font-mono truncate">{activity.currentTool}</span></div>}
          {activity.filesRead.length > 0 && (
            <section aria-label="Files read" className="space-y-1">
              <p className="text-[10px] text-ink-faint uppercase tracking-wide">Files read</p>
              {activity.filesRead.slice(0, 8).map((path) => {
                const name = path.split(/[\\/]+/).filter(Boolean).pop() || path;
                // Codex-like drill-in: clicking a file opens it in the inspector.
                return onOpenFile ? (
                  <button
                    key={path}
                    type="button"
                    onClick={() => onOpenFile(path)}
                    title={`Open ${path}`}
                    className="block w-full text-left text-[11px] text-ink-muted font-mono truncate pl-1 rounded hover:text-[#faf9f5] hover:bg-[rgba(250,249,245,0.04)] transition-colors cursor-pointer"
                  >
                    {name}
                  </button>
                ) : (
                  <p key={path} className="text-[11px] text-ink-muted font-mono truncate pl-1" title={path}>{name}</p>
                );
              })}
              {activity.filesRead.length > 8 && <p className="text-[10px] text-ink-faint pl-1">+{activity.filesRead.length - 8} more</p>}
            </section>
          )}
          <div className="flex items-center gap-1.5 text-[11px] text-ink-faint"><ClockIcon /><span>{formatElapsed(activity.startedAt, activity.endedAt)}</span></div>
          {activity.resultPreview && (
            <div className={cn('rounded-cta p-2 border', activity.status === 'failed' ? 'border-[rgba(224,112,112,0.2)] bg-[rgba(224,112,112,0.04)]' : 'border-[rgba(250,249,245,0.06)] bg-[rgba(250,249,245,0.02)]')}>
              <p className={cn('text-[10px] uppercase tracking-wide mb-1', activity.status === 'failed' ? 'text-[#E07070]' : 'text-ink-faint')}>{activity.status === 'failed' ? 'Error' : 'Result'}</p>
              <p className={cn('text-[12px] whitespace-pre-wrap break-words line-clamp-6', activity.status === 'failed' ? 'text-[#E07070]' : 'text-ink-soft')}>{activity.resultPreview}</p>
            </div>
          )}
          {review && reviewStyle && (
            <section
              aria-label="Worktree review"
              className={cn('rounded-cta border p-2 space-y-2', reviewStyle.border, reviewStyle.background)}
            >
              <div className="flex items-center justify-between gap-2">
                <p className="text-[10px] text-ink-faint uppercase tracking-wide">Isolated worktree</p>
                <span className={cn('text-[10px] font-medium', reviewStyle.text)}>{reviewStyle.label}</span>
              </div>
              {review.filesChanged.length > 0 ? (
                <div className="space-y-1" aria-label="Changed files">
                  <p className="text-[10px] text-ink-faint">Changed files</p>
                  {review.filesChanged.slice(0, 12).map((path) => (
                    onOpenFile ? (
                      <button
                        key={path}
                        type="button"
                        onClick={() => onOpenFile(path)}
                        className="block w-full text-left text-[11px] text-ink-muted font-mono truncate rounded px-1 hover:text-[#faf9f5] hover:bg-[rgba(250,249,245,0.04)]"
                        title={`Open ${path}`}
                      >
                        {path}
                      </button>
                    ) : (
                      <p key={path} className="text-[11px] text-ink-muted font-mono truncate" title={path}>{path}</p>
                    )
                  ))}
                  {review.filesChanged.length > 12 && <p className="text-[10px] text-ink-faint">+{review.filesChanged.length - 12} more</p>}
                </div>
              ) : (
                <p className="text-[11px] text-ink-muted">No safe file list is available; changes remain isolated.</p>
              )}
              {review.reason && review.status !== 'pending' && (
                <p className={cn('text-[11px] break-words', review.status === 'blocked' ? 'text-[#E07070]' : 'text-ink-faint')}>
                  {review.reason}
                </p>
              )}
              {reviewActionable && (
                <div className="flex items-center gap-1.5 pt-0.5">
                  <button
                    type="button"
                    onClick={() => void runReviewAction('merge')}
                    disabled={reviewAction !== null}
                    aria-busy={reviewAction === 'merge'}
                    className="rounded-cta border border-[rgba(122,192,144,0.35)] bg-[rgba(122,192,144,0.08)] px-2 py-1 text-[11px] text-[#9ad0aa] hover:bg-[rgba(122,192,144,0.14)] disabled:opacity-50"
                  >
                    {reviewAction === 'merge' ? 'Merging…' : 'Review & merge'}
                  </button>
                  <button
                    type="button"
                    onClick={() => void runReviewAction('discard')}
                    disabled={reviewAction !== null}
                    aria-busy={reviewAction === 'discard'}
                    className="rounded-cta border border-[rgba(224,112,112,0.3)] px-2 py-1 text-[11px] text-[#E07070] hover:bg-[rgba(224,112,112,0.08)] disabled:opacity-50"
                  >
                    {reviewAction === 'discard' ? 'Discarding…' : 'Discard'}
                  </button>
                </div>
              )}
              {reviewError && <p className="text-[11px] text-[#E07070] break-words">{reviewError}</p>}
            </section>
          )}
        </div>
      )}
    </article>
  );
}

export function SubagentsPanel({ sessionId, onOpenFile }: SubagentsPanelProps) {
  const [activities, setActivities] = useState<SubagentActivity[]>(() => listSubagentActivities(sessionId ?? undefined));
  // Re-render every second while any card is live so the elapsed clock ticks.
  // Static `formatElapsed` output otherwise freezes at the mount-time value.
  const [, setNow] = useState(() => Date.now());

  useEffect(() => {
    // Activities come from a synchronous in-memory store, so there is no load
    // phase to show — read the current value, then follow live updates.
    setActivities(listSubagentActivities(sessionId ?? undefined));
    return subscribeSubagentActivity(() => setActivities(listSubagentActivities(sessionId ?? undefined)));
  }, [sessionId]);

  const hasLive = activities.some(
    (activity) => activity.status === 'running' || activity.status === 'starting',
  );

  useEffect(() => {
    if (!hasLive) return;
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [hasLive]);

  const grouped = useMemo(() => {
    const byBatch = new Map<string | undefined, SubagentActivity[]>();
    for (const activity of activities) {
      const group = byBatch.get(activity.batchId) ?? [];
      group.push(activity);
      byBatch.set(activity.batchId, group);
    }
    const groups = Array.from(byBatch, ([batchId, group]) => ({ batchId, activities: group }));
    for (const group of groups) {
      group.activities.sort((a, b) => {
        const aLive = a.status === 'running' || a.status === 'starting';
        const bLive = b.status === 'running' || b.status === 'starting';
        if (aLive !== bLive) return aLive ? -1 : 1;
        return b.startedAt - a.startedAt;
      });
    }
    return groups.sort((a, b) => {
      const aLive = a.activities.some((item) => item.status === 'running' || item.status === 'starting');
      const bLive = b.activities.some((item) => item.status === 'running' || item.status === 'starting');
      if (aLive !== bLive) return aLive ? -1 : 1;
      return (b.activities[0]?.startedAt || 0) - (a.activities[0]?.startedAt || 0);
    });
  }, [activities]);

  const running = activities.filter((activity) => activity.status === 'running' || activity.status === 'starting').length;
  const completed = activities.filter((activity) => activity.status === 'completed').length;
  const failed = activities.filter((activity) => activity.status === 'failed').length;

  return (
    <div className="h-full flex flex-col overflow-hidden min-w-0 bg-[#111110]">
      <header className="flex-shrink-0 flex items-center gap-2 px-3 h-10 border-b border-[rgba(250,249,245,0.06)] min-w-0">
        <SubagentIcon className="w-4 h-4 text-[#C15F3C] flex-shrink-0" />
        <h2 className="text-[12px] font-medium text-[#e8e4dc] flex-shrink-0">Subagents</h2>
        <div className="flex items-center gap-2 min-w-0 text-[10px]" aria-live="polite">
          {running > 0 && <span className="text-[#D38A70] flex items-center gap-1"><span className="w-1.5 h-1.5 rounded-full bg-[#C15F3C] animate-pulse" />{running} running</span>}
          {completed > 0 && <span className="text-[#7AC090]">{completed} done</span>}
          {failed > 0 && <span className="text-[#E07070]">{failed} failed</span>}
        </div>
      </header>
      <div className="flex-1 min-h-0 overflow-y-auto p-2 space-y-2" aria-live="polite">
        {activities.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-full text-center px-4">
            <div className="w-10 h-10 rounded-xl bg-[rgba(250,249,245,0.03)] flex items-center justify-center mb-3"><SubagentIcon className="w-5 h-5 text-ink-faint" /></div>
            <p className="text-[13px] text-ink-muted">No subagent activity yet</p>
            <p className="text-[11px] text-ink-faint mt-1 max-w-[240px]">When the agent delegates work, live progress and completed results appear here for this chat.</p>
          </div>
        ) : grouped.map((group, index) => (
          <section key={group.batchId ?? `solo-${index}`} className="space-y-1.5">
            {group.batchId && group.activities.length > 1 && <p className="text-[10px] text-ink-faint uppercase tracking-wide px-1">Parallel batch · {group.activities.length} agents</p>}
            {group.activities.map((activity) => <SubagentCard key={activity.id} activity={activity} onOpenFile={onOpenFile} />)}
          </section>
        ))}
      </div>
    </div>
  );
}

function Spinner({ className }: { className: string }) {
  return <svg className={`${className} animate-spin`} fill="none" viewBox="0 0 24 24" aria-hidden="true"><circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3" /><path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v4a4 4 0 00-4 4H4z" /></svg>;
}

function ClockIcon() {
  return <svg className="w-3 h-3 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2} aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>;
}

function SubagentIcon({ className }: { className: string }) {
  return <svg className={className} fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.5} aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" d="M18 18.72a9.094 9.094 0 003.741-.479 3 3 0 00-4.682-2.72m.94 3.198l.001.031c0 .225-.012.447-.037.666A11.944 11.944 0 0112 21c-2.17 0-4.207-.576-5.963-1.584A6.062 6.062 0 016 18.719m12 0a5.971 5.971 0 00-.941-3.197m0 0A5.995 5.995 0 0012 12.75a5.995 5.995 0 00-5.058 2.772m0 0a3 3 0 00-4.681 2.72 8.986 8.986 0 003.74.477m.94-3.197a5.971 5.971 0 00-.94 3.197M15 6.75a3 3 0 11-6 0 3 3 0 016 0zm6 3a2.25 2.25 0 11-4.5 0 2.25 2.25 0 014.5 0zm-13.5 0a2.25 2.25 0 11-4.5 0 2.25 2.25 0 014.5 0z" /></svg>;
}
