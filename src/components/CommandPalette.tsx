import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { useAppStore } from '../store/appStore';
import { formatBytes } from '../lib/utils';
import { SETTINGS_TAB_HANDOFF_KEY } from '../lib/licenseState';

/** Mirrored from SettingsPage.tsx — the ADOPT sub-section to land on. */
const SETTINGS_ADOPT_HANDOFF_KEY = 'openllm-settings-adopt-section';

/**
 * Global command palette (Ctrl/Cmd+K). Results are built from live app state,
 * grouped by domain, and activated with Enter. The palette is a focus-trapped
 * dialog: Escape closes it and focus returns to whatever opened it.
 *
 * Navigation is forwarded through the existing `navigate-to-*` window events
 * so the palette never needs to own App's page state or duplicate its routes.
 */

export const COMMAND_PALETTE_OPEN_EVENT = 'open-command-palette';

type GroupName = 'Projects' | 'Models' | 'Chats' | 'Settings';

interface CommandItem {
  id: string;
  group: GroupName;
  label: string;
  detail?: string;
  /** Monospace only for real technical data: paths, ids, model names. */
  mono?: boolean;
  keywords?: string;
  icon: ReactNode;
  run: () => void;
}

const GROUP_ORDER: GroupName[] = ['Projects', 'Models', 'Chats', 'Settings'];

function PaletteIcon({ path }: { path: string }) {
  return (
    <svg
      className="h-4 w-4 shrink-0 text-ink-muted"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={path} />
    </svg>
  );
}

const ICONS = {
  project: <PaletteIcon path="M3 7.5h6l2 2h10v9a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2v-9a2 2 0 0 1 2-2Z" />,
  model: <PaletteIcon path="M12 3.5 3.5 8 12 12.5 20.5 8 12 3.5ZM3.5 12 12 16.5 20.5 12M3.5 16 12 20.5 20.5 16" />,
  chat: <PaletteIcon path="M20.5 11.5a7.7 7.7 0 0 1-8.2 7.6 8.6 8.6 0 0 1-3-.6L4 20l1.4-4.3a7.6 7.6 0 0 1-.9-4.2A7.9 7.9 0 0 1 12.5 4a8 8 0 0 1 8 7.5Z" />,
  settings: <PaletteIcon path="M4 7h8m4 0h4M4 17h3m4 0h9" />,
};

function navigate(page: string) {
  window.dispatchEvent(new CustomEvent(`navigate-to-${page}`));
}

/** Hand off the exact Settings surface before the shell mounts it. */
function openSettings(tab: string, adoptSection?: string): void {
  try {
    sessionStorage.setItem(SETTINGS_TAB_HANDOFF_KEY, tab);
    if (adoptSection) sessionStorage.setItem(SETTINGS_ADOPT_HANDOFF_KEY, adoptSection);
    else sessionStorage.removeItem(SETTINGS_ADOPT_HANDOFF_KEY);
  } catch {
    // Storage can be unavailable; Settings then opens on its defaults.
  }
  navigate('settings');
}

function titleFromPath(root: string): string {
  const parts = root.replace(/[\\/]+$/, '').split(/[\\/]/);
  return parts[parts.length - 1] || root;
}

