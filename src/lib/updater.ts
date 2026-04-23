import { check } from '@tauri-apps/plugin-updater';
import { relaunch } from '@tauri-apps/plugin-process';

export interface UpdateProgress {
  event: 'checking' | 'available' | 'downloading' | 'progress' | 'finished' | 'error' | 'up-to-date';
  message?: string;
  downloaded?: number;
  total?: number;
}

export async function checkForUpdates(
  onProgress?: (progress: UpdateProgress) => void
): Promise<{ hasUpdate: boolean; version?: string; notes?: string; date?: string } | null> {
  try {
    onProgress?.({ event: 'checking' });

    const update = await check();

    if (!update) {
      onProgress?.({ event: 'up-to-date' });
      return { hasUpdate: false };
    }

    onProgress?.({
      event: 'available',
      message: `Update available: ${update.version}`,
    });

    return {
      hasUpdate: true,
      version: update.version,
      notes: update.body ?? undefined,
      date: update.date ?? undefined,
    };
  } catch (err) {
    onProgress?.({ event: 'error', message: `${err}` });
    return null;
  }
}

export async function installUpdate(
  onProgress?: (progress: UpdateProgress) => void
): Promise<boolean> {
  try {
    const update = await check();
    if (!update) {
      onProgress?.({ event: 'up-to-date' });
      return false;
    }

    onProgress?.({ event: 'downloading', message: `Downloading ${update.version}...` });

    await update.downloadAndInstall((event) => {
      switch (event.event) {
        case 'Started':
          onProgress?.({ event: 'downloading', message: 'Download started...' });
          break;
        case 'Progress':
          onProgress?.({
            event: 'progress',
            message: `Downloading... ${Math.round((event.data.chunkLength ?? 0) / 1024)}KB chunk`,
          });
          break;
        case 'Finished':
          onProgress?.({ event: 'finished', message: 'Download complete. Restarting...' });
          break;
      }
    });

    onProgress?.({ event: 'finished', message: 'Restarting application...' });
    await relaunch();
    return true;
  } catch (err) {
    onProgress?.({ event: 'error', message: `Update failed: ${err}` });
    return false;
  }
}
