import { useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { fromWire } from '../../lib/enterpriseIpc';
import { useAppStore } from '../../store/appStore';
import {
  Button,
  ConfirmDialog,
  Field,
  Notice,
  PageHeader,
  Panel,
  TableShell,
  TextInput,
  errorMessage,
  tdClass,
  thClass,
} from '../settings/SettingsKit';
import { DataState, shortDate, useAdminData } from './teamKit';

interface PublishedModel {
  id: string;
  name: string;
  path: string;
  publishedAt: string;
}

export function TeamModels() {
  const addToast = useAppStore((s) => s.addToast);
  const { data, loading, error, reload } = useAdminData<PublishedModel[]>(async () =>
    fromWire<PublishedModel[]>(await invoke<unknown[]>('list_published_models')),
  );
  const models = data ?? [];
  const [showPublish, setShowPublish] = useState(false);
  const [name, setName] = useState('');
  const [path, setPath] = useState('');
  const [publishing, setPublishing] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [pendingRemove, setPendingRemove] = useState<PublishedModel | null>(null);
  const [removing, setRemoving] = useState(false);

  const reset = () => {
    setShowPublish(false);
    setName('');
    setPath('');
  };

  const handlePublish = async () => {
    if (!name.trim() || !path.trim()) return;
    setPublishing(true);
    setActionError(null);
    try {
      await invoke('publish_model_to_registry', { name: name.trim(), path: path.trim() });
      addToast(`Published ${name.trim()}`, 'success');
      reset();
      await reload();
    } catch (e) {
      setActionError(`Couldn’t publish the model: ${errorMessage(e)}. Check that the file exists on this computer.`);
    } finally {
      setPublishing(false);
    }
  };

  const handleUnpublish = async () => {
    if (!pendingRemove) return;
    setRemoving(true);
    setActionError(null);
    try {
      await invoke('unpublish_model', { modelId: pendingRemove.id });
      addToast(`Unpublished ${pendingRemove.name}`, 'success');
      setPendingRemove(null);
      await reload();
    } catch (e) {
      setActionError(`Couldn’t unpublish the model: ${errorMessage(e)}`);
      setPendingRemove(null);
    } finally {
      setRemoving(false);
    }
  };

  return (
    <div>
      <PageHeader
        title="Model registry"
        description="Models you publish from this computer are available to your team over the network while the team host is running."
        action={
          <Button variant="primary" onClick={() => setShowPublish(true)}>
            Publish a model
          </Button>
        }
      />

      {actionError && (
        <div className="mb-4">
          <Notice tone="danger">{actionError}</Notice>
        </div>
      )}

      {showPublish && (
        <div className="mb-5">
          <Panel>
            <div className="grid gap-4 md:grid-cols-2">
              <Field label="Display name" htmlFor="publish-name" hint="What members see in their model list.">
                <TextInput id="publish-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Llama 3.1 8B Q4" autoFocus />
              </Field>
              <Field label="Model file" htmlFor="publish-path" hint="Full path to the .gguf file on this computer.">
                <TextInput
                  id="publish-path"
                  value={path}
                  onChange={(e) => setPath(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && void handlePublish()}
                  placeholder="/models/llama-3.1-8b-q4.gguf"
                  spellCheck={false}
                  className="font-mono text-[12px]"
                />
              </Field>
            </div>
            <div className="mt-4 flex gap-2">
              <Button variant="primary" onClick={() => void handlePublish()} disabled={!name.trim() || !path.trim()} loading={publishing}>
                Publish
              </Button>
              <Button variant="ghost" onClick={reset} disabled={publishing}>
                Cancel
              </Button>
            </div>
          </Panel>
        </div>
      )}

      <DataState
        loading={loading}
        error={error}
        onRetry={() => void reload()}
        hasData={data !== null}
        empty={data !== null && models.length === 0 && !showPublish}
        emptyTitle="Nothing published yet"
        emptyDescription="Publish a model and your team can use it without downloading their own copy."
        emptyAction={
          <Button variant="primary" onClick={() => setShowPublish(true)}>
            Publish a model
          </Button>
        }
      >
        {models.length > 0 && (
          <TableShell caption="Published models">
            <thead>
              <tr className="border-b border-[rgba(250,249,245,0.07)]">
                <th className={thClass}>Model</th>
                <th className={thClass}>File</th>
                <th className={thClass}>Published</th>
                <th className={`${thClass} text-right`}>
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[rgba(250,249,245,0.06)]">
              {models.map((m) => (
                <tr key={m.id}>
                  <td className={`${tdClass} font-medium text-[#faf9f5]`}>{m.name}</td>
                  <td className={tdClass}>
                    <code className="break-all font-mono text-[12px] text-[#a09d96]">{m.path}</code>
                  </td>
                  <td className={`${tdClass} tabular-nums text-[#a09d96]`}>{shortDate(m.publishedAt)}</td>
                  <td className={`${tdClass} text-right`}>
                    <Button variant="ghost" size="sm" onClick={() => setPendingRemove(m)} aria-label={`Unpublish ${m.name}`}>
                      Unpublish
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </TableShell>
        )}
      </DataState>

      <ConfirmDialog
        open={pendingRemove !== null}
        title={`Unpublish ${pendingRemove?.name ?? 'this model'}?`}
        description="Members can no longer use it from your host. The file stays on this computer."
        confirmLabel="Unpublish"
        busy={removing}
        onConfirm={() => void handleUnpublish()}
        onCancel={() => !removing && setPendingRemove(null)}
      />
    </div>
  );
}
