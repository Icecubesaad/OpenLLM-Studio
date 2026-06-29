import { useState, useEffect } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { connectTeamHost, disconnectTeamHost, isUsingRemoteHost } from '../../lib/tauri';

export function TeamHostControl({
  teamHostStatus, onStatusChange,
}: {
  teamHostStatus: { running: boolean; addr: string | null; port: number };
  onStatusChange: (s: { running: boolean; addr: string | null; port: number }) => void;
}) {
  const [port, setPort] = useState(9876);
  const [starting, setStarting] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [autoStart, setAutoStart] = useState(false);

  // Remote host connection (for team members connecting to a host)
  const [remoteHostUrl, setRemoteHostUrl] = useState('');
  const [remoteHostToken, setRemoteHostToken] = useState('');
  const [connectingRemote, setConnectingRemote] = useState(false);
  const [usingRemote, setUsingRemote] = useState(false);

  // Load persisted config for auto-start toggle
  useEffect(() => {
    (async () => {
      try {
        const config = await invoke<{ auto_start: boolean; port: number } | null>('get_team_host_persist');
        if (config) {
          setAutoStart(config.auto_start);
          if (config.port > 0) setPort(config.port);
        }
      } catch {}
      // Check if currently using a remote host
      isUsingRemoteHost().then(setUsingRemote).catch(() => setUsingRemote(false));
    })();
  }, []);

  const handleStart = async () => {
    setStarting(true); setError(null);
    try {
      const t = await invoke<string>('start_team_host', { port, persist: autoStart });
      setToken(t);
      onStatusChange({ running: true, addr: `0.0.0.0:${port}`, port });
    } catch (e) { setError(String(e)); } finally { setStarting(false); }
  };

  const handleToggleAutoStart = async () => {
    const next = !autoStart;
    setAutoStart(next);
    try {
      await invoke('set_team_host_persist', { config: { auto_start: next, port } });
    } catch {}
  };

  const handleStop = async () => {
    setStopping(true); setError(null);
    try { await invoke('stop_team_host'); setToken(null); onStatusChange({ running: false, addr: null, port }); }
    catch (e) { setError(String(e)); } finally { setStopping(false); }
  };

  const handleConnectRemote = async () => {
    if (!remoteHostUrl.trim() || !remoteHostToken.trim()) {
      setError('Enter both host URL and auth token');
      return;
    }
    setConnectingRemote(true); setError(null);
    try {
      await connectTeamHost(remoteHostUrl.trim(), remoteHostToken.trim());
      setUsingRemote(true);
      setRemoteHostUrl('');
      setRemoteHostToken('');
    } catch (e) { setError(String(e)); } finally { setConnectingRemote(false); }
  };

  const handleDisconnectRemote = async () => {
    setConnectingRemote(true); setError(null);
    try {
      await disconnectTeamHost();
      setUsingRemote(false);
    } catch (e) { setError(String(e)); } finally { setConnectingRemote(false); }
  };

  return (
    <>
      <div>
        <h2 className="font-display text-2xl tracking-display text-[#e8e4dc]">Host &amp; Enforcement</h2>
        <p className="text-sm text-[#a09d96] mt-1">Team coordination server and policy enforcement across all seats.</p>
      </div>

      {/* Host Server */}
      <div className="bg-[#1f1e1b] rounded-xl border border-[rgba(250,249,245,0.07)] p-6 space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <h3 className="text-base font-medium text-[#faf9f5]">Team Host Server</h3>
            <p className="text-xs text-[#6c6a64] mt-1">A lightweight LAN server for sharing models and sessions with the team.</p>
          </div>
          <div className="flex items-center gap-3">
            {teamHostStatus.running ? (
              <>
                <span className="inline-flex items-center gap-1.5 text-xs text-emerald-400">
                  <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />Running
                </span>
                <button onClick={handleStop} disabled={stopping}
                  className="px-4 py-2.5 bg-red-900/20 hover:bg-red-900/30 text-red-400 border border-red-800/30 rounded-lg text-xs font-medium transition-colors disabled:opacity-50">{stopping ? 'Stopping...' : 'Stop'}</button>
              </>
            ) : (
              <><span className="inline-flex items-center gap-1.5 text-xs text-[#6c6a64]"><span className="w-2 h-2 rounded-full bg-gray-500" />Stopped</span></>
            )}
          </div>
        </div>

        {!teamHostStatus.running && (
          <div className="flex items-end gap-3">
            <div>
              <label className="text-xs font-medium text-[#a09d96] block mb-2">Port</label>
              <input type="number" value={port} onChange={e => setPort(parseInt(e.target.value) || 9876)} min={1024} max={65535}
                className="w-24 px-4 py-3 bg-[#1a1a18] border border-[rgba(250,249,245,0.07)] rounded-xl text-sm text-[#e8e4dc] focus:outline-none focus:border-[#C15F3C] transition-colors font-mono" />
            </div>
            <button onClick={handleStart} disabled={starting}
              className="px-4 py-2.5 bg-[#C15F3C] hover:bg-[#A84E2F] text-white rounded-lg text-xs font-medium transition-colors disabled:opacity-50">{starting ? 'Starting...' : 'Start Server'}</button>
          </div>
        )}

        {/* Auto-start toggle */}
        <label className="flex items-center gap-3 cursor-pointer">
          <input type="checkbox" checked={autoStart} onChange={handleToggleAutoStart}
            className="w-4 h-4 rounded border-gray-600 bg-[#1a1a18] text-[#C15F3C] focus:ring-[#C15F3C]" />
          <div>
            <span className="text-xs text-[#e8e4dc]">Auto-start on app launch</span>
            <p className="text-[10px] text-[#6c6a64]">The team host will start automatically when you open OpenLLM Studio.</p>
          </div>
        </label>

        {error && <div className="bg-red-900/10 border border-red-800/30 rounded-xl p-3"><p className="text-xs text-red-400">{error}</p></div>}

        {teamHostStatus.running && (
          <div className="space-y-3">
            <div className="bg-[#252320] rounded-xl border border-[rgba(250,249,245,0.07)] p-4 space-y-2">
              <div>
                <p className="text-[11px] text-[#6c6a64]">Connection Address</p>
                <p className="text-sm font-mono text-[#e8e4dc] select-all">http://{window.location.hostname ?? 'localhost'}:{teamHostStatus.port}</p>
              </div>
              {token && (
                <div>
                  <p className="text-[11px] text-[#6c6a64]">Auth Token</p>
                  <p className="text-sm font-mono text-amber-400 select-all break-all">{token}</p>
                  <p className="text-[10px] text-[#6c6a64] mt-1">Share this with team members. They enter it in Settings → Team Connection.</p>
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Connect to Team Host (for team members) */}
      <div className="bg-[#1f1e1b] rounded-xl border border-[rgba(250,249,245,0.07)] p-6 space-y-4">
        <div>
          <h3 className="text-base font-medium text-[#faf9f5]">Connect to Team Host</h3>
          <p className="text-xs text-[#6c6a64] mt-1">Route inference to your team's shared model host.</p>
        </div>
        {usingRemote ? (
          <div className="space-y-3">
            <span className="inline-flex items-center gap-1.5 text-xs text-emerald-400">
              <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />Connected to remote host
            </span>
            <button onClick={handleDisconnectRemote} disabled={connectingRemote}
              className="px-4 py-2.5 bg-red-900/20 hover:bg-red-900/30 text-red-400 border border-red-800/30 rounded-lg text-xs font-medium transition-colors disabled:opacity-50">
              {connectingRemote ? 'Disconnecting...' : 'Disconnect'}
            </button>
          </div>
        ) : (
          <div className="space-y-3">
            <div>
              <label className="text-xs font-medium text-[#a09d96] block mb-2">Host URL</label>
              <input type="text" value={remoteHostUrl} onChange={e => setRemoteHostUrl(e.target.value)}
                placeholder="http://192.168.1.50:9876"
                className="w-full px-4 py-3 bg-[#1a1a18] border border-[rgba(250,249,245,0.07)] rounded-xl text-sm text-[#e8e4dc] focus:outline-none focus:border-[#C15F3C] transition-colors font-mono" />
            </div>
            <div>
              <label className="text-xs font-medium text-[#a09d96] block mb-2">Auth Token</label>
              <input type="password" value={remoteHostToken} onChange={e => setRemoteHostToken(e.target.value)}
                placeholder="Token from team admin"
                className="w-full px-4 py-3 bg-[#1a1a18] border border-[rgba(250,249,245,0.07)] rounded-xl text-sm text-[#e8e4dc] focus:outline-none focus:border-[#C15F3C] transition-colors font-mono" />
            </div>
            <button onClick={handleConnectRemote} disabled={connectingRemote || !remoteHostUrl.trim() || !remoteHostToken.trim()}
              className="px-4 py-2.5 bg-[#C15F3C] hover:bg-[#A84E2F] text-white rounded-lg text-xs font-medium transition-colors disabled:opacity-50">
              {connectingRemote ? 'Connecting...' : 'Connect'}
            </button>
          </div>
        )}
      </div>

      {/* Settings Enforcement */}
      <div className="bg-[#1f1e1b] rounded-xl border border-[rgba(250,249,245,0.07)] p-6 space-y-4">
        <div>
          <h3 className="text-base font-medium text-[#faf9f5]">Settings Enforcement</h3>
          <p className="text-xs text-[#6c6a64] mt-1">Push configuration overrides to all team members.</p>
        </div>
        <div className="space-y-3">
          {[
            { id: 'force_local', label: 'Force Local-Only Mode', hint: 'Disable cloud provider API keys for all members' },
            { id: 'enforce_host', label: 'Enforce Model Host', hint: 'Force all members to use the shared model registry' },
            { id: 'disable_telemetry', label: 'Disable Telemetry', hint: 'Block all outbound telemetry and update checks' },
          ].map(item => (
            <label key={item.id} className="flex items-center gap-3 cursor-pointer">
              <input type="checkbox" disabled={!teamHostStatus.running}
                className="w-4 h-4 rounded border-gray-600 bg-[#1a1a18] text-[#C15F3C] focus:ring-[#C15F3C] disabled:opacity-50" />
              <div>
                <span className="text-xs text-[#e8e4dc]">{item.label}</span>
                <p className="text-[10px] text-[#6c6a64]">{item.hint}</p>
              </div>
            </label>
          ))}
        </div>
        <button disabled={!teamHostStatus.running}
          className="px-4 py-2.5 bg-[#C15F3C] hover:bg-[#A84E2F] text-white rounded-lg text-xs font-medium transition-colors disabled:opacity-50 disabled:cursor-not-allowed">
          Push Configuration
        </button>
        {!teamHostStatus.running && <p className="text-[11px] text-amber-400/80">Start the Team Host to enable enforcement.</p>}
      </div>

      {/* Usage Reporting */}
      <div className="bg-[#1f1e1b] rounded-xl border border-[rgba(250,249,245,0.07)] p-6">
        <h3 className="text-base font-medium text-[#faf9f5] mb-1">Usage Reporting API</h3>
        <p className="text-xs text-[#6c6a64] mb-3">IT can poll usage metrics without touching each machine.</p>
        <div className="bg-[#252320] rounded-xl border border-[rgba(250,249,245,0.07)] p-4">
          <p className="text-[11px] text-[#6c6a64]">Endpoint</p>
          <p className="text-sm font-mono text-[#e8e4dc] select-all mt-0.5">
            {teamHostStatus.running ? `GET http://HOST_LAN_IP:${teamHostStatus.port}/v1/usage` : 'Start server to see endpoint'}
          </p>
        </div>
      </div>
    </>
  );
}
