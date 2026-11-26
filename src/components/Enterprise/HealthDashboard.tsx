import { useCallback, useEffect, useState } from 'react';
import { useHardwareInfo } from '../../hooks/useHardwareInfo';
import { listGatewayKeys } from '../../lib/enterpriseIpc';
import {
  egressSnapshot,
  getLoadedModel,
  getTeamHostStatus,
  listModels,
  verifyAuditChain,
  type ChainVerification,
  type EgressPolicy,
  type LoadedModel,
  type TeamHostStatus,
} from '../../lib/tauri';
import {
  Button,
  EmptyState,
  Notice,
  Section,
  SettingsGroup,
  SettingsRow,
  StatusPill,
  errorMessage,
} from '../settings/SettingsKit';
import { KpiRow } from './MetricsPrimitives';
import { RawErrorDetail, presentBackendError } from './ReceiptsPanel';
import { shortHash } from './enterpriseUtils';

interface GatewayProbe {
  ok: boolean;
  detail: string;
}

/** Best-effort local health probe — never throws into the render path. */
export async function probeGateway(port: number): Promise<GatewayProbe> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2500);
  try {
    const response = await fetch(`http://127.0.0.1:${port}/v1/health`, {
      signal: controller.signal,
      cache: 'no-store',
    });
    return { ok: response.ok, detail: `${response.status} ${response.statusText}`.trim() };
  } catch (e) {
    return { ok: false, detail: e instanceof Error ? e.message : 'Host unreachable' };
  } finally {
    clearTimeout(timer);
  }
}

function toneFor(ok: boolean | null): 'ok' | 'warn' | 'neutral' {
  if (ok === null) return 'neutral';
  return ok ? 'ok' : 'warn';
}

