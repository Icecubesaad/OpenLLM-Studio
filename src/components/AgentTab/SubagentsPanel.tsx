import { useState, useEffect, useMemo } from 'react';
import {
  subscribeSubagentActivity,
  listSubagentActivities,
  type SubagentActivity,
} from '../../lib/coding/subagents';
import { cn } from '../../lib/utils';

interface SubagentsPanelProps {
  /** Active session ID — if provided, only subagents for this session are shown. */
  sessionId?: string | null;
}

function formatElapsed(startedAt: number, endedAt?: number): string {
  const end = endedAt ?? Date.now();
  const secs = Math.max(0, Math.floor((end - startedAt) / 1000));
  if (secs < 60) return `${secs}s`;
  const mins = Math.floor(secs / 60);
  const rem = secs % 60;
  return `${mins}m ${rem}s`;
}

function StatusDot({ status }: { status: SubagentActivity['status'] }) {
  const color =
    status === 'running'
      ? 'bg-amber-400 animate-pulse'
      : status === 'starting'
      ? 'bg-amber-400/50 animate-pulse'
      : status === 'completed'
      ? 'bg-[#3fb950]'
      : 'bg-red-400';
  return <span className={cn('w-2 h-2 rounded-full flex-shrink-0', color)} />;
}

/** One subagent activity card — collapsed by default, expand for details. */
function SubagentCard({ activity }: { activity: SubagentActivity }) {
  const [expanded, setExpanded] = useState(activity.status === 'running' || activity.status === 'starting');
  const isLive = activity.status === 'running' || activity.status === 'starting';

  // Auto-expand when running, collapse when done
  useEffect(() => {
    if (activity.status === 'running' || activity.status === 'starting') {
      setExpanded(true);
    }
  }, [activity.status]);

  return (
    <div
      className={cn(
        'rounded-lg border transition-colors',
        isLive
          ? 'border-amber-500/20 bg-amber-500/[0.02]'
          : activity.status === 'failed'
          ? 'border-red-500/15 bg-red-500/[0.01]'
          : 'border-[rgba(250,249,245,0.06)] bg-[rgba(250,249,245,0.015)]',
      )}
    >
      {/* Header */}
      <button
        className="w-full flex items-center gap-2 px-2.5 py-2 text-left"
        onClick={() => setExpanded(!expanded)}
      >
        <StatusDot status={activity.status} />
        <span
          className={cn(
            'flex-shrink-0 px-1.5 py-0.5 rounded text-[11px] font-mono font-medium',
            isLive
              ? 'bg-amber-500/15 text-amber-300/80'
              : activity.status === 'failed'
              ? 'bg-red-500/10 text-red-400/70'
              : 'bg-[rgba(250,249,245,0.06)] text-[#a09d96]',
          )}
        >
          {activity.agentName}
        </span>
        <span className="text-[12px] text-[#8a8a8a] min-w-0 overflow-hidden text-ellipsis whitespace-nowrap flex-1">
          {activity.description}
        </span>
        {/* Step counter */}
        {isLive && (
          <span className="text-[11px] text-amber-400/60 font-mono flex-shrink-0">
            {activity.step}/{activity.maxSteps}
          </span>
        )}
        {/* Chevron */}
        <svg
          className={cn('w-3 h-3 text-[#8a8a8a] flex-shrink-0 transition-transform', expanded ? '' : '-rotate-90')}
          fill="none"
          stroke="currentColor"
          viewBox="0 0 24 24"
          strokeWidth={2}
        >
          <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
        </svg>
      </button>

      {/* Expanded details */}
      {expanded && (
        <div className="px-2.5 pb-2.5 space-y-1.5">
          {/* Current tool */}
          {isLive && activity.currentTool && (
            <div className="flex items-center gap-1.5 text-[12px] text-amber-400/70">
              <svg className="w-3 h-3 animate-spin" viewBox="0 0 24 24" fill="none">
                <circle cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3" strokeOpacity="0.2" />
                <path d="M12 2a10 10 0 0 1 10 10" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
              </svg>
              <span className="font-mono">{activity.currentTool}</span>
            </div>
          )}
          {/* Files read */}
          {activity.filesRead.length > 0 && (
            <div className="space-y-0.5">
              <span className="text-[11px] text-[#8a8a8a] uppercase tracking-wide">Files read</span>
              {activity.filesRead.slice(0, 8).map((f, i) => {
                const parts = f.split(/[\\/]+/).filter(Boolean);
                const name = parts[parts.length - 1] || f;
                return (
                  <div key={i} className="text-[11.5px] text-[#a09d96] font-mono truncate pl-3" title={f}>
                    {name}
                  </div>
                );
              })}
              {activity.filesRead.length > 8 && (
                <div className="text-[11px] text-[#8a8a8a] pl-3">
                  +{activity.filesRead.length - 8} more
                </div>
              )}
            </div>
          )}
          {/* Elapsed time */}
          <div className="flex items-center gap-1.5 text-[11.5px] text-[#8a8a8a]">
            <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
            </svg>
            <span>{formatElapsed(activity.startedAt, activity.endedAt)}</span>
          </div>
          {/* Result preview */}
          {activity.status === 'completed' && activity.resultPreview && (
            <div className="mt-1 rounded bg-[rgba(250,249,245,0.03)] p-2">
              <span className="text-[11px] text-[#8a8a8a] uppercase tracking-wide block mb-1">Result</span>
              <p className="text-[12px] text-[#e8e4dc] whitespace-pre-wrap line-clamp-6">
                {activity.resultPreview}
              </p>
            </div>
          )}
          {activity.status === 'failed' && activity.resultPreview && (
            <div className="mt-1 rounded bg-red-500/[0.03] p-2">
              <span className="text-[11px] text-red-400/60 uppercase tracking-wide block mb-1">Error</span>
              <p className="text-[12px] text-red-400/80 whitespace-pre-wrap line-clamp-6">
                {activity.resultPreview}
              </p>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function SubagentsPanel({ sessionId }: SubagentsPanelProps) {
  const [activities, setActivities] = useState<SubagentActivity[]>(() =>
    listSubagentActivities(sessionId ?? undefined),
  );

  // Subscribe to live updates
  useEffect(() => {
    // Sync initial state
    setActivities(listSubagentActivities(sessionId ?? undefined));
    const unsub = subscribeSubagentActivity(() => {
      setActivities(listSubagentActivities(sessionId ?? undefined));
    });
    return unsub;
  }, [sessionId]);

  // Group by batchId
  const grouped = useMemo(() => {
    const groups: Array<{ batchId?: string; activities: SubagentActivity[] }> = [];
    const byBatch = new Map<string | undefined, SubagentActivity[]>();
    for (const a of activities) {
      const key = a.batchId;
      const arr = byBatch.get(key) ?? [];
      arr.push(a);
      byBatch.set(key, arr);
    }
    // Sort: running first, then most recent
    for (const [batchId, acts] of byBatch) {
      acts.sort((a, b) => {
        const aLive = a.status === 'running' || a.status === 'starting';
        const bLive = b.status === 'running' || b.status === 'starting';
        if (aLive && !bLive) return -1;
        if (!aLive && bLive) return 1;
        return b.startedAt - a.startedAt;
      });
      groups.push({ batchId, activities: acts });
    }
    groups.sort((a, b) => {
      const aLive = a.activities.some((x) => x.status === 'running' || x.status === 'starting');
      const bLive = b.activities.some((x) => x.status === 'running' || x.status === 'starting');
      if (aLive && !bLive) return -1;
      if (!aLive && bLive) return 1;
      return b.activities[0]?.startedAt - a.activities[0]?.startedAt;
    });
    return groups;
  }, [activities]);

  const runningCount = activities.filter(
    (a) => a.status === 'running' || a.status === 'starting',
  ).length;
  const completedCount = activities.filter((a) => a.status === 'completed').length;
  const failedCount = activities.filter((a) => a.status === 'failed').length;

  return (
    <div className="h-full flex flex-col overflow-hidden">
      {/* Header */}
      <div className="flex items-center gap-2 px-3 py-2 border-b border-[rgba(250,249,245,0.06)]">
        <svg className="w-4 h-4 text-amber-400/80 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.5}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z" />
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
        </svg>
        <h2 className="text-[13px] font-medium text-[#e8e4dc]">Subagents</h2>
        {runningCount > 0 && (
          <span className="text-[11px] text-amber-400/70 flex items-center gap-1">
            <span className="w-1.5 h-1.5 rounded-full bg-amber-400 animate-pulse" />
            {runningCount} running
          </span>
        )}
        {completedCount > 0 && (
          <span className="text-[11px] text-[#3fb950]/70">{completedCount} done</span>
        )}
        {failedCount > 0 && (
          <span className="text-[11px] text-red-400/70">{failedCount} failed</span>
        )}
      </div>

      {/* Activity list */}
      <div className="flex-1 overflow-y-auto p-2 space-y-2">
        {activities.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-full text-center px-4">
            <svg className="w-8 h-8 text-[#8a8a8a]/30 mb-2" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.5}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z" />
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
            </svg>
            <p className="text-[13px] text-[#8a8a8a]">No subagent activity yet</p>
            <p className="text-[12px] text-[#8a8a8a]/60 mt-0.5">
              When the agent delegates tasks to subagents, their progress will appear here.
            </p>
          </div>
        ) : (
          grouped.map((group, gi) => (
            <div key={group.batchId ?? `solo-${gi}`} className="space-y-1.5">
              {group.batchId && group.activities.length > 1 && (
                <div className="text-[10px] text-[#8a8a8a]/60 uppercase tracking-wide px-1">
                  Parallel batch ({group.activities.length})
                </div>
              )}
              {group.activities.map((a) => (
                <SubagentCard key={a.id} activity={a} />
              ))}
            </div>
          ))
        )}
      </div>
    </div>
  );
}
