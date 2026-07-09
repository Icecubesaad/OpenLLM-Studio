import { useEffect, useState } from 'react';
import { FileIcon } from '../../lib/coding/fileIcons';
import { cn } from '../../lib/utils';

function truncate(str: string, maxLen: number) {
  if (str.length <= maxLen) return str;
  return str.slice(0, maxLen - 1) + '…';
}

/** Inline spinner SVG for tool call cards */
export function Spinner({ className = '' }: { className?: string }) {
  return (
    <svg
      className={`animate-spin ${className}`}
      viewBox="0 0 24 24"
      fill="none"
    >
      <circle cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3" strokeOpacity="0.2" />
      <path d="M12 2a10 10 0 0 1 10 10" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
    </svg>
  );
}

export interface UnifiedToolCardProps {
  toolName: string;
  args: Record<string, unknown>;
  status: 'pending' | 'executing' | 'completed' | 'failed';
  resultContent?: string;
  onOpenFile?: (path: string, args: Record<string, unknown>) => void;
  onSelect?: (path: string, args: Record<string, unknown>) => void;
  /** Collapse the card by default (used for older/historical messages). */
  defaultCollapsed?: boolean;
}

/** Unified tool card — used both during live execution and in chat history.
 *  Shows ONE card per tool call with filename, action, and line info.
 *  No separate "processing" / "done" boxes — just one card that transitions. */
