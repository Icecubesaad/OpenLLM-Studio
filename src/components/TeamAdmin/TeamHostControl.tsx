import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listSharedInferenceEndpoints, saveSharedInferenceEndpoint, deleteSharedInferenceEndpoint, pushTeamEnforcement, getTeamEnforcement } from '../../lib/tauri';
import { isValidHttpUrl } from '../../lib/enterpriseIpc';
import type { SharedInferenceEndpoint, InferenceBackend } from '../../lib/types';
import { useAppStore } from '../../store/appStore';
import {
  Button,
  ConfirmDialog,
  Field,
  LoadingRows,
  Notice,
  PageHeader,
  Panel,
  SaveStatus,
  SecretInput,
  Section,
  Select,
  SettingsGroup,
  SettingsRow,
  StatusPill,
  TextInput,
  Toggle,
  errorMessage,
  useSaveState,
} from '../settings/SettingsKit';

interface HostStatus {
  running: boolean;
  addr: string | null;
  port: number;
}

const BACKEND_LABEL: Record<InferenceBackend, string> = { llama_cpp: 'llama.cpp', vllm: 'vLLM', sglang: 'SGLang' };

const blankEndpoint = (): SharedInferenceEndpoint => ({
  id: '',
  backend: 'vllm',
  name: '',
  base_url: '',
  model: '',
  api_key: '',
  health_url: '',
  created_at: 0,
  updated_at: 0,
});

