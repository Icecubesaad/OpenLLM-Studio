import { useState } from 'react';
import { APP_VERSION } from '../lib/release';
import { checkForUpdates, getCrashLog, type UpdateCheckResult } from '../lib/updater';
import { getSandboxStatus, type SandboxStatus } from '../lib/coding/tauri';
import { SettingsGroup, SettingsRow, GroupHeader } from './settings/SettingsKit';

function StatusBadge({ tone, children }: { tone: 'green' | 'orange' | 'red' | 'muted'; children: React.ReactNode }) {
  const tones: Record<string, string> = {
    green: 'bg-[rgba(90,154,110,0.12)] text-[#5a9a6e]',
    orange: 'bg-[rgba(250,249,245,0.04)] text-[#a09d96]',
    red: 'bg-[rgba(190,80,80,0.12)] text-[#BE5050]',
    muted: 'bg-[rgba(250,249,245,0.05)] text-[#6c6a64]',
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
        eyebrow="diagnostics"
        title="Diagnostics & Updates"
        hint={`v${APP_VERSION}`}
        action={<StatusBadge tone="muted">beta</StatusBadge>}
      />

      <SettingsGroup>

      {error && (
        <div className="mt-3 p-3 bg-[#252320] border border-[rgba(250,249,245,0.08)] rounded-xl">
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
          className="h-8 px-3 text-[11px] font-medium rounded-lg bg-[#C15F3C] hover:bg-[#A84E2F] text-white transition-colors disabled:opacity-50"
        >
          {checking ? 'Checking…' : 'Check for updates'}
        </button>
      </SettingsRow>
      {checkResult?.status === 'update-available' && checkResult.update.body && (
        <p className="px-5 py-3 text-[11px] text-[#a09d96] whitespace-pre-wrap">
          {checkResult.update.body.slice(0, 500)}
        </p>
      )}

      {/* Crash log */}
      <SettingsRow title="Crash log" description="Panics and backend errors captured locally — useful when reporting issues">
        <button
          onClick={() => void handleViewLog()}
          disabled={logLoading}
          className="h-8 px-3 text-[11px] font-medium rounded-lg bg-[#3a3833] hover:bg-[#4a4844] text-[#e8e4dc] transition-colors disabled:opacity-50"
        >
          {logLoading ? 'Reading…' : log ? 'Refresh' : 'View log'}
        </button>
      </SettingsRow>
      {log && (
        <pre className="mx-5 mb-3 p-3 bg-[#111110] rounded-lg text-[11px] font-mono text-[#a09d96] whitespace-pre-wrap break-all max-h-64 overflow-auto">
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
          className="h-8 px-3 text-[11px] font-medium rounded-lg bg-[#3a3833] hover:bg-[#4a4844] text-[#e8e4dc] transition-colors"
        >
          Refresh
        </button>
      </SettingsRow>
      </SettingsGroup>
    </div>
  );
}
