import { useReducer, useEffect } from 'react';
import { VSCodeBadge } from '@vscode/webview-ui-toolkit/react';
import { SidebarState, ExtensionMessage } from '../shared/types';
import { StatusCard } from './components/StatusCard';
import { ModelSelector } from './components/ModelSelector';
import { AgentModePanel } from './components/AgentModePanel';

import { vscode } from './vscode';

// Initial state
const initialState: SidebarState = {
  healthStatus: 'disconnected',
  modelsState: { status: 'idle' },
  assignments: {
    chatModel: null,
    autocompleteModel: null,
    agentModel: null,
  },
  agentModeActive: false,
  configWriteStatus: 'idle',
  configWriteError: null,
};

// Internal action for clearing notification
type InternalAction = { type: 'CLEAR_NOTIFICATION' };

// Reducer
function reducer(state: SidebarState, message: ExtensionMessage | InternalAction): SidebarState {
  switch (message.type) {
    case 'HEALTH_STATUS':
      return { ...state, healthStatus: message.status };

    case 'MODELS_LOADING':
      return { ...state, modelsState: { status: 'loading' } };

    case 'MODELS_LOADED':
      return { ...state, modelsState: { status: 'loaded', models: message.models } };

    case 'MODELS_ERROR':
      return {
        ...state,
        modelsState: {
          status: 'error',
          statusCode: message.statusCode,
          message: message.message,
        },
      };

    case 'ROLE_ASSIGNMENTS':
      return { ...state, assignments: message.assignments };

    case 'CONFIG_WRITE_SUCCESS':
      return { ...state, configWriteStatus: 'success', configWriteError: null };

    case 'CONFIG_WRITE_ERROR':
      return { ...state, configWriteStatus: 'error', configWriteError: message.error };

    case 'AGENT_MODE_ACTIVE':
      return { ...state, agentModeActive: true };

    case 'AGENT_MODE_INACTIVE':
      return { ...state, agentModeActive: false };

    case 'CLEAR_NOTIFICATION':
      return { ...state, configWriteStatus: 'idle', configWriteError: null };

    default:
      return state;
  }
}

export function App(): JSX.Element {
  const [state, dispatch] = useReducer(reducer, initialState);

  useEffect(() => {
    // Listen for messages from extension host
    const messageHandler = (event: MessageEvent<ExtensionMessage>) => {
      dispatch(event.data);
    };

    window.addEventListener('message', messageHandler);

    // Send ready message
    vscode.postMessage({ type: 'WEBVIEW_READY' });

    return () => {
      window.removeEventListener('message', messageHandler);
    };
  }, []);

  // Auto-clear success notification after 3 seconds
  useEffect(() => {
    if (state.configWriteStatus === 'success') {
      const timer = setTimeout(() => {
        dispatch({ type: 'CLEAR_NOTIFICATION' });
      }, 3000);
      return () => clearTimeout(timer);
    }
  }, [state.configWriteStatus]);

  return (
    <div style={{ padding: '16px' }}>
      <div style={{ marginBottom: '16px' }}>
        <h2 style={{ margin: '0 0 8px 0', fontSize: '18px' }}>OpenLLM-Studio Connect</h2>
        <VSCodeBadge>v0.0.1</VSCodeBadge>
      </div>

      <StatusCard healthStatus={state.healthStatus} />
      <ModelSelector modelsState={state.modelsState} assignments={state.assignments} />
      <AgentModePanel agentModeActive={state.agentModeActive} />

      {state.configWriteStatus === 'success' && (
        <div
          style={{
            marginTop: '16px',
            padding: '8px',
            backgroundColor: 'var(--vscode-inputValidation-infoBackground)',
            color: 'var(--vscode-inputValidation-infoForeground)',
            border: '1px solid var(--vscode-inputValidation-infoBorder)',
            borderRadius: '2px',
          }}
        >
          Continue.dev configured ✅
        </div>
      )}

      {state.configWriteStatus === 'error' && state.configWriteError && (
        <div
          style={{
            marginTop: '16px',
            padding: '8px',
            backgroundColor: 'var(--vscode-inputValidation-errorBackground)',
            color: 'var(--vscode-inputValidation-errorForeground)',
            border: '1px solid var(--vscode-inputValidation-errorBorder)',
            borderRadius: '2px',
          }}
        >
          Config write failed: {state.configWriteError}
        </div>
      )}
    </div>
  );
}
