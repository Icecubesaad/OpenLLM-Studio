/** Platform engineer: inference providers, discovery, deploy bundles, fleet. */
import { useState } from 'react';
import {
  deployBundleGenerate,
  discoveryScan,
  fleetList,
  fleetStats,
  intakeList,
  loadProviders,
  type ProviderView,
  type DeployBundleView,
  type DiscoveryScanView,
  type FleetTaskStatsView,
  type FleetTaskView,
  type IntakeRecordView,
} from '../../lib/enterpriseIpc';
import { SETTINGS_TAB_HANDOFF_KEY } from '../../lib/licenseState';
import { Button, rowInputClass, errorMessage } from '../settings/SettingsKit';
import {
  DataList,
  EmptyRecords,
  LoadError,
  LoadingLine,
  SimpleTable,
  Subhead,
  ViewHeading,
} from './PersonaBits';
import { formatCount, formatDate } from './personaModel';
import { usePersonaResource } from './usePersonaResource';

/** Land on the Settings tab that owns provider credentials. */
function openConnectionsSettings(): void {
  try {
    sessionStorage.setItem(SETTINGS_TAB_HANDOFF_KEY, 'connections');
  } catch {
    // Storage can be unavailable; Settings then opens on its defaults.
  }
  window.dispatchEvent(new CustomEvent('navigate-to-settings'));
}

interface PlatformData {
  providers: ProviderView[] | null;
  providersError: string | null;
  discovery: DiscoveryScanView | null;
  discoveryError: string | null;
  fleetStats: FleetTaskStatsView | null;
  fleetTasks: FleetTaskView[] | null;
  fleetError: string | null;
  intakes: IntakeRecordView[] | null;
  intakesError: string | null;
}

const loadPlatform = async (): Promise<PlatformData> => {
  const [providers, discovery, stats, tasks, intakes] = await Promise.allSettled([
    loadProviders(), discoveryScan(), fleetStats(), fleetList(null, 5), intakeList(),
  ]);
  const error = (result: PromiseSettledResult<unknown>) =>
    result.status === 'rejected' ? errorMessage(result.reason) : null;
  const value = <T,>(result: PromiseSettledResult<T>): T | null =>
    result.status === 'fulfilled' ? result.value : null;
  return {
    providers: value(providers), providersError: error(providers),
    discovery: value(discovery), discoveryError: error(discovery),
    fleetStats: value(stats), fleetTasks: value(tasks),
    fleetError: stats.status === 'rejected' ? error(stats) : error(tasks),
    intakes: value(intakes), intakesError: error(intakes),
  };
};

