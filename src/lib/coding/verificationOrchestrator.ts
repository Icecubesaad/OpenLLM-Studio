import { runVerificationGate, formatVerificationResults } from './verification';

/**
 * Run the structured verification gate after file mutations and return a
 * formatted report suitable for appending to tool results.
 */
export async function runVerificationOrchestrator(options: {
  workspaceRoot: string;
  editedFiles: string[];
}): Promise<string> {
  const result = await runVerificationGate({
    workspaceRoot: options.workspaceRoot,
    paths: options.editedFiles,
  });
  return formatVerificationResults(result);
}
