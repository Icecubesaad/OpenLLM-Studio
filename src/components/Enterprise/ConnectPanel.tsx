import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  classifyText,
  providerChat,
  providerHealth,
  providerList,
  providerRegisterAws,
  providerRegisterOpenAiCompatible,
  providerRemove,
  type ProviderDataClass,
  type ProviderInfo,
  type Sensitivity,
} from '../../lib/tauri';
import {
  Button,
  EmptyState,
  Field,
  LoadingRows,
  Notice,
  SecretInput,
  Section,
  Select,
  StatusPill,
  TextArea,
  TextInput,
  errorMessage,
} from '../settings/SettingsKit';
import { RawErrorDetail, presentBackendError } from './ReceiptsPanel';

type NoticeState = { tone: 'ok' | 'danger' | 'warn'; text: string; raw?: string | null };

const DEFAULT_DATA_CLASS: ProviderDataClass = 'internal';
const REFUSAL =
  'Data Never Crosses: Confidential content (PHI/PII) cannot be sent to a cloud provider. ' +
  'Choose a local / on-prem provider or change the routing policy in the Classification panel.';

/** Extract assistant text from the OpenAI-style completion returned by Rust. */
function completionText(value: Record<string, unknown>): string {
  const choices = value.choices;
  if (Array.isArray(choices)) {
    const first = choices[0] as { message?: { content?: unknown }; delta?: { content?: unknown } } | undefined;
    const content = first?.message?.content ?? first?.delta?.content;
    if (typeof content === 'string') return content;
  }
  const candidates = value.candidates;
  if (Array.isArray(candidates)) {
    const first = candidates[0] as { content?: { parts?: Array<{ text?: unknown }> } } | undefined;
    const text = first?.content?.parts?.find((part) => typeof part.text === 'string')?.text;
    if (typeof text === 'string') return text;
  }
  return JSON.stringify(value);
}

