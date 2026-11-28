import { useEffect, useMemo, useState } from 'react';
import { invoke } from '../../lib/tauriInvoke';
import { useAppStore } from '../../store/appStore';
import { isValidHttpUrl } from '../../lib/enterpriseIpc';
import type { OptimizationSettings } from '../../lib/types';
import { HfTokenSection } from '../HfTokenSection';
import { WebSearchSettingsSection } from '../WebSearchSettingsSection';
import {
  Button,
  LoadingRows,
  Notice,
  PageHeader,
  SaveStatus,
  Section,
  SecretInput,
  SettingsGroup,
  SettingsRow,
  Select,
  StatusPill,
  StatusText,
  TextInput,
  errorMessage,
  useSaveState,
} from './SettingsKit';

interface OpenRouterModel {
  id: string;
  name: string;
}

interface ConnectionsTabProps {
  hfToken: string | null;
  hfUsername: string | null;
  hfValidating: boolean;
  onValidateHf: (token: string) => Promise<void>;
  onClearHf: () => void;
  /** Team policy: cloud provider keys are disabled in local-only mode. */
  keysBlocked: boolean;
  searchSettings: OptimizationSettings | null;
  onSearchSettingsChange: (s: OptimizationSettings) => void;
  searchSettingsLoading: boolean;
  searchSettingsError: string | null;
  onRetrySearchSettings: () => void;
}

type ProviderId = 'openrouter' | 'claude' | 'openai';

const CLAUDE_MODELS = [
  { value: 'claude-sonnet-4-6', label: 'Sonnet 4.6' },
  { value: 'claude-haiku-4-5-20251001', label: 'Haiku 4.5' },
  { value: 'claude-opus-4-6', label: 'Opus 4.6' },
];
const OPENAI_MODELS = [
  { value: 'gpt-5.4', label: 'GPT-5.4' },
  { value: 'gpt-5.4-mini', label: 'GPT-5.4 Mini' },
  { value: 'gpt-5-latest', label: 'GPT-5 Latest' },
];

function ProviderKeyRow({
  id,
  label,
  savedKey,
  placeholder,
  blocked,
  onSave,
}: {
  id: string;
  label: string;
  savedKey: string | null;
  placeholder: string;
  blocked: boolean;
  onSave: (key: string | null) => void;
}) {
  const [input, setInput] = useState(savedKey || '');
  const save = useSaveState();
  useEffect(() => setInput(savedKey || ''), [savedKey]);
  const dirty = input.trim() !== (savedKey || '');

  const commit = (value: string | null) => save.run(async () => onSave(value));

  return (
    <SettingsRow title="API key" labelFor={id} description="Stored on this computer and sent only to this provider." stack>
      <div className="flex flex-wrap items-center gap-2">
        <SecretInput
          id={id}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && dirty && !blocked && void commit(input.trim() || null)}
          placeholder={placeholder}
          disabled={blocked}
          revealLabel={`Show ${label} key`}
          className="min-w-[240px] flex-1"
        />
        <Button variant="primary" onClick={() => void commit(input.trim() || null)} disabled={blocked || !dirty}>
          Save key
        </Button>
        {savedKey && (
          <Button
            variant="ghost"
            onClick={() => {
              setInput('');
              void commit(null);
            }}
            disabled={blocked}
          >
            Remove
          </Button>
        )}
      </div>
      <div className="mt-1.5">
        <SaveStatus state={save.state} error={save.error} savedText={savedKey ? 'Key saved' : 'Key removed'} />
      </div>
    </SettingsRow>
  );
}

