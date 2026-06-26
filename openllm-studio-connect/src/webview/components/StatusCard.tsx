import { VSCodeButton } from '@vscode/webview-ui-toolkit/react';
import { HealthStatus } from '../../shared/types';

import { vscode } from '../vscode';

interface StatusCardProps {
  healthStatus: HealthStatus;
}

export function StatusCard({ healthStatus }: StatusCardProps): JSX.Element {
  const isConnected = healthStatus === 'connected';

  const handleOpenApp = () => {
    vscode.postMessage({ type: 'OPEN_DESKTOP_APP' });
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
      <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
        <div
          style={{
            width: '10px',
            height: '10px',
            borderRadius: '50%',
            backgroundColor: isConnected
              ? 'var(--vscode-testing-iconPassed)'
              : 'var(--vscode-testing-iconFailed)',
          }}
        />
        <span>
          {isConnected
            ? 'OpenLLM Studio is running ✅'
            : 'OpenLLM Studio is not running'}
        </span>
      </div>

      {!isConnected && (
        <div style={{ marginTop: '12px' }}>
          <VSCodeButton onClick={handleOpenApp}>Open OpenLLM Studio</VSCodeButton>
        </div>
      )}
    </div>
  );
}
