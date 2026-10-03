import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  mcpListServers,
  mcpListTools,
  mcpStartServer,
  mcpStopServer,
  type McpServerStatus,
  type McpDiscoveredTool,
} from '../../lib/coding/tauri';

export interface McpPanelProps {
  /** Opens the full MCP page (marketplace + config) for anything this panel can't do. */
  onOpenMcpPage?: () => void;
  /** Bumped by the parent to force a refresh (e.g. after installing a server). */
  refreshKey?: number;
  workspaceRoot?: string;
}

/**
 * MCP inspector panel.
 *
 * MCP is a headline feature and the agent calls MCP tools under the
 * `mcp_<server>__<tool>` namespace, but the right sidebar had no MCP surface at
 * all — the only entry point was a separate full-page overlay. This panel makes
 * the agent's MCP capability visible where the rest of its environment lives:
 * which servers are up, how many tools each exposes, and the exact namespaced
 * tool names the agent can call.
 */
export function McpPanel({ onOpenMcpPage, refreshKey, workspaceRoot }: McpPanelProps) {
  const [servers, setServers] = useState<McpServerStatus[]>([]);
  const [tools, setTools] = useState<McpDiscoveredTool[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyServer, setBusyServer] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    if (!workspaceRoot) {
      setServers([]);
      setTools([]);
      setError('Open a workspace to use MCP.');
      setLoading(false);
      return;
    }
    try {
      const list = await mcpListServers(workspaceRoot);
      setServers(list);
      // Tool discovery only works for running servers and is best-effort:
      // never fail the whole panel because one server is misbehaving.
      try {
        setTools(await mcpListTools(workspaceRoot));
      } catch {
        setTools([]);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setServers([]);
    } finally {
      setLoading(false);
    }
  }, [workspaceRoot]);

  useEffect(() => {
    void load();
  }, [load, refreshKey]);

  const toolsByServer = useMemo(() => {
    const map = new Map<string, McpDiscoveredTool[]>();
    for (const t of tools) {
      const arr = map.get(t.server_name) ?? [];
      arr.push(t);
      map.set(t.server_name, arr);
    }
    return map;
  }, [tools]);

  const runningCount = servers.filter((s) => s.running).length;
  const failedCount = servers.filter((s) => !s.running && s.error).length;

  const toggle = (name: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  };

  const handleToggleServer = async (server: McpServerStatus) => {
    setBusyServer(server.name);
    setError(null);
    try {
      if (!workspaceRoot) throw new Error('Open a workspace to manage MCP servers.');
      if (server.running) await mcpStopServer(server.name, workspaceRoot);
      else await mcpStartServer(server.name, workspaceRoot);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyServer(null);
    }
  };

  return (
    <div className="h-full flex flex-col overflow-hidden min-w-0 bg-[#090e14]">
      {/* Header — normalized 40px inspector sub-panel header */}
      <div className="flex-shrink-0 flex items-center gap-2 px-3 h-10 border-b border-[rgba(214,228,243,0.06)] min-w-0">
        <McpIcon className="w-4 h-4 text-[#f7a41d] flex-shrink-0" />
        <h2 className="text-[12px] font-medium text-[#d6dfe9] flex-shrink-0">MCP</h2>
        {runningCount > 0 && (
          <span className="flex items-center gap-1 text-[11px] text-[#8d9cac] min-w-0">
            <span className="w-1.5 h-1.5 rounded-full bg-[#8d9cac] flex-shrink-0" />
            <span className="truncate">{runningCount} running</span>
          </span>
        )}
        {failedCount > 0 && (
          <span className="text-[11px] text-[#E07070] flex-shrink-0">{failedCount} failed</span>
        )}
        <div className="flex-1" />
        <button
          type="button"
          onClick={() => void load()}
          aria-label="Refresh MCP servers"
          title="Refresh"
          className="p-1 rounded-md text-[#8d9cac] hover:text-[#eef3f8] hover:bg-[rgba(214,228,243,0.06)] transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#f7a41d]"
        >
          <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.75} aria-hidden="true">
            <path strokeLinecap="round" strokeLinejoin="round" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
          </svg>
        </button>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto p-2 space-y-1.5">
        {loading && servers.length === 0 ? (
          <div className="flex items-center justify-center h-full gap-2 text-[12px] text-[#627181]">
            <Spinner />
            Loading MCP servers…
          </div>
        ) : error && servers.length === 0 ? (
          <div className="m-1 rounded-lg border border-[rgba(224,112,112,0.2)] bg-[rgba(224,112,112,0.05)] p-3">
            <p className="text-[12px] text-[#E07070] mb-1">Failed to load MCP servers</p>
            <p className="text-[11px] text-[#8d9cac] break-words">{error}</p>
            <button
              type="button"
              onClick={() => void load()}
              className="mt-2 px-2.5 py-1 text-[11px] font-medium rounded-md bg-[rgba(214,228,243,0.06)] text-[#8d9cac] hover:text-[#eef3f8] transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#f7a41d]"
            >
              Retry
            </button>
          </div>
        ) : servers.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-full px-6 text-center">
            <div className="w-12 h-12 rounded-xl bg-[rgba(214,228,243,0.03)] flex items-center justify-center mb-3">
              <McpIcon className="w-5 h-5 text-[#627181]" />
            </div>
            <p className="text-[13px] text-[#8d9cac] mb-1.5">No MCP servers configured</p>
            <p className="text-[11px] text-[#627181] max-w-[240px] mb-3">
              MCP servers give the agent extra tools, callable as{' '}
              <span className="font-mono text-[#8d9cac]">mcp_&lt;server&gt;__&lt;tool&gt;</span>.
            </p>
            {onOpenMcpPage && (
              <button
                type="button"
                onClick={onOpenMcpPage}
                className="px-3 py-1.5 text-[11px] font-medium rounded-lg bg-[rgba(247,164,29,0.16)] text-[#d6dfe9] hover:bg-[rgba(247,164,29,0.24)] border border-[rgba(247,164,29,0.24)] transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#f7a41d]"
              >
                Browse MCP marketplace
              </button>
            )}
          </div>
        ) : (
          <>
            {error && (
              <p className="mx-1 mb-1 text-[11px] text-[#E07070] break-words">{error}</p>
            )}
            {servers.map((server) => {
              const serverTools = toolsByServer.get(server.name) ?? [];
              const isOpen = expanded.has(server.name);
              return (
                <div
                  key={server.name}
                  className={`rounded-lg border transition-colors min-w-0 ${
                    server.running
                      ? 'border-[rgba(247,164,29,0.2)] bg-[rgba(247,164,29,0.02)]'
                      : server.error
                        ? 'border-[rgba(224,112,112,0.18)] bg-[rgba(224,112,112,0.02)]'
                        : 'border-[rgba(214,228,243,0.06)] bg-[rgba(214,228,243,0.015)]'
                  }`}
                >
                  <div className="flex items-center gap-2 px-2.5 py-2 min-w-0">
                    <button
                      type="button"
                      onClick={() => toggle(server.name)}
                      aria-expanded={isOpen}
                      aria-label={`${isOpen ? 'Collapse' : 'Expand'} ${server.name} tools`}
                      className="flex items-center gap-2 flex-1 min-w-0 text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#f7a41d] rounded"
                    >
                      <span
                        className={`w-2 h-2 rounded-full flex-shrink-0 ${
                          server.running
                            ? 'bg-[#8d9cac]'
                            : server.error
                              ? 'bg-[#E07070]'
                              : 'bg-[#3e4a59]'
                        }`}
                        aria-hidden="true"
                      />
                      <span className="text-[12px] font-medium text-[#d6dfe9] truncate min-w-0">
                        {server.name}
                      </span>
                      <span className="text-[10px] font-mono text-[#627181] flex-shrink-0">
                        {server.transport}
                      </span>
                      {/* Status as text, not colour alone. */}
                      <span
                        className={`text-[10px] flex-shrink-0 ${
                          server.running ? 'text-[#8d9cac]' : 'text-[#627181]'
                        }`}
                      >
                        {server.running ? 'running' : server.error ? 'error' : 'stopped'}
                      </span>
                      {server.tool_count > 0 && (
                        <span className="text-[10px] font-mono tabular-nums text-[#8d9cac] px-1.5 py-0.5 rounded bg-[rgba(214,228,243,0.05)] flex-shrink-0">
                          {server.tool_count} {server.tool_count === 1 ? 'tool' : 'tools'}
                        </span>
                      )}
                      <svg
                        className={`w-3 h-3 text-[#627181] flex-shrink-0 transition-transform ${isOpen ? '' : '-rotate-90'}`}
                        fill="none"
                        stroke="currentColor"
                        viewBox="0 0 24 24"
                        strokeWidth={2}
                        aria-hidden="true"
                      >
                        <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
                      </svg>
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleToggleServer(server)}
                      disabled={busyServer === server.name}
                      aria-label={`${server.running ? 'Stop' : 'Start'} ${server.name}`}
                      className="flex-shrink-0 px-2 py-0.5 text-[10px] font-medium rounded-md bg-[rgba(214,228,243,0.06)] text-[#8d9cac] hover:text-[#eef3f8] hover:bg-[rgba(214,228,243,0.1)] disabled:opacity-40 transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#f7a41d]"
                    >
                      {busyServer === server.name ? '…' : server.running ? 'Stop' : 'Start'}
                    </button>
                  </div>

                  {server.error && (
                    <p className="px-2.5 pb-2 text-[11px] text-[#E07070] break-words">
                      {server.error}
                    </p>
                  )}

                  {isOpen && (
                    <div className="px-2.5 pb-2.5 space-y-1 min-w-0">
                      {serverTools.length === 0 ? (
                        <p className="text-[11px] text-[#627181]">
                          {server.running
                            ? 'No tools discovered.'
                            : 'Start the server to discover its tools.'}
                        </p>
                      ) : (
                        <>
                          <span className="text-[10px] text-[#627181] uppercase tracking-wide">
                            Agent-callable tools
                          </span>
                          {serverTools.map((t) => (
                            <div key={t.namespaced_name} className="min-w-0">
                              <p
                                className="text-[11px] font-mono text-[#8d9cac] truncate"
                                title={t.namespaced_name}
                              >
                                {t.namespaced_name}
                              </p>
                              {t.description && (
                                <p className="text-[10px] text-[#627181] line-clamp-2 break-words">
                                  {t.description}
                                </p>
                              )}
                            </div>
                          ))}
                        </>
                      )}
                    </div>
                  )}
                </div>
              );
            })}

            {onOpenMcpPage && (
              <button
                type="button"
                onClick={onOpenMcpPage}
                className="w-full mt-1 px-3 py-1.5 text-[11px] font-medium rounded-lg bg-[rgba(214,228,243,0.04)] text-[#8d9cac] hover:text-[#eef3f8] hover:bg-[rgba(214,228,243,0.08)] border border-[rgba(214,228,243,0.08)] transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#f7a41d]"
              >
                Manage servers & marketplace
              </button>
            )}
          </>
        )}
      </div>
    </div>
  );
}

