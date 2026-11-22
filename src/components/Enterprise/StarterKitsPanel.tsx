import { useCallback, useEffect, useState } from 'react';
import {
  starterKitApply,
  starterKitDetails,
  starterKitList,
  userProfile,
  type StarterKitApplyView,
  type StarterKitDetailsView,
  type StarterKitView,
} from '../../lib/enterpriseIpc';
import {
  Button,
  ConfirmDialog,
  EmptyState,
  Field,
  LoadingRows,
  Notice,
  Section,
  StatusPill,
  TextInput,
  errorMessage,
} from '../settings/SettingsKit';
import { RawErrorDetail, presentBackendError } from './ReceiptsPanel';

/** Pick, review and apply a packaged vertical workflow to a workspace. */
export function StarterKitsPanel() {
  const [kits, setKits] = useState<StarterKitView[] | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [workspace, setWorkspace] = useState('');
  const [actor, setActor] = useState('');
  const [force, setForce] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [applying, setApplying] = useState(false);
  const [result, setResult] = useState<StarterKitApplyView | null>(null);
  const [notice, setNotice] = useState<{ tone: 'ok' | 'danger'; text: string; raw?: string | null } | null>(null);
  const [details, setDetails] = useState<StarterKitDetailsView | null>(null);
  const [detailsLoading, setDetailsLoading] = useState(false);
  const [detailsError, setDetailsError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    Promise.allSettled([starterKitList(), userProfile()]).then(([kitsResult, profileResult]) => {
      if (cancelled) return;
      if (kitsResult.status === 'fulfilled') {
        setKits(kitsResult.value);
        setSelectedId((current) => current ?? kitsResult.value[0]?.id ?? null);
      } else {
        setLoadError(errorMessage(kitsResult.reason));
      }
      if (profileResult.status === 'fulfilled' && profileResult.value.email) {
        setActor((current) => current || profileResult.value.email);
      }
      setLoading(false);
    });
    return () => { cancelled = true; };
  }, []);

  const selected = kits?.find((kit) => kit.id === selectedId) ?? null;

  const apply = useCallback(async () => {
    if (!selected) return;
    setApplying(true);
    setNotice(null);
    setResult(null);
    try {
      const applied = await starterKitApply({
        workspace: workspace.trim(),
        kitId: selected.id,
        force,
        createdBy: actor.trim(),
      });
      setResult(applied);
      setNotice({
        tone: 'ok',
        text: applied.created
          ? `Applied “${selected.name}” — ${applied.checklist.length} setup steps remain.`
          : `Replaced the existing kit with “${selected.name}” — ${applied.checklist.length} setup steps remain.`,
      });
    } catch (e) {
      const detail = errorMessage(e);
      const view = presentBackendError(detail);
      setNotice({ tone: 'danger', text: `Apply failed: ${view.headline}`, raw: view.gated ? detail : null });
    } finally {
      setApplying(false);
      setConfirming(false);
    }
  }, [selected, workspace, actor, force]);

  /** Fetch the kit's real on-disk README / manifest / file list from Rust. */
  const loadDetails = useCallback(async () => {
    if (!selected) return;
    setDetailsLoading(true);
    setDetailsError(null);
    setDetails(null);
    try {
      setDetails(await starterKitDetails(selected.id));
    } catch (e) {
      setDetailsError(errorMessage(e));
    } finally {
      setDetailsLoading(false);
    }
  }, [selected]);

  const errorView = loadError ? presentBackendError(loadError) : null;

  return (
    <Section
      id="adopt-starter-kits"
      icon="clipboard"
      title="Vertical starter kits"
      description="Package a recommended model set, MCP servers and a policy fragment into a workspace. Applying a kit writes .openllm/starter-kit.json and returns a checklist — nothing is downloaded or started for you."
    >
      {notice && (
        <div className="mb-4">
          <Notice tone={notice.tone}>{notice.text}</Notice>
          {notice.raw && <RawErrorDetail raw={notice.raw} />}
        </div>
      )}
      {loadError && (
        <div className="mb-4">
          <Notice tone="danger" title="Couldn’t load starter kits" action={<Button size="sm" onClick={() => window.location.reload()}>Reload</Button>}>
            {errorView?.headline}
            {errorView?.gated && <RawErrorDetail raw={loadError} />}
          </Notice>
        </div>
      )}

      {loading && kits === null ? (
        <LoadingRows rows={4} label="Loading starter kits" />
      ) : kits && kits.length > 0 ? (
        <div className="grid gap-5 lg:grid-cols-[minmax(220px,280px)_1fr]">
          <div>
            <h3 className="mb-3 text-[14px] font-semibold text-[#faf9f5]">Available kits</h3>
            <div className="space-y-2" role="group" aria-label="Starter kits">
              {kits.map((kit) => {
                const active = kit.id === selectedId;
                return (
                  <button
                    key={kit.id}
                    type="button"
                    aria-pressed={active}
                    data-testid={`starter-kit-${kit.id}`}
                    onClick={() => { setSelectedId(kit.id); setResult(null); setDetails(null); setDetailsError(null); }}
                    className={`w-full rounded-xl border px-3.5 py-3 text-left transition-colors motion-reduce:transition-none ${
                      active
                        ? 'border-[rgba(193,95,60,0.55)] bg-[rgba(193,95,60,0.14)]'
                        : 'border-[rgba(250,249,245,0.08)] bg-[rgba(250,249,245,0.03)] hover:border-[rgba(250,249,245,0.16)]'
                    }`}
                  >
                    <span className="flex items-center justify-between gap-2">
                      <span className="text-[13.5px] font-medium text-[#faf9f5]">{kit.name}</span>
                      <StatusPill tone="neutral">{kit.vertical}</StatusPill>
                    </span>
                    <span className="mt-1 block text-[12px] leading-relaxed text-[#a09d96]">{kit.description}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div>
            {selected ? (
              <>
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <h3 className="font-display text-[20px] leading-tight tracking-display text-[#faf9f5]">{selected.name}</h3>
                    <p className="mt-1 text-[12.5px] leading-relaxed text-[#a09d96]">{selected.description}</p>
                  </div>
                  <StatusPill tone="accent">{selected.vertical}</StatusPill>
                </div>

                <div className="mt-4 grid gap-4 sm:grid-cols-2">
                  <div>
                    <h4 className="mb-2 text-[12px] font-semibold uppercase tracking-wide text-[#8a877f]">Recommended models</h4>
                    <ul className="space-y-1 text-[13px] text-[#e8e4dc]">
                      {selected.models.map((m) => <li key={m} className="font-mono text-[12px]">{m}</li>)}
                    </ul>
                  </div>
                  <div>
                    <h4 className="mb-2 text-[12px] font-semibold uppercase tracking-wide text-[#8a877f]">MCP servers</h4>
                    <ul className="space-y-1 text-[13px] text-[#e8e4dc]">
                      {selected.mcpServers.map((m) => <li key={m} className="font-mono text-[12px]">{m}</li>)}
                    </ul>
                  </div>
                </div>

                <div className="mt-4">
                  <h4 className="mb-2 text-[12px] font-semibold uppercase tracking-wide text-[#8a877f]">Controls to evidence</h4>
                  <ul className="list-disc space-y-1 pl-5 text-[12.5px] leading-relaxed text-[#a09d96]">
                    {selected.complianceControls.map((c) => <li key={c}>{c}</li>)}
                  </ul>
                  <p className="mt-2 text-[11.5px] text-[#8a877f]">
                    These are controls to verify in your deployment, not a compliance certification.
                  </p>
                </div>

                <details className="mt-4 rounded-xl border border-[rgba(250,249,245,0.08)] bg-[rgba(14,14,13,0.4)] p-3.5">
                  <summary className="cursor-pointer text-[13px] font-medium text-[#e8e4dc]">Policy fragment</summary>
                  <pre className="mt-3 max-h-56 overflow-auto whitespace-pre-wrap break-words font-mono text-[11.5px] leading-relaxed text-[#a09d96]">
                    {JSON.stringify(selected.policy, null, 2)}
                  </pre>
                </details>

                <div className="mt-4 rounded-xl border border-[rgba(250,249,245,0.08)] bg-[rgba(14,14,13,0.4)] p-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h4 className="text-[13px] font-medium text-[#e8e4dc]">Kit files &amp; README</h4>
                    <Button
                      size="sm"
                      data-testid="kit-load-details"
                      onClick={() => void loadDetails()}
                      loading={detailsLoading}
                    >
                      Load kit details
                    </Button>
                  </div>
                  {detailsError && (
                    <p className="mt-2 text-[12px] text-[#ec8a86]" role="alert">{detailsError}</p>
                  )}
                  {details && (
                    <div className="mt-3 space-y-3" data-testid="kit-details">
                      <div>
                        <h5 className="mb-1 text-[11.5px] font-semibold uppercase tracking-wide text-[#8a877f]">Files</h5>
                        <ul className="flex flex-wrap gap-1.5">
                          {details.files.map((file) => (
                            <li key={file} className="rounded-md bg-[rgba(250,249,245,0.06)] px-2 py-1 font-mono text-[11px] text-[#a09d96]">
                              {file}
                            </li>
                          ))}
                        </ul>
                      </div>
                      <div>
                        <h5 className="mb-1 text-[11.5px] font-semibold uppercase tracking-wide text-[#8a877f]">README</h5>
                        <pre className="max-h-44 overflow-auto whitespace-pre-wrap break-words text-[11.5px] leading-relaxed text-[#a09d96]" data-testid="kit-details-readme">
                          {details.readme}
                        </pre>
                      </div>
                      <details>
                        <summary className="cursor-pointer text-[12px] text-[#a09d96]">manifest.json</summary>
                        <pre className="mt-2 max-h-44 overflow-auto whitespace-pre-wrap break-words font-mono text-[11.5px] leading-relaxed text-[#a09d96]" data-testid="kit-details-manifest">
                          {details.manifest}
                        </pre>
                      </details>
                    </div>
                  )}
                </div>

                <div className="mt-5 space-y-3 border-t border-[rgba(250,249,245,0.08)] pt-5">
                  <Field label="Workspace path" htmlFor="kit-workspace" hint="The kit is written to <workspace>/.openllm/starter-kit.json.">
                    <TextInput
                      id="kit-workspace"
                      value={workspace}
                      onChange={(e) => setWorkspace(e.target.value)}
                      placeholder="C:\\work\\my-project"
                      spellCheck={false}
                    />
                  </Field>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <Field label="Applied by (actor)" htmlFor="kit-actor">
                      <TextInput
                        id="kit-actor"
                        value={actor}
                        onChange={(e) => setActor(e.target.value)}
                        placeholder="you@company.com"
                        spellCheck={false}
                      />
                    </Field>
                    <label className="flex items-end gap-2 pb-2 text-[12.5px] text-[#a09d96]">
                      <input
                        type="checkbox"
                        checked={force}
                        onChange={(e) => setForce(e.target.checked)}
                        className="h-4 w-4 accent-[#C15F3C]"
                      />
                      Replace an existing kit (force)
                    </label>
                  </div>
                  <Button
                    variant="primary"
                    onClick={() => setConfirming(true)}
                    disabled={!workspace.trim() || !actor.trim() || applying}
                  >
                    Review &amp; apply
                  </Button>
                </div>

                {result && (
                  <div className="mt-5 rounded-xl border border-[rgba(250,249,245,0.08)] bg-[rgba(14,14,13,0.4)] p-4">
                    <h4 className="text-[14px] font-semibold text-[#faf9f5]">Setup checklist</h4>
                    <p className="mt-1 break-all font-mono text-[11.5px] text-[#8a877f]">{result.path}</p>
                    <ol className="mt-3 list-decimal space-y-1.5 pl-5 text-[12.5px] leading-relaxed text-[#e8e4dc]">
                      {result.checklist.map((step, i) => <li key={i}>{step}</li>)}
                    </ol>
                  </div>
                )}
              </>
            ) : (
              <EmptyState title="No kit selected" description="Choose a kit on the left to see its details." compact />
            )}
          </div>
        </div>
      ) : loadError ? (
        // The load-error notice above already explains the failure; showing
        // "No starter kits shipped" here would contradict it.
        null
      ) : (
        <EmptyState title="No starter kits shipped" description="This build has no packaged vertical kits." compact />
      )}

      <ConfirmDialog
        open={confirming}
        title={`Apply ${selected?.name ?? 'starter kit'}?`}
        description={
          <>
            Writes <code className="font-mono text-[12px] text-[#faf9f5]">.openllm/starter-kit.json</code> in{' '}
            <span className="font-mono text-[12px] text-[#faf9f5]">{workspace.trim()}</span>.
            {force && ' An existing manifest, if any, will be replaced.'}
            {' '}No models are downloaded and no servers are started. The actor recorded is{' '}
            <span className="text-[#faf9f5]">{actor.trim()}</span>.
          </>
        }
        confirmLabel={force ? 'Replace kit' : 'Apply kit'}
        tone={force ? 'danger' : 'primary'}
        busy={applying}
        onCancel={() => setConfirming(false)}
        onConfirm={() => void apply()}
      />
    </Section>
  );
}
