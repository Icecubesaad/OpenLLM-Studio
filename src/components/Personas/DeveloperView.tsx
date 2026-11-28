/** Developer: sandbox/production keys, personal usage and a provider test call. */
import { useState } from 'react';
import {
  listGatewayKeys,
  loadGatewayUsage,
  loadProviders,
  loadUsageStats,
  probeProvider,
  type ProviderView,
  type GatewayKeyInfoView,
  type GatewayUsageView,
  type UsageStatsView,
} from '../../lib/enterpriseIpc';
import { SETTINGS_ADOPT_HANDOFF_KEY, SETTINGS_TAB_HANDOFF_KEY } from '../../lib/licenseState';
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
import { formatCount } from './personaModel';
import { usePersonaResource } from './usePersonaResource';

/** Land on the ADOPT Connect panel where provider connections are managed. */
function openConnectSettings(): void {
  try {
    sessionStorage.setItem(SETTINGS_TAB_HANDOFF_KEY, 'team');
    sessionStorage.setItem(SETTINGS_ADOPT_HANDOFF_KEY, 'connect');
  } catch {
    // Storage can be unavailable; Settings then opens on its defaults.
  }
  window.dispatchEvent(new CustomEvent('navigate-to-settings'));
}

interface DeveloperData {
  keys: GatewayKeyInfoView[] | null;
  keysError: string | null;
  usage: GatewayUsageView | null;
  usageError: string | null;
  stats: UsageStatsView | null;
  statsError: string | null;
  providers: ProviderView[] | null;
  providersError: string | null;
}

const loadDeveloper = async (): Promise<DeveloperData> => {
  const [keys, usage, stats, providers] = await Promise.allSettled([
    listGatewayKeys(), loadGatewayUsage(), loadUsageStats(), loadProviders(),
  ]);
  const error = (result: PromiseSettledResult<unknown>) =>
    result.status === 'rejected' ? errorMessage(result.reason) : null;
  const value = <T,>(result: PromiseSettledResult<T>): T | null =>
    result.status === 'fulfilled' ? result.value : null;
  return {
    keys: value(keys), keysError: error(keys),
    usage: value(usage), usageError: error(usage),
    stats: value(stats), statsError: error(stats),
    providers: value(providers), providersError: error(providers),
  };
};

function environmentOf(name: string): string {
  const lower = name.toLowerCase();
  if (lower.includes('sandbox') || lower.includes('dev')) return 'Sandbox';
  if (lower.includes('prod')) return 'Production';
  return 'Unspecified';
}

export function DeveloperView() {
  const { data, loading, error, reload } = usePersonaResource(loadDeveloper);
  const [providerId, setProviderId] = useState('');
  const [probe, setProbe] = useState<string | null>(null);
  const [probeError, setProbeError] = useState<string | null>(null);
  const [probing, setProbing] = useState(false);

  const runTestCall = async () => {
    if (!providerId) return;
    setProbing(true);
    setProbe(null);
    setProbeError(null);
    try {
      const healthy = await probeProvider(providerId);
      setProbe(healthy ? 'Provider responded to the health check.' : 'Provider did not respond.');
    } catch (e) {
      setProbeError(errorMessage(e));
    } finally {
      setProbing(false);
    }
  };

  return (
    <section aria-labelledby="persona-developer-title">
      <ViewHeading
        id="persona-developer-title"
        title="Developer workspace"
        description="Your gateway keys, recorded usage and a provider health check. The one-time key value is never shown here."
      />

      {loading && <LoadingLine label="Loading developer workspace" />}
      {!loading && error && <LoadError label="developer workspace" message={error} onRetry={reload} />}

      {data && (
        <>
          <Subhead hint="Environment is inferred from the key name; the current key record has no namespace field.">
            Sandbox & production keys
          </Subhead>
          {data.keysError && <LoadError label="gateway keys" message={data.keysError} onRetry={reload} />}
          {data.keys && (
            <SimpleTable
              caption="Your gateway client keys"
              columns={[
                { key: 'name', header: 'Key', render: (row) => row.name },
                { key: 'env', header: 'Environment', render: (row) => environmentOf(row.name) },
                { key: 'prefix', header: 'Prefix', render: (row) => <span className="font-mono text-[12px]">{row.keyPrefix || '—'}</span> },
                { key: 'scopes', header: 'Scopes', render: (row) => row.scopes.join(', ') || '—' },
                { key: 'tokens', header: 'Tokens used', align: 'right', render: (row) => formatCount(row.tokensUsed) },
                { key: 'state', header: 'State', render: (row) => (row.revokedAt ? 'Revoked' : 'Active') },
              ]}
              rows={data.keys}
              rowKey={(row) => row.id}
              empty={
                <EmptyRecords
                  title="No gateway keys"
                  description="Create a sandbox key under Settings → Team & Enterprise → Connect."
                  action={<Button size="sm" className="min-h-11" onClick={openConnectSettings}>Open Connect</Button>}
                />
              }
            />
          )}

          <Subhead>Usage</Subhead>
          {data.usageError && <LoadError label="gateway usage" message={data.usageError} onRetry={reload} />}
          {data.statsError && <LoadError label="usage stats" message={data.statsError} onRetry={reload} />}
          {data.stats && (
            <DataList items={[
              { label: 'Recorded completions', value: formatCount(data.stats.totalCompletions) },
              { label: 'Tokens used', value: formatCount(data.stats.totalTokens) },
              { label: 'Total cost', value: `${data.stats.totalCostCents.toFixed(2)} cents` },
              {
                label: 'Gateway tokens',
                value: data.usage ? formatCount(data.usage.totalTokensUsed) : 'Unavailable',
                hint: data.usage ? `${data.usage.keys.length} keys with recorded usage` : undefined,
              },
            ]} />
          )}

          <Subhead hint="Checks a configured provider with its own health endpoint. No inference is run.">
            Test call
          </Subhead>
          {data.providersError && <LoadError label="providers" message={data.providersError} onRetry={reload} />}
          <div className="flex flex-wrap items-end gap-3">
            <div className="min-w-[220px] flex-1">
              <label htmlFor="developer-provider" className="mb-1.5 block text-[12px] text-ink-muted">Provider</label>
              <select
                id="developer-provider"
                className={`${rowInputClass} min-h-11`}
                value={providerId}
                onChange={(event) => setProviderId(event.target.value)}
              >
                <option value="">Select a provider</option>
                {(data.providers ?? []).map((provider) => (
                  <option key={provider.id} value={provider.id}>{provider.id} — {provider.model}</option>
                ))}
              </select>
            </div>
            <Button onClick={() => void runTestCall()} disabled={!providerId} loading={probing} className="min-h-11">
              Run test call
            </Button>
          </div>
          {probe && <p role="status" className="mt-3 text-[13px] text-ink-soft">{probe}</p>}
          {probeError && <div className="mt-3"><LoadError label="test call" message={probeError} onRetry={() => void runTestCall()} /></div>}
        </>
      )}
    </section>
  );
}
