import * as fs from 'fs/promises';
import * as path from 'path';
import * as os from 'os';
import { ModelAssignments, ContinueConfig, ContinueModel } from '../shared/types';

export async function writeConfig(
  assignments: ModelAssignments,
  systemPrompt: string
): Promise<void> {
  const configPath = path.join(os.homedir(), '.continue', 'config.json');
  const configDir = path.dirname(configPath);
  const tempPath = path.join(configDir, 'config.json.tmp');

  // Ensure directory exists
  try {
    await fs.mkdir(configDir, { recursive: true });
  } catch (error) {
    throw new Error(
      `Failed to create .continue directory: ${error instanceof Error ? error.message : 'Unknown error'}`
    );
  }

  // Read existing config
  let existingConfig: ContinueConfig = {};
  try {
    const content = await fs.readFile(configPath, 'utf-8');
    existingConfig = JSON.parse(content);
  } catch (error) {
    // File doesn't exist or invalid JSON - start with empty config
    if (error instanceof Error && 'code' in error && error.code !== 'ENOENT') {
      console.warn('Failed to parse existing config, starting fresh:', error.message);
    }
  }

  // Build new config with managed keys
  const newConfig: ContinueConfig = { ...existingConfig };

  // Update models array for chat model
  if (assignments.chatModel) {
    newConfig.models = [
      {
        title: 'OpenLLM-Studio Chat',
        provider: 'ollama',
        apiBase: 'http://127.0.0.1:12434',
        model: assignments.chatModel,
      },
    ];
  } else {
    newConfig.models = [];
  }

  // Update tabAutocompleteModel
  if (assignments.autocompleteModel) {
    newConfig.tabAutocompleteModel = {
      title: 'OpenLLM-Studio Autocomplete',
      provider: 'ollama',
      apiBase: 'http://127.0.0.1:12434',
      model: assignments.autocompleteModel,
    };
  } else {
    delete newConfig.tabAutocompleteModel;
  }

  // Update systemMessage for agent model
  if (assignments.agentModel) {
    newConfig.systemMessage = systemPrompt;
  } else {
    delete newConfig.systemMessage;
  }

  // Write atomically (temp file + rename)
  try {
    const jsonContent = JSON.stringify(newConfig, null, 2);
    await fs.writeFile(tempPath, jsonContent, 'utf-8');
    await fs.rename(tempPath, configPath);
  } catch (error) {
    // Clean up temp file if it exists
    try {
      await fs.unlink(tempPath);
    } catch {
      // Ignore cleanup errors
    }
    throw new Error(
      `Failed to write config: ${error instanceof Error ? error.message : 'Unknown error'}`
    );
  }
}
