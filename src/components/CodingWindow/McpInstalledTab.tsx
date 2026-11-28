import { useState, useEffect, useCallback, useMemo } from 'react';
import {
  mcpListServers,
  mcpStartAll,
  mcpStartServer,
  mcpStopServer,
  mcpTestConnection,
  mcpListTools,
  mcpGetConfig,
  mcpGetProjectOverrides,
  mcpImportFromClaudeCursor,
  mcpSaveConfig,
  mcpEncryptSecret,
  openFileDialog,
  getTelemetryOptIn,
  setTelemetryOptIn,
} from '../../lib/coding/tauri';
import type { McpServerStatus, McpDiscoveredTool, McpConfigServer } from '../../lib/coding/tauri';
import type { McpMarketplaceEnvVar } from '../../lib/coding/mcpMarketplace';
import {
  McpServerForm,
  buildMcpConfigEntry,
  configEntryToFormValues,
  type McpServerFormValues,
} from './McpServerForm';

export interface McpInstalledTabProps {
  pendingPrefill?: {
    values: Partial<McpServerFormValues>;
    envSchema?: McpMarketplaceEnvVar[];
    autoName?: string;
    marketplaceId?: string;
  } | null;
  onPrefillConsumed?: () => void;
  onShowToast?: (kind: 'info' | 'error', message: string) => void;
  onConfigChanged?: () => void;
  workspaceRoot?: string;
}

type FormState =
  | { kind: 'closed' }
  | { kind: 'add'; initial: Partial<McpServerFormValues>; envSchema?: McpMarketplaceEnvVar[]; marketplaceId?: string }
  | { kind: 'edit'; index: number; name: string };