export function ConnectionsTab(props: ConnectionsTabProps) {
  const {
    hfToken,
    hfUsername,
    hfValidating,
    onValidateHf,
    onClearHf,
    keysBlocked,
    searchSettings,
    onSearchSettingsChange,
    searchSettingsLoading,
    searchSettingsError,
    onRetrySearchSettings,
  } = props;
  const {
    openRouterApiKey,
    setOpenRouterApiKey,
    claudeApiKey,
    setClaudeApiKey,
    openAiApiKey,
    setOpenAiApiKey,
    wizardProvider,
    setWizardProvider,
    openRouterModel,
    setOpenRouterModel,
    claudeModel,
    setClaudeModel,
    openAiModel,
    setOpenAiModel,
  } = useAppStore();

  const [orModels, setOrModels] = useState<OpenRouterModel[]>([]);
  const [orLoading, setOrLoading] = useState(false);
  const [orError, setOrError] = useState<string | null>(null);
  const [customBaseUrl, setCustomBaseUrl] = useState<string>(() => {
    try {
      return localStorage.getItem('openllm-custom-base-url') || '';
    } catch {
      return '';
    }
  });
  const [savedBaseUrl, setSavedBaseUrl] = useState(customBaseUrl);
  const endpointSave = useSaveState();
  const endpointError = customBaseUrl.trim() && !isValidHttpUrl(customBaseUrl.trim()) ? 'Start with http:// or https://, for example http://localhost:8080.' : null;

  // The model list is public, but a local-first app shouldn't phone out unless the user opted in with a key.
  const shouldFetchModels = !keysBlocked && Boolean(openRouterApiKey);
  useEffect(() => {
    if (!shouldFetchModels) return;
    const controller = new AbortController();
    setOrLoading(true);
    setOrError(null);
    fetch('https://openrouter.ai/api/v1/models', { signal: controller.signal })
      .then((r) => {
        if (!r.ok) throw new Error(`OpenRouter answered ${r.status}`);
        return r.json();
      })
      .then((data) => setOrModels(Array.isArray(data?.data) ? data.data : []))
      .catch((e) => {
        if (controller.signal.aborted) return;
        setOrError(`Couldn’t load OpenRouter’s model list: ${errorMessage(e)}. Check your connection; your current choice is kept.`);
      })
      .finally(() => !controller.signal.aborted && setOrLoading(false));
    return () => controller.abort();
  }, [shouldFetchModels]);

  const orOptions = useMemo(() => {
    const free = orModels.filter((m) => m.id.includes(':free'));
    const paid = orModels.filter((m) => !m.id.includes(':free')).slice(0, 20);
    const list = [...free, ...paid].map((m) => ({ value: m.id, label: m.name }));
    if (openRouterModel && !list.some((o) => o.value === openRouterModel)) list.unshift({ value: openRouterModel, label: openRouterModel });
    return list;
  }, [orModels, openRouterModel]);

  const applyEndpoint = async (url: string) => {
    const trimmed = url.trim();
    const result = await endpointSave.run(() => invoke('set_openrouter_base_url', { url: trimmed }));
    if (!result.ok) return;
    try {
      if (trimmed) localStorage.setItem('openllm-custom-base-url', trimmed);
      else localStorage.removeItem('openllm-custom-base-url');
    } catch {
      // Persisting the display value is best-effort.
    }
    setCustomBaseUrl(trimmed);
    setSavedBaseUrl(trimmed);
  };

  const status = (hasKey: boolean) => (hasKey ? <StatusPill tone="ok">Key saved</StatusPill> : <StatusPill>No key</StatusPill>);
  const wizardLabel: Record<ProviderId, string> = { openrouter: 'OpenRouter', claude: 'Claude', openai: 'OpenAI' };

  /** Jump to the exact field that owns a connection instead of opening another dialog. */
  const reveal = (sectionId: string, inputId?: string) => {
    document.getElementById(sectionId)?.scrollIntoView?.({ block: 'start' });
    if (inputId) document.getElementById(inputId)?.focus({ preventScroll: true });
  };
  const integration = (
    id: string,
    title: string,
    description: string,
    connected: boolean,
    sectionId: string,
    inputId: string,
    onDisconnect: () => void,
  ) => (
    <SettingsRow key={id} title={title} description={description}>
      <StatusText tone={connected ? 'ok' : 'neutral'}>{connected ? 'Connected' : 'Not connected'}</StatusText>
      {connected ? (
        <Button size="sm" variant="ghost" onClick={onDisconnect} disabled={keysBlocked}>
          Disconnect
        </Button>
      ) : (
        <Button size="sm" onClick={() => reveal(sectionId, inputId)} disabled={keysBlocked}>
          Connect
        </Button>
      )}
    </SettingsRow>
  );

  return (
    <div>
      <PageHeader title="Connections" description="Link Hugging Face for model downloads, optional cloud providers, and web search for the agent." />

      <Section
        id="integrations"
        title="Integrations"
        description="Accounts this computer can use. Connect to open the provider's fields below; disconnect removes its saved key."
      >
        <SettingsGroup>
          <SettingsRow title="Hugging Face" description="Model downloads and the public model list.">
            <StatusText tone={hfToken ? 'ok' : 'neutral'}>{hfToken ? (hfUsername ? `Connected as ${hfUsername}` : 'Connected') : 'Not connected'}</StatusText>
            {hfToken ? (
              <Button size="sm" variant="ghost" onClick={onClearHf}>
                Disconnect
              </Button>
            ) : (
              <Button size="sm" onClick={() => reveal('huggingface', 'hf-token')}>
                Connect
              </Button>
            )}
          </SettingsRow>
          {integration('openrouter', 'OpenRouter', 'Hosted models behind one key.', Boolean(openRouterApiKey), 'openrouter', 'key-openrouter', () => setOpenRouterApiKey(null))}
          {integration('claude', 'Anthropic Claude', 'Claude models with your own key.', Boolean(claudeApiKey), 'claude', 'key-claude', () => setClaudeApiKey(null))}
          {integration('openai', 'OpenAI', 'GPT models with your own key.', Boolean(openAiApiKey), 'openai', 'key-openai', () => setOpenAiApiKey(null))}
        </SettingsGroup>
      </Section>

      <HfTokenSection token={hfToken} username={hfUsername} isValidating={hfValidating} onValidate={onValidateHf} onClear={onClearHf} />

      <Section
        id="cloud-providers"
        title="Cloud providers"
        description="Optional. Local models stay the default; add a key only if you want to use a hosted model too."
      >
        {keysBlocked && (
          <div className="mb-4">
            <Notice tone="warn" title="Your team keeps Studio local-only">
              Your admin disabled cloud provider keys. You can change this under Team &amp; Enterprise if you manage the team policy.
            </Notice>
          </div>
        )}
        <SettingsGroup>
          <SettingsRow title="Model wizard provider" labelFor="wizard-provider" description="Where the model setup wizard suggests models from.">
            <Select
              id="wizard-provider"
              value={wizardProvider}
              onChange={(e) => setWizardProvider(e.target.value as ProviderId)}
              className="w-[220px]"
            >
              {(Object.keys(wizardLabel) as ProviderId[]).map((p) => (
                <option key={p} value={p}>
                  {wizardLabel[p]}
                </option>
              ))}
            </Select>
          </SettingsRow>
        </SettingsGroup>
      </Section>

      <Section id="openrouter" title="OpenRouter" description="One key opens many hosted models, including free ones." action={status(Boolean(openRouterApiKey))}>
        <SettingsGroup>
          <ProviderKeyRow
            id="key-openrouter"
            label="OpenRouter"
            savedKey={openRouterApiKey}
            placeholder="sk-or-v1-…"
            blocked={keysBlocked}
            onSave={setOpenRouterApiKey}
          />
          <SettingsRow
            title="Default model"
            labelFor="model-openrouter"
            description={shouldFetchModels ? 'The model the setup wizard picks first.' : 'Save a key to browse OpenRouter’s models.'}
          >
            <Select
              id="model-openrouter"
              value={openRouterModel}
              onChange={(e) => setOpenRouterModel(e.target.value)}
              disabled={orLoading || keysBlocked}
              className="w-[280px]"
            >
              {orLoading ? <option value={openRouterModel}>Loading models…</option> : orOptions.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </Select>
          </SettingsRow>
          <SettingsRow
            title="Custom endpoint"
            labelFor="openrouter-endpoint"
            description="Advanced: send OpenRouter requests to your own gateway instead of openrouter.ai. Leave empty for normal use."
            stack
          >
            <div className="flex flex-wrap items-start gap-2">
              <div className="min-w-[240px] flex-1">
                <TextInput
                  id="openrouter-endpoint"
                  value={customBaseUrl}
                  onChange={(e) => setCustomBaseUrl(e.target.value)}
                  placeholder="http://localhost:8080"
                  spellCheck={false}
                  aria-invalid={endpointError ? true : undefined}
                />
                {endpointError && (
                  <p role="alert" className="mt-1.5 text-[12.5px] text-ink">
                    {endpointError}
                  </p>
                )}
              </div>
              <Button variant="primary" onClick={() => void applyEndpoint(customBaseUrl)} disabled={Boolean(endpointError) || customBaseUrl.trim() === savedBaseUrl} loading={endpointSave.saving}>
                Save endpoint
              </Button>
              {savedBaseUrl && (
                <Button variant="ghost" onClick={() => void applyEndpoint('')} disabled={endpointSave.saving}>
                  Use openrouter.ai
                </Button>
              )}
            </div>
            <div className="mt-1.5">
              <SaveStatus state={endpointSave.state} error={endpointSave.error} savedText="Endpoint saved" fix="Check the address and try again." />
            </div>
          </SettingsRow>
        </SettingsGroup>
        {orError && (
          <div className="mt-4">
            <Notice tone="warn">{orError}</Notice>
          </div>
        )}
      </Section>

      <Section id="claude" title="Anthropic Claude" description="Use Claude models with your own Anthropic API key." action={status(Boolean(claudeApiKey))}>
        <SettingsGroup>
          <ProviderKeyRow id="key-claude" label="Claude" savedKey={claudeApiKey} placeholder="sk-ant-…" blocked={keysBlocked} onSave={setClaudeApiKey} />
          <SettingsRow title="Default model" labelFor="model-claude" description="The model the setup wizard picks first.">
            <Select id="model-claude" value={claudeModel} onChange={(e) => setClaudeModel(e.target.value)} disabled={keysBlocked} className="w-[280px]">
              {CLAUDE_MODELS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </Select>
          </SettingsRow>
        </SettingsGroup>
      </Section>

      <Section id="openai" title="OpenAI" description="Use GPT models with your own OpenAI API key." action={status(Boolean(openAiApiKey))}>
        <SettingsGroup>
          <ProviderKeyRow id="key-openai" label="OpenAI" savedKey={openAiApiKey} placeholder="sk-…" blocked={keysBlocked} onSave={setOpenAiApiKey} />
          <SettingsRow title="Default model" labelFor="model-openai" description="The model the setup wizard picks first.">
            <Select id="model-openai" value={openAiModel} onChange={(e) => setOpenAiModel(e.target.value)} disabled={keysBlocked} className="w-[280px]">
              {OPENAI_MODELS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </Select>
          </SettingsRow>
        </SettingsGroup>
      </Section>

      <div className="mt-6">
        {searchSettings ? (
          <WebSearchSettingsSection settings={searchSettings} onChange={onSearchSettingsChange} />
        ) : searchSettingsLoading ? (
          <LoadingRows rows={3} label="Loading web search settings" />
        ) : (
          <Notice
            tone="danger"
            title="Couldn’t load web search settings"
            action={
              <Button size="sm" onClick={onRetrySearchSettings}>
                Try again
              </Button>
            }
          >
            {searchSettingsError || 'The settings database didn’t respond.'}
          </Notice>
        )}
      </div>
    </div>
  );
}