export function UnifiedToolCard({
  toolName,
  args,
  status,
  resultContent,
  onOpenFile,
  onSelect: _onSelect,
  defaultCollapsed = true,
}: UnifiedToolCardProps) {
  const actionMap: Record<string, { active: string; past: string }> = {
    read_file: { active: 'Reading', past: 'Read' },
    write_file: { active: 'Creating', past: 'Created' },
    edit_file: { active: 'Editing', past: 'Edited' },
    list_directory: { active: 'Listing', past: 'Listed' },
    search_code: { active: 'Searching', past: 'Searched' },
    run_command: { active: 'Running', past: 'Ran' },
    create_directory: { active: 'Creating folder', past: 'Created folder' },
    delete_path: { active: 'Deleting', past: 'Deleted' },
    rename_path: { active: 'Renaming', past: 'Renamed' },
  };
  const actionInfo = actionMap[toolName] || { active: 'Working', past: 'Done' };

  // Extract path/filename from args (handles both parsed and raw streaming args)
  const rawArgs = (args.__raw as string | undefined) || '';
  const extractFromRaw = (key: string): string => {
    const re = new RegExp(`["']${key}["']\\s*:\\s*["']([^"']*)`);
    const m = rawArgs.match(re);
    return m ? m[1] : '';
  };
  const pathKeys = ['TargetFile', 'path', 'file', 'file_path', 'filepath', 'filename', 'target_file', 'old_path', 'source', 'AbsolutePath', 'SearchPath', 'DirectoryPath'];

  let path = '';
  for (const k of pathKeys) {
    const v = extractFromRaw(k);
    if (v) { path = v; break; }
  }
  if (!path) {
    for (const k of pathKeys) {
      const v = args[k];
      if (typeof v === 'string' && v) { path = v; break; }
    }
  }

  const command = (args.command as string) || extractFromRaw('command') || '';
  const query = (args.query as string) || extractFromRaw('query') || '';

  // Clean string and handle double backslashes correctly (e.g. C:\\Users)
  const cleanedPath = typeof path === 'string' ? path.replace(/^[{[\s"'`]+|[}\]\s"'`]+$/g, '').replace(/\\\\/g, '\\').replace(/^[/\\]+/, '') : '';
  const isFileTool = ['write_file', 'edit_file', 'read_file', 'delete_path', 'rename_path', 'apply_patch'].includes(toolName);
  const pathParts = cleanedPath.split(/[\\/]+/).filter(Boolean);
  const fileName = pathParts.length > 0
    ? pathParts[pathParts.length - 1]
    : isFileTool
      ? (status === 'pending' || status === 'executing' ? 'file...' : 'file')
      : command || query || (status === 'pending' || status === 'executing' ? '...' : toolName);

  // Auto-detect error/pending from result content
  const effectiveFailed = status === 'failed' ||
    (status === 'completed' && resultContent && (
      resultContent.trimStart().startsWith('Error') ||
      resultContent.includes('Error:')
    ));

  const isDone = status === 'completed' && !effectiveFailed;
  const isFailed = effectiveFailed;
  const isInProgress = status === 'pending' || status === 'executing';

  // Prefer exact diff stats captured by the executor once the edit is computed.
  const totalLineMatch = resultContent?.match(/\((\d+)\s+lines\)/i);
  const totalLines = totalLineMatch ? Number(totalLineMatch[1]) : null;
  let lineBadge: string | null = null;
  const diffAdded = typeof args.__diffAdded === 'number' ? (args.__diffAdded as number) : null;
  const diffRemoved = typeof args.__diffRemoved === 'number' ? (args.__diffRemoved as number) : null;
  const editKind = typeof args.__editKind === 'string' ? String(args.__editKind) : null;
  if (diffAdded !== null && diffRemoved !== null && editKind === 'edit') {
    lineBadge = `+${diffAdded} -${diffRemoved}`;
  } else if (toolName === 'write_file') {
    if (typeof args.content === 'string') {
      lineBadge = `+${(args.content as string).split('\n').length} -0`;
    } else {
      const contentMatch = rawArgs.match(/"content"\s*:\s*"((?:[^"\\]|\\.)*)/);
      const rawContent = contentMatch ? contentMatch[1] : '';
      const lines = (rawContent.match(/\\n/g) || []).length + (rawContent ? 1 : 0);
      lineBadge = `+${lines} -0`;
    }
  } else if (toolName === 'edit_file') {
    const newStr = (args.replace as string) || extractFromRaw('replace') || '';
    const oldStr = (args.search as string) || extractFromRaw('search') || '';
    const added = newStr ? newStr.split('\n').length : 0;
    const removed = oldStr ? oldStr.split('\n').length : 0;
    lineBadge = `+${added} -${removed}`;
  } else if (toolName === 'read_file' && totalLines !== null) {
    lineBadge = `${totalLines} lines`;
  }

  const displayAction = typeof args.__displayAction === 'string'
    ? String(args.__displayAction)
    : (isDone || isFailed ? actionInfo.past : actionInfo.active);
  const reviewCount = typeof args.__reviewCount === 'number' ? (args.__reviewCount as number) : null;
  const readOffset = typeof args.offset === 'number' ? (args.offset as number) : 1;
  const readLimit = typeof args.limit === 'number' ? (args.limit as number) : null;
  const readStart = readOffset > 0 ? readOffset : 1;
  const readEnd = readLimit !== null
    ? readStart + Math.max(readLimit, 1) - 1
    : totalLines;

  const actionText = toolName === 'search_code' ? 'Searched for regex' : displayAction;
  const fileText = toolName === 'search_code'
    ? query
    : `${fileName}${reviewCount && reviewCount > 1 ? ` (${reviewCount} edits)` : ''}`;

  const handleOpen = cleanedPath && onOpenFile ? (e: React.MouseEvent) => { e.stopPropagation(); onOpenFile(cleanedPath, args); } : undefined;
  const [expanded, setExpanded] = useState(!defaultCollapsed);

  return (
    <div className="flex flex-col mb-1.5 font-sans">
      <div
        className="flex items-center gap-1.5 text-[13px] text-[#8a8a8a] cursor-pointer hover:text-[#a09d96] w-fit"
        onClick={() => setExpanded(!expanded)}
      >
        {toolName === 'run_command' ? (
          <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 10V3L4 14h7v7l9-11h-7z"/></svg>
        ) : toolName === 'search_code' ? (
          <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
        ) : toolName === 'list_directory' || toolName === 'create_directory' ? (
          <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 7v10a2 2 0 002 2h14a2 2 0 002-2V9a2 2 0 00-2-2h-6l-2-2H5a2 2 0 00-2 2z"/></svg>
        ) : toolName === 'read_file' ? (
          <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z"/><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z"/></svg>
        ) : toolName === 'write_file' || toolName === 'edit_file' ? (
          <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.75}><path strokeLinecap="round" strokeLinejoin="round" d="M15.232 5.232l3.536 3.536m-2.036-5.036a2.5 2.5 0 113.536 3.536L6.5 21.036H3v-3.572L16.732 3.732z" /></svg>
        ) : (
          <FileIcon name={fileName} size={14} />
        )}

        <span className="max-w-[260px] truncate" title={fileName}>
          {toolName === 'search_code'
            ? (query ? `Searched "${truncate(query, 30)}"` : 'Searched codebase')
            : toolName === 'run_command'
            ? (command ? `Ran ${truncate(command, 35)}` : 'Ran a command')
            : toolName === 'list_directory'
            ? `Listed ${fileName || 'directory'}`
            : toolName === 'create_directory'
            ? `Created folder ${fileName || ''}`
            : toolName === 'read_file'
            ? `Read ${fileName || 'file'}`
            : toolName === 'write_file'
            ? `Created ${fileName || 'file'}`
            : toolName === 'edit_file'
            ? `Edited ${fileName || 'file'}`
            : toolName === 'delete_path'
            ? `Deleted ${fileName || 'file'}`
            : toolName === 'rename_path'
            ? `Renamed ${fileName || 'file'}`
            : toolName === 'apply_patch'
            ? `Patched ${fileName || 'file'}`
            : `${actionInfo.past} ${fileName || 'file'}`}
        </span>

        <svg
          className={cn("w-3.5 h-3.5 transition-transform duration-200", expanded ? "" : "-rotate-90")}
          fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2}
        >
          <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
        </svg>

        {isInProgress && <Spinner className="w-3 h-3 text-amber-400 ml-1" />}
        {isFailed && <svg className="w-3 h-3 text-red-400 ml-1" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>}
      </div>

      {expanded && (
        <div className="flex items-center gap-1.5 text-[13px] mt-1">
          <span className="text-[#8a8a8a]">{actionText}</span>

          {handleOpen ? (
            <button
              onClick={handleOpen}
              className="text-[#6CB6FF] hover:underline focus:outline-none min-w-0 overflow-hidden text-ellipsis whitespace-nowrap"
              title={cleanedPath}
            >
              {fileText}
            </button>
          ) : (
            <span className="text-[#e8e4dc] font-medium min-w-0 overflow-hidden text-ellipsis whitespace-nowrap">
              {fileText}
            </span>
          )}

          {lineBadge && (
            <span className="flex items-center gap-1.5 whitespace-nowrap flex-shrink-0 ml-0.5">
              {lineBadge.split(' ').map((part, i) => {
                let colorClass = 'text-[#8a8a8a]';
                if (part.startsWith('+')) colorClass = 'text-[#3fb950]';
                if (part.startsWith('-')) colorClass = 'text-[#f85149]';
                return (
                  <span key={i} className={colorClass}>
                    {part}
                  </span>
                );
              })}
            </span>
          )}

          {toolName === 'read_file' && readEnd !== null && (
            <span className="text-[12px] text-[#8a8a8a] whitespace-nowrap flex-shrink-0">
              L{readStart}-L{readEnd}
            </span>
          )}
        </div>
      )}
    </div>
  );
}

