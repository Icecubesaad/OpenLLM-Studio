import { useState } from 'react';
import { useHfToken } from '../../hooks/useHfToken';
import { createGatewayKey, type GatewayKeyCreatedView } from '../../lib/enterpriseIpc';
import { RawErrorDetail, presentBackendError } from './ReceiptsPanel';
import { formatBytes, quickstart, shortHash } from './enterpriseUtils';
import {
  detectHardware,
  downloadHfModel,
  getHfModelFiles,
  getLoadedModel,
  getTeamHostStatus,
  listModels,
  searchHfModels,
  setClipboardText,
  startTeamHost,
  type HfModel,
  type HfModelFile,
  type HardwareInfo,
  type LoadedModel,
  type Model,
  type TeamHostStatus,
} from '../../lib/tauri';
import { useAppStore } from '../../store/appStore';
import {
  Button,
  Field,
  Notice,
  Section,
  Select,
  StatusPill,
  TextInput,
  cx,
  errorMessage,
} from '../settings/SettingsKit';

type Choice =
  | { kind: 'installed'; name: string }
  | { kind: 'hf'; repoId: string; modelName: string; filename: string };

const STEPS = ['Hardware', 'Choose a model', 'Download & load', 'Start team host', 'Create client key', 'Quickstart'] as const;

/** A mapped plan/auth message with the raw backend detail kept in a collapsed section. */
function SetupError({ title, raw }: { title: string; raw: string }) {
  const view = presentBackendError(raw);
  return (
    <Notice tone="danger" title={title}>
      {view.headline}
      {view.gated && <RawErrorDetail raw={raw} />}
    </Notice>
  );
}

