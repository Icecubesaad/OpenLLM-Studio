import { useState, useCallback, useRef, useEffect } from 'react';
import { McpInstalledTab, type McpInstalledTabProps } from './McpInstalledTab';
import { McpMarketplaceTab, buildPrefillFromEntry } from './McpMarketplaceTab';
import { mcpGetConfig } from '../../lib/coding/tauri';
import type { McpMarketplaceEntry } from '../../lib/coding/mcpMarketplace';
import { useAppStore } from '../../store/appStore';
import { McpIcon } from '../AgentTab/McpPanel';

export type McpPageTab = 'installed' | 'discover';

export interface McpPageProps {
  onClose: () => void;
  initialTab?: McpPageTab;
}

interface Toast {
  id: number;
  kind: 'info' | 'error';
  message: string;
}

let toastSeq = 0;

/**
 * Full-page MCP Servers surface.
 *
 * Design mirrors the right-hand AgentInspector: same #111110 canvas, same
 * 40px header bar with the small muted title, same card language (rounded-lg
 * bordered cards on rgba(250,249,245,x) fills), same segmented pill tabs —
 * so the page reads as an expansion of the inspector rather than a separate
 * screen.
 */
export function McpPage({ onClose, initialTab = 'installed' }: McpPageProps) {
  const workspaceRoot = useAppStore((s) => s.workspaceRoot) || undefined;
  const [tab, setTab] = useState<McpPageTab>(initialTab);
  const [pendingPrefill, setPendingPrefill] = useState<McpInstalledTabProps['pendingPrefill']>(null);
  const [installedNames, setInstalledNames] = useState<Set<string>>(new Set());
  const [toast, setToast] = useState<Toast | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Refresh installed names from the MCP config so the marketplace can show
  // "Installed" badges on cards that are already configured.
  // Uses marketplace_id first (for precise matching), falls back to name.
  const refreshInstalledNames = useCallback(async () => {
    try {
      const cfg = await mcpGetConfig(workspaceRoot);
      const names = new Set<string>();
      for (const s of cfg?.servers || []) {
        names.add(s.marketplace_id ?? s.name);
      }
      setInstalledNames(names);
    } catch {
      // ignore — best effort
    }
  }, [workspaceRoot]);

  useEffect(() => {
    refreshInstalledNames();
  }, [refreshInstalledNames]);

  const showToast = useCallback((kind: 'info' | 'error', message: string) => {
    setToast({ id: ++toastSeq, kind, message });
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToast(null), 4000);
  }, []);

  const handleInstall = useCallback(
    (entry: McpMarketplaceEntry) => {
      const prefill = buildPrefillFromEntry(entry);
      setPendingPrefill({
        values: prefill.values,
        envSchema: prefill.envSchema,
        marketplaceId: prefill.marketplaceId,
      });
      setTab('installed');
    },
    [],
  );

  const handleConfigChanged = useCallback(() => {
    refreshInstalledNames();
  }, [refreshInstalledNames]);

  const handlePrefillConsumed = useCallback(() => {
    setPendingPrefill(null);
  }, []);

  return (
    <div className="flex-1 flex flex-col min-w-0 min-h-0 bg-[#111110] text-[#faf9f5] overflow-hidden">
      {/* Header — matches AgentInspector's 40px header bar */}
      <div className="flex items-center justify-between px-4 h-10 flex-shrink-0 border-b border-[rgba(250,249,245,0.06)] bg-[#0e0e0d] min-w-0">
        <div className="flex items-center gap-2 min-w-0">
          <McpIcon className="w-4 h-4 text-[#C15F3C] flex-shrink-0" />
          <span className="text-[12px] font-semibold text-[#e8e4dc] truncate">MCP servers</span>
          <span className="text-[11px] text-[#6c6a64] hidden sm:inline">
            — tools the agent can call as <span className="font-mono">mcp_&lt;server&gt;__&lt;tool&gt;</span>
          </span>
        </div>

        <div className="flex items-center gap-1">
          {/* Segmented pill tabs (inspector-style) */}
          <div className="flex items-center gap-0.5 mr-1 p-0.5 rounded-lg bg-[rgba(250,249,245,0.04)] border border-[rgba(250,249,245,0.05)]">
            {(['installed', 'discover'] as const).map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => setTab(t)}
                aria-pressed={tab === t}
                className={`click-scale px-2.5 py-1 rounded-md text-[11px] font-medium transition-colors ${
                  tab === t
                    ? 'bg-[rgba(193,95,60,0.18)] text-[#f0c1b0]'
                    : 'text-[#8a8880] hover:text-[#faf9f5] hover:bg-[rgba(250,249,245,0.05)]'
                }`}
              >
                {t === 'installed' ? 'Installed' : 'Discover'}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={onClose}
            className="click-scale inline-flex items-center gap-1.5 px-2 py-1 rounded-md text-[#a09d96] hover:text-[#faf9f5] hover:bg-[rgba(250,249,245,0.04)] transition-colors"
            title="Back to agent workspace"
            aria-label="Back to agent workspace"
          >
            <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} viewBox="0 0 24 24" aria-hidden="true">
              <path d="M15 18l-6-6 6-6" />
            </svg>
            <span className="text-[11px] font-medium">Back</span>
          </button>
        </div>
      </div>

      {/* Tab content — inset card region like inspector detail views */}
      <div className="flex-1 min-h-0 overflow-hidden p-3">
        <div className="h-full min-h-0 rounded-xl border border-[rgba(250,249,245,0.06)] bg-[#141311] overflow-hidden flex flex-col shadow-[0_8px_32px_-16px_rgba(0,0,0,0.7)]">
          {tab === 'installed' ? (
            <McpInstalledTab
              pendingPrefill={pendingPrefill}
              onPrefillConsumed={handlePrefillConsumed}
              onShowToast={showToast}
              onConfigChanged={handleConfigChanged}
              workspaceRoot={workspaceRoot}
            />
          ) : (
            <McpMarketplaceTab installedNames={installedNames} onInstall={handleInstall} />
          )}
        </div>
      </div>

      {/* Toast */}
      {toast && (
        <div
          className={`absolute bottom-5 left-1/2 -translate-x-1/2 px-4 py-2 rounded-lg shadow-[0_14px_40px_rgba(0,0,0,0.5)] border text-[12px] font-mono z-50 animate-fade-in-soft ${
            toast.kind === 'error'
              ? 'bg-[#2a1717] border-[rgba(224,112,112,0.35)] text-[#ffb4b4]'
              : 'bg-[#251914] border-[rgba(193,95,60,0.35)] text-[#f0c1b0]'
          }`}
          role="status"
        >
          {toast.message}
        </div>
      )}
    </div>
  );
}
