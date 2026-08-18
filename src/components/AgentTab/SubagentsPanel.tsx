import { useEffect, useMemo, useState } from 'react';
import {
  subscribeSubagentActivity,
  listSubagentActivities,
  type SubagentActivity,
  type SubagentToolCall,
} from '../../lib/coding/subagents';
import { cn } from '../../lib/utils';

interface SubagentsPanelProps {
  /** Active session ID — only activities for this chat are shown. */
  sessionId?: string | null;
}

function formatElapsed(startedAt: number, endedAt?: number): string {
  const seconds = Math.max(0, Math.floor(((endedAt ?? Date.now()) - startedAt) / 1000));
  if (seconds < 60) return `${seconds}s`;
  return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

function statusMeta(status: SubagentActivity['status']) {
  switch (status) {
    case 'running':
      return { label: 'Running', dot: 'bg-dark-warning animate-pulse', text: 'text-dark-warning', tint: 'border-dark-warning/25 bg-dark-warning/5' };
    case 'starting':
      return { label: 'Starting', dot: 'bg-dark-warning/60 animate-pulse', text: 'text-dark-warning', tint: 'border-dark-warning/20 bg-dark-warning/[0.03]' };
    case 'completed':
      return { label: 'Completed', dot: 'bg-dark-success', text: 'text-dark-success', tint: 'border-[rgba(250,249,245,0.07)] bg-[rgba(250,249,245,0.015)]' };
    default:
      return { label: 'Failed', dot: 'bg-dark-danger', text: 'text-dark-danger', tint: 'border-dark-danger/25 bg-dark-danger/[0.03]' };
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
        <Spinner className="w-3 h-3 text-dark-warning flex-shrink-0" />
      ) : failed ? (
        <svg className="w-3 h-3 text-dark-danger flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2} aria-hidden="true"><path strokeLinecap="round" d="m6 6 12 12M18 6 6 18" /></svg>
      ) : (
        <svg className="w-3 h-3 text-dark-success flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2} aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" d="m5 13 4 4L19 7" /></svg>
      )}
      <span className={cn('flex-shrink-0', failed ? 'text-dark-danger' : running ? 'text-dark-warning' : 'text-ink-muted')}>{call.name}</span>
      {call.summary && <span className="text-ink-faint truncate min-w-0" title={call.summary}>{call.summary}</span>}
    </div>
  );
}

function SubagentCard({ activity }: { activity: SubagentActivity }) {
  const live = activity.status === 'running' || activity.status === 'starting';
  const [expanded, setExpanded] = useState(live);
  const meta = statusMeta(activity.status);

  useEffect(() => {
    if (live) setExpanded(true);
  }, [live]);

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
        {live && <span className="text-[10px] text-dark-warning font-mono tabular-nums flex-shrink-0">{activity.step}/{activity.maxSteps}</span>}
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
          {live && activity.currentTool && <div className="flex items-center gap-1.5 text-[11px] text-dark-warning"><Spinner className="w-3 h-3" /><span className="font-mono truncate">{activity.currentTool}</span></div>}
          {activity.filesRead.length > 0 && (
            <section aria-label="Files read" className="space-y-1">
              <p className="text-[10px] text-ink-faint uppercase tracking-wide">Files read</p>
              {activity.filesRead.slice(0, 8).map((path) => {
                const name = path.split(/[\\/]+/).filter(Boolean).pop() || path;
                return <p key={path} className="text-[11px] text-ink-muted font-mono truncate pl-1" title={path}>{name}</p>;
              })}
              {activity.filesRead.length > 8 && <p className="text-[10px] text-ink-faint pl-1">+{activity.filesRead.length - 8} more</p>}
            </section>
          )}
          <div className="flex items-center gap-1.5 text-[11px] text-ink-faint"><ClockIcon /><span>{formatElapsed(activity.startedAt, activity.endedAt)}</span></div>
          {activity.resultPreview && (
            <div className={cn('rounded-cta p-2 border', activity.status === 'failed' ? 'border-dark-danger/20 bg-dark-danger/[0.04]' : 'border-[rgba(250,249,245,0.06)] bg-[rgba(250,249,245,0.02)]')}>
              <p className={cn('text-[10px] uppercase tracking-wide mb-1', activity.status === 'failed' ? 'text-dark-danger' : 'text-ink-faint')}>{activity.status === 'failed' ? 'Error' : 'Result'}</p>
              <p className={cn('text-[12px] whitespace-pre-wrap break-words line-clamp-6', activity.status === 'failed' ? 'text-dark-danger' : 'text-ink-soft')}>{activity.resultPreview}</p>
            </div>
          )}
        </div>
      )}
    </article>
  );
}

export function SubagentsPanel({ sessionId }: SubagentsPanelProps) {
  const [activities, setActivities] = useState<SubagentActivity[]>(() => listSubagentActivities(sessionId ?? undefined));
  const [ready, setReady] = useState(false);

  useEffect(() => {
    setReady(false);
    setActivities(listSubagentActivities(sessionId ?? undefined));
    setReady(true);
    return subscribeSubagentActivity(() => setActivities(listSubagentActivities(sessionId ?? undefined)));
  }, [sessionId]);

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
          {running > 0 && <span className="text-dark-warning flex items-center gap-1"><span className="w-1.5 h-1.5 rounded-full bg-dark-warning animate-pulse" />{running} running</span>}
          {completed > 0 && <span className="text-dark-success">{completed} done</span>}
          {failed > 0 && <span className="text-dark-danger">{failed} failed</span>}
        </div>
      </header>
      <div className="flex-1 min-h-0 overflow-y-auto p-2 space-y-2" aria-live="polite">
        {!ready ? (
          <div className="flex items-center justify-center h-full gap-2 text-[12px] text-ink-faint"><Spinner className="w-4 h-4 text-[#C15F3C]" />Loading subagent activity…</div>
        ) : activities.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-full text-center px-4">
            <div className="w-10 h-10 rounded-xl bg-[rgba(250,249,245,0.03)] flex items-center justify-center mb-3"><SubagentIcon className="w-5 h-5 text-ink-faint" /></div>
            <p className="text-[13px] text-ink-muted">No subagent activity yet</p>
            <p className="text-[11px] text-ink-faint mt-1 max-w-[240px]">When the agent delegates work, live progress and completed results appear here for this chat.</p>
          </div>
        ) : grouped.map((group, index) => (
          <section key={group.batchId ?? `solo-${index}`} className="space-y-1.5">
            {group.batchId && group.activities.length > 1 && <p className="text-[10px] text-ink-faint uppercase tracking-wide px-1">Parallel batch · {group.activities.length} agents</p>}
            {group.activities.map((activity) => <SubagentCard key={activity.id} activity={activity} />)}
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
  return <svg className={className} fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.5} aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426 2.924-1.756 3.35 0" /></svg>;
}