/** Register inference providers and run a routing probe against them. */
export function ConnectPanel() {
  const [providers, setProviders] = useState<ProviderInfo[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [health, setHealth] = useState<Record<string, boolean>>({});
  const [checkingId, setCheckingId] = useState<string | null>(null);
  const [notice, setNotice] = useState<NoticeState | null>(null);

  // OpenAI-compatible registration form. The key is sent once and cleared
  // immediately; it is never echoed into a notice, log or component state dump.
  const [oaiName, setOaiName] = useState('');
  const [oaiBaseUrl, setOaiBaseUrl] = useState('');
  const [oaiModel, setOaiModel] = useState('');
  const [oaiKey, setOaiKey] = useState('');
  const [oaiAuth, setOaiAuth] = useState<'none' | 'api_key' | 'mtls'>('api_key');
  const [oaiCertId, setOaiCertId] = useState('');
  const [oaiDataClass, setOaiDataClass] = useState<ProviderDataClass>(DEFAULT_DATA_CLASS);
  const [oaiKeyHeader, setOaiKeyHeader] = useState('');
  const [oaiHealthUrl, setOaiHealthUrl] = useState('');
  const [oaiExtraHeaders, setOaiExtraHeaders] = useState('');
  const [registeringOai, setRegisteringOai] = useState(false);
  const [removingId, setRemovingId] = useState<string | null>(null);

  // AWS Bedrock / SageMaker registration form.
  const [awsName, setAwsName] = useState('');
  const [awsService, setAwsService] = useState<'bedrock' | 'sagemaker'>('bedrock');
  const [awsRegion, setAwsRegion] = useState('');
  const [awsModel, setAwsModel] = useState('');
  const [awsEndpoint, setAwsEndpoint] = useState('');
  const [awsRoleArn, setAwsRoleArn] = useState('');
  const [awsDataClass, setAwsDataClass] = useState<ProviderDataClass>(DEFAULT_DATA_CLASS);
  const [registeringAws, setRegisteringAws] = useState(false);

  // Chat probe.
  const [probeId, setProbeId] = useState('');
  const [probePrompt, setProbePrompt] = useState('');
  const [probing, setProbing] = useState(false);
  const [probeResult, setProbeResult] = useState<{
    sensitivity: Sensitivity;
    route: string;
    content: string;
  } | null>(null);
  const [refusal, setRefusal] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const list = await providerList();
      setProviders(list);
      setProbeId((current) => current || list[0]?.id || '');
    } catch (error) {
      setProviders(null);
      setLoadError(errorMessage(error));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const checkHealth = async (id: string) => {
    setCheckingId(id);
    try {
      const ok = await providerHealth(id);
      setHealth((current) => ({ ...current, [id]: ok }));
      setNotice(null);
    } catch (error) {
      setHealth((current) => ({ ...current, [id]: false }));
      const detail = errorMessage(error);
      const view = presentBackendError(detail);
      setNotice({ tone: 'danger', text: `Health check failed: ${view.headline}`, raw: view.gated ? detail : null });
    } finally {
      setCheckingId(null);
    }
  };

  const registerOpenAi = async (event: FormEvent) => {
    event.preventDefault();
    setRegisteringOai(true);
    setNotice(null);
    try {
      const authMode = oaiAuth === 'mtls' ? `mtls:${oaiCertId.trim()}` : oaiAuth;
      const extraHeaders = Object.fromEntries(
        oaiExtraHeaders
          .split('\n')
          .map((line) => line.trim())
          .filter((line) => line.length > 0 && !line.startsWith('#'))
          .map((line) => {
            const separator = line.indexOf(':');
            return separator < 1
              ? ['', '']
              : [line.slice(0, separator).trim(), line.slice(separator + 1).trim()];
          })
          .filter(([name]) => name.length > 0),
      );
      const info = await providerRegisterOpenAiCompatible({
        id: oaiName.trim(),
        base_url: oaiBaseUrl.trim(),
        model: oaiModel.trim(),
        api_key: oaiKey.length > 0 ? oaiKey : null,
        auth_mode: authMode,
        data_class: oaiDataClass,
        type: 'openai',
        api_key_header: oaiKeyHeader.trim() || null,
        health_url: oaiHealthUrl.trim() || null,
        extra_headers: Object.keys(extraHeaders).length > 0 ? extraHeaders : null,
      });
      setNotice({
        tone: 'ok',
        text: `Registered “${info.id}” (${info.kind_label}, clearance ${info.data_class}). Saved for next launch; the API key goes to secure key storage, not this form.`,
      });
      setOaiKey('');
      setOaiName('');
      setOaiBaseUrl('');
      setOaiModel('');
      setOaiKeyHeader('');
      setOaiHealthUrl('');
      setOaiExtraHeaders('');
      setProbeId((current) => current || info.id);
      await load();
    } catch (error) {
      const detail = errorMessage(error);
      const view = presentBackendError(detail);
      setNotice({ tone: 'danger', text: `Registration failed: ${view.headline}`, raw: view.gated ? detail : null });
    } finally {
      setRegisteringOai(false);
    }
  };

  const registerAws = async (event: FormEvent) => {
    event.preventDefault();
    setRegisteringAws(true);
    setNotice(null);
    try {
      const info = await providerRegisterAws({
        id: awsName.trim(),
        service: awsService,
        region: awsRegion.trim() || null,
        model: awsModel.trim(),
        endpoint: awsEndpoint.trim() || null,
        role_arn: awsRoleArn.trim() || null,
        data_class: awsDataClass,
      });
      setNotice({
        tone: 'ok',
        text: `Registered “${info.id}” (AWS ${awsService}, clearance ${info.data_class}). Credentials are resolved from the environment / instance role, never from this form.`,
      });
      setAwsName('');
      setAwsModel('');
      setAwsEndpoint('');
      setAwsRoleArn('');
      setProbeId((current) => current || info.id);
      await load();
    } catch (error) {
      const detail = errorMessage(error);
      const view = presentBackendError(detail);
      setNotice({ tone: 'danger', text: `Registration failed: ${view.headline}`, raw: view.gated ? detail : null });
    } finally {
      setRegisteringAws(false);
    }
  };

  const removeProvider = async (id: string) => {
    setRemovingId(id);
    setNotice(null);
    try {
      await providerRemove(id);
      setHealth((current) => {
        const next = { ...current };
        delete next[id];
        return next;
      });
      setProbeId((current) => (current === id ? '' : current));
      setNotice({ tone: 'ok', text: `Removed “${id}” and its saved configuration.` });
      await load();
    } catch (error) {
      const detail = errorMessage(error);
      const view = presentBackendError(detail);
      setNotice({ tone: 'danger', text: `Remove failed: ${view.headline}`, raw: view.gated ? detail : null });
    } finally {
      setRemovingId(null);
    }
  };

  const runProbe = async () => {
    const provider = providers?.find((item) => item.id === probeId) ?? null;
    if (!provider) {
      setNotice({ tone: 'warn', text: 'Register or select a provider before running a probe.' });
      return;
    }
    setProbing(true);
    setNotice(null);
    setProbeResult(null);
    setRefusal(null);
    try {
      // The Rust classifier decides the sensitivity. This panel does refuse a
      // Confidential probe against a cloud provider locally (before any request
      // is sent); the backend applies the same rule to every real request.
      const sensitivity = await classifyText(probePrompt);
      if (sensitivity === 'confidential' && provider.kind === 'cloud') {
        setRefusal(REFUSAL);
        return;
      }
      const reply = await providerChat(
        provider.id,
        { messages: [{ role: 'user', content: probePrompt }], stream: false },
        sensitivity,
      );
      setProbeResult({
        sensitivity,
        route: `Routed ${sensitivity} request to ${provider.kind === 'cloud' ? 'cloud' : 'local'} provider “${provider.id}” (clearance ${provider.data_class}).`,
        content: completionText(reply),
      });
    } catch (error) {
      const detail = errorMessage(error);
      if (/confidential|data never crosses|remote/i.test(detail)) {
        setRefusal(`${REFUSAL} Blocked by backend: ${detail}`);
      } else {
        const view = presentBackendError(detail);
        setNotice({ tone: 'danger', text: `Probe failed: ${view.headline}`, raw: view.gated ? detail : null });
      }
    } finally {
      setProbing(false);
    }
  };

  const loadErrorView = loadError ? presentBackendError(loadError) : null;
  const selectedProvider = providers?.find((item) => item.id === probeId) ?? null;

  return (
    <Section
      id="adopt-connect"
      icon="cloud"
      title="Provider connections"
      description="Register OpenAI-compatible or AWS inference endpoints, check their health and probe routing. Sensitivity is detected from the probe text, and this panel itself refuses Confidential content on a cloud provider before sending anything. The Rust routing policy enforces the same rule on every real request."
      action={<Button size="sm" onClick={() => void load()} loading={loading}>Refresh</Button>}
    >
      {notice && (
        <div className="mb-4">
          <Notice tone={notice.tone}>{notice.text}</Notice>
          {notice.raw && <RawErrorDetail raw={notice.raw} />}
        </div>
      )}
      {loadError && (
        <div className="mb-4">
          <Notice tone="danger" title="Couldn’t load providers">
            {loadErrorView?.headline}
            {loadErrorView?.gated && <RawErrorDetail raw={loadError} />}
          </Notice>
        </div>
      )}

      <div>
        <h3 className="mb-3 text-[14px] font-semibold text-ink">Registered providers</h3>
        {loading && providers === null ? (
          <LoadingRows rows={3} label="Loading providers" />
        ) : providers && providers.length > 0 ? (
          <ul className="space-y-2" role="list" aria-label="Registered providers">
            {providers.map((provider) => {
              const status = health[provider.id];
              return (
                <li
                  key={provider.id}
                  data-testid={`provider-${provider.id}`}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-canvas-hairline bg-canvas-inset px-3.5 py-3"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-[13px] text-ink">{provider.id}</span>
                      <StatusPill tone={provider.kind === 'cloud' ? 'accent' : 'ok'} dot={false}>
                        {provider.kind_label}
                      </StatusPill>
                      <StatusPill tone={provider.data_class === 'confidential' ? 'warn' : 'neutral'} dot={false}>
                        {provider.data_class}
                      </StatusPill>
                    </div>
                    <p className="mt-1 text-[12px] text-ink-muted">Model: <span className="font-mono">{provider.model}</span></p>
                  </div>
                  <div className="flex items-center gap-2">
                    {status === undefined && <StatusPill dot={false}>Health not checked</StatusPill>}
                    {status === true && <StatusPill tone="ok" dot={false}>Healthy</StatusPill>}
                    {status === false && <StatusPill tone="danger" dot={false}>Unhealthy</StatusPill>}
                    <Button size="sm" variant="ghost" loading={checkingId === provider.id} onClick={() => void checkHealth(provider.id)}>
                      Check health
                    </Button>
                    <Button size="sm" variant="ghost" loading={removingId === provider.id} onClick={() => void removeProvider(provider.id)}>
                      Remove
                    </Button>
                  </div>
                </li>
              );
            })}
          </ul>
        ) : (
          <EmptyState
            title="No providers registered"
            description="Register an endpoint below. Providers are remembered across restarts, with API keys in secure key storage."
            icon="cloud"
            compact
          />
        )}
      </div>

      <div className="mt-6 grid gap-6 lg:grid-cols-2">
        <form onSubmit={(event) => void registerOpenAi(event)} className="space-y-3 rounded-xl border border-canvas-hairline p-4">
          <h3 className="text-[14px] font-semibold text-ink">Register OpenAI-compatible endpoint</h3>
          <Field label="Name (provider id)" htmlFor="connect-oai-name">
            <TextInput id="connect-oai-name" value={oaiName} onChange={(e) => setOaiName(e.target.value)} placeholder="my-vllm" spellCheck={false} required />
          </Field>
          <Field label="Base URL" htmlFor="connect-oai-base-url" hint="e.g. http://localhost:8000/v1 or an API-gateway endpoint.">
            <TextInput id="connect-oai-base-url" value={oaiBaseUrl} onChange={(e) => setOaiBaseUrl(e.target.value)} placeholder="http://localhost:8000/v1" spellCheck={false} required />
          </Field>
          <Field label="Model" htmlFor="connect-oai-model">
            <TextInput id="connect-oai-model" value={oaiModel} onChange={(e) => setOaiModel(e.target.value)} placeholder="llama3.2:3b" spellCheck={false} required />
          </Field>
          <Field label="API key" htmlFor="connect-oai-key" hint="Sent once to the backend; never displayed or logged again.">
            <SecretInput id="connect-oai-key" value={oaiKey} onChange={(e) => setOaiKey(e.target.value)} placeholder="sk-…" />
          </Field>
          <Field
            label="API key header (optional)"
            htmlFor="connect-oai-key-header"
            hint="Defaults to Authorization: Bearer. Use x-api-key for Anthropic-style gateways."
          >
            <TextInput id="connect-oai-key-header" value={oaiKeyHeader} onChange={(e) => setOaiKeyHeader(e.target.value)} placeholder="authorization" spellCheck={false} />
          </Field>
          <Field label="Health URL (optional)" htmlFor="connect-oai-health-url" hint="Defaults to <base>/v1/models.">
            <TextInput id="connect-oai-health-url" value={oaiHealthUrl} onChange={(e) => setOaiHealthUrl(e.target.value)} placeholder="http://localhost:8000/v1/models" spellCheck={false} />
          </Field>
          <Field
            label="Extra headers (optional)"
            htmlFor="connect-oai-extra-headers"
            hint="One Header: value per line. Do not put secrets here — use API key."
          >
            <TextArea
              id="connect-oai-extra-headers"
              value={oaiExtraHeaders}
              onChange={(e) => setOaiExtraHeaders(e.target.value)}
              rows={3}
              placeholder={'anthropic-version: 2023-06-01'}
              spellCheck={false}
            />
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Auth mode" htmlFor="connect-oai-auth">
              <Select id="connect-oai-auth" value={oaiAuth} onChange={(e) => setOaiAuth(e.target.value as typeof oaiAuth)}>
                <option value="api_key">API key</option>
                <option value="none">None</option>
                <option value="mtls">mTLS certificate</option>
              </Select>
            </Field>
            <Field label="Data class" htmlFor="connect-oai-data-class">
              <Select id="connect-oai-data-class" value={oaiDataClass} onChange={(e) => setOaiDataClass(e.target.value as ProviderDataClass)}>
                <option value="public">Public</option>
                <option value="internal">Internal</option>
                <option value="confidential">Confidential</option>
              </Select>
            </Field>
          </div>
          {oaiAuth === 'mtls' && (
            <Field label="Certificate id" htmlFor="connect-oai-cert" hint="Resolves <cert-id>-cert.pem / <cert-id>-key.pem under OPENLLM_MTLS_CERT_DIR.">
              <TextInput id="connect-oai-cert" value={oaiCertId} onChange={(e) => setOaiCertId(e.target.value)} spellCheck={false} required />
            </Field>
          )}
          <Button variant="primary" type="submit" loading={registeringOai}>Register endpoint</Button>
        </form>

        <form onSubmit={(event) => void registerAws(event)} className="space-y-3 rounded-xl border border-canvas-hairline p-4">
          <h3 className="text-[14px] font-semibold text-ink">Register AWS provider</h3>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Name (provider id)" htmlFor="connect-aws-name">
              <TextInput id="connect-aws-name" value={awsName} onChange={(e) => setAwsName(e.target.value)} placeholder="bedrock-prod" spellCheck={false} required />
            </Field>
            <Field label="Service" htmlFor="connect-aws-service">
              <Select id="connect-aws-service" value={awsService} onChange={(e) => setAwsService(e.target.value as typeof awsService)}>
                <option value="bedrock">Bedrock (Converse)</option>
                <option value="sagemaker">SageMaker (invoke)</option>
              </Select>
            </Field>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Region" htmlFor="connect-aws-region" hint="Defaults to AWS_REGION / AWS_DEFAULT_REGION.">
              <TextInput id="connect-aws-region" value={awsRegion} onChange={(e) => setAwsRegion(e.target.value)} placeholder="us-east-1" spellCheck={false} />
            </Field>
            <Field label="Model / endpoint" htmlFor="connect-aws-model" hint="Bedrock model id, or SageMaker endpoint name.">
              <TextInput id="connect-aws-model" value={awsModel} onChange={(e) => setAwsModel(e.target.value)} placeholder="anthropic.claude-3-haiku-…" spellCheck={false} required />
            </Field>
          </div>
          <Field label="Endpoint name (SageMaker only)" htmlFor="connect-aws-endpoint">
            <TextInput id="connect-aws-endpoint" value={awsEndpoint} onChange={(e) => setAwsEndpoint(e.target.value)} spellCheck={false} />
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Role ARN (optional)" htmlFor="connect-aws-role-arn" hint="Forces an AssumeRole; otherwise the default credential chain is used.">
              <TextInput id="connect-aws-role-arn" value={awsRoleArn} onChange={(e) => setAwsRoleArn(e.target.value)} placeholder="arn:aws:iam::…" spellCheck={false} />
            </Field>
            <Field label="Data class" htmlFor="connect-aws-data-class" hint="Cloud registrations are capped at Internal by Rust.">
              <Select id="connect-aws-data-class" value={awsDataClass} onChange={(e) => setAwsDataClass(e.target.value as ProviderDataClass)}>
                <option value="public">Public</option>
                <option value="internal">Internal</option>
                <option value="confidential">Confidential (capped to internal)</option>
              </Select>
            </Field>
          </div>
          <Button variant="primary" type="submit" loading={registeringAws}>Register AWS provider</Button>
        </form>
      </div>

      <div className="mt-6 rounded-xl border border-canvas-hairline p-4">
        <h3 className="mb-3 text-[14px] font-semibold text-ink">Chat probe &amp; routing decision</h3>
        <div>
          <Field label="Provider" htmlFor="connect-probe-provider">
            <Select id="connect-probe-provider" value={probeId} onChange={(e) => setProbeId(e.target.value)}>
              <option value="">Select a provider…</option>
              {(providers ?? []).map((provider) => (
                <option key={provider.id} value={provider.id}>{provider.id} ({provider.kind})</option>
              ))}
            </Select>
          </Field>
        </div>
        <div className="mt-3">
          <Field
            label="Prompt"
            htmlFor="connect-probe-prompt"
            hint="Sensitivity is detected from this text by the classifier. Confidential content is refused on cloud providers before the request is sent."
          >
            <TextArea
              id="connect-probe-prompt"
              value={probePrompt}
              onChange={(e) => setProbePrompt(e.target.value)}
              placeholder="Ask a short question, or paste text containing PHI to test the cloud refusal."
            />
          </Field>
        </div>
        <div className="mt-3 flex items-center gap-2">
          <Button variant="primary" onClick={() => void runProbe()} loading={probing}>Run probe</Button>
          {selectedProvider && (
            <StatusPill tone={selectedProvider.kind === 'cloud' ? 'accent' : 'ok'} dot={false}>
              {selectedProvider.kind_label}
            </StatusPill>
          )}
        </div>

        {refusal && (
          <div className="mt-4">
            <Notice tone="danger" title="Request refused — Data Never Crosses">{refusal}</Notice>
          </div>
        )}
        {probeResult && (
          <div className="mt-4 space-y-2" role="status" aria-label="Probe result">
            <p className="text-[12.5px] text-ink-muted">
              Classification:{' '}
              <StatusPill
                tone={probeResult.sensitivity === 'confidential' ? 'warn' : 'neutral'}
                dot={false}
              >
                <span data-testid="probe-result-sensitivity">{probeResult.sensitivity}</span>
              </StatusPill>
            </p>
            <p className="text-[12.5px] text-ink-soft">{probeResult.route}</p>
            <pre className="max-h-60 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-canvas-inset p-3 font-mono text-[12px] text-ink-muted">
              {probeResult.content}
            </pre>
          </div>
        )}
      </div>
    </Section>
  );
}
