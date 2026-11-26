import { useCallback, useEffect, useState } from 'react';
import { getModelsRootPath, setModelsRootPath } from '../lib/tauri';
import { openFolderDialog } from '../lib/coding/tauri';
import { formatGb, memoryBudget } from '../lib/machineFit';
import { useAppStore } from '../store/appStore';
import {
  Button,
  GroupHeader,
  Meter,
  Notice,
  SaveStatus,
  Section,
  SettingsGroup,
  SettingsRow,
  errorMessage,
  useSaveState,
} from './settings/SettingsKit';

interface ModelStorageSectionProps {
  dbPath: string;
}

export function ModelStorageSection({ dbPath }: ModelStorageSectionProps) {
  const [currentPath, setCurrentPath] = useState('');
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const save = useSaveState();
  const hardwareInfo = useAppStore((s) => s.hardwareInfo);
  const installedModels = useAppStore((s) => s.installedModels);

  const modelBytes = installedModels.reduce((sum, model) => sum + (Number(model.size) || 0), 0);
  const modelGb = modelBytes / 1_073_741_824;
  const largestModelGb = installedModels.reduce((max, model) => Math.max(max, (Number(model.size) || 0) / 1_073_741_824), 0);
  const diskGb = hardwareInfo?.disk_space_gb ?? 0;
  const budget = hardwareInfo ? memoryBudget(hardwareInfo) : null;

  const loadPath = useCallback(async () => {
    setIsLoading(true);
    setLoadError(null);
    try {
      setCurrentPath(await getModelsRootPath(dbPath));
    } catch (e) {
      setLoadError(errorMessage(e));
    } finally {
      setIsLoading(false);
    }
  }, [dbPath]);

  useEffect(() => {
    void loadPath();
  }, [loadPath]);

  const handleChangeLocation = async () => {
    let selected: string | null | undefined;
    try {
      selected = await openFolderDialog();
    } catch (e) {
      setLoadError(`Couldn’t open the folder picker: ${errorMessage(e)}`);
      return;
    }
    if (!selected) return;
    const result = await save.run(() => setModelsRootPath(dbPath, selected as string));
    if (result.ok) setCurrentPath(selected);
  };

  return (
    <Section
      id="model-storage"
      icon="download"
      title="Download location"
      description="Where new models are saved. Existing models stay where they are."
    >
      {loadError && (
        <div className="mb-4">
          <Notice
            tone="danger"
            title="Couldn’t read the download location"
            action={
              <Button size="sm" onClick={() => void loadPath()}>
                Try again
              </Button>
            }
          >
            {loadError}
          </Notice>
        </div>
      )}
      <SettingsGroup>
        <SettingsRow title="Models folder" description="New downloads are saved here.">
          <span className="max-w-[320px] truncate rounded-lg bg-canvas-hairline px-2.5 py-1.5 font-mono text-[12px] text-ink-soft" title={currentPath}>
            {isLoading ? 'Loading…' : currentPath || 'Not set'}
          </span>
          <Button onClick={() => void handleChangeLocation()} disabled={isLoading} loading={save.saving}>
            {save.saving ? 'Saving…' : 'Choose folder'}
          </Button>
        </SettingsRow>
      </SettingsGroup>
      <div className="mt-2">
        <SaveStatus state={save.state} error={save.error} savedText="Download location saved" fix="Check the folder exists and Studio can write to it." />
      </div>

      <div className="mt-6">
        <GroupHeader title="Storage" />
        <SettingsGroup>
          <SettingsRow title="Models on disk" description="Total size of the models installed in Studio." stack>
            {diskGb > 0 ? (
              <Meter
                value={modelGb}
                max={diskGb}
                label="Disk used by models"
                caption={`${formatGb(modelGb)} of ${formatGb(diskGb)} disk used by models`}
              />
            ) : (
              <p className="text-[12.5px] text-ink-muted">
                {formatGb(modelGb)} used. Disk capacity is not reported by this computer.
              </p>
            )}
          </SettingsRow>
          {budget && budget.gb > 0 && (
            <SettingsRow title="Largest model in memory" description="A model must fit in memory before it can load." stack>
              <Meter
                value={Math.min(largestModelGb, budget.gb)}
                max={budget.gb}
                label="Largest model against available memory"
                caption={`${formatGb(largestModelGb)} of ${formatGb(budget.gb)} available memory`}
              />
            </SettingsRow>
          )}
        </SettingsGroup>
      </div>
    </Section>
  );
}
