import type { ProjectContext } from './projectDetector';

export interface VerificationCommand {
  command: string;
  description?: string;
}

export type CommandResolver = (ctx?: ProjectContext) => string | null;

// Extension-to-command mapping ordered from cheapest (type check) to more
// expensive (test run). Each resolver receives the detected project context
// so it can prefer project-specific commands (e.g. `npm test`) when available.
export const VERIFICATION_COMMANDS: Record<string, CommandResolver> = {
  '.ts': () => 'tsc --noEmit',
  '.tsx': () => 'tsc --noEmit',
  '.js': (ctx) => {
    if (ctx?.testCommand) return ctx.testCommand;
    if (ctx?.language === 'JavaScript') return 'node --check';
    return null;
  },
  '.jsx': (ctx) => {
    if (ctx?.testCommand) return ctx.testCommand;
    return null;
  },
  '.mjs': (ctx) => ctx?.testCommand ?? 'node --check',
  '.cjs': (ctx) => ctx?.testCommand ?? 'node --check',
  '.rs': () => 'cargo check',
  '.py': (ctx) => ctx?.testCommand ?? 'pytest',
  '.go': () => 'go build',
  '.mod': () => 'go build',
  // Web frontend assets
  '.vue': (ctx) => ctx?.buildCommand ?? null,
  '.svelte': (ctx) => ctx?.buildCommand ?? null,
};

/**
 * Return the cheapest verification command for a set of edited file paths.
 * Deduplicates by command and preserves a stable order matching the first
 * occurrence of each file extension.
 */
export function inferVerificationCommands(
  editedFiles: string[],
  projectContext?: ProjectContext,
): VerificationCommand[] {
  const seen = new Set<string>();
  const commands: VerificationCommand[] = [];

  for (const file of editedFiles) {
    const ext = file.slice(file.lastIndexOf('.')).toLowerCase();
    if (!ext || ext === file) continue;

    const resolver = VERIFICATION_COMMANDS[ext];
    if (!resolver) continue;

    const command = resolver(projectContext);
    if (!command || seen.has(command)) continue;

    seen.add(command);
    commands.push({ command, description: `verify ${ext} changes` });
  }

  return commands;
}