export interface CommandRunCardProps {
  command: string;
  workspaceRoot: string;
  status: 'pending' | 'executing' | 'completed' | 'failed';
  output?: string;
  elapsedSecs?: number;
  isPendingApproval?: boolean;
  onRun?: () => void;
  onSkip?: () => void;
  onAutoApproveSession?: () => void;
  onSelect?: () => void;
  /** Collapse the card by default (used for older/historical messages). */
  defaultCollapsed?: boolean;
}

/** Compact command alert — same glowing pill style as UnifiedToolCard.
 *  The command is shown in the header pill; output expands below. */
export function CommandRunCard({
  command,
  workspaceRoot,
  status,
  output,
  elapsedSecs,
  isPendingApproval,
  onRun,
  onSkip,
  onAutoApproveSession,
  onSelect,
  defaultCollapsed,
}: CommandRunCardProps) {
  const isFailed = status === 'failed';
  const isDone = status === 'completed';
  const isInProgress = status === 'executing';
  const isPending = status === 'pending';
  const [expanded, setExpanded] = useState(!defaultCollapsed && (isPending || isInProgress || isDone || isFailed));
  const [showFullOutput, setShowFullOutput] = useState(false);

  useEffect(() => {
    // Keep approval/pending cards open so the Run/Skip controls stay visible;
    // otherwise respect the caller's defaultCollapsed preference.
    if (isPending) {
      setExpanded(true);
    }
  }, [isPending]);

  // Truncate output to last 100 lines by default to prevent browser freezes
  const MAX_DISPLAY_LINES = 100;
  const outputLines = output ? output.split('\n') : [];
  const truncated = outputLines.length > MAX_DISPLAY_LINES && !showFullOutput;
  const displayOutput = truncated ? outputLines.slice(-MAX_DISPLAY_LINES).join('\n') : output;

  const handleCopy = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    if (!command) return;
    navigator.clipboard.writeText(command).catch(() => {});
  };

  const statusColor = isFailed
    ? 'text-red-400'
    : isDone
    ? 'text-[#a09d96]'
    : 'text-amber-400/80';

  const handleSelect = () => onSelect?.();

  return (
    <div className="my-1 max-w-full" title={workspaceRoot}>
      {/* Alert pill header */}
      <div
        role="button"
        tabIndex={0}
        onClick={() => {
          setExpanded((v) => !v);
          handleSelect();
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            setExpanded((v) => !v);
          }
        }}
        className={cn(
          'group flex items-center gap-1.5 text-[12px] font-mono transition-all cursor-pointer overflow-hidden my-0.5',
          isFailed ? 'text-red-400' : isDone ? 'text-[#a09d96]' : 'text-amber-400/80 animate-pulse'
        )}
      >
        <svg
          className={cn('w-3.5 h-3.5 flex-shrink-0', statusColor)}
          fill="none"
          stroke="currentColor"
          viewBox="0 0 24 24"
        >
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 10V3L4 14h7v7l9-11h-7z" />
        </svg>
        <span className="flex-1 min-w-0 whitespace-nowrap overflow-hidden text-ellipsis text-left text-[#e8e4dc] font-medium" title={command}>
          {command}
        </span>

        {isInProgress && <Spinner className="w-3 h-3 text-amber-400 flex-shrink-0" />}
        {isDone && !isInProgress && (
          <svg className="w-3 h-3 text-emerald-400 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
          </svg>
        )}
        {isFailed && !isInProgress && (
          <svg className="w-3 h-3 text-red-400 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
          </svg>
        )}

        <button
          type="button"
          onClick={handleCopy}
          className="click-scale text-[#5B6D86] hover:text-white transition-colors flex-shrink-0"
          title="Copy command"
        >
          <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
            <path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1" />
          </svg>
        </button>

        <svg
          className={cn('w-3 h-3 flex-shrink-0 transition-transform', expanded && 'rotate-180')}
          fill="none"
          stroke="currentColor"
          viewBox="0 0 24 24"
        >
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
        </svg>
      </div>

      {/* Pending approval buttons */}
      {isPendingApproval && (
        <div className="flex items-center gap-2 px-3 py-2 mt-1">
          <button
            onClick={onRun}
            className="click-scale flex items-center gap-1 px-3 py-1 text-[11px] font-medium rounded-lg bg-[#5a9a6e]/20 hover:bg-[#5a9a6e]/30 text-[#7AC090] transition-all"
          >
            <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
            </svg>
            Run
          </button>
          <button
            onClick={onSkip}
            className="click-scale flex items-center gap-1 px-3 py-1 bg-[#252320] hover:bg-[#2c2a26] text-[#B1ADA1] text-[11px] font-medium rounded-lg transition-all"
          >
            <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
            Skip
          </button>
          {onAutoApproveSession && (
            <button
              onClick={onAutoApproveSession}
              className="click-scale flex items-center gap-1 px-3 py-1 bg-[#4F86E5]/10 hover:bg-[#4F86E5]/20 text-[#4F86E5] text-[11px] font-medium rounded-lg transition-all ml-auto"
              title="Automatically approve all commands for the rest of this session"
            >
              <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 10V3L4 14h7v7l9-11h-7z" />
              </svg>
              Auto-approve for session
            </button>
          )}
        </div>
      )}

      {/* Expandable output */}
      {expanded && (
        <div className="mt-1 rounded-lg border border-[rgba(250,249,245,0.07)] bg-[#0D0D0D] overflow-hidden">
          <div className="max-h-60 overflow-y-auto px-3 py-2">
            {isInProgress && (
              <div className="flex items-center gap-1.5 mb-1.5">
                <Spinner className="w-3 h-3 text-[#D4A843]" />
                <span className="text-[10px] text-[#D4A843]">
                  Running{elapsedSecs !== undefined ? ` (${elapsedSecs}s)` : ''}...
                </span>
              </div>
            )}
            {isPending && !isPendingApproval && (
              <div className="flex items-center gap-1.5 mb-1.5">
                <Spinner className="w-3 h-3 text-[#5B6D86]" />
                <span className="text-[10px] text-[#5B6D86]">Waiting...</span>
              </div>
            )}
            {(isDone || isInProgress) && output && (
              <pre className="text-[11px] text-[#A3B3C9] font-mono whitespace-pre-wrap break-words">{displayOutput}</pre>
            )}
            {isFailed && (
              <pre className="text-[11px] text-[#E07070] font-mono whitespace-pre-wrap break-words">{displayOutput || 'Command failed or was skipped'}</pre>
            )}
            {truncated && (
              <button
                onClick={() => setShowFullOutput(true)}
                className="mt-1 text-[10px] text-[#5B6D86] hover:text-[#8FA1B8] transition-colors"
              >
                Show all {outputLines.length} lines
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
