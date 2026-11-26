import { useCallback, useEffect, useState } from 'react';
import {
  gpuPoolListNodes,
  gpuPoolScheduleJob,
  gpuPoolStats,
  gpuPoolVerifyModelSync,
  userProfile,
  type PoolNodeView,
  type PoolStatsView,
} from '../../lib/enterpriseIpc';
import {
  Button,
  EmptyState,
  Field,
  LoadingRows,
  Notice,
  Section,
  StatusPill,
  TableShell,
  TextInput,
  errorMessage,
} from '../settings/SettingsKit';
import { KpiRow, ShareBar, denseTh, denseThRight, denseTd, denseTdRight } from './MetricsPrimitives';
import { formatTimestamp, shortHash } from './enterpriseUtils';

/**
 * OPERATE / ADOPT: the shared GPU capacity pool. Every number on screen comes
 * from the device's own registry (nodes, scheduled work and usage/chargeback
 * events); model-sync drift is computed on demand against the expected hashes
 * the operator supplies for each node.
 */
export function GpuPoolPanel() {
  const [nodes, setNodes] = useState<PoolNodeView[] | null>(null);
  const [stats, setStats] = useState<PoolStatsView | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: 'ok' | 'danger'; text: string } | null>(null);

  const [modelHash, setModelHash] = useState('');
  const [estimatedVram, setEstimatedVram] = useState('8');
  const [actor, setActor] = useState('');
  const [scheduling, setScheduling] = useState(false);

  const [expected, setExpected] = useState<Record<string, string>>({});
  const [drift, setDrift] = useState<Record<string, string[] | null>>({});
  const [checkingNode, setCheckingNode] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    userProfile()
      .then((profile) => {
        if (!cancelled && profile.email) setActor((current) => current || profile.email);
      })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, []);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    const [nodesResult, statsResult] = await Promise.allSettled([
      gpuPoolListNodes(),
      gpuPoolStats(),
    ]);
    if (nodesResult.status === 'fulfilled') setNodes(nodesResult.value);
    else { setNodes(null); setError(errorMessage(nodesResult.reason)); }
    if (statsResult.status === 'fulfilled') setStats(statsResult.value);
    else { setStats(null); setError((current) => current ?? errorMessage(statsResult.reason)); }
    setLoading(false);
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const handleSchedule = async () => {
    if (!modelHash.trim() || !actor.trim()) return;
    setScheduling(true);
    setNotice(null);
    try {
      await gpuPoolScheduleJob({
        modelHash: modelHash.trim(),
        estimatedVram: Number(estimatedVram) || 0,
        createdBy: actor.trim(),
      });
      setNotice({ tone: 'ok', text: 'Job scheduled on the pool' });
      setModelHash('');
      await refresh();
    } catch (e) {
      setNotice({ tone: 'danger', text: `Scheduling failed: ${errorMessage(e)}` });
    } finally {
      setScheduling(false);
    }
  };

  const handleCheckSync = async (node: PoolNodeView) => {
    const hashes = (expected[node.id] ?? '')
      .split(/[,\s]+/)
      .map((hash) => hash.trim())
      .filter(Boolean);
    setCheckingNode(node.id);
    setNotice(null);
    try {
      const missing = await gpuPoolVerifyModelSync(node.id, hashes);
      setDrift((current) => ({ ...current, [node.id]: missing }));
    } catch (e) {
      setNotice({ tone: 'danger', text: `Model sync check failed: ${errorMessage(e)}` });
    } finally {
      setCheckingNode(null);
    }
  };

  return (
    <Section
      id="adopt-gpu-pool"
      icon="server"
      title="GPU capacity pool"
      description="Registered nodes, VRAM capacity and health, model-sync drift, scheduled work and per-department chargeback, all from the local pool registry."
      action={<Button size="sm" onClick={() => void refresh()} loading={loading}>Refresh</Button>}
    >
      {notice && (
        <div className="mb-4">
          <Notice tone={notice.tone}>{notice.text}</Notice>
        </div>
      )}
      {error && (
        <div className="mb-4">
          <Notice tone="danger" title="Couldn’t load the GPU pool" action={<Button size="sm" onClick={() => void refresh()}>Try again</Button>}>
            {error}
          </Notice>
        </div>
      )}

      {stats && (
        <KpiRow
          columns={5}
          className="mt-4"
          items={[
            { label: 'Nodes', value: stats.nodeCount, note: 'no prior period' },
            { label: 'Healthy', value: stats.healthyNodes, hint: `of ${stats.nodeCount} registered`, note: 'no prior period' },
            { label: 'Total VRAM', value: `${stats.totalVramGb} GB`, note: 'no prior period' },
            { label: 'Scheduled jobs', value: stats.scheduledJobs, note: 'no prior period' },
            { label: 'Usage events', value: stats.usageEvents, note: 'no prior period' },
          ]}
        />
      )}

      <div className="mt-5 grid gap-5 lg:grid-cols-2">
        <div>
          <h3 className="mb-3 text-[14px] font-semibold text-ink">Schedule a pool job</h3>
          <div className="space-y-3">
            <Field label="Model hash" htmlFor="gpu-model-hash">
              <TextInput id="gpu-model-hash" value={modelHash} onChange={(e) => setModelHash(e.target.value)} placeholder="sha256:…" spellCheck={false} />
            </Field>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Estimated VRAM (GB)" htmlFor="gpu-vram">
                <TextInput id="gpu-vram" type="number" min={0} value={estimatedVram} onChange={(e) => setEstimatedVram(e.target.value)} />
              </Field>
              <Field label="Created by" htmlFor="gpu-actor">
                <TextInput id="gpu-actor" value={actor} onChange={(e) => setActor(e.target.value)} placeholder="you@company.com" spellCheck={false} />
              </Field>
            </div>
            <Button variant="primary" onClick={() => void handleSchedule()} loading={scheduling} disabled={!modelHash.trim() || !actor.trim()}>
              Schedule job
            </Button>
          </div>
        </div>

        <div>
          <h3 className="mb-3 text-[14px] font-semibold text-ink">Chargeback by department</h3>
          {stats && stats.chargeback.length > 0 ? (
            <TableShell caption="Chargeback by department">
              <thead>
                <tr>
                  <th className={denseTh}>Department</th>
                  <th className={denseThRight}>Tokens</th>
                  <th className={denseTh}>Share</th>
                  <th className={denseThRight}>Seconds</th>
                  <th className={denseThRight}>Events</th>
                </tr>
              </thead>
              <tbody>
                {stats.chargeback.map((row) => (
                  <tr key={row.department}>
                    <td className={denseTd}>{row.department}</td>
                    <td className={denseTdRight}>{row.tokens.toLocaleString()}</td>
                    <td className={`${denseTd} w-20`}>
                      <span className="block w-16"><ShareBar value={row.tokens} max={Math.max(0, ...stats.chargeback.map((r) => r.tokens))} /></span>
                    </td>
                    <td className={denseTdRight}>{row.seconds.toLocaleString()}</td>
                    <td className={denseTdRight}>{row.events}</td>
                  </tr>
                ))}
              </tbody>
            </TableShell>
          ) : (
            <EmptyState title="No chargeback data yet" description="Recorded pool usage will be grouped here by department." icon="inbox" compact />
          )}
          {stats && stats.chargeback.length === 0 && (
            <p className="mt-3 text-[12px] text-ink-faint">
              {stats.totalTokens.toLocaleString()} tokens over {stats.totalSeconds.toLocaleString()} seconds recorded across {stats.usageEvents} events.
            </p>
          )}
        </div>
      </div>

      <div className="mt-6">
        <h3 className="mb-3 text-[14px] font-semibold text-ink">Nodes &amp; model sync</h3>
        {loading && nodes === null ? (
          <LoadingRows rows={3} label="Loading GPU pool nodes" />
        ) : nodes && nodes.length > 0 ? (
          <TableShell caption="GPU pool nodes">
            <thead>
              <tr>
                <th className={denseTh}>Node</th>
                <th className={denseThRight}>VRAM</th>
                <th className={denseTh}>Health</th>
                <th className={denseTh}>Model hashes</th>
                <th className={denseTh}>Last seen</th>
                <th className={denseTh}>Sync check</th>
              </tr>
            </thead>
            <tbody>
              {nodes.map((node) => (
                <tr key={node.id} className="align-top">
                  <td className={denseTd}>
                    <span className="font-medium text-ink">{node.name}</span>
                    <span className="mt-0.5 block font-mono text-[11px] text-ink-faint">{shortHash(node.id, 8, 4)}</span>
                  </td>
                  <td className={denseTdRight}>{node.vramGb} GB</td>
                  <td className={denseTd}>
                    <StatusPill tone={node.healthy ? 'ok' : 'danger'}>{node.healthy ? 'Healthy' : 'Unhealthy'}</StatusPill>
                  </td>
                  <td className={`${denseTd} max-w-[220px]`}>
                    {node.modelHashes.length > 0
                      ? node.modelHashes.map((hash) => (
                          <span key={hash} className="mr-1 block truncate font-mono text-[11px] text-ink-muted" title={hash}>{shortHash(hash, 10, 6)}</span>
                        ))
                      : <span className="text-[12px] text-ink-faint">None</span>}
                  </td>
                  <td className={`${denseTd} whitespace-nowrap`}>{formatTimestamp(node.lastSeen)}</td>
                  <td className={denseTd}>
                    <div className="flex flex-col gap-1.5">
                      <input
                        aria-label={`Expected model hashes for ${node.name}`}
                        value={expected[node.id] ?? ''}
                        onChange={(e) => setExpected((current) => ({ ...current, [node.id]: e.target.value }))}
                        placeholder="comma-separated hashes"
                        className="h-8 w-[180px] rounded-lg border border-hairline-strong bg-canvas-inset px-2.5 font-mono text-[11px] text-ink placeholder:text-ink-faint"
                      />
                      <Button size="sm" onClick={() => void handleCheckSync(node)} loading={checkingNode === node.id}>Check sync</Button>
                      {drift[node.id] && (
                        <span
                          data-testid={`gpu-sync-drift-${node.id}`}
                          className={`text-[11px] ${drift[node.id]!.length === 0 ? 'text-signal' : 'text-ink-muted'}`}
                        >
                          {drift[node.id]!.length === 0
                            ? 'In sync'
                            : `${drift[node.id]!.length} model(s) missing or drifted`}
                        </span>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </TableShell>
        ) : (
          <EmptyState title="No nodes registered" description="Register a GPU node from a supported device to begin pooling capacity." icon="inbox" compact />
        )}
      </div>
    </Section>
  );
}