export function CommandPalette({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLElement | null>(null);

  const projects = useAppStore((s) => s.projects);
  const installedModels = useAppStore((s) => s.installedModels);
  const conversations = useAppStore((s) => s.conversations);
  const agentSessions = useAppStore((s) => s.agentSessions);
  const setWorkspaceRoot = useAppStore((s) => s.setWorkspaceRoot);
  const setActiveMainTab = useAppStore((s) => s.setActiveMainTab);
  const selectConversation = useAppStore((s) => s.selectConversation);
  const setActiveAgentSessionId = useAppStore((s) => s.setActiveAgentSessionId);

  // The store's Model type is a union across tauri/types; read name/size defensively.
  const modelRows = useMemo(() => installedModels as Array<{ name: string; size?: number }>, [installedModels]);

  const items = useMemo<CommandItem[]>(() => {
    const result: CommandItem[] = [];

    for (const project of projects) {
      const root = project.workspace_root || '';
      if (!root) continue;
      result.push({
        id: `project:${root}`,
        group: 'Projects',
        label: project.name || titleFromPath(root),
        detail: root,
        mono: true,
        keywords: `${project.name} ${root} project workspace`,
        icon: ICONS.project,
        run: () => {
          void setWorkspaceRoot(root);
          setActiveMainTab('agent');
          navigate('coding');
        },
      });
    }

    for (const model of modelRows) {
      if (!model?.name) continue;
      result.push({
        id: `model:${model.name}`,
        group: 'Models',
        label: model.name,
        detail: typeof model.size === 'number' ? formatBytes(model.size) : undefined,
        mono: true,
        keywords: `${model.name} model`,
        icon: ICONS.model,
        run: () => {
          try { window.localStorage.setItem('selected-model', model.name); } catch { /* storage unavailable */ }
          navigate('chat');
        },
      });
    }
    result.push({
      id: 'model:library',
      group: 'Models',
      label: 'Open model library',
      detail: 'Browse and download models',
      keywords: 'models library download huggingface browse',
      icon: ICONS.model,
      run: () => navigate('library'),
    });

    for (const conversation of conversations) {
      if (!conversation?.id) continue;
      result.push({
        id: `chat:${conversation.id}`,
        group: 'Chats',
        label: conversation.title || 'Untitled chat',
        detail: conversation.model_name,
        keywords: `${conversation.title} ${conversation.model_name} conversation chat`,
        icon: ICONS.chat,
        run: () => {
          selectConversation(conversation.id);
          navigate('chat');
        },
      });
    }
    for (const session of agentSessions) {
      if (!session?.id) continue;
      result.push({
        id: `agent-chat:${session.id}`,
        group: 'Chats',
        label: session.title || 'Untitled session',
        detail: session.modelName,
        keywords: `${session.title} ${session.modelName} agent session chat`,
        icon: ICONS.chat,
        run: () => {
          setActiveAgentSessionId(session.id);
          setActiveMainTab('agent');
          navigate('coding');
        },
      });
    }

    const settingsPages: Array<[string, string, string | undefined, string]> = [
      ['General', 'general', undefined, 'appearance language startup'],
      ['Connections', 'connections', undefined, 'api keys providers huggingface openrouter'],
      ['Model settings', 'models', undefined, 'context length optimization hardware'],
      ['Team and enterprise', 'team', undefined, 'licence billing compliance'],
    ];
    for (const [label, tab, adoptSection, keywords] of settingsPages) {
      result.push({
        id: `settings:${tab}`,
        group: 'Settings',
        label,
        detail: 'Open settings',
        keywords: `${label} ${keywords} settings preferences`,
        icon: ICONS.settings,
        run: () => openSettings(tab, adoptSection),
      });
    }

    // These are real ADOPT sections on Settings → Team & Enterprise, not
    // separate routes. Hand off the section so the palette lands on the panel.
    const adoptPages: Array<[string, string, string]> = [
      ['Receipts', 'receipts', 'signed receipts ledger chain evidence'],
      ['Passport', 'passport', 'compliance passport evidence verification'],
      ['Metrics', 'metrics', 'recorded usage metrics dashboard'],
    ];
    for (const [label, section, keywords] of adoptPages) {
      result.push({
        id: `adopt:${section}`,
        group: 'Settings',
        label,
        detail: 'Open in Settings',
        keywords: `${label} ${keywords} adopt tools`,
        icon: ICONS.settings,
        run: () => openSettings('team', section),
      });
    }

    return result;
  }, [projects, modelRows, conversations, agentSessions, setWorkspaceRoot, setActiveMainTab, selectConversation, setActiveAgentSessionId]);

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return items;
    return items.filter((item) =>
      `${item.label} ${item.detail ?? ''} ${item.keywords ?? ''}`.toLowerCase().includes(needle),
    );
  }, [items, query]);

  const grouped = useMemo(() => {
    return GROUP_ORDER.map((group) => ({
      group,
      items: filtered.filter((item) => item.group === group),
    })).filter((section) => section.items.length > 0);
  }, [filtered]);

  const activate = useCallback((item: CommandItem | undefined) => {
    if (!item) return;
    onClose();
    item.run();
  }, [onClose]);

  // Reset the palette each time it opens, remember what had focus, and put
  // the caret in the search field. On close, focus returns to that trigger.
  useEffect(() => {
    if (open) {
      triggerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setQuery('');
      setActiveIndex(0);
      const frame = requestAnimationFrame(() => inputRef.current?.focus());
      return () => cancelAnimationFrame(frame);
    }
    triggerRef.current?.focus();
    triggerRef.current = null;
    return undefined;
  }, [open]);

  // Clamp the active row when the result set shrinks under a live query.
  useEffect(() => {
    setActiveIndex((current) => (current >= filtered.length ? 0 : current));
  }, [filtered.length]);

  // Keep the active row in view during arrow-key navigation.
  useEffect(() => {
    if (!open) return;
    const activeRow = listRef.current?.querySelector('[data-active="true"]');
    if (typeof activeRow?.scrollIntoView === 'function') {
      activeRow.scrollIntoView({ block: 'nearest' });
    }
  }, [activeIndex, open]);

  if (!open) return null;

  const handleInputKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onClose();
      return;
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActiveIndex((current) => (filtered.length === 0 ? 0 : (current + 1) % filtered.length));
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActiveIndex((current) => (filtered.length === 0 ? 0 : (current - 1 + filtered.length) % filtered.length));
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      activate(filtered[activeIndex]);
    }
  };

  // Trap Tab within the dialog: the search field and the result rows are the
  // only focusable elements, and Escape is handled at the input level.
  const handleDialogKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onClose();
      return;
    }
    if (event.key !== 'Tab') return;
    const focusables = Array.from(
      event.currentTarget.querySelectorAll<HTMLElement>('input, [role="option"]'),
    );
    if (focusables.length === 0) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    const active = document.activeElement;
    if (event.shiftKey && active === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && active === last) {
      event.preventDefault();
      first.focus();
    }
  };

  let flatIndex = -1;

  return createPortal(
    <div
      className="fixed inset-0 z-[300] flex items-start justify-center bg-scrim px-4 pt-[12vh]"
      onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
        onKeyDown={handleDialogKeyDown}
        className="menu-surface flex w-full max-w-[576px] flex-col overflow-hidden rounded-xl bg-canvas-surface text-ink"
      >
        <div className="flex items-center gap-3 border-b border-canvas-hairline px-4">
          <PaletteIcon path="M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16ZM21 21l-4.3-4.3" />
          <input
            ref={inputRef}
            type="text"
            role="combobox"
            aria-expanded="true"
            aria-controls="command-palette-results"
            aria-activedescendant={
              filtered[activeIndex] ? `command-palette-option-${filtered[activeIndex].id}` : undefined
            }
            aria-label="Search commands"
            placeholder="Search projects, models, chats and settings"
            value={query}
            onChange={(event) => { setQuery(event.target.value); setActiveIndex(0); }}
            onKeyDown={handleInputKeyDown}
            className="h-12 min-w-0 flex-1 bg-transparent text-[14px] text-ink outline-none placeholder:text-ink-faint"
          />
          <kbd className="shrink-0 rounded-md border border-canvas-hairline bg-canvas-raised px-1.5 py-0.5 text-[10px] text-ink-muted">
            Esc
          </kbd>
        </div>

        <div
          id="command-palette-results"
          ref={listRef}
          role="listbox"
          aria-label="Results"
          className="max-h-[360px] overflow-y-auto py-1"
        >
          {grouped.length === 0 ? (
            <p className="px-4 py-8 text-center text-[13px] text-ink-muted">No matches.</p>
          ) : (
            grouped.map((section) => (
              <div key={section.group} role="group" aria-label={section.group}>
                <div className="px-4 pb-1 pt-2 text-[10px] font-medium uppercase tracking-[0.08em] text-ink-faint">
                  {section.group}
                </div>
                {section.items.map((item) => {
                  flatIndex += 1;
                  const index = flatIndex;
                  const active = index === activeIndex;
                  return (
                    <button
                      key={item.id}
                      id={`command-palette-option-${item.id}`}
                      type="button"
                      role="option"
                      aria-selected={active}
                      data-active={active}
                      tabIndex={-1}
                      onClick={() => activate(item)}
                      onMouseEnter={() => setActiveIndex(index)}
                      className={`flex w-full items-center gap-3 px-4 py-2 text-left text-[13px] transition-colors focus-visible:outline-none ${
                        active ? 'bg-canvas-elevated text-ink' : 'text-ink-soft hover:bg-canvas-raised'
                      }`}
                    >
                      {item.icon}
                      <span className="min-w-0 flex-1 truncate">{item.label}</span>
                      {item.detail && (
                        <span
                          className={`max-w-[45%] truncate text-[11px] text-ink-faint ${item.mono ? 'font-mono' : ''}`}
                          title={item.detail}
                        >
                          {item.detail}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            ))
          )}
        </div>

        <div className="flex items-center gap-4 border-t border-canvas-hairline px-4 py-2 text-[11px] text-ink-faint">
          <span aria-live="polite" aria-atomic="true">
            {filtered.length} {filtered.length === 1 ? 'result' : 'results'}
          </span>
          <span className="ml-auto flex items-center gap-2">
            <kbd className="rounded border border-canvas-hairline px-1 py-0.5 font-mono text-[10px]">↑↓</kbd>
            navigate
          </span>
          <span className="flex items-center gap-2">
            <kbd className="rounded border border-canvas-hairline px-1 py-0.5 font-mono text-[10px]">↵</kbd>
            open
          </span>
        </div>
      </div>
    </div>,
    document.body,
  );
}

export default CommandPalette;