export function TeamHostControl({
  teamHostStatus,
  onStatusChange,
}: {
  teamHostStatus: HostStatus;
  onStatusChange: (s: HostStatus) => void;
}) {
  const addToast = useAppStore((s) => s.addToast);
  const [port, setPort] = useState(9876);
  const [busy, setBusy] = useState<'start' | 'stop' | null>(null);
  const [hostError, setHostError] = useState<string | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [autoStart, setAutoStart] = useState(false);
  const [autoStartError, setAutoStartError] = useState<string | null>(null);

  const [enforceSharedModelHost, setEnforceSharedModelHost] = useState(false);
  const [forceLocalOnly, setForceLocalOnly] = useState(false);
  const [activeEndpointId, setActiveEndpointId] = useState('');
  const [policyLoaded, setPolicyLoaded] = useState(false);
  const policySave = useSaveState();

  const [endpoints, setEndpoints] = useState<SharedInferenceEndpoint[]>([]);
  const [endpointsLoading, setEndpointsLoading] = useState(true);
  const [endpointsError, setEndpointsError] = useState<string | null>(null);
  const [form, setForm] = useState<SharedInferenceEndpoint | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [savingEndpoint, setSavingEndpoint] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<SharedInferenceEndpoint | null>(null);

  const portInvalid = !Number.isInteger(port) || port < 1024 || port > 65535;

  const loadEndpoints = async () => {
    setEndpointsLoading(true);
    setEndpointsError(null);
    try {
      setEndpoints(await listSharedInferenceEndpoints());
    } catch (e) {
      setEndpointsError(errorMessage(e));
    } finally {
      setEndpointsLoading(false);
    }
  };

  useEffect(() => {
    void loadEndpoints();
    (async () => {
      try {
        const config = await invoke<{ auto_start: boolean; port: number } | null>('get_team_host_persist');
        if (config) {
          setAutoStart(config.auto_start);
          if (config.port > 0) setPort(config.port);
        }
      } catch {
        // No saved host config yet.
      }
      try {
        const policy = await getTeamEnforcement();
        if (policy) {
          setForceLocalOnly(Boolean(policy.force_local_only));
          setEnforceSharedModelHost(Boolean(policy.enforce_shared_model_host));
          setActiveEndpointId(policy.endpoint_id ?? '');
        }
      } catch {
        // Nothing pushed yet; start from the defaults.
      } finally {
        setPolicyLoaded(true);
      }
    })();
  }, []);

  useEffect(() => {
    if (endpoints.length > 0 && activeEndpointId && !endpoints.some((ep) => ep.id === activeEndpointId)) setActiveEndpointId('');
  }, [endpoints, activeEndpointId]);

  const handleStart = async () => {
    setBusy('start');
    setHostError(null);
    try {
      const t = await invoke<string>('start_team_host', { port, persist: autoStart });
      setToken(t);
      onStatusChange({ running: true, addr: `0.0.0.0:${port}`, port });
      addToast('Team host started', 'success');
    } catch (e) {
      setHostError(`Couldn’t start the host: ${errorMessage(e)}. If the port is in use, pick another one.`);
    } finally {
      setBusy(null);
    }
  };

  const handleStop = async () => {
    setBusy('stop');
    setHostError(null);
    try {
      await invoke('stop_team_host');
      setToken(null);
      onStatusChange({ running: false, addr: null, port });
      addToast('Team host stopped. Members are disconnected.', 'info');
    } catch (e) {
      setHostError(`Couldn’t stop the host: ${errorMessage(e)}`);
    } finally {
      setBusy(null);
    }
  };

  const handleAutoStart = async (next: boolean) => {
    setAutoStart(next);
    setAutoStartError(null);
    try {
      await invoke('set_team_host_persist', { config: { auto_start: next, port } });
    } catch (e) {
      setAutoStart(!next);
      setAutoStartError(`Couldn’t save that: ${errorMessage(e)}`);
    }
  };

  const copyToken = async () => {
    if (!token) return;
    try {
      await navigator.clipboard.writeText(token);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setHostError('Couldn’t copy to the clipboard. Select the token and copy it manually.');
    }
  };

  const handleSaveEndpoint = async () => {
    if (!form) return;
    if (!form.name.trim() || !form.base_url.trim() || !form.model.trim()) {
      setFormError('Name, base URL and model are all required.');
      return;
    }
    if (!isValidHttpUrl(form.base_url.trim())) {
      setFormError('The base URL must start with http:// or https://.');
      return;
    }
    if (form.health_url?.trim() && !isValidHttpUrl(form.health_url.trim())) {
      setFormError('The health URL must start with http:// or https://, or be left empty.');
      return;
    }
    setSavingEndpoint(true);
    setFormError(null);
    try {
      const now = Date.now();
      await saveSharedInferenceEndpoint({
        ...form,
        id: form.id || crypto.randomUUID(),
        created_at: form.created_at || now,
        updated_at: now,
        api_key: form.api_key?.trim() || undefined,
        health_url: form.health_url?.trim() || undefined,
      });
      addToast(`Saved ${form.name.trim()}`, 'success');
      setForm(null);
      await loadEndpoints();
    } catch (e) {
      setFormError(`Couldn’t save the endpoint: ${errorMessage(e)}`);
    } finally {
      setSavingEndpoint(false);
    }
  };

  const handleDeleteEndpoint = async () => {
    if (!pendingDelete) return;
    const target = pendingDelete;
    setPendingDelete(null);
    try {
      await deleteSharedInferenceEndpoint(target.id);
      addToast(`Deleted ${target.name}`, 'success');
      await loadEndpoints();
    } catch (e) {
      setEndpointsError(`Couldn’t delete the endpoint: ${errorMessage(e)}`);
    }
  };

  const handlePushPolicy = async () => {
    const endpoint = activeEndpointId ? endpoints.find((ep) => ep.id === activeEndpointId) : undefined;
    if (enforceSharedModelHost && !endpoint) {
      void policySave.run(async () => {
        throw new Error('choose a shared endpoint first, or turn off “Require the shared endpoint”');
      });
      return;
    }
    await policySave.run(() =>
      pushTeamEnforcement({
        force_local_only: forceLocalOnly,
        enforce_shared_model_host: enforceSharedModelHost,
        shared_model_host_url: endpoint ? endpoint.base_url : undefined,
        allowed_models: undefined,
        blocked_cloud_providers: undefined,
        endpoint_id: activeEndpointId || undefined,
        endpoint,
        updated_at: Date.now(),
      }),
    );
  };

  const setField = <K extends keyof SharedInferenceEndpoint>(k: K, v: SharedInferenceEndpoint[K]) => setForm((f) => (f ? { ...f, [k]: v } : f));

  return (
    <div>
      <PageHeader title="Host and policy" description="Run the team server, list the inference servers it offers, and push rules to every member." />

      <Section
        id="host"
        title="Team host"
        description="A small server on this computer that lets teammates reach your shared models and sessions over the network."
        action={teamHostStatus.running ? <StatusPill tone="ok">Running on port {teamHostStatus.port}</StatusPill> : <StatusPill>Stopped</StatusPill>}
      >
        {hostError && (
          <div className="mb-3">
            <Notice tone="danger">{hostError}</Notice>
          </div>
        )}
        <SettingsGroup>
          {teamHostStatus.running ? (
            <SettingsRow title="Stop the host" description="Members are disconnected until you start it again.">
              <Button variant="danger" onClick={() => void handleStop()} loading={busy === 'stop'}>
                Stop host
              </Button>
            </SettingsRow>
          ) : (
            <SettingsRow title="Port" labelFor="host-port" description="Between 1024 and 65535. Members connect to this port.">
              <TextInput
                id="host-port"
                type="number"
                min={1024}
                max={65535}
                value={port}
                onChange={(e) => setPort(parseInt(e.target.value, 10) || 0)}
                aria-invalid={portInvalid ? true : undefined}
                className="w-24 text-right font-mono tabular-nums"
              />
              <Button variant="primary" onClick={() => void handleStart()} disabled={portInvalid} loading={busy === 'start'}>
                Start host
              </Button>
            </SettingsRow>
          )}
          <SettingsRow title="Start with Studio" labelFor="host-autostart" description="Starts the host automatically whenever Studio opens.">
            <Toggle id="host-autostart" label="Start the host with Studio" checked={autoStart} onChange={(v) => void handleAutoStart(v)} />
          </SettingsRow>
        </SettingsGroup>
        {autoStartError && <p role="alert" className="mt-2 text-[12px] text-[#e07070]">{autoStartError}</p>}

        {teamHostStatus.running && (
          <div className="mt-4">
            <Panel>
              <p className="text-[13px] font-semibold text-[#faf9f5]">How members connect</p>
              <p className="mt-1 text-[12px] leading-relaxed text-[#a09d96]">
                The host listens on port <span className="font-mono tabular-nums text-[#e8e4dc]">{teamHostStatus.port}</span> on all network interfaces. Members enter
                <span className="font-mono text-[#e8e4dc]"> http://&lt;this computer’s IP&gt;:{teamHostStatus.port}</span> and the token below under Settings → Team &amp; Enterprise.
              </p>
              {token ? (
                <div className="mt-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <code className="min-w-0 flex-1 break-all rounded-md bg-[#0e0e0d] px-3 py-2 font-mono text-[12px] text-[#D47A5A] select-all">{token}</code>
                    <Button size="sm" onClick={() => void copyToken()}>
                      {copied ? 'Copied' : 'Copy token'}
                    </Button>
                  </div>
                  <p className="mt-2 text-[12px] text-[#a09d96]">Studio only shows the token right after you start the host. Copy it now.</p>
                </div>
              ) : (
                <p className="mt-3 text-[12px] text-[#a09d96]">
                  The token was shown when this host started. If you need a new one, stop and start the host again.
                </p>
              )}
            </Panel>
          </div>
        )}
        <p className="mt-3 text-[12px] text-[#6c6a64]">To use someone else’s host from this computer, connect under Settings → Team &amp; Enterprise.</p>
      </Section>

      <Section
        id="endpoints"
        title="Shared inference endpoints"
        description="vLLM, SGLang or llama.cpp servers your team can use. Add one here, then choose it in the policy below."
        action={
          !form && (
            <Button onClick={() => { setForm(blankEndpoint()); setFormError(null); }}>
              Add an endpoint
            </Button>
          )
        }
      >
        {form && (
          <div className="mb-4">
            <Panel>
              <div className="grid gap-4 md:grid-cols-2">
                <Field label="Name" htmlFor="ep-name">
                  <TextInput id="ep-name" value={form.name} onChange={(e) => setField('name', e.target.value)} placeholder="GPU box 1" autoFocus />
                </Field>
                <Field label="Backend" htmlFor="ep-backend">
                  <Select id="ep-backend" value={form.backend} onChange={(e) => setField('backend', e.target.value as InferenceBackend)} className="w-full">
                    {(Object.keys(BACKEND_LABEL) as InferenceBackend[]).map((b) => (
                      <option key={b} value={b}>
                        {BACKEND_LABEL[b]}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field label="Base URL" htmlFor="ep-url" className="md:col-span-2">
                  <TextInput id="ep-url" value={form.base_url} onChange={(e) => setField('base_url', e.target.value)} placeholder="http://gpu-1:8000/v1" spellCheck={false} />
                </Field>
                <Field label="Model" htmlFor="ep-model">
                  <TextInput id="ep-model" value={form.model} onChange={(e) => setField('model', e.target.value)} placeholder="Qwen/Qwen2.5-7B-Instruct" spellCheck={false} />
                </Field>
                <Field label="API key (optional)" htmlFor="ep-key" hint="Leave blank if the server needs no authentication.">
                  <SecretInput id="ep-key" value={form.api_key ?? ''} onChange={(e) => setField('api_key', e.target.value)} revealLabel="Show API key" className="w-full" />
                </Field>
                <Field label="Health URL (optional)" htmlFor="ep-health" className="md:col-span-2" hint="Used to check the server is up. Defaults to the models list at the base URL.">
                  <TextInput id="ep-health" value={form.health_url ?? ''} onChange={(e) => setField('health_url', e.target.value)} placeholder="http://gpu-1:8000/v1/models" spellCheck={false} />
                </Field>
              </div>
              {formError && <p role="alert" className="mt-3 text-[12px] text-[#e07070]">{formError}</p>}
              <div className="mt-4 flex gap-2">
                <Button variant="primary" onClick={() => void handleSaveEndpoint()} loading={savingEndpoint}>
                  {form.id ? 'Save changes' : 'Add endpoint'}
                </Button>
                <Button variant="ghost" onClick={() => setForm(null)} disabled={savingEndpoint}>
                  Cancel
                </Button>
              </div>
            </Panel>
          </div>
        )}

        {endpointsError && (
          <div className="mb-3">
            <Notice tone="danger" action={<Button size="sm" onClick={() => void loadEndpoints()}>Try again</Button>}>
              {endpointsError}
            </Notice>
          </div>
        )}
        {endpointsLoading ? (
          <LoadingRows rows={2} label="Loading endpoints" />
        ) : endpoints.length === 0 ? (
          <SettingsGroup>
            <SettingsRow title="No endpoints yet" description="Add the inference servers your team should use, for example a vLLM box with a large GPU." />
          </SettingsGroup>
        ) : (
          <SettingsGroup>
            {endpoints.map((ep) => (
              <SettingsRow
                key={ep.id}
                title={ep.name}
                badge={<StatusPill dot={false}>{BACKEND_LABEL[ep.backend] ?? ep.backend}</StatusPill>}
                description={
                  <span className="break-all font-mono text-[12px]">
                    {ep.base_url} · {ep.model}
                  </span>
                }
              >
                <Button size="sm" onClick={() => { setForm({ ...ep, api_key: ep.api_key ?? '', health_url: ep.health_url ?? '' }); setFormError(null); }} aria-label={`Edit ${ep.name}`}>
                  Edit
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setPendingDelete(ep)} aria-label={`Delete ${ep.name}`}>
                  Delete
                </Button>
              </SettingsRow>
            ))}
          </SettingsGroup>
        )}
      </Section>

      <Section id="policy" title="Policy for every member" description="Pushed to members when they sync. Needs the host to be running.">
        {!teamHostStatus.running && (
          <div className="mb-3">
            <Notice tone="info" title="Start the host to push policy">
              Policy goes out through the team host, so these controls are locked while it’s stopped.
            </Notice>
          </div>
        )}
        {!policyLoaded ? (
          <LoadingRows rows={3} label="Loading policy" />
        ) : (
          <>
            <SettingsGroup>
              <SettingsRow title="Local models only" labelFor="pol-local" description="Disables cloud provider keys (OpenRouter, OpenAI, Claude) for everyone.">
                <Toggle id="pol-local" label="Local models only" checked={forceLocalOnly} disabled={!teamHostStatus.running} onChange={setForceLocalOnly} />
              </SettingsRow>
              <SettingsRow title="Require the shared endpoint" labelFor="pol-shared" description="Sends everyone’s model requests to the endpoint chosen below.">
                <Toggle id="pol-shared" label="Require the shared endpoint" checked={enforceSharedModelHost} disabled={!teamHostStatus.running} onChange={setEnforceSharedModelHost} />
              </SettingsRow>
              <SettingsRow title="Shared endpoint" labelFor="pol-endpoint" description={endpoints.length === 0 ? 'Add an endpoint above first.' : 'The endpoint members use when it’s required.'}>
                <Select
                  id="pol-endpoint"
                  value={activeEndpointId}
                  onChange={(e) => setActiveEndpointId(e.target.value)}
                  disabled={!teamHostStatus.running || endpoints.length === 0}
                  className="w-[260px]"
                >
                  <option value="">{endpoints.length === 0 ? 'No endpoints yet' : 'Choose an endpoint'}</option>
                  {endpoints.map((ep) => (
                    <option key={ep.id} value={ep.id}>
                      {ep.name} ({BACKEND_LABEL[ep.backend] ?? ep.backend})
                    </option>
                  ))}
                </Select>
              </SettingsRow>
            </SettingsGroup>
            <div className="mt-3 flex flex-wrap items-center gap-3">
              <Button variant="primary" onClick={() => void handlePushPolicy()} disabled={!teamHostStatus.running} loading={policySave.saving}>
                Push policy
              </Button>
              <SaveStatus state={policySave.state} error={policySave.error} savedText="Policy pushed to the host" fix="Try again." />
            </div>
          </>
        )}
      </Section>

      <ConfirmDialog
        open={pendingDelete !== null}
        title={`Delete ${pendingDelete?.name ?? 'this endpoint'}?`}
        description="Members can no longer use it. If the policy requires it, choose another endpoint and push the policy again."
        confirmLabel="Delete endpoint"
        onConfirm={() => void handleDeleteEndpoint()}
        onCancel={() => setPendingDelete(null)}
      />
    </div>
  );
}