/** Optional, explicit, step-by-step path from a fresh machine to a working gateway. */
export function BusinessSetupWizard() {
  const addToast = useAppStore((s) => s.addToast);
  const { token } = useHfToken();

  const [step, setStep] = useState(0);
  const [hardware, setHardware] = useState<HardwareInfo | null>(null);
  const [hardwareError, setHardwareError] = useState<string | null>(null);
  const [hardwareBusy, setHardwareBusy] = useState(false);

  const [installed, setInstalled] = useState<Model[]>([]);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<HfModel[]>([]);
  const [searchBusy, setSearchBusy] = useState(false);
  const [choiceError, setChoiceError] = useState<string | null>(null);
  const [choice, setChoice] = useState<Choice | null>(null);

  const [files, setFiles] = useState<HfModelFile[]>([]);
  const [downloadBusy, setDownloadBusy] = useState(false);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const [downloaded, setDownloaded] = useState(false);
  const [loadedModel, setLoadedModel] = useState<LoadedModel | null>(null);

  const [host, setHost] = useState<TeamHostStatus | null>(null);
  const [hostBusy, setHostBusy] = useState(false);
  const [hostError, setHostError] = useState<string | null>(null);

  const [keyName, setKeyName] = useState('studio-quickstart');
  const [keyBusy, setKeyBusy] = useState(false);
  const [keyError, setKeyError] = useState<string | null>(null);
  const [createdKey, setCreatedKey] = useState<GatewayKeyCreatedView | null>(null);

  const complete = [
    Boolean(hardware),
    Boolean(choice),
    downloaded || Boolean(loadedModel),
    Boolean(host?.running),
    Boolean(createdKey),
    Boolean(createdKey),
  ];

  const goTo = (next: number) => setStep(Math.max(0, Math.min(STEPS.length - 1, next)));

  const copy = async (text: string, label: string) => {
    try {
      await setClipboardText(text);
      addToast(`${label} copied`, 'success');
    } catch {
      try {
        await navigator.clipboard?.writeText(text);
        addToast(`${label} copied`, 'success');
      } catch {
        addToast(`Couldn’t copy ${label.toLowerCase()}`, 'error');
      }
    }
  };

  const detect = async () => {
    setHardwareBusy(true);
    setHardwareError(null);
    try {
      setHardware(await detectHardware());
    } catch (e) {
      setHardwareError(errorMessage(e));
    } finally {
      setHardwareBusy(false);
    }
  };

  const loadInstalled = async () => {
    setChoiceError(null);
    try {
      setInstalled(await listModels());
    } catch (e) {
      setChoiceError(`Couldn’t list installed models: ${errorMessage(e)}`);
    }
  };

  const search = async () => {
    if (!query.trim()) return;
    setSearchBusy(true);
    setChoiceError(null);
    try {
      setResults(await searchHfModels(query.trim(), 0, token || undefined));
    } catch (e) {
      setChoiceError(`Search failed: ${errorMessage(e)}`);
    } finally {
      setSearchBusy(false);
    }
  };

  const chooseHf = async (model: HfModel) => {
    setChoiceError(null);
    setChoice({ kind: 'hf', repoId: model.id, modelName: model.id.split('/').pop() || model.id, filename: '' });
    setDownloaded(false);
    try {
      const modelFiles = await getHfModelFiles(model.id, token || undefined);
      setFiles(modelFiles);
      const preferred = modelFiles.find((f) => f.quantization) ?? modelFiles[0];
      if (preferred) {
        setChoice({ kind: 'hf', repoId: model.id, modelName: model.id.split('/').pop() || model.id, filename: preferred.filename });
      }
    } catch (e) {
      setFiles([]);
      setChoiceError(`Couldn’t load files for ${model.id}: ${errorMessage(e)}`);
    }
  };

  const startHost = async () => {
    setHostBusy(true);
    setHostError(null);
    try {
      await startTeamHost();
      setHost(await getTeamHostStatus());
      addToast('Local team host started', 'success');
    } catch (e) {
      setHostError(errorMessage(e));
    } finally {
      setHostBusy(false);
    }
  };

  const createKey = async () => {
    setKeyBusy(true);
    setKeyError(null);
    try {
      const created = await createGatewayKey({
        name: keyName.trim() || 'studio-quickstart',
        scopes: ['inference:chat', 'models:read'],
      });
      setCreatedKey(created);
      addToast('Gateway client key created', 'success');
    } catch (e) {
      setKeyError(errorMessage(e));
    } finally {
      setKeyBusy(false);
    }
  };

  const stepBody = () => {
    switch (step) {
      case 0:
        return (
          <div>
            <p className="mb-4 max-w-[64ch] text-[13px] leading-relaxed text-[#a09d96]">
              Detect what this computer can run. Nothing is downloaded or changed by this step.
            </p>
            <Button variant="primary" onClick={() => void detect()} loading={hardwareBusy}>Detect hardware</Button>
            {hardwareError && <div className="mt-4"><SetupError title="Detection failed" raw={hardwareError} /></div>}
            {hardware && (
              <div className="mt-4 grid gap-3 sm:grid-cols-2">
                <div className="rounded-xl border border-[rgba(250,249,245,0.07)] bg-[rgba(14,14,13,0.4)] px-4 py-3">
                  <p className="text-[12px] text-[#a09d96]">Graphics</p>
                  <p className="mt-1 text-[14px] text-[#faf9f5]">{hardware.gpu_name || 'Unknown'}</p>
                  <p className="mt-0.5 text-[12px] text-[#8a877f]">{hardware.gpu_backend} · {hardware.vram_gb} GB VRAM</p>
                </div>
                <div className="rounded-xl border border-[rgba(250,249,245,0.07)] bg-[rgba(14,14,13,0.4)] px-4 py-3">
                  <p className="text-[12px] text-[#a09d96]">Memory &amp; CPU</p>
                  <p className="mt-1 text-[14px] text-[#faf9f5]">{hardware.ram_gb} GB RAM</p>
                  <p className="mt-0.5 text-[12px] text-[#8a877f]">{hardware.cpu_cores} cores{hardware.cpu_name ? ` · ${hardware.cpu_name}` : ''}</p>
                </div>
              </div>
            )}
          </div>
        );

      case 1:
        return (
          <div>
            <div className="flex flex-wrap items-end justify-between gap-3">
              <p className="max-w-[64ch] text-[13px] leading-relaxed text-[#a09d96]">
                Pick a model already on this computer, or search Hugging Face. Searching and selecting do not download anything.
              </p>
              <Button size="sm" onClick={() => void loadInstalled()}>Refresh installed</Button>
            </div>
            {installed.length > 0 && (
              <div className="mt-4">
                <h4 className="mb-2 text-[13px] font-semibold text-[#faf9f5]">Installed on this device</h4>
                <div className="flex flex-wrap gap-2">
                  {installed.map((model) => (
                    <button
                      key={model.name}
                      type="button"
                      onClick={() => { setChoice({ kind: 'installed', name: model.name }); setDownloaded(true); setChoiceError(null); }}
                      className={cx(
                        'rounded-full border px-3 py-1.5 text-[12.5px] transition-colors',
                        choice?.kind === 'installed' && choice.name === model.name
                          ? 'border-[rgba(193,95,60,0.6)] bg-[rgba(193,95,60,0.16)] text-[#f0c1b0]'
                          : 'border-[rgba(250,249,245,0.1)] bg-[rgba(250,249,245,0.04)] text-[#b3b0a8] hover:text-[#faf9f5]',
                      )}
                    >
                      {model.name} · {formatBytes(model.size)}
                    </button>
                  ))}
                </div>
              </div>
            )}
            <div className="mt-5">
              <Field label="Search Hugging Face" htmlFor="setup-hf-query" hint={token ? 'Using your saved Hugging Face token.' : 'Public models only unless you save a token under Connections.'}>
                <div className="flex gap-2">
                  <TextInput
                    id="setup-hf-query"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="e.g. Qwen2.5 7B Instruct"
                    onKeyDown={(e) => { if (e.key === 'Enter') void search(); }}
                  />
                  <Button variant="primary" onClick={() => void search()} loading={searchBusy}>Search</Button>
                </div>
              </Field>
              {results.length > 0 && (
                <ul className="mt-3 max-h-[260px] space-y-1.5 overflow-y-auto pr-1">
                  {results.map((model) => (
                    <li key={model.id}>
                      <button
                        type="button"
                        onClick={() => void chooseHf(model)}
                        className={cx(
                          'flex w-full items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-left text-[13px] transition-colors',
                          choice?.kind === 'hf' && choice.repoId === model.id
                            ? 'border-[rgba(193,95,60,0.6)] bg-[rgba(193,95,60,0.14)] text-[#faf9f5]'
                            : 'border-[rgba(250,249,245,0.07)] bg-[rgba(250,249,245,0.03)] text-[#e8e4dc] hover:bg-[rgba(250,249,245,0.06)]',
                        )}
                      >
                        <span className="min-w-0 truncate">{model.id}</span>
                        <span className="shrink-0 text-[12px] text-[#8a877f]">{(model.downloads / 1000).toFixed(0)}k downloads</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            {choiceError && <div className="mt-4"><SetupError title="Model selection issue" raw={choiceError} /></div>}
            {choice && (
              <p className="mt-4 text-[13px] text-[#7ac090]">
                Selected: {choice.kind === 'installed' ? choice.name : choice.repoId}
              </p>
            )}
          </div>
        );

      case 2:
        return (
          <div>
            {!choice ? (
              <Notice tone="info" title="Choose a model first">Go back to step 2 and pick an installed or Hugging Face model.</Notice>
            ) : choice.kind === 'installed' ? (
              <Notice tone="ok" title="Already installed">
                <span className="font-mono">{choice.name}</span> is available locally. Studio loads models lazily on the first chat, so nothing else is required here.
              </Notice>
            ) : (
              <div>
                <p className="mb-4 max-w-[64ch] text-[13px] leading-relaxed text-[#a09d96]">
                  Downloading a model writes files to your local models folder. This is the only step that transfers data from Hugging Face.
                </p>
                <Field label="File to download" htmlFor="setup-model-file">
                  <Select
                    id="setup-model-file"
                    value={choice.filename}
                    onChange={(e) => setChoice({ ...choice, filename: e.target.value })}
                    disabled={files.length === 0}
                  >
                    {files.length === 0 ? <option value="">No files loaded</option> : files.map((f) => (
                      <option key={f.filename} value={f.filename}>
                        {f.filename} · {formatBytes(f.size)}{f.quantization ? ` · ${f.quantization}` : ''}
                      </option>
                    ))}
                  </Select>
                </Field>
                <div className="mt-4">
                  <Button
                    variant="primary"
                    onClick={async () => {
                      setDownloadBusy(true);
                      setDownloadError(null);
                      try {
                        await downloadHfModel(choice.repoId, choice.filename, choice.modelName, token || undefined);
                        setDownloaded(true);
                        addToast('Model downloaded', 'success');
                      } catch (e) {
                        setDownloadError(errorMessage(e));
                      } finally {
                        setDownloadBusy(false);
                      }
                    }}
                    loading={downloadBusy}
                    disabled={!choice.filename || downloadBusy}
                  >
                    Download model
                  </Button>
                </div>
                {downloadError && <div className="mt-4"><SetupError title="Download failed" raw={downloadError} /></div>}
              </div>
            )}
            {(downloaded || loadedModel) && (
              <div className="mt-5 flex flex-wrap items-center gap-3">
                <StatusPill tone="ok">Model ready</StatusPill>
                <Button
                  size="sm"
                  onClick={async () => {
                    try {
                      setLoadedModel(await getLoadedModel());
                    } catch (e) {
                      addToast(`Couldn’t check the loaded model: ${errorMessage(e)}`, 'error');
                    }
                  }}
                >
                  Check loaded model
                </Button>
                {loadedModel && <span className="text-[13px] text-[#a09d96]">Resident: <span className="font-mono text-[#faf9f5]">{loadedModel.name}</span></span>}
              </div>
            )}
          </div>
        );

      case 3:
        return (
          <div>
            <p className="mb-4 max-w-[64ch] text-[13px] leading-relaxed text-[#a09d96]">
              Start the built-in local team host so the gateway has something to talk to. This stays on this machine unless you explicitly share it.
            </p>
            <Button variant="primary" onClick={() => void startHost()} loading={hostBusy}>Start team host</Button>
            {hostError && <div className="mt-4"><SetupError title="Host did not start" raw={hostError} /></div>}
            {host && (
              <div className="mt-4">
                <Notice tone={host.running ? 'ok' : 'warn'} title={host.running ? 'Host is running' : 'Host is stopped'}>
                  {host.addr ? `${host.addr} · ` : ''}port {host.port}
                </Notice>
              </div>
            )}
          </div>
        );

      case 4:
        return (
          <div>
            <p className="mb-4 max-w-[64ch] text-[13px] leading-relaxed text-[#a09d96]">
              A client key lets a local script call the gateway. The raw key is shown here once only and is not stored — copy it now. The Quickstart snippets use a placeholder instead.
            </p>
            <Field label="Key name" htmlFor="setup-key-name" hint="Something recognisable, like 'my-laptop'.">
              <div className="flex gap-2">
                <TextInput id="setup-key-name" value={keyName} onChange={(e) => setKeyName(e.target.value)} spellCheck={false} />
                <Button variant="primary" onClick={() => void createKey()} loading={keyBusy}>Create key</Button>
              </div>
            </Field>
            {keyError && <div className="mt-4"><SetupError title="Couldn’t create key" raw={keyError} /></div>}
            {createdKey && (
              <div className="mt-4 rounded-2xl border border-[rgba(122,192,144,0.24)] bg-[rgba(122,192,144,0.06)] p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <StatusPill tone="ok">Key created</StatusPill>
                  <Button size="sm" onClick={() => void copy(createdKey.key, 'Client key')}>Copy key</Button>
                </div>
                <code className="mt-3 block break-all rounded-lg bg-[rgba(0,0,0,0.3)] px-3 py-2 font-mono text-[12.5px] text-[#f0c1b0]">{createdKey.key}</code>
                <p className="mt-2 text-[12px] leading-relaxed text-[#a09d96]">
                  Shown once only · {createdKey.scopes.join(', ')} · fingerprint {shortHash(createdKey.id, 8, 4)}
                </p>
              </div>
            )}
          </div>
        );

      case 5: {
        if (!createdKey) {
          return (
            <div>
              <Notice tone="info" title="Create a client key to see the Quickstart">
                The snippets below embed a real key, so they appear only after you create one.
              </Notice>
              <div className="mt-4"><Button onClick={() => goTo(4)}>Go to client key</Button></div>
            </div>
          );
        }
        const baseUrl = `http://127.0.0.1:${host?.port && host.port > 0 ? host.port : 9876}`;
        // The raw key was shown once in the previous step. Never repeat it in
        // later snippets — it is a secret, not a value to echo back.
        const snippets = quickstart(baseUrl, '<YOUR_KEY>');
        return (
          <div>
            <Notice tone="warn" title="Add your key before running these">
              The snippets use a placeholder. Replace &lt;YOUR_KEY&gt; with the key you copied in the previous step. That key is not stored or shown again here — create a new one if you lost it.
            </Notice>
            <div className="mt-4 space-y-4">
              {([
                ['curl', snippets.curl],
                ['Python (requests)', snippets.python],
                ['OpenAI SDK', snippets.openai],
              ] as const).map(([label, code]) => (
                <div key={label} className="rounded-2xl border border-[rgba(250,249,245,0.07)] bg-[rgba(14,14,13,0.45)] p-4">
                  <div className="mb-2 flex items-center justify-between gap-3">
                    <h4 className="text-[13px] font-semibold text-[#faf9f5]">{label}</h4>
                    <Button size="sm" variant="ghost" onClick={() => void copy(code, label)}>Copy</Button>
                  </div>
                  <pre className="overflow-x-auto whitespace-pre-wrap break-all font-mono text-[12px] leading-relaxed text-[#e8e4dc]">{code}</pre>
                </div>
              ))}
            </div>
            <p className="mt-4 text-[12px] text-[#8a877f]">
              Gateway base: <span className="font-mono">{baseUrl}</span>. Start the team host first if requests are refused.
            </p>
          </div>
        );
      }

      default:
        return null;
    }
  };

  return (
    <Section
      id="adopt-setup"
      icon="bolt"
      title="Business setup"
      description="An optional, guided path from a fresh install to a working local gateway. Every action is explicit — nothing here runs on its own."
      action={<StatusPill tone={complete.filter(Boolean).length === STEPS.length ? 'ok' : 'neutral'}>{complete.filter(Boolean).length}/{STEPS.length} steps</StatusPill>}
    >
      <ol className="flex flex-wrap gap-1.5" aria-label="Setup steps">
        {STEPS.map((label, i) => (
          <li key={label}>
            <button
              type="button"
              aria-current={step === i ? 'step' : undefined}
              onClick={() => goTo(i)}
              className={cx(
                'rounded-full border px-3 py-1.5 text-[12px] transition-colors',
                step === i
                  ? 'border-[rgba(193,95,60,0.6)] bg-[rgba(193,95,60,0.16)] text-[#f0c1b0]'
                  : complete[i]
                    ? 'border-[rgba(122,192,144,0.3)] bg-[rgba(122,192,144,0.08)] text-[#7ac090]'
                    : 'border-[rgba(250,249,245,0.08)] bg-[rgba(250,249,245,0.03)] text-[#a09d96]',
              )}
            >
              {i + 1}. {label}
            </button>
          </li>
        ))}
      </ol>

      <div className="mt-5 min-h-[220px]">{stepBody()}</div>

      <div className="mt-5 flex items-center justify-between border-t border-[rgba(250,249,245,0.06)] pt-4">
        <Button variant="ghost" onClick={() => goTo(step - 1)} disabled={step === 0}>Back</Button>
        <span className="text-[12px] text-[#8a877f]">Step {step + 1} of {STEPS.length} · optional</span>
        <Button onClick={() => goTo(step + 1)} disabled={step === STEPS.length - 1}>Next</Button>
      </div>
    </Section>
  );
}
