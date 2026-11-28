import { useCallback, useEffect, useState } from 'react';
import {
  fleetCancel,
  fleetClaim,
  fleetComplete,
  fleetCreate,
  fleetFail,
  fleetList,
  fleetStats,
  userProfile,
  type FleetTaskStatsView,
  type FleetTaskStatusView,
  type FleetTaskView,
} from '../../lib/enterpriseIpc';
import {
  Button,
  EmptyState,
  Field,
  LoadingRows,
  Notice,
  Section,
  Select,
  StatusPill,
  TableShell,
  TextArea,
  TextInput,
  errorMessage,
} from '../settings/SettingsKit';
import { KpiRow, VolumeBar, denseTh, denseThRight, denseTd, denseTdRight } from './MetricsPrimitives';
import { RawErrorDetail, presentBackendError } from './ReceiptsPanel';
import { formatTimestamp, shortHash } from './enterpriseUtils';

const TERMINAL = new Set<FleetTaskStatusView>(['completed', 'failed', 'cancelled']);

function statusTone(status: FleetTaskStatusView): 'ok' | 'warn' | 'danger' | 'neutral' {
  switch (status) {
    case 'completed': return 'ok';
    case 'running': return 'warn';
    case 'failed': return 'danger';
    case 'cancelled': return 'neutral';
    default: return 'neutral';
  }
}

