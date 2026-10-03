import { useState } from 'react';
import { APP_VERSION } from '../lib/release';
import { checkForUpdates, getCrashLog, type UpdateCheckResult } from '../lib/updater';
import { getSandboxStatus, type SandboxStatus } from '../lib/coding/tauri';
import { SettingsGroup, SettingsRow, GroupHeader } from './settings/SettingsKit';

function StatusBadge({ tone, children }: { tone: 'green' | 'orange' | 'red' | 'muted'; children: React.ReactNode }) {
  const tones: Record<string, string> = {
    green: 'bg-[rgba(90,154,110,0.12)] text-[#3fb596]',
    orange: 'bg-[rgba(214,228,243,0.04)] text-[#8d9cac]',
    red: 'bg-[rgba(190,80,80,0.12)] text-[#BE5050]',
    muted: 'bg-[rgba(214,228,243,0.05)] text-[#627181]',
  };
  return (
    <span className={`px-2 py-0.5 rounded-full text-[10px] font-medium ${tones[tone]}`}>
      {children}
    </span>
  );
}

export function DiagnosticsSection() {
  const [checking, setChecking] = useState(false);
  const [checkResult, setCheckResult] = useState<UpdateCheckResult | null>(null);
  const [log, setLog] = useState<string | null>(null);
  const [logLoading, setLogLoading] = useState(false);
  const [sandbox, setSandbox] = useState<SandboxStatus | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleCheck = async () => {
    setChecking(true);
    setError(null);
    setCheckResult(null);
    try {
      setCheckResult(await checkForUpdates());
    } catch (e) {
      setError(`Update check failed: ${e}`);
    } finally {
      setChecking(false);
    }
  };

  const handleViewLog = async () => {
    setLogLoading(true);
    setError(null);
    try {
      setLog(await getCrashLog(200));
    } catch (e) {
      setError(`Could not read crash log: ${e}`);
    } finally {
      setLogLoading(false);
    }
  };

  const handleSandboxStatus = async () => {
    setError(null);
    try {
      setSandbox(await getSandboxStatus());
    } catch (e) {
      setError(`Sandbox status unavailable: ${e}`);
    }
  };

  return (
    <div>
      <GroupHeader
        title="Diagnostics & Updates"
        hint={`v${APP_VERSION}`}
        action={<StatusBadge tone="muted">beta</StatusBadge>}
      />

      <SettingsGroup>

      {error && (
        <div className="mt-3 p-3 bg-[#1c2733] border border-[rgba(214,228,243,0.08)] rounded-xl">
          <p className="text-xs text-red-400">{error}</p>
        </div>
      )}

      {/* Updates */}
      <SettingsRow title="Application updates" description={checkResult?.status === 'update-available'
        ? `New version ${checkResult.update.version} available`
        : checkResult?.status === 'up-to-date'
          ? 'You are running the latest version'
          : checkResult?.status === 'unconfigured'
            ? 'Auto-update server not configured yet'
            : checkResult?.status === 'error'
              ? `Update check failed: ${checkResult.message}`
              : 'Checks for a new release through the auto-update pipeline'}>
        <button
          onClick={() => void handleCheck()}
          disabled={checking}
          className="h-8 px-3 text-[11px] font-medium rounded-lg bg-[#f7a41d] hover:bg-[#e0920f] text-[#1b1203] transition-colors disabled:opacity-50"
        >
          {checking ? 'Checking…' : 'Check for updates'}
        </button>
      </SettingsRow>
      {checkResult?.status === 'update-available' && checkResult.update.body && (
        <p className="px-5 py-3 text-[11px] text-[#8d9cac] whitespace-pre-wrap">
          {checkResult.update.body.slice(0, 500)}
        </p>
      )}

      {/* Crash log */}
      <SettingsRow title="Crash log" description="Panics and backend errors captured locally — useful when reporting issues">
        <button
          onClick={() => void handleViewLog()}
          disabled={logLoading}
          className="h-8 px-3 text-[11px] font-medium rounded-lg bg-[#2c3a4b] hover:bg-[#3e4a59] text-[#d6dfe9] transition-colors disabled:opacity-50"
        >
          {logLoading ? 'Reading…' : log ? 'Refresh' : 'View log'}
        </button>
      </SettingsRow>
      {log && (
        <pre className="mx-5 mb-3 p-3 bg-[#090e14] rounded-lg text-[11px] font-mono text-[#8d9cac] whitespace-pre-wrap break-all max-h-64 overflow-auto">
          {log}
        </pre>
      )}

      {/* Sandbox */}
      <SettingsRow title="Sandbox" description={sandbox === null
        ? 'OS-level containment for agent commands and file access'
        : sandbox.degraded
          ? `Degraded — workspace policy is active, but child commands are unavailable${sandbox.child_enforcement.reason ? `: ${sandbox.child_enforcement.reason}` : ''}`
        : sandbox.active
          ? `Active — profile "${sandbox.profile}" pinned to the opened workspace`
          : 'Inactive — file ops remain workspace-scoped'}>
        {sandbox !== null && (
          <StatusBadge tone={sandbox.active ? 'green' : sandbox.degraded ? 'orange' : 'muted'}>
            {sandbox.active ? 'containment active' : sandbox.degraded ? 'degraded — child execution blocked' : 'containment off'}
          </StatusBadge>
        )}
        <button
          onClick={() => void handleSandboxStatus()}
          className="h-8 px-3 text-[11px] font-medium rounded-lg bg-[#2c3a4b] hover:bg-[#3e4a59] text-[#d6dfe9] transition-colors"
        >
          Refresh
        </button>
      </SettingsRow>
      </SettingsGroup>
    </div>
  );
}
