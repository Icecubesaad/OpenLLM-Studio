import { useState } from 'react';
import { APP_VERSION } from '../lib/release';
import { checkForUpdates, getCrashLog, type UpdateCheckResult } from '../lib/updater';
import { getSandboxStatus, type SandboxStatus } from '../lib/coding/tauri';
import {
  Button,
  Notice,
  Section,
  SettingsGroup,
  SettingsRow,
  StatusPill,
  errorMessage,
} from './settings/SettingsKit';

function updateDescription(result: UpdateCheckResult | null): string {
  if (!result) return 'Checks for a newer release.';
  switch (result.status) {
    case 'update-available':
      return `Version ${result.update.version} is available.`;
    case 'up-to-date':
      return `You’re on the latest version (${APP_VERSION}).`;
    case 'unconfigured':
      return 'This build has no update server set up, so it can’t check for updates.';
    case 'error':
      return `The update check failed: ${result.message}. Check your connection and try again.`;
    default:
      return 'Checks for a newer release.';
  }
}

export function DiagnosticsSection() {
  const [checking, setChecking] = useState(false);
  const [checkResult, setCheckResult] = useState<UpdateCheckResult | null>(null);
  const [log, setLog] = useState<string | null>(null);
  const [logLoading, setLogLoading] = useState(false);
  const [copied, setCopied] = useState(false);
  const [sandbox, setSandbox] = useState<SandboxStatus | null>(null);
  const [sandboxLoading, setSandboxLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleCheck = async () => {
    setChecking(true);
    setError(null);
    setCheckResult(null);
    try {
      setCheckResult(await checkForUpdates());
    } catch (e) {
      setError(`Update check failed: ${errorMessage(e)}`);
    } finally {
      setChecking(false);
    }
  };

  const handleViewLog = async () => {
    setLogLoading(true);
    setError(null);
    setCopied(false);
    try {
      setLog(await getCrashLog(200));
    } catch (e) {
      setError(`Couldn’t read the crash log: ${errorMessage(e)}`);
    } finally {
      setLogLoading(false);
    }
  };

  const handleCopyLog = async () => {
    if (!log) return;
    try {
      await navigator.clipboard.writeText(log);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setError('Couldn’t copy to the clipboard. Select the text and copy it manually.');
    }
  };

  const handleSandboxStatus = async () => {
    setSandboxLoading(true);
    setError(null);
    try {
      setSandbox(await getSandboxStatus());
    } catch (e) {
      setError(`Sandbox status isn’t available: ${errorMessage(e)}`);
    } finally {
      setSandboxLoading(false);
    }
  };

  const sandboxText =
    sandbox === null
      ? 'Contains the agent’s commands and file access to your project folder.'
      : sandbox.degraded
        ? `Partly active: file access is limited to the project, but commands can’t run${sandbox.child_enforcement.reason ? ` (${sandbox.child_enforcement.reason})` : ''}.`
        : sandbox.active
          ? `Active with the “${sandbox.profile}” profile, limited to the open project.`
          : 'Off. File operations are still limited to the open project.';

  return (
    <Section id="diagnostics" icon="refresh" title="Updates and diagnostics" description={`Studio ${APP_VERSION}`}>
      {error && (
        <div className="mb-4">
          <Notice tone="danger">{error}</Notice>
        </div>
      )}
      <SettingsGroup>
        <SettingsRow title="Application updates" description={updateDescription(checkResult)}>
          <Button onClick={() => void handleCheck()} loading={checking}>
            {checking ? 'Checking…' : 'Check for updates'}
          </Button>
        </SettingsRow>
        {checkResult?.status === 'update-available' && checkResult.update.body && (
          <p className="whitespace-pre-wrap border-t border-[rgba(250,249,245,0.06)] py-3 text-[13px] leading-relaxed text-[#a09d96]">
            {checkResult.update.body.slice(0, 500)}
          </p>
        )}

        <SettingsRow title="Crash log" description="Errors Studio recorded on this computer. Useful to attach when you report a problem.">
          {log && (
            <Button variant="ghost" onClick={() => void handleCopyLog()}>
              {copied ? 'Copied' : 'Copy'}
            </Button>
          )}
          <Button onClick={() => void handleViewLog()} loading={logLoading}>
            {logLoading ? 'Reading…' : log ? 'Refresh' : 'View log'}
          </Button>
        </SettingsRow>
        {log !== null && (
          <pre className="mb-3 max-h-64 overflow-auto whitespace-pre-wrap break-all rounded-xl bg-[#0e0e0d] p-3.5 font-mono text-[12px] text-[#a09d96]">
            {log.trim() ? log : 'The crash log is empty. Nothing has gone wrong recently.'}
          </pre>
        )}

        <SettingsRow title="Sandbox" description={sandboxText}>
          {sandbox !== null && (
            <StatusPill tone={sandbox.active ? 'ok' : sandbox.degraded ? 'warn' : 'neutral'}>
              {sandbox.active ? 'Active' : sandbox.degraded ? 'Partly active' : 'Off'}
            </StatusPill>
          )}
          <Button onClick={() => void handleSandboxStatus()} loading={sandboxLoading}>
            {sandbox === null ? 'Check status' : 'Refresh'}
          </Button>
        </SettingsRow>
      </SettingsGroup>
    </Section>
  );
}