export function McpInstalledTab({
  pendingPrefill,
  onPrefillConsumed,
  onShowToast,
  onConfigChanged,
  workspaceRoot,
}: McpInstalledTabProps) {
  const [servers, setServers] = useState<McpServerStatus[]>([]);
  const [tools, setTools] = useState<McpDiscoveredTool[]>([]);
  const [configServers, setConfigServers] = useState<McpConfigServer[]>([]);
  const [projectNames, setProjectNames] = useState<Set<string>>(new Set());
  const [form, setForm] = useState<FormState>({ kind: 'closed' });
  const [isLoading, setIsLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [infoMsg, setInfoMsg] = useState<string | null>(null);
  const [busyServer, setBusyServer] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setIsLoading(true);
    setErrorMsg(null);
    if (!workspaceRoot) {
      setServers([]);
      setTools([]);
      setConfigServers([]);
      setProjectNames(new Set());
      setErrorMsg('Open a workspace to manage MCP servers.');
      setIsLoading(false);
      return;
    }
    try {
      const [status, cfg, discovered, projectOverrides] = await Promise.all([
        mcpListServers(workspaceRoot),
        mcpGetConfig(workspaceRoot),
        mcpListTools(workspaceRoot),
        mcpGetProjectOverrides(workspaceRoot),
      ]);
      setServers(status);
      setConfigServers((cfg?.servers || []) as McpConfigServer[]);
      setTools(discovered);
      setProjectNames(new Set(projectOverrides));
    } catch (err) {
      setErrorMsg(String(err));
    } finally {
      setIsLoading(false);
    }
  }, [workspaceRoot]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  // If marketplace install is requested, open the form pre-filled — but only
  // if no edit is in progress (don't trample an in-progress form).
  useEffect(() => {
    if (!pendingPrefill) return;
    setForm((prev) => {
      if (prev.kind !== 'closed') return prev;
      return {
        kind: 'add',
        initial: pendingPrefill.values,
        envSchema: pendingPrefill.envSchema,
        marketplaceId: pendingPrefill.marketplaceId,
      };
    });
    onPrefillConsumed?.();
  }, [pendingPrefill, onPrefillConsumed]);

  const startAll = useCallback(async () => {
    setErrorMsg(null);
    setInfoMsg(null);
    try {
      if (!workspaceRoot) throw new Error('Open a workspace before starting MCP servers.');
      const result = await mcpStartAll(workspaceRoot);
      const parts: string[] = [];
      if (result.started.length > 0) {
        parts.push(`Started ${result.started.length} server${result.started.length === 1 ? '' : 's'}`);
      }
      if (result.failed.length > 0) {
        const failNames = result.failed.map((f) => `${f.name}: ${f.error}`).join(', ');
        parts.push(`Failed: ${failNames}`);
        setErrorMsg(failNames);
      }
      const msg = parts.join(', ') || 'No servers configured.';
      setInfoMsg(msg);
      onShowToast?.(result.failed.length > 0 ? 'error' : 'info', msg);
      await refresh();
    } catch (err) {
      const msg = String(err);
      setErrorMsg(msg);
      onShowToast?.('error', msg);
    }
  }, [refresh, onShowToast, workspaceRoot]);

  const stopOne = useCallback(async (name: string) => {
    setBusyServer(name);
    setErrorMsg(null);
    setInfoMsg(null);
    try {
      if (!workspaceRoot) throw new Error('Open a workspace before stopping MCP servers.');
      await mcpStopServer(name, workspaceRoot);
      setInfoMsg(`Stopped ${name}`);
      onShowToast?.('info', `Stopped ${name}`);
      await refresh();
    } catch (err) {
      const msg = String(err);
      setErrorMsg(msg);
      onShowToast?.('error', msg);
    } finally {
      setBusyServer(null);
    }
  }, [refresh, onShowToast, workspaceRoot]);

  const startOne = useCallback(async (name: string) => {
    setBusyServer(name);
    setErrorMsg(null);
    setInfoMsg(null);
    try {
      if (!workspaceRoot) throw new Error('Open a workspace before starting MCP servers.');
      await mcpStartServer(name, workspaceRoot);
      setInfoMsg(`Started ${name}`);
      onShowToast?.('info', `Started ${name}`);
      await refresh();
    } catch (err) {
      const msg = String(err);
      setErrorMsg(msg);
      onShowToast?.('error', msg);
    } finally {
      setBusyServer(null);
    }
  }, [refresh, onShowToast, workspaceRoot]);

  const testOne = useCallback(async (name: string) => {
    setBusyServer(name);
    setErrorMsg(null);
    setInfoMsg(null);
    try {
      if (!workspaceRoot) throw new Error('Open a workspace before testing MCP servers.');
      await mcpTestConnection(name, workspaceRoot);
      setInfoMsg(`Connection OK: ${name}`);
      onShowToast?.('info', `Connection OK: ${name}`);
    } catch (err) {
      const msg = String(err);
      setErrorMsg(`Test failed (${name}): ${msg}`);
      onShowToast?.('error', `Test failed (${name})`);
    } finally {
      await refresh();
      setBusyServer(null);
    }
  }, [refresh, onShowToast, workspaceRoot]);

  const beginAdd = () => {
    setForm({ kind: 'add', initial: {} });
    setErrorMsg(null);
    setInfoMsg(null);
  };

  const beginEdit = (idx: number) => {
    const entry = configServers[idx];
    setForm({
      kind: 'edit',
      index: idx,
      name: entry.name,
    });
    setErrorMsg(null);
    setInfoMsg(null);
  };

  const cancelForm = () => {
    setForm({ kind: 'closed' });
  };

  const submitForm = useCallback(
    async (values: McpServerFormValues): Promise<string | null> => {
      if (!workspaceRoot) return 'Open a workspace before saving MCP configuration.';
      const marketplaceId = form.kind === 'add' ? form.marketplaceId : undefined;
      const entry = buildMcpConfigEntry(values, marketplaceId);
      // M3.1: encrypt any env value flagged secret by the marketplace schema
      // before persisting, so secrets are stored encrypted-at-rest.
      if (form.kind === 'add' && form.envSchema?.length) {
        const secretKeys = new Set(
          form.envSchema.filter((e) => e.secret).map((e) => e.key),
        );
        const encryptedEnv: Record<string, string> = { ...entry.env };
        for (const key of Object.keys(encryptedEnv)) {
          if (secretKeys.has(key) && !encryptedEnv[key].startsWith('__OPENLLM_ENC__:')) {
            try {
              encryptedEnv[key] = await mcpEncryptSecret(encryptedEnv[key]);
            } catch {
              // Leave plaintext if encryption unavailable; non-fatal.
            }
          }
        }
        entry.env = encryptedEnv;
      }
      let next: McpConfigServer[];
      if (form.kind === 'edit') {
        next = configServers.map((s, i) => (i === form.index ? entry : s));
      } else {
        next = [...configServers, entry];
      }
      try {
        await mcpSaveConfig({ servers: next }, workspaceRoot);
        setInfoMsg(form.kind === 'edit' ? 'Saved.' : `Installed ${entry.name}.`);
        setForm({ kind: 'closed' });
        onConfigChanged?.();
        await refresh();
        if (form.kind === 'add') {
          try {
            const result = await mcpStartAll(workspaceRoot);
            const msg = result.failed.length > 0
              ? `Installed ${entry.name}: ${result.started.length} started, ${result.failed.length} failed`
              : `Installed ${entry.name} and started successfully`;
            onShowToast?.(result.failed.length > 0 ? 'error' : 'info', msg);
          } catch (err) {
            const msg = `Installed ${entry.name} but failed to start: ${String(err)}`;
            onShowToast?.('error', msg);
          }
          await refresh();
        }
        return null;
      } catch (err) {
        return String(err);
      }
    },
    [form, configServers, refresh, onShowToast, onConfigChanged, workspaceRoot],
  );

  const deleteEditing = useCallback(async (): Promise<string | null> => {
    if (form.kind !== 'edit') return null;
    if (!workspaceRoot) return 'Open a workspace before saving MCP configuration.';
    const next = configServers.filter((_, i) => i !== form.index);
    try {
      await mcpSaveConfig({ servers: next }, workspaceRoot);
      setInfoMsg('Deleted.');
      setForm({ kind: 'closed' });
      onConfigChanged?.();
      await refresh();
      return null;
    } catch (err) {
      return String(err);
    }
  }, [form, configServers, refresh, onConfigChanged, workspaceRoot]);

  const importFromClaudeCursor = useCallback(async () => {
    try {
      const path = await openFileDialog();
      if (!path) return; // user cancelled
      if (!workspaceRoot) {
        throw new Error('Open a workspace before importing MCP configuration.');
      }
      const imported = await mcpImportFromClaudeCursor(path, workspaceRoot);
      if (imported.length === 0) {
        onShowToast?.('info', 'No MCP servers found in that file.');
      } else {
        onShowToast?.('info', `Imported ${imported.length} MCP server(s): ${imported.join(', ')}`);
      }
      onConfigChanged?.();
      await refresh();
    } catch (err) {
      onShowToast?.('error', `Import failed: ${String(err)}`);
    }
  }, [refresh, onConfigChanged, onShowToast, workspaceRoot]);

  const [telemetryOn, setTelemetryOn] = useState(false);
  useEffect(() => {
    let cancelled = false;
    getTelemetryOptIn().then((v) => { if (!cancelled) setTelemetryOn(v); }).catch(() => {});
    return () => { cancelled = true; };
  }, []);
  const toggleTelemetry = useCallback(async () => {
    const next = !telemetryOn;
    setTelemetryOn(next);
    try { await setTelemetryOptIn(next); } catch { /* non-fatal */ }
  }, [telemetryOn]);

  const statusByName = useMemo(() => new Map(servers.map((s) => [s.name, s])), [servers]);
  const toolsByServer = useMemo(() => tools.reduce<Record<string, McpDiscoveredTool[]>>((acc, t) => {
    (acc[t.server_name] ||= []).push(t);
    return acc;
  }, {}), [tools]);

  return (
    <div className="flex flex-col h-full bg-transparent overflow-hidden">
      {/* Header */}
      <div className="px-4 py-3 flex items-center justify-between flex-shrink-0">
        <h2 className="text-[13px] font-semibold text-ink-soft tracking-wide">Configured servers</h2>
        <div className="flex items-center gap-3">
          <button
            onClick={toggleTelemetry}
            className="click-scale flex items-center gap-1.5 text-[11px] text-ink-muted hover:text-white transition-colors motion-reduce:transition-none"
            title="Opt-in: count MCP server start success/failure locally (no payloads, no network)"
            aria-label="Toggle MCP telemetry"
          >
            <span className={`w-3.5 h-3.5 rounded-full border flex items-center justify-center ${telemetryOn ? 'bg-ink-soft border-ink-soft' : 'border-ink-muted bg-transparent'}`}>
              {telemetryOn && <span className="w-1.5 h-1.5 rounded-full bg-white" />}
            </span>
            Telemetry
          </button>
          <div className="flex items-center gap-0.5">
          <button
            onClick={refresh}
            className="click-scale p-1.5 rounded-lg text-ink-muted hover:text-white hover:bg-canvas-raised transition-colors motion-reduce:transition-none"
            title="Refresh status"
            aria-label="Refresh status"
            disabled={isLoading}
          >
            <svg
              className={`w-[15px] h-[15px] ${isLoading ? 'animate-spin' : ''}`}
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <polyline points="23 4 23 10 17 10" />
              <path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10" />
            </svg>
          </button>
          <button
            onClick={importFromClaudeCursor}
            className="click-scale p-1.5 rounded-lg text-ink-muted hover:text-white hover:bg-canvas-raised transition-colors motion-reduce:transition-none"
            title="Import MCP servers from a Claude Desktop / Cursor mcp.json"
            aria-label="Import from Claude/Cursor"
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
              <polyline points="7 10 12 15 17 10" />
              <line x1="12" y1="15" x2="12" y2="3" />
            </svg>
          </button>
          <button
            onClick={startAll}
            className="click-scale p-1.5 rounded-lg text-ink-muted hover:text-white hover:bg-canvas-raised transition-colors motion-reduce:transition-none"
            title="Start all servers"
            aria-label="Start all servers"
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <polygon points="5 3 19 12 5 21 5 3" />
            </svg>
          </button>
          <button
            onClick={beginAdd}
            className="click-scale p-1.5 rounded-lg text-ink-muted hover:text-white hover:bg-canvas-raised transition-colors motion-reduce:transition-none"
            title="Add server manually"
            aria-label="Add server manually"
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <line x1="12" y1="5" x2="12" y2="19" />
              <line x1="5" y1="12" x2="19" y2="12" />
            </svg>
          </button>
        </div>
      </div>
      </div>

      {/* Status banners */}
      {errorMsg && (
        <div className="mx-3 mb-2 px-3 py-2 rounded-md bg-coral-tint border border-coral-strong text-[11px] text-coral font-mono break-all">
          {errorMsg}
        </div>
      )}
      {infoMsg && (
        <div className="mx-3 mb-2 px-3 py-2 rounded-md bg-[rgba(184, 184, 184,0.10)] border border-[rgba(184, 184, 184,0.3)] text-[11px] text-signal font-mono">
          {infoMsg}
        </div>
      )}

      {/* Form (add/edit) */}
      {form.kind !== 'closed' && (
        <div className="relative flex-1 min-h-0">
          <McpServerForm
            initialValues={
              form.kind === 'edit'
                ? configEntryToFormValues(configServers[form.index])
                : form.initial
            }
            envSchema={form.kind === 'add' ? form.envSchema : undefined}
            existingNames={configServers.map((s) => s.name)}
            editingName={form.kind === 'edit' ? form.name : null}
            onSubmit={submitForm}
            onCancel={cancelForm}
            onDelete={form.kind === 'edit' ? deleteEditing : undefined}
          />
        </div>
      )}

      {/* Server list */}
      {form.kind === 'closed' && (
      <div className="flex-1 overflow-y-auto py-1">
        {configServers.length === 0 && form.kind === 'closed' && !isLoading && (
          <div className="px-4 py-10 text-center text-ink-muted text-xs leading-relaxed">
            No MCP servers configured.<br />
            <span className="text-ink-muted">
              Switch to the <span className="text-coral">Discover</span> tab to install from the
              marketplace, or click <span className="text-coral">+</span> to add one manually.
            </span>
          </div>
        )}
        {configServers.map((cfg, idx) => {
          const status = statusByName.get(cfg.name);
          const running = status?.running ?? false;
          const serverTools = toolsByServer[cfg.name] || [];
          const errorText = status?.error || null;
          return (
            <div
              key={cfg.name + idx}
              className="px-3 py-2 mb-1 mx-1 rounded-md hover:bg-canvas-surface transition-colors"
            >
              <div className="flex items-center gap-2">
                <span
                  className={`w-1.5 h-1.5 rounded-full flex-shrink-0 ${
                    running ? 'bg-ink-muted' : errorText ? 'bg-coral' : 'bg-ink-muted'
                  }`}
                  role="img"
                  aria-label={running ? 'Running' : errorText ? 'Error' : 'Stopped'}
                />
                <div className="flex-1 min-w-0">
                  <div className="text-[12px] text-ink-soft truncate font-medium flex items-center gap-1.5">
                    {cfg.name}
                    {projectNames.has(cfg.name) && (
                      <span
                        className="px-1.5 py-0.5 rounded text-[11px] font-mono bg-canvas-hairline text-ink-muted border border-canvas-hairline-strong"
                        title="Defined in this project's .openllm/mcp.json (overrides user config)"
                      >
                        project
                      </span>
                    )}
                  </div>
                  <div className="text-[10px] text-ink-muted font-mono truncate">
                    {cfg.transport} ·{' '}
                    {cfg.transport === 'stdio'
                      ? `${cfg.command} ${(cfg.args || []).join(' ')}`.trim()
                      : cfg.url}
                  </div>
                </div>
                <button
                  onClick={() => testOne(cfg.name)}
                  disabled={busyServer === cfg.name}
                  className="click-scale p-1 rounded text-ink-muted hover:text-ink-muted transition-colors disabled:opacity-40"
                  title="Test connection"
                  aria-label={`Test ${cfg.name}`}
                >
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14" />
                    <polyline points="22 4 12 14.01 9 11.01" />
                  </svg>
                </button>
                <button
                  onClick={() => beginEdit(idx)}
                  className="click-scale p-1 rounded text-ink-muted hover:text-white transition-colors"
                  title="Edit"
                  aria-label={`Edit ${cfg.name}`}
                >
                  <svg
                    width="13"
                    height="13"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" />
                    <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z" />
                  </svg>
                </button>
                {running ? (
                  <button
                    onClick={() => stopOne(cfg.name)}
                    disabled={busyServer === cfg.name}
                    className="click-scale p-1 rounded text-ink-muted hover:text-coral transition-colors disabled:opacity-40"
                    title="Stop"
                    aria-label={`Stop ${cfg.name}`}
                  >
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                      <rect x="6" y="6" width="12" height="12" rx="1" />
                    </svg>
                  </button>
                ) : (
                  <button
                    onClick={() => startOne(cfg.name)}
                    disabled={busyServer === cfg.name}
                    className="click-scale p-1 rounded text-ink-muted hover:text-ink-muted transition-colors disabled:opacity-40"
                    title="Start"
                    aria-label={`Start ${cfg.name}`}
                  >
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                      <polygon points="6 4 20 12 6 20 6 4" />
                    </svg>
                  </button>
                )}
              </div>
              {errorText && (
                <div className="mt-1 ml-3.5 text-[10px] text-coral font-mono break-all">
                  {errorText}
                </div>
              )}
              {status?.last_log && status.last_log.trim().length > 0 && (
                <details className="mt-1 ml-3.5 group">
                  <summary className="cursor-pointer text-[10px] text-ink-muted hover:text-ink-muted select-none">
                    Server log
                  </summary>
                  <pre className="mt-1 max-h-40 overflow-auto rounded bg-canvas-inset border border-canvas-hairline p-2 text-[10px] text-ink-dim font-mono whitespace-pre-wrap break-all">
{status.last_log}
                  </pre>
                </details>
              )}
              {running && serverTools.length > 0 && (
                <div className="mt-1.5 ml-3.5 flex flex-wrap gap-1">
                  {serverTools.map((t) => (
                    <span
                      key={t.namespaced_name}
                      className="px-1.5 py-0.5 bg-canvas-elevated text-ink-muted rounded text-[10px] font-mono"
                      title={t.description}
                    >
                      {t.tool_name}
                    </span>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>
      )}
    </div>
  );
}
