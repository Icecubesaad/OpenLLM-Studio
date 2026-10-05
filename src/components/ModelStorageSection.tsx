import { useCallback, useEffect, useState } from 'react';
import { getModelsRootPath, setModelsRootPath } from '../lib/tauri';
import { openFolderDialog } from '../lib/coding/tauri';
import { Button, Notice, SaveStatus, Section, SettingsGroup, SettingsRow, errorMessage, useSaveState } from './settings/SettingsKit';

interface ModelStorageSectionProps {
  dbPath: string;
}

export function ModelStorageSection({ dbPath }: ModelStorageSectionProps) {
  const [currentPath, setCurrentPath] = useState('');
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const save = useSaveState();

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
      description="Where new models are saved. Models you already have stay where they are — Studio doesn’t move them, and they keep working."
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
        <SettingsRow title="Models folder" description="Pick a drive with plenty of free space — models are several gigabytes each.">
          <span className="max-w-[320px] truncate rounded-lg bg-[rgba(250,249,245,0.05)] px-2.5 py-1.5 font-mono text-[12px] text-[#e8e4dc]" title={currentPath}>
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
    </Section>
  );
}
