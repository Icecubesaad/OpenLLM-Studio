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
  workspaceRoot: string;
  terminal: Terminal;
  fitAddon: FitAddon;
  opened: boolean; // track if terminal.open() has been called
}

interface TerminalPanelProps {
  workspaceRoot: string;
  visible: boolean;
}

let terminalCounter = 0;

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
  const workspaceEpochRef = useRef(0);

  // Reset auto-create flag when workspace changes so a new terminal
  // is spawned in the correct directory.
  useEffect(() => {
    if (prevWorkspaceRef.current !== workspaceRoot) {
      hasCreatedInitialRef.current = false;
      prevWorkspaceRef.current = workspaceRoot;
      workspaceEpochRef.current += 1;
    }
  }, [workspaceRoot]);

  useEffect(() => {
    if (visible && !hasCreatedInitialRef.current && workspaceRoot) {
      hasCreatedInitialRef.current = true;
      createNewTab(getDefaultShell());
    }
  }, [visible, workspaceRoot]); // eslint-disable-line react-hooks/exhaustive-deps

  // Dispose all terminals on unmount and stop their backend PTYs too.
  useEffect(() => {
    return () => {
      tabsRef.current.forEach((tab) => {
        // A tab owns the root it was created under. Do not use the latest
        // prop here: React runs this cleanup after a workspace switch.
        void terminalKill(tab.id, tab.workspaceRoot).catch(() => {});
        try {
          tab.terminal.dispose();
        } catch {}
        unregisterTerminalOutput(tab.id);
        unregisterTerminalExit(tab.id);
      });
      tabsRef.current = [];
    };
  }, [workspaceRoot]);

  // Attach terminal to DOM on mount or tab switch — DOM is always preserved
  // so we never need to re-attach just because visibility changed.
  useEffect(() => {
    if (!activeTabId) return;

    const tab = tabsRef.current.find((t) => t.id === activeTabId);
    const container = terminalContainerRef.current;
    if (!tab || !container) return;

    // Only re-open if the tab in the DOM has changed
    if (openedTabIdRef.current === activeTabId) {
      try { tab.terminal.focus(); } catch {}
      return;
    }

    // Open the terminal in the container (only call open() once per tab)
    if (!tab.opened) {
      tab.terminal.open(container);
      tab.opened = true;
    } else {
      tab.terminal.open(container);
    }

    openedTabIdRef.current = activeTabId;

    requestAnimationFrame(() => {
      try {
        tab.fitAddon.fit();
        terminalResize(tab.id, tab.terminal.cols, tab.terminal.rows, tab.workspaceRoot).catch(() => {});
        tab.terminal.focus();
      } catch {}
    });
  }, [activeTabId, workspaceRoot]);

  // Fit terminal when the container resizes (window resize, panel drag, layout shifts, etc.)
  // RAF-throttled to avoid calling fitAddon.fit() at event rate during fast resize.
  useEffect(() => {
    if (!visible) return;
    const container = terminalContainerRef.current;
    if (!container) return;
    let fitRaf = 0;
    const fitTerminal = () => {
      if (fitRaf) return;
      fitRaf = requestAnimationFrame(() => {
        fitRaf = 0;
        const tab = tabsRef.current.find((t) => t.id === activeTabId);
        if (tab) {
          try {
            tab.fitAddon.fit();
            terminalResize(tab.id, tab.terminal.cols, tab.terminal.rows, tab.workspaceRoot).catch(() => {});
          } catch {}
        }
      });
    };
    const observer = new ResizeObserver(fitTerminal);
    observer.observe(container);
    return () => {
      cancelAnimationFrame(fitRaf);
      observer.disconnect();
    };
  }, [visible, activeTabId, workspaceRoot]);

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
    const tabWorkspaceRoot = workspaceRoot;
    const creationEpoch = workspaceEpochRef.current;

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
        background: '#191919',
        foreground: '#c8c8c8',
        cursor: '#717171',
        cursorAccent: '#191919',
        selectionBackground: 'coral-tint',
        selectionForeground: '#ffffff',
        black: '#222222',
        red: '#8b8b8b',
        green: '#acacac',
        yellow: '#ababab',
        blue: '#959595',
        magenta: '#979797',
        cyan: '#aaaaaa',
        white: '#c8c8c8',
        brightBlack: '#555555',
        brightRed: '#9d9d9d',
        brightGreen: '#bcbcbc',
        brightYellow: '#bababa',
        brightBlue: '#a5a5a5',
        brightMagenta: '#a7a7a7',
        brightCyan: '#bababa',
        brightWhite: '#e8e8e8',
      },
      allowProposedApi: true,
    });

    const fitAddon = new FitAddon();
    const webLinksAddon = new WebLinksAddon();
    terminal.loadAddon(fitAddon);
    terminal.loadAddon(webLinksAddon);

    // Forward user input to the PTY
    terminal.onData((data) => {
      terminalWrite(id, data, tabWorkspaceRoot).catch((err) => {
        console.error('Failed to write to terminal:', err);
      });
    });

    // Sync PTY size when xterm resizes
    terminal.onResize(({ cols, rows }) => {
      terminalResize(id, cols, rows, tabWorkspaceRoot).catch(() => {});
    });

    const newTab: TerminalTab = {
      id,
      title,
      shellType,
      workspaceRoot: tabWorkspaceRoot,
      terminal,
      fitAddon,
      opened: false,
    };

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
      await terminalCreate(id, tabWorkspaceRoot, tabWorkspaceRoot, shellType);
      // Workspace changed while the backend PTY was being created. The
      // switch cleanup may have run before creation completed, so kill again
      // after the invoke settles to close that race.
      if (workspaceEpochRef.current !== creationEpoch || !tabsRef.current.includes(newTab)) {
        void terminalKill(id, tabWorkspaceRoot).catch(() => {});
      }
    } catch (err) {
      console.error('Failed to create terminal:', err);
      terminal.write(`\x1b[91mFailed to create terminal: ${err}\x1b[0m\r\n`);
    }
  }, [workspaceRoot, syncTabState]);

  const closeTab = useCallback(
    async (tabId: string) => {
      try {
        const ownedRoot = tabsRef.current.find((tab) => tab.id === tabId)?.workspaceRoot ?? workspaceRoot;
        await terminalKill(tabId, ownedRoot);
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

  const availableShells = getAvailableShells();

  return (
    <div style={{ display: visible ? '' : 'none' }} className="flex flex-col h-full bg-canvas border-t border-canvas-hairline">
      {/* Tab bar */}
      <div className="flex items-center h-8 bg-canvas-raised border-b border-canvas-hairline px-1 gap-0.5">
        {tabState.map((tab) => (
          <div
            key={tab.id}
            className={`click-scale group flex items-center gap-1 px-2.5 py-1 text-[11px] rounded-t cursor-pointer transition-colors motion-reduce:transition-none ${
              tab.id === activeTabId
                ? 'bg-canvas text-ink-soft border border-canvas-hairline-strong border-b-0'
                : 'text-ink-muted hover:text-ink-dim hover:bg-canvas-surface'
            }`}
            role="button"
            aria-pressed={tab.id === activeTabId}
            aria-label={`Terminal ${tab.title}`}
            tabIndex={0}
            onClick={() => setActiveTabId(tab.id)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                setActiveTabId(tab.id);
              }
            }}
          >
            <span>{tab.title}</span>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                closeTab(tab.id);
              }}
              className="click-scale ml-0.5 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 hover:text-coral transition-[opacity,color] motion-reduce:transition-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-coral rounded"
              aria-label={`Close ${tab.title} terminal`}
              title="Close terminal"
            >
              <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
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
            className="click-scale p-1 text-ink-muted hover:text-ink hover:bg-canvas-elevated rounded transition-colors motion-reduce:transition-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-coral"
            title="New terminal"
            aria-label="New terminal"
            aria-haspopup="menu"
            aria-expanded={showShellMenu}
          >
            <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" />
            </svg>
          </button>

          {showShellMenu && (
            <div
              className="absolute top-full left-0 mt-1 z-50 bg-canvas-surface border border-canvas-hairline-strong rounded-lg shadow-xl py-1 min-w-[160px]"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="px-2 py-1 text-[11px] text-ink-faint">New terminal</div>
              {availableShells.map((shell) => (
                <button
                  key={shell.id}
                  onClick={() => {
                    createNewTab(shell.id);
                    setShowShellMenu(false);
                  }}
                  className="click-scale w-full text-left px-3 py-1.5 text-xs text-ink-dim hover:bg-canvas-elevated hover:text-white transition-colors flex items-center gap-2"
                >
                  <span>{shell.label}</span>
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="flex-1" />

        {/* Terminal label */}
        <span className="text-[11px] text-ink-faint mr-2">Terminal</span>
      </div>

      {/* Terminal content */}
      <div ref={terminalContainerRef} className="flex-1 px-1 py-1 min-h-0" />

      {/* Empty state */}
      {tabState.length === 0 && (
        <div className="flex-1 flex items-center justify-center">
          <div className="flex flex-col items-center gap-3">
            <p className="text-[12px] text-ink-muted">Pick a shell to start a terminal in this project.</p>
            <div className="flex gap-1.5">
              {availableShells.map((shell) => (
                <button
                  key={shell.id}
                  onClick={() => createNewTab(shell.id)}
                  className="click-scale flex items-center gap-1.5 px-3 py-1.5 bg-canvas-surface border border-canvas-hairline-strong rounded-lg text-[12px] text-ink-soft hover:text-ink hover:border-coral transition-colors motion-reduce:transition-none"
                >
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
