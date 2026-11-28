import { VSCodeButton, VSCodeBadge } from '@vscode/webview-ui-toolkit/react';

import { vscode } from '../vscode';

interface AgentModePanelProps {
  agentModeActive: boolean;
}

export function AgentModePanel({ agentModeActive }: AgentModePanelProps): JSX.Element {
  const handleStart = () => {
    vscode.postMessage({ type: 'START_AGENT_MODE' });
  };

  const handleStop = () => {
    vscode.postMessage({ type: 'STOP_AGENT_MODE' });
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
      <h3 style={{ margin: '0 0 12px 0', fontSize: '14px' }}>Agentic Mode</h3>

      {!agentModeActive ? (
        <VSCodeButton onClick={handleStart} style={{ width: '100%' }}>
          🚀 Start Agentic Mode
        </VSCodeButton>
      ) : (
        <div>
          <VSCodeBadge style={{ marginBottom: '8px' }}>
            Agentic Mode Active 🤖
          </VSCodeBadge>
          <VSCodeButton onClick={handleStop} appearance="secondary" style={{ width: '100%' }}>
            Stop Agentic Mode
          </VSCodeButton>
        </div>
      )}
    </div>
  );
}
