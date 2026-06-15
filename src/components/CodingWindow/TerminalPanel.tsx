import { useEffect, useRef, useState, useCallback } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import '@xterm/xterm/css/xterm.css';
import {
  terminalCreate,
  terminalWrite,
  terminalResize,
  terminalKill,
  registerTerminalOutput,
  unregisterTerminalOutput,
  registerTerminalExit,
  unregisterTerminalExit,
  getAvailableShells,
  getDefaultShell,
  type ShellType,
} from '../../lib/coding/terminal';

interface TerminalTab {
  id: string;
  title: string;
  shellType: ShellType;
  terminal: Terminal;
  fitAddon: FitAddon;
  opened: boolean; // track if terminal.open() has been called
}

interface TerminalPanelProps {
  workspaceRoot: string;
  visible: boolean;
}

let terminalCounter = 0;

const SHELL_ICONS: Partial<Record<ShellType, string>> = {
  PowerShell: '⚡',
  Cmd: '⚙️',
  GitBash: '🐙',
};

export function TerminalPanel({ workspaceRoot, visible }: TerminalPanelProps) {
  // Use a ref for the tabs so we can write to terminals without triggering React re-renders
  const tabsRef = useRef<TerminalTab[]>([]);
  const [tabState, setTabState] = useState<{ id: string; title: string; shellType: ShellType }[]>([]);
  const [activeTabId, setActiveTabId] = useState<string | null>(null);
  const [showShellMenu, setShowShellMenu] = useState(false);
  const terminalContainerRef = useRef<HTMLDivElement>(null);
  const openedTabIdRef = useRef<string | null>(null); // which tab is currently in the DOM

  // No useEffect for listeners — the module-level bus handles that.
  // Each terminal registers/unregisters its own handler in createNewTab/closeTab.

  // Sync tabState from tabsRef whenever tabs change
  const syncTabState = useCallback(() => {
    setTabState(tabsRef.current.map((t) => ({ id: t.id, title: t.title, shellType: t.shellType })));
  }, []);

  // Auto-create a terminal when panel first becomes visible
  const hasCreatedInitialRef = useRef(false);
  const prevWorkspaceRef = useRef(workspaceRoot);

  // Reset auto-create flag when workspace changes so a new terminal
  // is spawned in the correct directory.
  useEffect(() => {
    if (prevWorkspaceRef.current !== workspaceRoot) {
      hasCreatedInitialRef.current = false;
      prevWorkspaceRef.current = workspaceRoot;
    }
  }, [workspaceRoot]);

  useEffect(() => {
    if (visible && !hasCreatedInitialRef.current && workspaceRoot) {
      hasCreatedInitialRef.current = true;
      createNewTab(getDefaultShell());
    }
  }, [visible, workspaceRoot]); // eslint-disable-line react-hooks/exhaustive-deps

  // When the panel hides, mark the DOM attachment as stale so the
  // active terminal gets re-opened when the panel comes back.
  useEffect(() => {
    if (!visible) {
      openedTabIdRef.current = null;
    }
  }, [visible]);

  // Dispose all terminals on unmount to prevent memory leaks and
  // zombie PTY processes.
  useEffect(() => {
    return () => {
      tabsRef.current.forEach((tab) => {
        try {
          tab.terminal.dispose();
        } catch {}
        unregisterTerminalOutput(tab.id);
        unregisterTerminalExit(tab.id);
      });
      tabsRef.current = [];
    };
  }, []);

  // Attach terminal to DOM when activeTabId changes or panel becomes visible
  useEffect(() => {
    if (!visible || !activeTabId) return;

    const tab = tabsRef.current.find((t) => t.id === activeTabId);
    const container = terminalContainerRef.current;
    if (!tab || !container) return;

    // Only re-open if the tab in the DOM has changed
    if (openedTabIdRef.current === activeTabId) {
      // Same tab, just refocus
      try { tab.terminal.focus(); } catch {}
      return;
    }

    // Clear old content. Use replaceChildren() instead of innerHTML = ''
    // so xterm.js can gracefully detach if it still has a reference.
    container.replaceChildren();

    // Open the terminal in the container (only call open() once per tab)
    if (!tab.opened) {
      tab.terminal.open(container);
      tab.opened = true;
    } else {
      // Re-attach: xterm.js Terminal.open() can re-attach to a new parent
      tab.terminal.open(container);
    }

    openedTabIdRef.current = activeTabId;

    // Focus + fit
    requestAnimationFrame(() => {
      try {
        tab.fitAddon.fit();
        terminalResize(tab.id, tab.terminal.cols, tab.terminal.rows).catch(() => {});
        tab.terminal.focus();
      } catch {}
    });
  }, [visible, activeTabId]);

  // Fit terminal on window resize
  useEffect(() => {
    if (!visible) return;
    const handleResize = () => {
      const tab = tabsRef.current.find((t) => t.id === activeTabId);
      if (tab) {
        try {
          tab.fitAddon.fit();
          terminalResize(tab.id, tab.terminal.cols, tab.terminal.rows).catch(() => {});
        } catch {}
      }
    };
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, [visible, activeTabId]);

  // Close shell menu on click outside
  useEffect(() => {
    if (!showShellMenu) return;
    const close = () => setShowShellMenu(false);
    const timer = setTimeout(() => window.addEventListener('click', close), 0);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('click', close);
    };
  }, [showShellMenu]);

  const createNewTab = useCallback(async (shellType: ShellType = 'PowerShell') => {
    if (!workspaceRoot) return;

    terminalCounter++;
    const id = `term-${Date.now()}-${terminalCounter}`;
    const titleMap: Record<ShellType, string> = {
      PowerShell: 'PS',
      Cmd: 'CMD',
      GitBash: 'Git Bash',
      Bash: 'Bash',
      Zsh: 'Zsh',
      Sh: 'sh',
    };
    const title = titleMap[shellType];

    const terminal = new Terminal({
      cursorBlink: true,
      cursorStyle: 'bar',
      fontSize: 13,
      fontFamily: "'JetBrains Mono', 'Cascadia Code', 'Fira Code', 'Consolas', monospace",
      theme: {
        background: '#1a1a18',
        foreground: '#C8C8C8',
        cursor: '#C15F3C',
        cursorAccent: '#1a1a18',
        selectionBackground: 'rgba(193,95,60,0.25)',
        selectionForeground: '#FFFFFF',
        black: '#222222',
        red: '#D4786A',
        green: '#8AB89A',
        yellow: '#C8A96A',
        blue: '#7A9AB8',
        magenta: '#B88AB8',
        cyan: '#7AB8AA',
        white: '#C8C8C8',
        brightBlack: '#555555',
        brightRed: '#E88A7A',
        brightGreen: '#9AC8AA',
        brightYellow: '#D8B87A',
        brightBlue: '#8AAAC8',
        brightMagenta: '#C89AC8',
        brightCyan: '#8AC8BA',
        brightWhite: '#E8E8E8',
      },
      allowProposedApi: true,
    });

    const fitAddon = new FitAddon();
    const webLinksAddon = new WebLinksAddon();
    terminal.loadAddon(fitAddon);
    terminal.loadAddon(webLinksAddon);

    // Forward user input to the PTY
    terminal.onData((data) => {
      terminalWrite(id, data).catch((err) => {
        console.error('Failed to write to terminal:', err);
      });
    });

    // Sync PTY size when xterm resizes
    terminal.onResize(({ cols, rows }) => {
      terminalResize(id, cols, rows).catch(() => {});
    });

    const newTab: TerminalTab = { id, title, shellType, terminal, fitAddon, opened: false };

    // Register output handler directly on the bus (one handler per terminal)
    registerTerminalOutput(id, (data: string) => {
      terminal.write(data);
    });
    registerTerminalExit(id, () => {
      terminal.write('\r\n\x1b[90m[Process exited]\x1b[0m\r\n');
    });

    tabsRef.current = [...tabsRef.current, newTab];
    syncTabState();
    setActiveTabId(id);

    // Create the PTY session on the backend
    try {
      await terminalCreate(id, workspaceRoot, shellType);
    } catch (err) {
      console.error('Failed to create terminal:', err);
      terminal.write(`\x1b[91mFailed to create terminal: ${err}\x1b[0m\r\n`);
    }
  }, [workspaceRoot, syncTabState]);

  const closeTab = useCallback(
    async (tabId: string) => {
      try {
        await terminalKill(tabId);
      } catch {}

      const closed = tabsRef.current.find((t) => t.id === tabId);
      if (closed) {
        closed.terminal.dispose();
      }

      // Unregister from the event bus
      unregisterTerminalOutput(tabId);
      unregisterTerminalExit(tabId);

      tabsRef.current = tabsRef.current.filter((t) => t.id !== tabId);
      syncTabState();

      if (openedTabIdRef.current === tabId) {
        openedTabIdRef.current = null;
      }

      setActiveTabId((prev) => {
        if (prev === tabId) {
          const remaining = tabsRef.current;
          return remaining.length > 0 ? remaining[remaining.length - 1].id : null;
        }
        return prev;
      });
    },
    [syncTabState]
  );

  if (!visible) return null;

  const availableShells = getAvailableShells();

  return (
    <div className="flex flex-col h-full bg-[#141413] border-t border-[rgba(250,249,245,0.07)]">
      {/* Tab bar */}
      <div className="flex items-center h-8 bg-[#1a1a18] border-b border-[rgba(250,249,245,0.07)] px-1 gap-0.5">
        {tabState.map((tab) => (
          <div
            key={tab.id}
            className={`click-scale group flex items-center gap-1 px-2.5 py-1 text-[11px] rounded-t cursor-pointer transition-all ${
              tab.id === activeTabId
                ? 'bg-[#141413] text-[#e8e4dc] border border-[rgba(250,249,245,0.10)] border-b-0'
                : 'text-[#a09d96] hover:text-[#B1ADA1] hover:bg-[#1f1e1b]'
            }`}
            onClick={() => setActiveTabId(tab.id)}
          >
            <span className="flex-shrink-0">{SHELL_ICONS[tab.shellType] || tab.shellType}</span>
            <span>{tab.title}</span>
            <button
              onClick={(e) => {
                e.stopPropagation();
                closeTab(tab.id);
              }}
              className="click-scale ml-0.5 opacity-0 group-hover:opacity-100 hover:text-[#E07070] transition-all"
            >
              <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>
          </div>
        ))}

        {/* New terminal dropdown */}
        <div className="relative ml-0.5">
          <button
            onClick={(e) => {
              e.stopPropagation();
              setShowShellMenu(!showShellMenu);
            }}
            className="click-scale p-1 text-[#a09d96] hover:text-white hover:bg-[#252320] rounded transition-all"
            title="New Terminal"
          >
            <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" />
            </svg>
          </button>

          {showShellMenu && (
            <div
              className="absolute top-full left-0 mt-1 z-50 bg-[#1f1e1b] border border-[rgba(250,249,245,0.10)] rounded-lg shadow-xl py-1 min-w-[160px]"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="px-2 py-1 text-[10px] text-[#4a4844] uppercase tracking-wider">New Terminal</div>
              {availableShells.map((shell) => (
                <button
                  key={shell.id}
                  onClick={() => {
                    createNewTab(shell.id);
                    setShowShellMenu(false);
                  }}
                  className="click-scale w-full text-left px-3 py-1.5 text-xs text-[#B1ADA1] hover:bg-[#252320] hover:text-white transition-colors flex items-center gap-2"
                >
                  <span>{SHELL_ICONS[shell.id] || shell.id}</span>
                  <span>{shell.label}</span>
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="flex-1" />

        {/* Terminal label */}
        <span className="text-[10px] text-[#4a4844] uppercase tracking-wider mr-2">Terminal</span>
      </div>

      {/* Terminal content */}
      <div ref={terminalContainerRef} className="flex-1 px-1 py-1 min-h-0" />

      {/* Empty state */}
      {tabState.length === 0 && (
        <div className="flex-1 flex items-center justify-center">
          <div className="flex flex-col items-center gap-3">
            <svg className="w-8 h-8 text-[#333]" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M8 9l3 3-3 3m5 0h3M5 20h14a2 2 0 002-2V6a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" />
            </svg>
            <div className="flex gap-1.5">
              {availableShells.map((shell) => (
                <button
                  key={shell.id}
                  onClick={() => createNewTab(shell.id)}
                  className="click-scale flex items-center gap-1.5 px-3 py-1.5 bg-[#1f1e1b] border border-[rgba(250,249,245,0.10)] rounded-lg text-xs text-[#B1ADA1] hover:text-white hover:border-[#C15F3C] transition-all"
                >
                  <span>{SHELL_ICONS[shell.id] || shell.id}</span>
                  <span>{shell.label}</span>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
