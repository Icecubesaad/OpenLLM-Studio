import * as fs from 'fs/promises';
import * as path from 'path';
import * as os from 'os';
import { OllamaModel } from '../shared/types';

export class FetchError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number | null
  ) {
    super(message);
    this.name = 'FetchError';
  }
}

interface LocalModelManifest {
  name: string;
  file_name: string;
  file_path: string;
  size: number;
  modified_at: string;
  source_repo?: string;
  source_filename?: string;
}

/**
 * Resolve the OpenLLM Studio model store directory.
 * Tauri app identifier: com.openllm.studio
 * Windows: %APPDATA%\com.openllm.studio\models
 * macOS:   ~/Library/Application Support/com.openllm.studio/models
 * Linux:   ~/.local/share/com.openllm.studio/models
 */
export function getModelStoreDir(): string {
  const home = os.homedir();
  const platform = process.platform;

  if (platform === 'win32') {
    const appData = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
    return path.join(appData, 'com.openllm.studio', 'models');
  } else if (platform === 'darwin') {
    return path.join(home, 'Library', 'Application Support', 'com.openllm.studio', 'models');
  } else {
    return path.join(home, '.local', 'share', 'com.openllm.studio', 'models');
  }
}

/**
 * Read installed models from the OpenLLM Studio local model store.
 * Each model lives in its own subdirectory with a manifest.json file.
 */
export async function fetchModels(): Promise<OllamaModel[]> {
  const modelStoreDir = getModelStoreDir();

  let entries: string[];
  try {
    const dirEntries = await fs.readdir(modelStoreDir, { withFileTypes: true });
    entries = dirEntries
      .filter(e => e.isDirectory())
      .map(e => e.name);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      // Model store doesn't exist yet — no models installed
      return [];
    }
    throw new FetchError(
      `Failed to read model store: ${error instanceof Error ? error.message : 'Unknown error'}`,
      null
    );
  }

  const models: OllamaModel[] = [];

  for (const entry of entries) {
    const manifestPath = path.join(modelStoreDir, entry, 'manifest.json');
    try {
      const content = await fs.readFile(manifestPath, 'utf-8');
      const manifest: LocalModelManifest = JSON.parse(content);
      models.push({
        name: manifest.name,
        model: manifest.name,
        modified_at: manifest.modified_at,
        size: manifest.size,
        digest: '',
        details: {
          format: 'gguf',
          family: '',
          families: [],
          parameter_size: '',
          quantization_level: manifest.file_name?.match(/[Qq]\d+/)?.[0] ?? '',
        },
      });
    } catch {
      // Skip entries with missing/invalid manifests
    }
  }

  // Sort by most recently modified
  models.sort((a, b) => b.modified_at.localeCompare(a.modified_at));
  return models;
}
