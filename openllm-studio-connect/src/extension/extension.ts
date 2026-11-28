import * as vscode from 'vscode';
import { HealthPoller } from './HealthPoller';
import { fetchModels, FetchError } from './ModelListFetcher';
import { writeConfig } from './ConfigWriter';
import { AGENT_SYSTEM_PROMPT } from './agentSystemPrompt';
import { SidebarViewProvider } from './SidebarViewProvider';
import { HealthStatus, WebviewMessage } from '../shared/types';

let healthPoller: HealthPoller | undefined;
let sidebarProvider: SidebarViewProvider | undefined;
let agentModeActive = false;

export function activate(context: vscode.ExtensionContext): void {
  console.log('OpenLLM-Studio Connect is now active');

  // Create sidebar provider
  sidebarProvider = new SidebarViewProvider(context, handleWebviewMessage);

  // Register the sidebar view
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider('openllmStudio.sidebar', sidebarProvider)
  );

  // Create and start health poller
  healthPoller = new HealthPoller(handleHealthStatusChange);
  healthPoller.start();

  // Register commands
  context.subscriptions.push(
    vscode.commands.registerCommand('openllmStudio.refresh', async () => {
      await refreshModels();
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('openllmStudio.applyConfig', async () => {
      await applyConfig();
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('openllmStudio.startAgentMode', async () => {
      await startAgentMode();
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('openllmStudio.stopAgentMode', () => {
      stopAgentMode();
    })
  );
}

export function deactivate(): void {
  if (healthPoller) {
    healthPoller.stop();
  }
}

function handleHealthStatusChange(status: HealthStatus): void {
  // Send status to webview
  sidebarProvider?.postMessage({ type: 'HEALTH_STATUS', status });

  // If connected, fetch models
  if (status === 'connected') {
    refreshModels();
  } else {
    // If disconnected and agent mode was active, deactivate it
    if (agentModeActive) {
      agentModeActive = false;
      sidebarProvider?.postMessage({ type: 'AGENT_MODE_INACTIVE' });
    }
  }
}

async function refreshModels(): Promise<void> {
  sidebarProvider?.postMessage({ type: 'MODELS_LOADING' });

  try {
    const models = await fetchModels();
    sidebarProvider?.postMessage({ type: 'MODELS_LOADED', models });
  } catch (error) {
    if (error instanceof FetchError) {
      sidebarProvider?.postMessage({
        type: 'MODELS_ERROR',
        statusCode: error.statusCode,
        message: error.message,
      });
    } else {
      sidebarProvider?.postMessage({
        type: 'MODELS_ERROR',
        statusCode: null,
        message: error instanceof Error ? error.message : 'Unknown error',
      });
    }
  }
}

async function applyConfig(): Promise<void> {
  if (!sidebarProvider) {
    return;
  }

  const assignments = sidebarProvider.getAssignments();

  try {
    await writeConfig(assignments, AGENT_SYSTEM_PROMPT);
    sidebarProvider.postMessage({ type: 'CONFIG_WRITE_SUCCESS' });
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    sidebarProvider.postMessage({ type: 'CONFIG_WRITE_ERROR', error: errorMessage });
    vscode.window.showErrorMessage(`Failed to write config: ${errorMessage}`);
  }
}

async function startAgentMode(): Promise<void> {
  if (!sidebarProvider) {
    return;
  }

  const assignments = sidebarProvider.getAssignments();

  // Guard: check agent model assigned
  if (!assignments.agentModel) {
    vscode.window.showWarningMessage('Please select an Agent Model first');
    return;
  }

  // Guard: check server connected (app is running)
  const currentStatus = await healthPoller?.checkNow();
  if (currentStatus !== 'connected') {
    vscode.window.showWarningMessage('OpenLLM Studio is not running. Please open the desktop app first.');
    return;
  }

  // Write config
  try {
    await writeConfig(assignments, AGENT_SYSTEM_PROMPT);
    sidebarProvider.postMessage({ type: 'CONFIG_WRITE_SUCCESS' });
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    sidebarProvider.postMessage({ type: 'CONFIG_WRITE_ERROR', error: errorMessage });
    vscode.window.showErrorMessage(`Failed to write config: ${errorMessage}`);
    return;
  }

  // Try to open Continue.dev
  try {
    await vscode.commands.executeCommand('continue.focusContinueInput');
    agentModeActive = true;
    sidebarProvider.postMessage({ type: 'AGENT_MODE_ACTIVE' });
  } catch (error) {
    vscode.window.showWarningMessage(
      'Continue.dev is not installed. Install it from the Extensions marketplace to use Agentic Mode.',
      'Install Continue.dev'
    ).then(selection => {
      if (selection === 'Install Continue.dev') {
        vscode.commands.executeCommand(
          'workbench.extensions.search',
          'Continue.continue'
        );
      }
    });
  }
}

function stopAgentMode(): void {
  agentModeActive = false;
  sidebarProvider?.postMessage({ type: 'AGENT_MODE_INACTIVE' });
}

async function handleWebviewMessage(message: WebviewMessage): Promise<void> {
  switch (message.type) {
    case 'WEBVIEW_READY':
      // Send initial state
      if (healthPoller) {
        const status = await healthPoller.checkNow();
        sidebarProvider?.postMessage({ type: 'HEALTH_STATUS', status });
      }
      if (sidebarProvider) {
        const assignments = sidebarProvider.getAssignments();
        sidebarProvider.postMessage({ type: 'ROLE_ASSIGNMENTS', assignments });
      }
      if (agentModeActive) {
        sidebarProvider?.postMessage({ type: 'AGENT_MODE_ACTIVE' });
      }
      await refreshModels();
      break;

    case 'SELECT_MODEL':
      if (sidebarProvider) {
        await sidebarProvider.setModelAssignment(message.role, message.modelName);
        const assignments = sidebarProvider.getAssignments();
        sidebarProvider.postMessage({ type: 'ROLE_ASSIGNMENTS', assignments });
        await applyConfig();
      }
      break;

    case 'REFRESH_MODELS':
      await refreshModels();
      break;

    case 'APPLY_CONFIG':
      await applyConfig();
      break;

    case 'START_AGENT_MODE':
      await startAgentMode();
      break;

    case 'STOP_AGENT_MODE':
      stopAgentMode();
      break;

    case 'OPEN_DESKTOP_APP':
      // Try to launch OpenLLM Studio
      try {
        if (process.platform === 'win32') {
          await vscode.commands.executeCommand('vscode.open', vscode.Uri.parse('openllm-studio://'));
        }
      } catch {
        // fallback
      }
      vscode.window.showInformationMessage(
        'Please launch the OpenLLM Studio desktop application.'
      );
      break;

    default:
      console.warn('Unknown webview message type:', (message as any).type);
  }
}
