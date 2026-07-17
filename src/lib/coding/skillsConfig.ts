import { readWorkspaceFile, writeWorkspaceFile } from './tauri';

export interface SkillImport {
  id: string;
  from: string;
  sourcePath: string;
  importedAt: string;
}

export interface OpenLlmSkillsConfig {
  version: number;
  disabled: string[];
  imports: SkillImport[];
}

export const SKILLS_CONFIG_PATH = '.openllm/skills.json';

export const DEFAULT_SKILLS_CONFIG: OpenLlmSkillsConfig = {
  version: 1,
  disabled: [],
  imports: [],
};

/** Parse a `.openllm/skills.json` string, tolerating missing/invalid content. */
export function parseSkillsConfig(raw: string | null | undefined): OpenLlmSkillsConfig {
  if (!raw) return { ...DEFAULT_SKILLS_CONFIG };
  try {
    const parsed = JSON.parse(raw) as Partial<OpenLlmSkillsConfig>;
    return {
      version: typeof parsed.version === 'number' ? parsed.version : 1,
      disabled: Array.isArray(parsed.disabled)
        ? parsed.disabled.filter((x): x is string => typeof x === 'string')
        : [],
      imports: Array.isArray(parsed.imports)
        ? parsed.imports.filter(
            (i): i is SkillImport =>
              !!i && typeof i.id === 'string' && typeof i.from === 'string',
          )
        : [],
    };
  } catch {
    return { ...DEFAULT_SKILLS_CONFIG };
  }
}

export function serializeSkillsConfig(cfg: OpenLlmSkillsConfig): string {
  return JSON.stringify(cfg, null, 2);
}

/** Load the project skills config; returns defaults if missing or unreadable. */
export async function loadSkillsConfig(workspaceRoot: string): Promise<OpenLlmSkillsConfig> {
  try {
    const raw = await readWorkspaceFile(SKILLS_CONFIG_PATH, workspaceRoot);
    return parseSkillsConfig(raw);
  } catch {
    return { ...DEFAULT_SKILLS_CONFIG };
  }
}

/** Persist the project skills config (disabled set + imports). */
export async function saveSkillsConfig(
  workspaceRoot: string,
  cfg: OpenLlmSkillsConfig,
): Promise<void> {
  await writeWorkspaceFile(SKILLS_CONFIG_PATH, serializeSkillsConfig(cfg), workspaceRoot);
}
