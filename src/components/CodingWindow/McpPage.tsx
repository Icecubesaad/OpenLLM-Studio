import { useState, useCallback, useRef, useEffect } from 'react';
import { McpInstalledTab, type McpInstalledTabProps } from './McpInstalledTab';
import { McpMarketplaceTab, buildPrefillFromEntry } from './McpMarketplaceTab';
import { mcpGetConfig } from '../../lib/coding/tauri';
import type { McpMarketplaceEntry } from '../../lib/coding/mcpMarketplace';
import { useAppStore } from '../../store/appStore';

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
      const cfg = await mcpGetConfig();
      const names = new Set<string>();
      for (const s of cfg?.servers || []) {
        names.add(s.marketplace_id ?? s.name);
      }
      setInstalledNames(names);
    } catch {
      // ignore — best effort
    }
  }, []);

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
    <div className="flex-1 flex flex-col min-w-0 min-h-0 bg-[#0B0B0B] overflow-hidden">
      {/* Header */}
      <div className="flex items-center justify-between px-4 h-[42px] bg-[#0F0F0F] border-b border-[rgba(250,249,245,0.06)] flex-shrink-0">
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-2">
            <svg
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
              className="text-[#C15F3C]"
              aria-hidden="true"
            >
              <rect x="3" y="3" width="7" height="7" rx="1" />
              <rect x="14" y="3" width="7" height="7" rx="1" />
              <rect x="3" y="14" width="7" height="7" rx="1" />
              <rect x="14" y="14" width="7" height="7" rx="1" />
            </svg>
            <h1 className="text-[13px] font-medium text-[#faf9f5] tracking-wide">MCP Servers</h1>
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="click-scale p-1.5 rounded text-[#a09d96] hover:text-white hover:bg-[#2A2A2A] transition-colors"
          title="Close (Esc)"
          aria-label="Close MCP page"
        >
          <svg
            className="w-4 h-4"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M18 6L6 18" />
            <path d="M6 6l12 12" />
          </svg>
        </button>
      </div>

      {/* Tabs */}
      <div className="flex items-center gap-1 px-4 h-[38px] bg-[#0B0B0B] border-b border-[rgba(250,249,245,0.05)] flex-shrink-0">
        <button
          type="button"
          onClick={() => setTab('installed')}
          className={`click-scale relative px-3 py-2 text-[12px] font-medium transition-colors ${
            tab === 'installed' ? 'text-[#faf9f5]' : 'text-[#a09d96] hover:text-white'
          }`}
        >
          Installed
          {tab === 'installed' && (
            <span className="absolute left-3 right-3 -bottom-[1px] h-[2px] bg-[#C15F3C] rounded-t" />
          )}
        </button>
        <button
          type="button"
          onClick={() => setTab('discover')}
          className={`click-scale relative px-3 py-2 text-[12px] font-medium transition-colors ${
            tab === 'discover' ? 'text-[#faf9f5]' : 'text-[#a09d96] hover:text-white'
          }`}
        >
          Discover
          {tab === 'discover' && (
            <span className="absolute left-3 right-3 -bottom-[1px] h-[2px] bg-[#C15F3C] rounded-t" />
          )}
        </button>
      </div>

      {/* Tab content */}
      <div className="flex-1 min-h-0 overflow-hidden">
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

      {/* Toast */}
      {toast && (
        <div
          className={`absolute bottom-4 left-1/2 -translate-x-1/2 px-4 py-2 rounded-md shadow-2xl border text-[12px] font-mono z-50 animate-fade-in-soft ${
            toast.kind === 'error'
              ? 'bg-[#3a1f1f] border-[#7a3030] text-[#ffb4b4]'
              : 'bg-[#1f3a2a] border-[#307a4a] text-[#b4ffcd]'
          }`}
          role="status"
        >
          {toast.message}
        </div>
      )}
    </div>
  );
}
