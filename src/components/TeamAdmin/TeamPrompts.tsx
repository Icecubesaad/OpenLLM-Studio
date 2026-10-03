import { useState } from 'react';
import { listPrompts, createPrompt, deletePrompt, updatePrompt, getPromptVersions, rollbackPrompt, type PromptEntry, type PromptVersionEntry } from '../../lib/tauri';
import { fromWire } from '../../lib/enterpriseIpc';
import { useAppStore } from '../../store/appStore';
import {
  Button,
  ConfirmDialog,
  Field,
  Notice,
  PageHeader,
  Panel,
  Section,
  SettingsGroup,
  SettingsRow,
  StatusPill,
  TextArea,
  TextInput,
  errorMessage,
} from '../settings/SettingsKit';
import { DataState, shortDate, useAdminData } from './teamKit';

/** Rust sends snake_case (`updated_at`); the TS wrapper declares camelCase. Read both. */
const normalize = (rows: unknown): PromptEntry[] => fromWire<PromptEntry[]>(rows ?? []);
const normalizeVersions = (rows: unknown): PromptVersionEntry[] => fromWire<PromptVersionEntry[]>(rows ?? []);

export function TeamPrompts() {
  const addToast = useAppStore((s) => s.addToast);
  const { data, loading, error, reload } = useAdminData<PromptEntry[]>(async () => normalize(await listPrompts()));
  const prompts = data ?? [];
  const [form, setForm] = useState<{ mode: 'create' | 'edit'; id?: number; name: string; category: string; content: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<PromptEntry | null>(null);
  const [history, setHistory] = useState<{ prompt: PromptEntry; versions: PromptVersionEntry[] } | null>(null);
  const [historyBusy, setHistoryBusy] = useState(false);

  const handleSave = async () => {
    if (!form || !form.name.trim() || !form.content.trim()) return;
    setSaving(true);
    setActionError(null);
    try {
      if (form.mode === 'create') {
        await createPrompt(form.name.trim(), form.content.trim(), form.category.trim() || null);
        addToast(`Created “${form.name.trim()}”`, 'success');
      } else if (form.id !== undefined) {
        await updatePrompt(form.id, form.name.trim(), form.content.trim(), form.category.trim() || undefined);
        addToast(`Saved “${form.name.trim()}”`, 'success');
      }
      setForm(null);
      await reload();
    } catch (e) {
      setActionError(`Couldn’t save the prompt: ${errorMessage(e)}`);
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!pendingDelete) return;
    const target = pendingDelete;
    setPendingDelete(null);
    try {
      await deletePrompt(target.id);
      addToast(`Deleted “${target.name}”`, 'success');
      await reload();
    } catch (e) {
      setActionError(`Couldn’t delete the prompt: ${errorMessage(e)}`);
    }
  };

  const openHistory = async (prompt: PromptEntry) => {
    setHistoryBusy(true);
    setActionError(null);
    try {
      setHistory({ prompt, versions: normalizeVersions(await getPromptVersions(prompt.id)) });
    } catch (e) {
      setActionError(`Couldn’t load the version history: ${errorMessage(e)}`);
    } finally {
      setHistoryBusy(false);
    }
  };

  const handleRollback = async (version: number) => {
    if (!history) return;
    try {
      await rollbackPrompt(history.prompt.id, version);
      addToast(`Rolled “${history.prompt.name}” back to version ${version}`, 'success');
      setHistory(null);
      await reload();
    } catch (e) {
      setActionError(`Couldn’t roll back: ${errorMessage(e)}`);
    }
  };

  return (
    <div>
      <PageHeader
        title="Prompt library"
        description="System prompts and agent instructions your team can reuse. Every edit is versioned, so you can roll back."
        action={
          <Button variant="primary" onClick={() => setForm({ mode: 'create', name: '', category: '', content: '' })}>
            New prompt
          </Button>
        }
      />

      {actionError && (
        <div className="mb-4">
          <Notice tone="danger">{actionError}</Notice>
        </div>
      )}

      {form && (
        <div className="mb-5">
          <Panel>
            <h2 className="mb-4 text-[14px] font-semibold text-[#eef3f8]">{form.mode === 'create' ? 'New prompt' : 'Edit prompt'}</h2>
            <div className="grid gap-4 md:grid-cols-2">
              <Field label="Name" htmlFor="prompt-name">
                <TextInput id="prompt-name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Code reviewer" autoFocus />
              </Field>
              <Field label="Category" htmlFor="prompt-category" hint="Defaults to system_prompt.">
                <TextInput id="prompt-category" value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })} placeholder="system_prompt" />
              </Field>
              <Field label="Prompt" htmlFor="prompt-content" className="md:col-span-2">
                <TextArea id="prompt-content" value={form.content} onChange={(e) => setForm({ ...form, content: e.target.value })} rows={6} placeholder="You are a careful reviewer…" className="font-mono text-[12px]" />
              </Field>
            </div>
            <div className="mt-4 flex gap-2">
              <Button variant="primary" onClick={() => void handleSave()} disabled={!form.name.trim() || !form.content.trim()} loading={saving}>
                {form.mode === 'create' ? 'Create prompt' : 'Save changes'}
              </Button>
              <Button variant="ghost" onClick={() => setForm(null)} disabled={saving}>
                Cancel
              </Button>
            </div>
          </Panel>
        </div>
      )}

      {history && (
        <div className="mb-5">
          <Panel>
            <div className="mb-3 flex items-center justify-between gap-3">
              <h2 className="text-[14px] font-semibold text-[#eef3f8]">Versions of “{history.prompt.name}”</h2>
              <Button variant="ghost" size="sm" onClick={() => setHistory(null)}>
                Close
              </Button>
            </div>
            {history.versions.length === 0 ? (
              <p className="text-[13px] text-[#8d9cac]">No earlier versions. Edit the prompt to start a history.</p>
            ) : (
              <SettingsGroup>
                {history.versions.map((v) => (
                  <SettingsRow key={v.id} title={`Version ${v.version}`} description={`${v.name} · saved ${shortDate(v.savedAt)}`}>
                    <Button size="sm" onClick={() => void handleRollback(v.version)}>
                      Roll back to this
                    </Button>
                  </SettingsRow>
                ))}
              </SettingsGroup>
            )}
          </Panel>
        </div>
      )}

      <DataState
        loading={loading}
        error={error}
        onRetry={() => void reload()}
        hasData={data !== null}
        empty={data !== null && prompts.length === 0 && !form}
        emptyTitle="No prompts yet"
        emptyDescription="Save the instructions that work well so everyone on the team starts from them."
        emptyAction={
          <Button variant="primary" onClick={() => setForm({ mode: 'create', name: '', category: '', content: '' })}>
            Write the first prompt
          </Button>
        }
      >
        {prompts.length > 0 && (
          <Section id="prompts" title={`${prompts.length} ${prompts.length === 1 ? 'prompt' : 'prompts'}`}>
            <SettingsGroup>
              {prompts.map((p) => (
                <div key={p.id} className="border-t border-[rgba(214,228,243,0.07)] py-4 first:border-t-0">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 flex-1 basis-[260px]">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-[13px] font-medium text-[#eef3f8]">{p.name}</h3>
                        <StatusPill dot={false}>{p.category}</StatusPill>
                        <span className="font-mono text-[11px] tabular-nums text-[#627181]">v{p.version}</span>
                      </div>
                      <p className="mt-2 line-clamp-3 whitespace-pre-wrap font-mono text-[12px] leading-relaxed text-[#8d9cac]">{p.content}</p>
                      <p className="mt-2 text-[12px] text-[#627181]">Updated {shortDate(p.updatedAt)}</p>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <Button variant="ghost" size="sm" onClick={() => setForm({ mode: 'edit', id: p.id, name: p.name, category: p.category, content: p.content })} aria-label={`Edit ${p.name}`}>
                        Edit
                      </Button>
                      <Button variant="ghost" size="sm" onClick={() => void openHistory(p)} loading={historyBusy && history?.prompt.id === p.id} aria-label={`Version history for ${p.name}`}>
                        History
                      </Button>
                      <Button variant="ghost" size="sm" onClick={() => setPendingDelete(p)} aria-label={`Delete ${p.name}`}>
                        Delete
                      </Button>
                    </div>
                  </div>
                </div>
              ))}
            </SettingsGroup>
          </Section>
        )}
      </DataState>

      <ConfirmDialog
        open={pendingDelete !== null}
        title={`Delete “${pendingDelete?.name ?? ''}”?`}
        description="The prompt and its version history are removed for everyone on the team."
        confirmLabel="Delete prompt"
        onConfirm={() => void handleDelete()}
        onCancel={() => setPendingDelete(null)}
      />
    </div>
  );
}
