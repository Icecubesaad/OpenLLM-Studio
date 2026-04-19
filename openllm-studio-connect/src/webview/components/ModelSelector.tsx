import { VSCodeButton, VSCodeDropdown, VSCodeOption, VSCodeProgressRing } from '@vscode/webview-ui-toolkit/react';
import { ModelsState, ModelAssignments, ModelRole } from '../../shared/types';

import { vscode } from '../vscode';

interface ModelSelectorProps {
  modelsState: ModelsState;
  assignments: ModelAssignments;
}

export function ModelSelector({ modelsState, assignments }: ModelSelectorProps): JSX.Element {
  const handleModelChange = (role: ModelRole, event: any) => {
    const value = event.target.value;
    const modelName = value === '' ? null : value;
    vscode.postMessage({ type: 'SELECT_MODEL', role, modelName });
  };

  const handleRefresh = () => {
    vscode.postMessage({ type: 'REFRESH_MODELS' });
  };

  return (
    <div
      style={{
        marginBottom: '16px',
        padding: '12px',
        border: '1px solid var(--vscode-panel-border)',
        borderRadius: '4px',
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px' }}>
        <h3 style={{ margin: 0, fontSize: '14px' }}>Model Selection</h3>
        <VSCodeButton appearance="icon" onClick={handleRefresh} title="Refresh models">
          ↻
        </VSCodeButton>
      </div>

      {modelsState.status === 'loading' && (
        <div style={{ textAlign: 'center', padding: '16px' }}>
          <VSCodeProgressRing />
        </div>
      )}

      {modelsState.status === 'error' && (
        <div
          style={{
            padding: '8px',
            backgroundColor: 'var(--vscode-inputValidation-errorBackground)',
            color: 'var(--vscode-inputValidation-errorForeground)',
            border: '1px solid var(--vscode-inputValidation-errorBorder)',
            borderRadius: '2px',
            marginBottom: '12px',
          }}
        >
          {modelsState.message}
          {modelsState.statusCode && ` (HTTP ${modelsState.statusCode})`}
        </div>
      )}

      {modelsState.status === 'loaded' && modelsState.models.length === 0 && (
        <div style={{ padding: '8px', color: 'var(--vscode-descriptionForeground)' }}>
          No models found — download models in OpenLLM-Studio first
        </div>
      )}

      {modelsState.status === 'loaded' && modelsState.models.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
          <div>
            <label style={{ display: 'block', marginBottom: '4px', fontSize: '12px' }}>
              Chat Model
            </label>
            <VSCodeDropdown
              value={assignments.chatModel || ''}
              onChange={(e) => handleModelChange('chat', e)}
              style={{ width: '100%' }}
            >
              <VSCodeOption value="">Select a model…</VSCodeOption>
              {modelsState.models.map((model) => (
                <VSCodeOption key={model.name} value={model.name}>
                  {model.name}
                </VSCodeOption>
              ))}
            </VSCodeDropdown>
          </div>

          <div>
            <label style={{ display: 'block', marginBottom: '4px', fontSize: '12px' }}>
              Autocomplete Model
            </label>
            <VSCodeDropdown
              value={assignments.autocompleteModel || ''}
              onChange={(e) => handleModelChange('autocomplete', e)}
              style={{ width: '100%' }}
            >
              <VSCodeOption value="">Select a model…</VSCodeOption>
              {modelsState.models.map((model) => (
                <VSCodeOption key={model.name} value={model.name}>
                  {model.name}
                </VSCodeOption>
              ))}
            </VSCodeDropdown>
          </div>

          <div>
            <label style={{ display: 'block', marginBottom: '4px', fontSize: '12px' }}>
              Agent Model
            </label>
            <VSCodeDropdown
              value={assignments.agentModel || ''}
              onChange={(e) => handleModelChange('agent', e)}
              style={{ width: '100%' }}
            >
              <VSCodeOption value="">Select a model…</VSCodeOption>
              {modelsState.models.map((model) => (
                <VSCodeOption key={model.name} value={model.name}>
                  {model.name}
                </VSCodeOption>
              ))}
            </VSCodeDropdown>
          </div>
        </div>
      )}
    </div>
  );
}
