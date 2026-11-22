import { useCallback, useEffect, useState } from 'react';
import { scimSetEnabled, scimStatus, type ScimStatusView } from '../../lib/enterpriseIpc';
import { Button, Notice, Section, StatusPill, errorMessage } from '../settings/SettingsKit';
import { RawErrorDetail, presentBackendError } from './ReceiptsPanel';
import { formatTimestamp } from './enterpriseUtils';

/**
 * Team-admin control for SCIM seat provisioning. The Rust command is the
 * source of truth: this panel only reads the current state and toggles it.
 */
export function ScimPanel() {
  const [status, setStatus] = useState<ScimStatusView | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setStatus(await scimStatus());
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const toggle = async () => {
    if (!status) return;
    setBusy(true);
    setError(null);
    try {
      setStatus(await scimSetEnabled(!status.enabled));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const errorView = error ? presentBackendError(error) : null;

  return (
    <Section
      id="scim-panel"
      icon="lock"
      title="SCIM provisioning"
      description="Enable or disable SCIM 2.0 seat provisioning for this device. When enabled, the backend accepts provisioning calls from your identity provider and records them in the signed audit chain."
      action={
        <StatusPill tone={status?.enabled ? 'ok' : 'neutral'} dot={false}>
          <span data-testid="scim-status-pill">{status?.enabled ? 'Enabled' : 'Disabled'}</span>
        </StatusPill>
      }
    >
      {error && (
        <div className="mb-4">
          <Notice tone="danger" title="SCIM command failed">
            {errorView?.headline}
            {errorView?.gated && <RawErrorDetail raw={error} />}
          </Notice>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-3 rounded-xl border border-[rgba(250,249,245,0.08)] bg-[rgba(14,14,13,0.4)] p-4">
        <Button
          variant={status?.enabled ? 'danger' : 'primary'}
          data-testid="scim-toggle"
          onClick={() => void toggle()}
          loading={loading || busy}
          disabled={!status}
        >
          {status?.enabled ? 'Disable SCIM' : 'Enable SCIM'}
        </Button>
        <span className="text-[12.5px] text-[#a09d96]" data-testid="scim-status-detail">
          {loading ? 'Loading SCIM status…' : status?.enabled
            ? 'Inbound SCIM provisioning is active.'
            : 'Inbound SCIM provisioning is inactive.'}
        </span>
      </div>

      {status?.endpoint && (
        <p className="mt-3 text-[12px] text-[#8a877f]">
          Endpoint: <span className="font-mono text-[#a09d96]">{status.endpoint}</span>
        </p>
      )}
      {status?.lastSyncAt && (
        <p className="mt-1 text-[12px] text-[#8a877f]" data-testid="scim-last-sync">
          Last sync: {formatTimestamp(status.lastSyncAt)}
        </p>
      )}
      {status?.lastError && (
        <p className="mt-1 text-[12px] text-[#ec8a86]" data-testid="scim-last-error">{status.lastError}</p>
      )}
    </Section>
  );
}
