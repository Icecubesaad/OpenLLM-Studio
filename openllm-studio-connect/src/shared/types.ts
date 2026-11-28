// Shared types for OpenLLM-Studio Connect extension

export type HealthStatus = 'connected' | 'disconnected';

export interface OllamaModel {
  name: string;
  model: string;
  modified_at: string;
  size: number;
  digest: string;
  details: {
    format: string;
    family: string;
    families: string[];
    parameter_size: string;
    quantization_level: string;
  };
}

export type ModelRole = 'chat' | 'autocomplete' | 'agent';

export interface ModelAssignments {
  chatModel: string | null;
  autocompleteModel: string | null;
  agentModel: string | null;
}

export interface ContinueModel {
  title: string;
  provider: 'ollama';
  apiBase: string;
  model: string;
}

export interface ContinueConfig {
  models?: ContinueModel[];
  tabAutocompleteModel?: ContinueModel;
  systemMessage?: string;
  [key: string]: unknown;
}

// Extension → WebView messages
export type ExtensionMessage =
  | { type: 'HEALTH_STATUS'; status: HealthStatus }
  | { type: 'MODELS_LOADING' }
  | { type: 'MODELS_LOADED'; models: OllamaModel[] }
  | { type: 'MODELS_ERROR'; statusCode: number | null; message: string }
  | { type: 'ROLE_ASSIGNMENTS'; assignments: ModelAssignments }
  | { type: 'CONFIG_WRITE_SUCCESS' }
  | { type: 'CONFIG_WRITE_ERROR'; error: string }
  | { type: 'AGENT_MODE_ACTIVE' }
  | { type: 'AGENT_MODE_INACTIVE' };

// WebView → Extension messages
export type WebviewMessage =
  | { type: 'SELECT_MODEL'; role: ModelRole; modelName: string | null }
  | { type: 'REFRESH_MODELS' }
  | { type: 'APPLY_CONFIG' }
  | { type: 'START_AGENT_MODE' }
  | { type: 'STOP_AGENT_MODE' }
  | { type: 'OPEN_DESKTOP_APP' }
  | { type: 'WEBVIEW_READY' };

// WebView state
export type ModelsState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'loaded'; models: OllamaModel[] }
  | { status: 'error'; statusCode: number | null; message: string };

export interface SidebarState {
  healthStatus: HealthStatus;
  modelsState: ModelsState;
  assignments: ModelAssignments;
  agentModeActive: boolean;
  configWriteStatus: 'idle' | 'success' | 'error';
  configWriteError: string | null;
}