/** One view of runtime, gateway, egress, receipts and setup readiness. */
export function HealthDashboard() {
  const { hardwareInfo } = useHardwareInfo();
  const [loadedModel, setLoadedModel] = useState<LoadedModel | null>(null);
  const [modelCount, setModelCount] = useState<number | null>(null);
  const [host, setHost] = useState<TeamHostStatus | null>(null);
  const [gateway, setGateway] = useState<GatewayProbe | null>(null);
  const [egress, setEgress] = useState<EgressPolicy | null>(null);
  const [chain, setChain] = useState<ChainVerification | null>(null);
  const [keyCount, setKeyCount] = useState<number | null>(null);
  const [failures, setFailures] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    setLoading(true);
    const nextFailures: Record<string, string> = {};

    const [modelRes, modelsRes, hostRes, egressRes, chainRes, keysRes] = await Promise.allSettled([
      getLoadedModel(),
      listModels(),
      getTeamHostStatus(),
      egressSnapshot(),
      verifyAuditChain(),
      listGatewayKeys(),
    ]);

    if (modelRes.status === 'fulfilled') setLoadedModel(modelRes.value);
    else nextFailures.runtime = errorMessage(modelRes.reason);

    if (modelsRes.status === 'fulfilled') setModelCount(modelsRes.value.length);
    else nextFailures.models = errorMessage(modelsRes.reason);

    if (hostRes.status === 'fulfilled') {
      const status = hostRes.value;
      setHost(status);
      const probe = await probeGateway(status.port > 0 ? status.port : 9876);
      setGateway(probe);
    } else {
      nextFailures.gateway = errorMessage(hostRes.reason);
      setGateway(null);
    }

    if (egressRes.status === 'fulfilled') setEgress(egressRes.value);
    else nextFailures.egress = errorMessage(egressRes.reason);

    if (chainRes.status === 'fulfilled') setChain(chainRes.value);
    else nextFailures.audit = errorMessage(chainRes.reason);

    if (keysRes.status === 'fulfilled') setKeyCount(keysRes.value.length);
    else nextFailures.keys = errorMessage(keysRes.reason);

    setFailures(nextFailures);
    setLoading(false);
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const hardwareReady = Boolean(hardwareInfo);
  const modelReady = Boolean(loadedModel) || (modelCount !== null && modelCount > 0);
  const hostReady = Boolean(host?.running);
  const keysReady = keyCount !== null && keyCount > 0;
  const steps = [
    { label: 'Hardware detected', done: hardwareReady },
    { label: 'Model available', done: modelReady },
    { label: 'Team host running', done: hostReady },
    { label: 'Gateway client key', done: keysReady },
  ];
  const completed = steps.filter((s) => s.done).length;

  const failureList = Object.entries(failures);

  return (
    <Section
      id="adopt-health"
      icon="signal"
      title="Health & readiness"
      description="A single snapshot of the local runtime, the gateway, the egress guard and the receipt chain. Nothing here changes settings."
      action={<Button size="sm" onClick={() => void refresh()} loading={loading}>Refresh</Button>}
    >
      {failureList.length > 0 && (
        <div className="mb-5 space-y-2">
          {failureList.map(([key, message]) => {
            const view = presentBackendError(message);
            return (
              <Notice key={key} tone="warn" title={`Couldn’t check ${key}`}>
                {view.headline}
                {view.gated && <RawErrorDetail raw={message} />}
              </Notice>
            );
          })}
        </div>
      )}

      <KpiRow
        columns={4}
        className="mt-4"
        items={[
          {
            label: 'Local runtime',
            value: loadedModel ? 'Loaded' : 'Idle',
            hint: loadedModel ? loadedModel.name : 'No model currently loaded',
            numeric: false,
            note: 'no prior period',
          },
          {
            label: 'Gateway',
            value: gateway ? (gateway.ok ? 'Healthy' : 'Down') : 'No data',
            hint: host ? `127.0.0.1:${host.port}` : 'Host status unavailable',
            numeric: false,
            note: 'no prior period',
          },
          {
            label: 'Receipt chain',
            value: chain ? (chain.valid ? 'Valid' : 'Failed') : 'No data',
            hint: chain ? `${chain.checked} records checked` : 'Not checked',
            numeric: false,
            note: 'no prior period',
          },
          {
            label: 'Egress guard',
            value: egress ? (egress.enabled ? 'Enforced' : 'Permissive') : 'No data',
            hint: egress ? (egress.deny_all ? 'Deny all' : `${egress.allowlist.length} allowed`) : 'Not loaded',
            numeric: false,
            note: 'no prior period',
          },
        ]}
      />

      <div className="mt-5 grid gap-5 lg:grid-cols-2">
        <div>
          <h3 className="mb-2 text-[14px] font-semibold text-ink">Runtime &amp; gateway</h3>
          <SettingsGroup>
            <SettingsRow title="Loaded model" description="The model currently resident in the local runtime.">
              {loadedModel ? <StatusPill tone="ok">{loadedModel.name}</StatusPill> : <StatusPill>None</StatusPill>}
            </SettingsRow>
            <SettingsRow title="Installed models" description="Models available on this computer.">
              <StatusPill tone={modelCount !== null && modelCount > 0 ? 'ok' : 'neutral'}>
                {modelCount === null ? 'Unavailable' : `${modelCount} found`}
              </StatusPill>
            </SettingsRow>
            <SettingsRow title="Team host" description={host ? `Listening on ${host.addr ?? `127.0.0.1:${host.port}`}` : 'Status unavailable.'}>
              <StatusPill tone={host?.running ? 'ok' : 'neutral'}>{host ? (host.running ? 'Running' : 'Stopped') : 'Unknown'}</StatusPill>
            </SettingsRow>
            <SettingsRow title="Gateway health" description={gateway ? `GET /v1/health → ${gateway.detail}` : 'No probe result yet.'}>
              <StatusPill tone={toneFor(gateway ? gateway.ok : null)}>
                {gateway ? (gateway.ok ? 'Healthy' : 'Unreachable') : 'Unknown'}
              </StatusPill>
            </SettingsRow>
            <SettingsRow title="Gateway client keys" description="Keys managed by this device for the local gateway.">
              <StatusPill tone={keysReady ? 'ok' : 'neutral'}>{keyCount === null ? 'Unavailable' : `${keyCount} active`}</StatusPill>
            </SettingsRow>
          </SettingsGroup>
        </div>

        <div>
          <h3 className="mb-2 text-[14px] font-semibold text-ink">Controls &amp; evidence</h3>
          <SettingsGroup>
            <SettingsRow title="Egress enforcement" description="Whether outbound requests are restricted to the allow-list.">
              <StatusPill tone={egress ? (egress.enabled ? 'ok' : 'neutral') : 'neutral'}>
                {egress ? (egress.enabled ? 'On' : 'Off') : 'Unknown'}
              </StatusPill>
            </SettingsRow>
            <SettingsRow title="Deny all traffic" description="A hard stop for outbound requests, regardless of the allow-list.">
              <StatusPill tone={egress?.deny_all ? 'warn' : 'neutral'}>{egress ? (egress.deny_all ? 'Yes' : 'No') : 'Unknown'}</StatusPill>
            </SettingsRow>
            <SettingsRow title="Allowed hosts" description="Exact host or host:port entries.">
              {egress && egress.allowlist.length > 0 ? (
                <span className="flex max-w-[280px] flex-wrap justify-end gap-1">
                  {egress.allowlist.slice(0, 4).map((entry) => <StatusPill key={entry} dot={false}>{entry}</StatusPill>)}
                  {egress.allowlist.length > 4 && <StatusPill dot={false}>+{egress.allowlist.length - 4}</StatusPill>}
                </span>
              ) : <StatusPill>None</StatusPill>}
            </SettingsRow>
            <SettingsRow title="Audit chain" description="Signature and link check across all signed receipts.">
              <StatusPill tone={chain ? (chain.valid && chain.signature_valid ? 'ok' : 'warn') : 'neutral'}>
                {chain ? (chain.valid && chain.signature_valid ? 'Verified' : 'Failed') : 'Unknown'}
              </StatusPill>
            </SettingsRow>
            <SettingsRow title="Chain root hash" description="Fingerprint of all receipt integrity hashes in order.">
              <span className="font-mono text-[12px]" title={chain?.root_hash}>{shortHash(chain?.root_hash, 12, 8)}</span>
            </SettingsRow>
            <SettingsRow title="Notary trust badges" description="Supply-chain badges shown next to downloaded artifacts.">
              <StatusPill>Not available</StatusPill>
            </SettingsRow>
          </SettingsGroup>
          <p className="mt-2 text-[12px] leading-relaxed text-ink-faint">
            There is currently no command that exposes stored notary badges, so none are invented here. Hashing and signing commands exist, but badge state is not reported to the UI.
          </p>
        </div>
      </div>

      <div className="mt-5">
        <h3 className="mb-2 text-[14px] font-semibold text-ink">Setup progress</h3>
        {completed === steps.length ? (
          <Notice tone="ok" title="Ready to use locally">All four setup milestones are present.</Notice>
        ) : (
          <div className="border-y border-canvas-hairline">
            {steps.map((step) => (
              <div key={step.label} className="flex items-center justify-between gap-3 border-b border-canvas-hairline py-2 last:border-b-0">
                <span className="flex items-center gap-2 text-[13px] text-ink-soft">
                  <span aria-hidden="true" className={`inline-block h-1.5 w-1.5 ${step.done ? 'bg-signal' : 'bg-canvas-hairline-strong'}`} />
                  {step.label}
                </span>
                <span className={`font-mono text-[11px] tabular-nums ${step.done ? 'text-ink-soft' : 'text-ink-muted'}`}>
                  {step.done ? 'Done' : 'Pending'}
                </span>
              </div>
            ))}
          </div>
        )}
        {!modelReady && (
          <div className="mt-3">
            <EmptyState
              title="No model ready yet"
              description="Use the Business setup wizard below to detect hardware and choose a model."
              icon="cube"
              compact
            />
          </div>
        )}
      </div>
    </Section>
  );
}
