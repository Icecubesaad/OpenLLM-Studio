import { useState, useEffect } from 'react';
import { invoke } from '@tauri-apps/api/core';
import {
  connectTeamHost, disconnectTeamHost, isUsingRemoteHost,
  listSharedInferenceEndpoints, saveSharedInferenceEndpoint, deleteSharedInferenceEndpoint,
  pushTeamEnforcement,
} from '../../lib/tauri';
import type { SharedInferenceEndpoint, InferenceBackend } from '../../lib/types';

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

  // Enforcement policy
  const [enforceSharedModelHost, setEnforceSharedModelHost] = useState(false);
  const [forceLocalOnly, setForceLocalOnly] = useState(false);
  const [activeEndpointId, setActiveEndpointId] = useState<string>('');
  const [pushingPolicy, setPushingPolicy] = useState(false);

  // Remote host connection (for team members connecting to a host)
  const [remoteHostUrl, setRemoteHostUrl] = useState('');
  const [remoteHostToken, setRemoteHostToken] = useState('');
  const [connectingRemote, setConnectingRemote] = useState(false);
  const [usingRemote, setUsingRemote] = useState(false);

  // Shared inference endpoints
  const [endpoints, setEndpoints] = useState<SharedInferenceEndpoint[]>([]);
  const [loadingEndpoints, setLoadingEndpoints] = useState(false);
  const [showEndpointForm, setShowEndpointForm] = useState(false);
  const [savingEndpoint, setSavingEndpoint] = useState(false);
  const [formEndpoint, setFormEndpoint] = useState<SharedInferenceEndpoint>({
    id: '',
    backend: 'vllm',
    name: '',
    base_url: '',
    model: '',
    api_key: '',
    health_url: '',
    created_at: 0,
    updated_at: 0,
  });

  const loadEndpoints = async () => {
    setLoadingEndpoints(true);
    try {
      const list = await listSharedInferenceEndpoints();
      setEndpoints(list);
    } catch (e) {
      setError(String(e));
    } finally {
      setLoadingEndpoints(false);
    }
  };

  const resetEndpointForm = () => {
    setFormEndpoint({
      id: '',
      backend: 'vllm',
      name: '',
      base_url: '',
      model: '',
      api_key: '',
      health_url: '',
      created_at: 0,
      updated_at: 0,
    });
    setShowEndpointForm(false);
  };

  const handleEditEndpoint = (ep: SharedInferenceEndpoint) => {
    setFormEndpoint({ ...ep, api_key: ep.api_key ?? '', health_url: ep.health_url ?? '' });
    setShowEndpointForm(true);
    window.scrollTo({ top: document.body.scrollHeight, behavior: 'smooth' });
  };

  const handleSaveEndpoint = async () => {
    if (!formEndpoint.name.trim() || !formEndpoint.base_url.trim() || !formEndpoint.model.trim()) {
      setError('Name, base URL, and model are required');
      return;
    }
    setSavingEndpoint(true); setError(null);
    try {
      const now = Date.now();
      const payload: SharedInferenceEndpoint = {
        ...formEndpoint,
        id: formEndpoint.id || crypto.randomUUID(),
        created_at: formEndpoint.created_at || now,
        updated_at: now,
        api_key: formEndpoint.api_key?.trim() || undefined,
        health_url: formEndpoint.health_url?.trim() || undefined,
      };
      await saveSharedInferenceEndpoint(payload);
      await loadEndpoints();
      resetEndpointForm();
    } catch (e) {
      setError(String(e));
    } finally {
      setSavingEndpoint(false);
    }
  };

  const handleDeleteEndpoint = async (id: string) => {
    if (!confirm('Delete this shared inference endpoint?')) return;
    setError(null);
    try {
      await deleteSharedInferenceEndpoint(id);
      await loadEndpoints();
    } catch (e) {
      setError(String(e));
    }
  };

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

  useEffect(() => {
    if (endpoints.length > 0 && activeEndpointId) {
      const exists = endpoints.some(ep => ep.id === activeEndpointId);
      if (!exists) setActiveEndpointId('');
    }
  }, [endpoints, activeEndpointId]);

  // Load shared inference endpoints
  useEffect(() => {
    loadEndpoints();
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

  const handlePushPolicy = async () => {
    if (!teamHostStatus.running) return;
    setPushingPolicy(true); setError(null);
    try {
      const endpoint = activeEndpointId
        ? endpoints.find(ep => ep.id === activeEndpointId)
        : undefined;
      await pushTeamEnforcement({
        force_local_only: forceLocalOnly,
        enforce_shared_model_host: enforceSharedModelHost,
        shared_model_host_url: endpoint ? endpoint.base_url : undefined,
        allowed_models: undefined,
        blocked_cloud_providers: undefined,
        endpoint_id: activeEndpointId || undefined,
        endpoint: endpoint,
        updated_at: Date.now(),
      });
    } catch (e) {
      setError(String(e));
    } finally {
      setPushingPolicy(false);
    }
  };

  return (
    <>
      <div>
        <h2 className="font-display text-2xl tracking-display text-[#d6dfe9]">Host &amp; Enforcement</h2>
        <p className="text-sm text-[#8d9cac] mt-1">Team coordination server and policy enforcement across all seats.</p>
      </div>

      {/* Host Server */}
      <div className="bg-[#151e27] rounded-xl border border-[rgba(214,228,243,0.07)] p-6 space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <h3 className="text-base font-medium text-[#eef3f8]">Team Host Server</h3>
            <p className="text-xs text-[#627181] mt-1">A lightweight LAN server for sharing models and sessions with the team.</p>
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
              <><span className="inline-flex items-center gap-1.5 text-xs text-[#627181]"><span className="w-2 h-2 rounded-full bg-gray-500" />Stopped</span></>
            )}
          </div>
        </div>

        {!teamHostStatus.running && (
          <div className="flex items-end gap-3">
            <div>
              <label className="text-xs font-medium text-[#8d9cac] block mb-2">Port</label>
              <input type="number" value={port} onChange={e => setPort(parseInt(e.target.value) || 9876)} min={1024} max={65535}
                className="w-24 px-4 py-3 bg-[#101820] border border-[rgba(214,228,243,0.07)] rounded-xl text-sm text-[#d6dfe9] focus:outline-none focus:border-[#f7a41d] transition-colors font-mono" />
            </div>
            <button onClick={handleStart} disabled={starting}
              className="px-4 py-2.5 bg-[#f7a41d] hover:bg-[#e0920f] text-[#1b1203] rounded-lg text-xs font-medium transition-colors disabled:opacity-50">{starting ? 'Starting...' : 'Start Server'}</button>
          </div>
        )}

        {/* Auto-start toggle */}
        <label className="flex items-center gap-3 cursor-pointer">
          <input type="checkbox" checked={autoStart} onChange={handleToggleAutoStart}
            className="w-4 h-4 rounded border-gray-600 bg-[#101820] text-[#f7a41d] focus:ring-[#f7a41d]" />
          <div>
            <span className="text-xs text-[#d6dfe9]">Auto-start on app launch</span>
            <p className="text-[10px] text-[#627181]">The team host will start automatically when you open OpenLLM Studio.</p>
          </div>
        </label>

        {error && <div className="bg-red-900/10 border border-red-800/30 rounded-xl p-3"><p className="text-xs text-red-400">{error}</p></div>}

        {teamHostStatus.running && (
          <div className="space-y-3">
            <div className="bg-[#1c2733] rounded-xl border border-[rgba(214,228,243,0.07)] p-4 space-y-2">
              <div>
                <p className="text-[11px] text-[#627181]">Connection Address</p>
                <p className="text-sm font-mono text-[#d6dfe9] select-all">http://{window.location.hostname ?? 'localhost'}:{teamHostStatus.port}</p>
              </div>
              {token && (
                <div>
                  <p className="text-[11px] text-[#627181]">Auth Token</p>
                  <p className="text-sm font-mono text-amber-400 select-all break-all">{token}</p>
                  <p className="text-[10px] text-[#627181] mt-1">Share this with team members. They enter it in Settings → Team Connection.</p>
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Connect to Team Host (for team members) */}
      <div className="bg-[#151e27] rounded-xl border border-[rgba(214,228,243,0.07)] p-6 space-y-4">
        <div>
          <h3 className="text-base font-medium text-[#eef3f8]">Connect to Team Host</h3>
          <p className="text-xs text-[#627181] mt-1">Route inference to your team's shared model host.</p>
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
              <label className="text-xs font-medium text-[#8d9cac] block mb-2">Host URL</label>
              <input type="text" value={remoteHostUrl} onChange={e => setRemoteHostUrl(e.target.value)}
                placeholder="http://192.168.1.50:9876"
                className="w-full px-4 py-3 bg-[#101820] border border-[rgba(214,228,243,0.07)] rounded-xl text-sm text-[#d6dfe9] focus:outline-none focus:border-[#f7a41d] transition-colors font-mono" />
            </div>
            <div>
              <label className="text-xs font-medium text-[#8d9cac] block mb-2">Auth Token</label>
              <input type="password" value={remoteHostToken} onChange={e => setRemoteHostToken(e.target.value)}
                placeholder="Token from team admin"
                className="w-full px-4 py-3 bg-[#101820] border border-[rgba(214,228,243,0.07)] rounded-xl text-sm text-[#d6dfe9] focus:outline-none focus:border-[#f7a41d] transition-colors font-mono" />
            </div>
            <button onClick={handleConnectRemote} disabled={connectingRemote || !remoteHostUrl.trim() || !remoteHostToken.trim()}
              className="px-4 py-2.5 bg-[#f7a41d] hover:bg-[#e0920f] text-[#1b1203] rounded-lg text-xs font-medium transition-colors disabled:opacity-50">
              {connectingRemote ? 'Connecting...' : 'Connect'}
            </button>
          </div>
        )}
      </div>

      {/* Shared Inference Endpoints */}
      <div className="bg-[#151e27] rounded-xl border border-[rgba(214,228,243,0.07)] p-6 space-y-4">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h3 className="text-base font-medium text-[#eef3f8]">Shared Inference Endpoints</h3>
            <p className="text-xs text-[#627181] mt-1">vLLM, SGLang, and llama.cpp servers available to every team seat.</p>
          </div>
          <button onClick={() => setShowEndpointForm(s => !s)}
            className="px-4 py-2.5 bg-[#f7a41d] hover:bg-[#e0920f] text-[#1b1203] rounded-lg text-xs font-medium transition-colors">
            {showEndpointForm ? 'Cancel' : 'Add Endpoint'}
          </button>
        </div>

        <p className="text-[11px] text-[#8d9cac]">
          When a shared model host is enforced, clients will route inference to the selected endpoint.
        </p>

        {showEndpointForm && (
          <div className="bg-[#1c2733] rounded-xl border border-[rgba(214,228,243,0.07)] p-4 space-y-3">
            <div>
              <label className="text-xs font-medium text-[#8d9cac] block mb-2">Name</label>
              <input type="text" value={formEndpoint.name} placeholder="GPU-1 vLLM"
                onChange={e => setFormEndpoint(f => ({ ...f, name: e.target.value }))}
                className="w-full px-4 py-3 bg-[#101820] border border-[rgba(214,228,243,0.07)] rounded-xl text-sm text-[#d6dfe9] focus:outline-none focus:border-[#f7a41d] transition-colors" />
            </div>
            <div>
              <label className="text-xs font-medium text-[#8d9cac] block mb-2">Backend</label>
              <select value={formEndpoint.backend}
                onChange={e => setFormEndpoint(f => ({ ...f, backend: e.target.value as InferenceBackend }))}
                className="w-full px-4 py-3 bg-[#101820] border border-[rgba(214,228,243,0.07)] rounded-xl text-sm text-[#d6dfe9] focus:outline-none focus:border-[#f7a41d] transition-colors">
                <option value="llama_cpp">llama.cpp</option>
                <option value="vllm">vLLM</option>
                <option value="sglang">SGLang</option>
              </select>
            </div>
            <div>
              <label className="text-xs font-medium text-[#8d9cac] block mb-2">Base URL</label>
              <input type="text" value={formEndpoint.base_url} placeholder="http://gpu-1:8000/v1"
                onChange={e => setFormEndpoint(f => ({ ...f, base_url: e.target.value }))}
                className="w-full px-4 py-3 bg-[#101820] border border-[rgba(214,228,243,0.07)] rounded-xl text-sm text-[#d6dfe9] focus:outline-none focus:border-[#f7a41d] transition-colors font-mono" />
            </div>
            <div>
              <label className="text-xs font-medium text-[#8d9cac] block mb-2">Model</label>
              <input type="text" value={formEndpoint.model} placeholder="Qwen/Qwen2.5-7B-Instruct"
                onChange={e => setFormEndpoint(f => ({ ...f, model: e.target.value }))}
                className="w-full px-4 py-3 bg-[#101820] border border-[rgba(214,228,243,0.07)] rounded-xl text-sm text-[#d6dfe9] focus:outline-none focus:border-[#f7a41d] transition-colors" />
            </div>
            <div>
              <label className="text-xs font-medium text-[#8d9cac] block mb-2">API Key <span className="text-[#627181] font-normal">(optional)</span></label>
              <input type="password" value={formEndpoint.api_key}
                placeholder="Leave blank for no authentication"
                onChange={e => setFormEndpoint(f => ({ ...f, api_key: e.target.value }))}
                className="w-full px-4 py-3 bg-[#101820] border border-[rgba(214,228,243,0.07)] rounded-xl text-sm text-[#d6dfe9] focus:outline-none focus:border-[#f7a41d] transition-colors font-mono" />
            </div>
            <div>
              <label className="text-xs font-medium text-[#8d9cac] block mb-2">Health URL <span className="text-[#627181] font-normal">(optional)</span></label>
              <input type="text" value={formEndpoint.health_url} placeholder="<base_url>/models"
                onChange={e => setFormEndpoint(f => ({ ...f, health_url: e.target.value }))}
                className="w-full px-4 py-3 bg-[#101820] border border-[rgba(214,228,243,0.07)] rounded-xl text-sm text-[#d6dfe9] focus:outline-none focus:border-[#f7a41d] transition-colors font-mono" />
            </div>
            <div className="flex items-center gap-3 pt-1">
              <button onClick={handleSaveEndpoint} disabled={savingEndpoint}
                className="px-4 py-2.5 bg-[#f7a41d] hover:bg-[#e0920f] text-[#1b1203] rounded-lg text-xs font-medium transition-colors disabled:opacity-50">
                {savingEndpoint ? 'Saving...' : (formEndpoint.id ? 'Update Endpoint' : 'Save Endpoint')}
              </button>
              <button onClick={resetEndpointForm}
                className="px-4 py-2.5 bg-[#101820] hover:bg-[#1c2733] text-[#8d9cac] border border-[rgba(214,228,243,0.07)] rounded-lg text-xs font-medium transition-colors">
                Cancel
              </button>
            </div>
          </div>
        )}

        {loadingEndpoints ? (
          <p className="text-xs text-[#627181]">Loading endpoints...</p>
        ) : endpoints.length === 0 ? (
          <p className="text-xs text-[#627181]">No shared inference endpoints configured yet.</p>
        ) : (
          <div className="space-y-2">
            {endpoints.map(ep => (
              <div key={ep.id} className="flex items-center justify-between gap-4 bg-[#1c2733] rounded-xl border border-[rgba(214,228,243,0.07)] p-4">
                <div className="min-w-0 space-y-1">
                  <div className="flex items-center gap-2">
                    <p className="text-sm font-medium text-[#d6dfe9] truncate">{ep.name}</p>
                    <span className={`inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-medium uppercase tracking-wide ${
                      ep.backend === 'vllm' ? 'bg-purple-900/30 text-purple-300 border border-purple-800/30' :
                      ep.backend === 'sglang' ? 'bg-blue-900/30 text-blue-300 border border-blue-800/30' :
                      'bg-emerald-900/30 text-emerald-300 border border-emerald-800/30'
                    }`}>
                      {ep.backend === 'llama_cpp' ? 'llama.cpp' : ep.backend}
                    </span>
                  </div>
                  <p className="text-xs text-[#8d9cac] font-mono truncate">{ep.base_url}</p>
                  <p className="text-[11px] text-[#627181] truncate">Model: {ep.model}</p>
                  {ep.health_url && <p className="text-[10px] text-[#627181] font-mono truncate">Health: {ep.health_url}</p>}
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button onClick={() => handleEditEndpoint(ep)}
                    className="px-3 py-2 bg-[#101820] hover:bg-[#2a2926] text-[#8d9cac] border border-[rgba(214,228,243,0.07)] rounded-lg text-xs font-medium transition-colors">
                    Edit
                  </button>
                  <button onClick={() => handleDeleteEndpoint(ep.id)}
                    className="px-3 py-2 bg-red-900/20 hover:bg-red-900/30 text-red-400 border border-red-800/30 rounded-lg text-xs font-medium transition-colors">
                    Delete
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Enforcement Policy */}
      <div className="bg-[#151e27] rounded-xl border border-[rgba(214,228,243,0.07)] p-6 space-y-4">
        <div>
          <h3 className="text-base font-medium text-[#eef3f8]">Enforcement Policy</h3>
          <p className="text-xs text-[#627181] mt-1">Push configuration overrides to all team members.</p>
        </div>
        <div className="space-y-3">
          <label className="flex items-center gap-3 cursor-pointer">
            <input type="checkbox" disabled={!teamHostStatus.running}
              checked={enforceSharedModelHost}
              onChange={e => setEnforceSharedModelHost(e.target.checked)}
              className="w-4 h-4 rounded border-gray-600 bg-[#101820] text-[#f7a41d] focus:ring-[#f7a41d] disabled:opacity-50" />
            <div>
              <span className="text-xs text-[#d6dfe9]">Enforce shared model host</span>
              <p className="text-[10px] text-[#627181]">Force all members to use the selected shared inference endpoint.</p>
            </div>
          </label>
          <label className="flex items-center gap-3 cursor-pointer">
            <input type="checkbox" disabled={!teamHostStatus.running}
              checked={forceLocalOnly}
              onChange={e => setForceLocalOnly(e.target.checked)}
              className="w-4 h-4 rounded border-gray-600 bg-[#101820] text-[#f7a41d] focus:ring-[#f7a41d] disabled:opacity-50" />
            <div>
              <span className="text-xs text-[#d6dfe9]">Force local-only mode</span>
              <p className="text-[10px] text-[#627181]">Disable cloud provider API keys for all members.</p>
            </div>
          </label>
        </div>
        <div>
          <label className="text-xs font-medium text-[#8d9cac] block mb-2">Active shared endpoint</label>
          <select value={activeEndpointId}
            onChange={e => setActiveEndpointId(e.target.value)}
            disabled={!teamHostStatus.running || endpoints.length === 0}
            className="w-full px-4 py-3 bg-[#101820] border border-[rgba(214,228,243,0.07)] rounded-xl text-sm text-[#d6dfe9] focus:outline-none focus:border-[#f7a41d] transition-colors disabled:opacity-50">
            <option value="">{endpoints.length === 0 ? 'No endpoints configured' : 'Select an endpoint'}</option>
            {endpoints.map(ep => (
              <option key={ep.id} value={ep.id}>{ep.name} ({ep.backend === 'llama_cpp' ? 'llama.cpp' : ep.backend})</option>
            ))}
          </select>
        </div>
        <button onClick={handlePushPolicy} disabled={!teamHostStatus.running || pushingPolicy}
          className="px-4 py-2.5 bg-[#f7a41d] hover:bg-[#e0920f] text-[#1b1203] rounded-lg text-xs font-medium transition-colors disabled:opacity-50 disabled:cursor-not-allowed">
          {pushingPolicy ? 'Pushing...' : 'Push Policy'}
        </button>
        {!teamHostStatus.running && <p className="text-[11px] text-amber-400/80">Start the Team Host to enable enforcement.</p>}
      </div>

      {/* Usage Reporting */}
      <div className="bg-[#151e27] rounded-xl border border-[rgba(214,228,243,0.07)] p-6">
        <h3 className="text-base font-medium text-[#eef3f8] mb-1">Usage Reporting API</h3>
        <p className="text-xs text-[#627181] mb-3">IT can poll usage metrics without touching each machine.</p>
        <div className="bg-[#1c2733] rounded-xl border border-[rgba(214,228,243,0.07)] p-4">
          <p className="text-[11px] text-[#627181]">Endpoint</p>
          <p className="text-sm font-mono text-[#d6dfe9] select-all mt-0.5">
            {teamHostStatus.running ? `GET http://HOST_LAN_IP:${teamHostStatus.port}/v1/usage` : 'Start server to see endpoint'}
          </p>
        </div>
      </div>
    </>
  );
}