function Spinner({ className = 'w-4 h-4' }: { className?: string }) {
  return (
    <svg className={`${className} animate-spin`} fill="none" viewBox="0 0 24 24" aria-hidden="true">
      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3" />
      <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v4a4 4 0 00-4 4H4z" />
    </svg>
  );
}

export function McpIcon({ className = 'w-4 h-4' }: { className?: string }) {
  return (
    <svg className={className} fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.5}>
      <path
        strokeLinecap="round"
        strokeLinejoin="round"
        d="M14.25 6.087c0-.355.186-.676.401-.959.221-.29.349-.634.349-1.003 0-1.036-1.007-1.875-2.25-1.875s-2.25.84-2.25 1.875c0 .369.128.713.349 1.003.215.283.401.604.401.959v0a.64.64 0 01-.657.643 48.39 48.39 0 01-4.163-.3c.186 1.613.293 3.25.316 4.907a.656.656 0 01-.658.663v0c-.355 0-.676-.186-.959-.401a1.647 1.647 0 00-1.003-.349c-1.036 0-1.875 1.007-1.875 2.25s.84 2.25 1.875 2.25c.369 0 .713-.128 1.003-.349.283-.215.604-.401.959-.401v0c.31 0 .555.26.532.57a48.039 48.039 0 01-.642 5.056c1.518.19 3.058.309 4.616.354a.64.64 0 00.657-.643v0c0-.355-.186-.676-.401-.959a1.647 1.647 0 01-.349-1.003c0-1.035 1.008-1.875 2.25-1.875 1.243 0 2.25.84 2.25 1.875 0 .369-.128.713-.349 1.003-.215.283-.4.604-.4.96v0c0 .333.277.599.61.58a48.1 48.1 0 005.427-.63 48.05 48.05 0 00.582-4.717.532.532 0 00-.533-.57v0c-.355 0-.676.186-.959.401-.29.221-.634.349-1.003.349-1.035 0-1.875-1.007-1.875-2.25s.84-2.25 1.875-2.25c.37 0 .713.128 1.003.349.283.215.604.401.96.401v0a.656.656 0 00.658-.663 48.422 48.422 0 00-.37-5.36c-1.886.342-3.81.574-5.766.689a.578.578 0 01-.61-.58v0z"
      />
    </svg>
  );
}

export default McpPanel;