export function PlatformView() {
  const { data, loading, error, reload } = usePersonaResource(loadPlatform);
  const [intakeId, setIntakeId] = useState('');
  const [target, setTarget] = useState('sandbox');
  const [bundle, setBundle] = useState<DeployBundleView | null>(null);
  const [bundleError, setBundleError] = useState<string | null>(null);
  const [generating, setGenerating] = useState(false);

  const generate = async () => {
    if (!intakeId) return;
    setGenerating(true);
    setBundleError(null);
    setBundle(null);
    try {
      setBundle(await deployBundleGenerate(intakeId, target));
    } catch (e) {
      setBundleError(errorMessage(e));
    } finally {
      setGenerating(false);
    }
  };

  return (
    <section aria-labelledby="persona-platform-title">
      <ViewHeading
        id="persona-platform-title"
        title="Platform delivery"
        description="Configured providers, discovered inference endpoints, generated deployment bundles and the fleet task surface."
      />

      {loading && <LoadingLine label="Loading platform surface" />}
      {!loading && error && <LoadError label="platform surface" message={error} onRetry={reload} />}

      {data && (
        <>
          <Subhead>Configured providers</Subhead>
          {data.providersError && <LoadError label="providers" message={data.providersError} onRetry={reload} />}
          {data.providers && (
            <SimpleTable
              caption="Configured inference providers"
              columns={[
                { key: 'id', header: 'Provider', render: (row) => row.id },
                { key: 'kind', header: 'Kind', render: (row) => row.kindLabel },
                { key: 'data', header: 'Data class', render: (row) => row.dataClass },
                { key: 'model', header: 'Model', render: (row) => row.model },
              ]}
              rows={data.providers}
              rowKey={(row) => row.id}
              empty={
                <EmptyRecords
                  title="No providers configured"
                  description="Add a provider under Settings → Connections."
                  action={<Button size="sm" className="min-h-11" onClick={openConnectionsSettings}>Open Connections</Button>}
                />
              }
            />
          )}

          <Subhead hint="Read-only scan of the local runtime and configured provider endpoints.">
            Discovery
          </Subhead>
          {data.discoveryError && <LoadError label="endpoint discovery" message={data.discoveryError} onRetry={reload} />}
          {data.discovery && (
            <>
              <DataList items={[
                { label: 'Endpoints found', value: formatCount(data.discovery.endpoints.length) },
                { label: 'Reachable', value: formatCount(data.discovery.endpoints.filter((endpoint) => endpoint.reachable).length) },
                { label: 'Last scan', value: formatDate(data.discovery.scannedAt) },
              ]} />
              <div className="mt-4">
                <SimpleTable
                  caption="Discovered inference endpoints"
                  columns={[
                    { key: 'label', header: 'Endpoint', render: (row) => row.label },
                    { key: 'kind', header: 'Kind', render: (row) => row.kind },
                    { key: 'address', header: 'Address', render: (row) => row.address },
                    { key: 'reachable', header: 'Reachable', render: (row) => (row.reachable ? 'Yes' : 'No') },
                  ]}
                  rows={data.discovery.endpoints}
                  rowKey={(row) => row.id}
                  empty={
                    <EmptyRecords
                      title="No endpoints discovered"
                      description="Run discovery again to look for local and configured endpoints."
                      action={<Button size="sm" className="min-h-11" onClick={reload}>Run discovery again</Button>}
                    />
                  }
                />
              </div>
            </>
          )}

          <Subhead hint="A bundle is generated locally from a triaged intake and a deployment target.">
            Deployment bundle
          </Subhead>
          {data.intakesError && <LoadError label="intake list" message={data.intakesError} onRetry={reload} />}
          <div className="flex flex-wrap items-end gap-3">
            <div className="min-w-[200px] flex-1">
              <label htmlFor="bundle-intake" className="mb-1.5 block text-[12px] text-ink-muted">Intake</label>
              <select
                id="bundle-intake"
                className={`${rowInputClass} min-h-11`}
                value={intakeId}
                onChange={(event) => setIntakeId(event.target.value)}
              >
                <option value="">Select an intake</option>
                {(data.intakes ?? []).map((intake) => (
                  <option key={intake.id} value={intake.id}>{intake.useCase || intake.id}</option>
                ))}
              </select>
            </div>
            <div className="min-w-[140px]">
              <label htmlFor="bundle-target" className="mb-1.5 block text-[12px] text-ink-muted">Target</label>
              <select
                id="bundle-target"
                className={`${rowInputClass} min-h-11`}
                value={target}
                onChange={(event) => setTarget(event.target.value)}
              >
                <option value="sandbox">Sandbox</option>
                <option value="production">Production</option>
              </select>
            </div>
            <Button onClick={() => void generate()} disabled={!intakeId} loading={generating} className="min-h-11">
              Generate bundle
            </Button>
          </div>
          {bundleError && <div className="mt-3"><LoadError label="deployment bundle" message={bundleError} onRetry={() => void generate()} /></div>}
          {bundle && (
            <div className="mt-4">
              <DataList items={[
                { label: 'Bundle ID', value: bundle.deploymentId || 'Not reported' },
                {
                  label: 'Manifest',
                  value: <span className="break-all font-mono text-[12px]">{bundle.manifestPath || bundle.directory || 'Not reported'}</span>,
                },
                { label: 'Target', value: bundle.target },
                {
                  label: 'Files',
                  value: formatCount(bundle.files.length),
                  hint: bundle.files.length > 0 ? `First: ${bundle.files[0].path}` : 'No files listed',
                },
              ]} />
            </div>
          )}

          <Subhead>Fleet</Subhead>
          {data.fleetError && <LoadError label="fleet" message={data.fleetError} onRetry={reload} />}
          {data.fleetStats && (
            <DataList items={[
              { label: 'Queued', value: formatCount(data.fleetStats.queued) },
              { label: 'Running', value: formatCount(data.fleetStats.running) },
              { label: 'Completed', value: formatCount(data.fleetStats.completed) },
              { label: 'Failed', value: formatCount(data.fleetStats.failed) },
            ]} />
          )}
          {data.fleetTasks && (
            <div className="mt-4">
              <SimpleTable
                caption="Recent fleet tasks"
                columns={[
                  { key: 'title', header: 'Task', render: (row) => row.title },
                  { key: 'status', header: 'Status', render: (row) => row.status },
                  { key: 'node', header: 'Node', render: (row) => row.assignedNode ?? 'Unassigned' },
                  { key: 'created', header: 'Created', render: (row) => formatDate(row.createdAt) },
                ]}
                rows={data.fleetTasks}
                rowKey={(row) => row.id}
                empty={<EmptyRecords title="No fleet tasks" description="Recently created tasks appear here." />}
              />
            </div>
          )}
        </>
      )}
    </section>
  );
}