/** Local view of the shared fleet task queue. */
export function FleetConsole() {
  const [tasks, setTasks] = useState<FleetTaskView[] | null>(null);
  const [stats, setStats] = useState<FleetTaskStatsView | null>(null);
  const [filter, setFilter] = useState<'' | FleetTaskStatusView>('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [statsError, setStatsError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: 'ok' | 'danger'; text: string; raw?: string | null } | null>(null);

  const [title, setTitle] = useState('');
  const [prompt, setPrompt] = useState('');
  const [actor, setActor] = useState('');
  const [maxAttempts, setMaxAttempts] = useState(3);
  const [creating, setCreating] = useState(false);

  const [node, setNode] = useState('this-device');
  const [claimActor, setClaimActor] = useState('');
  const [claiming, setClaiming] = useState(false);
  const [rowValues, setRowValues] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    userProfile()
      .then((p) => {
        if (cancelled || !p.email) return;
        setActor((current) => current || p.email);
        setClaimActor((current) => current || p.email);
      })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, []);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    setStatsError(null);
    const [tasksResult, statsResult] = await Promise.allSettled([
      fleetList(filter || null, 200),
      fleetStats(),
    ]);
    if (tasksResult.status === 'fulfilled') setTasks(tasksResult.value);
    else { setTasks(null); setError(errorMessage(tasksResult.reason)); }
    if (statsResult.status === 'fulfilled') {
      setStats(statsResult.value);
    } else {
      // A failed stats command must not disappear silently. Surface it.
      setStats(null);
      setStatsError(errorMessage(statsResult.reason));
    }
    setLoading(false);
  }, [filter]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const runAction = async (label: string, action: () => Promise<unknown>) => {
    setNotice(null);
    setError(null);
    try {
      await action();
      setNotice({ tone: 'ok', text: label });
      await refresh();
    } catch (e) {
      const detail = errorMessage(e);
      const view = presentBackendError(detail);
      setNotice({ tone: 'danger', text: `${label} failed: ${view.headline}`, raw: view.gated ? detail : null });
    }
  };

  const handleCreate = async () => {
    if (!title.trim() || !prompt.trim() || !actor.trim()) return;
    setCreating(true);
    await runAction('Task created', () => fleetCreate({
      title: title.trim(),
      prompt: prompt.trim(),
      createdBy: actor.trim(),
      maxAttempts,
    }));
    setCreating(false);
    setTitle('');
    setPrompt('');
  };

  const handleClaim = async () => {
    if (!node.trim() || !claimActor.trim()) return;
    setClaiming(true);
    setNotice(null);
    setError(null);
    try {
      const claimed = await fleetClaim(node.trim(), claimActor.trim());
      setNotice({
        tone: 'ok',
        text: claimed ? `Claimed “${claimed.title}” for ${node.trim()}` : 'No queued task was available to claim.',
      });
      await refresh();
    } catch (e) {
      const detail = errorMessage(e);
      const view = presentBackendError(detail);
      setNotice({ tone: 'danger', text: `Task claim failed: ${view.headline}`, raw: view.gated ? detail : null });
    } finally {
      setClaiming(false);
    }
  };

  const rowAction = (task: FleetTaskView, kind: 'complete' | 'fail' | 'cancel') => {
    const value = (rowValues[task.id] || '').trim();
    setBusyId(task.id);
    void runAction(
      kind === 'complete' ? 'Task completed' : kind === 'fail' ? 'Failure recorded' : 'Task cancelled',
      async () => {
        const who = claimActor.trim() || actor.trim();
        if (kind === 'complete') await fleetComplete(task.id, value || 'Done', who);
        else if (kind === 'fail') await fleetFail(task.id, value || 'Failed', who);
        else await fleetCancel(task.id, who);
      },
    ).finally(() => setBusyId(null));
  };

  const errorView = error ? presentBackendError(error) : null;
  const statsErrorView = statsError ? presentBackendError(statsError) : null;

  return (
    <Section
      id="adopt-fleet"
      icon="server"
      title="Fleet console"
      description="A small local queue for background work across devices. Creating a task records the actor; claim, complete and cancel are explicit actions."
      action={<Button size="sm" onClick={() => void refresh()} loading={loading}>Refresh</Button>}
    >
      {notice && (
        <div className="mb-4">
          <Notice tone={notice.tone}>{notice.text}</Notice>
          {notice.raw && <RawErrorDetail raw={notice.raw} />}
        </div>
      )}
      {error && (
        <div className="mb-4">
          <Notice tone="danger" title="Couldn’t load tasks" action={<Button size="sm" onClick={() => void refresh()}>Try again</Button>}>
            {errorView?.headline}
            {errorView?.gated && <RawErrorDetail raw={error} />}
          </Notice>
        </div>
      )}
      {statsError && (
        <div className="mb-4">
          <Notice tone="danger" title="Couldn’t load fleet stats" action={<Button size="sm" onClick={() => void refresh()}>Try again</Button>}>
            {statsErrorView?.headline}
            {statsErrorView?.gated && <RawErrorDetail raw={statsError} />}
          </Notice>
        </div>
      )}

      {stats && (
        <>
          <KpiRow
            columns={4}
            className="mt-4"
            items={[
              { label: 'Queued', value: stats.queued, note: 'no prior period' },
              { label: 'Running', value: stats.running, note: 'no prior period' },
              { label: 'Completed', value: stats.completed, note: 'no prior period' },
              { label: 'Failed / cancelled', value: `${stats.failed} / ${stats.cancelled}`, note: 'no prior period' },
            ]}
          />
          <div className="mt-3">
            <p className="mb-2 text-[11px] text-ink-muted">Request volume by status</p>
            <VolumeBar
              label="Task volume by status"
              segments={[
                { label: 'Queued', value: stats.queued },
                { label: 'Running', value: stats.running },
                { label: 'Completed', value: stats.completed },
                { label: 'Failed', value: stats.failed },
                { label: 'Cancelled', value: stats.cancelled },
              ]}
            />
          </div>
        </>
      )}

      <div className="mt-5 grid gap-5 lg:grid-cols-2">
        <div>
          <h3 className="mb-3 text-[14px] font-semibold text-ink">Create a task</h3>
          <div className="space-y-3">
            <Field label="Title" htmlFor="fleet-title"><TextInput id="fleet-title" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Summarise the work" /></Field>
            <Field label="Prompt" htmlFor="fleet-prompt"><TextArea id="fleet-prompt" value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder="What should the worker do?" /></Field>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Created by (actor)" htmlFor="fleet-actor"><TextInput id="fleet-actor" value={actor} onChange={(e) => setActor(e.target.value)} placeholder="you@company.com" spellCheck={false} /></Field>
              <Field label="Max attempts" htmlFor="fleet-attempts">
                <Select id="fleet-attempts" value={maxAttempts} onChange={(e) => setMaxAttempts(Number(e.target.value))}>
                  <option value={1}>1</option><option value={2}>2</option><option value={3}>3</option><option value={5}>5</option>
                </Select>
              </Field>
            </div>
            <Button variant="primary" onClick={() => void handleCreate()} loading={creating} disabled={!title.trim() || !prompt.trim() || !actor.trim()}>
              Create task
            </Button>
          </div>
        </div>

        <div>
          <h3 className="mb-3 text-[14px] font-semibold text-ink">Claim the next task</h3>
          <div className="space-y-3">
            <Field label="Node name" htmlFor="fleet-node"><TextInput id="fleet-node" value={node} onChange={(e) => setNode(e.target.value)} placeholder="this-device" spellCheck={false} /></Field>
            <Field label="Actor" htmlFor="fleet-claim-actor"><TextInput id="fleet-claim-actor" value={claimActor} onChange={(e) => setClaimActor(e.target.value)} placeholder="you@company.com" spellCheck={false} /></Field>
            <Button onClick={() => void handleClaim()} loading={claiming} disabled={!node.trim() || !claimActor.trim()}>Claim queued task</Button>
            <p className="max-w-[52ch] text-[12px] leading-relaxed text-ink-faint">
              Claiming is atomic: the oldest queued task with remaining attempts is assigned to this node.
            </p>
          </div>
        </div>
      </div>

      <div className="mt-6 flex flex-wrap items-center justify-between gap-3">
        <h3 className="text-[14px] font-semibold text-ink">Tasks</h3>
        <div className="flex items-center gap-2">
          <label htmlFor="fleet-filter" className="text-[12px] text-ink-muted">Filter</label>
          <Select id="fleet-filter" value={filter} onChange={(e) => setFilter(e.target.value as '' | FleetTaskStatusView)}>
            <option value="">All</option>
            <option value="queued">Queued</option>
            <option value="running">Running</option>
            <option value="completed">Completed</option>
            <option value="failed">Failed</option>
            <option value="cancelled">Cancelled</option>
          </Select>
        </div>
      </div>

      <div className="mt-3">
        {loading && tasks === null ? (
          <LoadingRows rows={4} label="Loading fleet tasks" />
        ) : tasks && tasks.length > 0 ? (
          <div className="max-h-[340px] overflow-auto">
            <TableShell caption="Fleet tasks">
            <thead>
              <tr>
                <th className={denseTh}>Task</th>
                <th className={denseTh}>Status</th>
                <th className={denseTh}>Node</th>
                <th className={denseThRight}>Attempts</th>
                <th className={denseTh}>Updated</th>
                <th className={denseTh}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {tasks.map((task) => (
                <tr key={task.id} className="align-top">
                  <td className={denseTd}>
                    <span className="font-medium text-ink">{task.title}</span>
                    <span className="mt-0.5 block max-w-[260px] truncate text-[12px] text-ink-faint" title={task.prompt}>{task.prompt}</span>
                    <span className="mt-0.5 block font-mono text-[11px] text-ink-faint">{shortHash(task.id, 8, 4)}</span>
                  </td>
                  <td className={denseTd}><StatusPill tone={statusTone(task.status)}>{task.status}</StatusPill></td>
                  <td className={`${denseTd} max-w-[140px] truncate font-mono`}>{task.assignedNode || 'Unassigned'}</td>
                  <td className={denseTdRight}>{task.attempts}/{task.maxAttempts}</td>
                  <td className={`${denseTd} whitespace-nowrap font-mono`}>{formatTimestamp(task.updatedAt)}</td>
                  <td className={denseTd}>
                    <div className="flex flex-col gap-2">
                      {!TERMINAL.has(task.status) && (
                        <input
                          aria-label={`Result or error for ${task.title}`}
                          value={rowValues[task.id] ?? ''}
                          onChange={(e) => setRowValues((prev) => ({ ...prev, [task.id]: e.target.value }))}
                          placeholder="Result / error note"
                          className="h-8 w-[160px] rounded-lg border border-hairline-strong bg-canvas-inset px-2.5 text-[12px] text-ink placeholder:text-ink-faint"
                        />
                      )}
                      <div className="flex flex-wrap gap-1.5">
                        {task.status === 'running' && (
                          <>
                            <Button size="sm" onClick={() => rowAction(task, 'complete')} loading={busyId === task.id}>Complete</Button>
                            <Button size="sm" variant="ghost" onClick={() => rowAction(task, 'fail')} disabled={busyId === task.id}>Fail</Button>
                          </>
                        )}
                        {!TERMINAL.has(task.status) && (
                          <Button size="sm" variant="ghost" onClick={() => rowAction(task, 'cancel')} disabled={busyId === task.id}>Cancel</Button>
                        )}
                        {TERMINAL.has(task.status) && <span className="text-[12px] text-ink-faint">None</span>}
                      </div>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
            </TableShell>
          </div>
        ) : (
          <EmptyState title="No tasks found" description={filter ? 'Try clearing the filter.' : 'Create a task above to get started.'} icon="inbox" compact />
        )}
      </div>
    </Section>
  );
}
