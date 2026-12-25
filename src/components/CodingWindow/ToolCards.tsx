import { useEffect, useRef, useState } from 'react';
import { FileIcon } from '../../lib/coding/fileIcons';
import { cn } from '../../lib/utils';
import { Card } from '../ui/card';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '../ui/collapsible';

function truncate(str: string, maxLen: number) {
  if (str.length <= maxLen) return str;
  return str.slice(0, maxLen - 1) + '…';
}

/** Format a real elapsed duration for a tool row. Never called without a value. */
export function formatToolDuration(durationMs?: number | null): string | null {
  if (durationMs == null || !Number.isFinite(durationMs) || durationMs < 1_000) return null;
  const totalSecs = Math.round(durationMs / 1_000);
  if (totalSecs < 60) return `${totalSecs}s`;
  return `${Math.floor(totalSecs / 60)}m ${totalSecs % 60}s`;
}

/** Explicit work-log line used when the runner measured a real duration. */
export function formatWorkedFor(durationMs?: number | null): string | null {
  const duration = formatToolDuration(durationMs);
  return duration ? `Worked for ${duration}` : null;
}

/** A compact, factual summary for successful tool output shown in the timeline. */
export function getToolResultSummary(toolName: string, resultContent?: string): string | null {
  const result = resultContent?.trim();
  if (!result || /^error\b/i.test(result)) return null;

  if (toolName === 'glob') {
    const matches = result.match(/^\[glob:\s*(.*?)\s+—\s*(\d+)\s+matches?\]/i);
    if (matches) {
      const count = Number(matches[2]);
      return `${count} ${count === 1 ? 'file' : 'files'} match "${matches[1]}"`;
    }
    const noMatches = result.match(/^\[glob:\s*(.*?)\]\s*No matches\.?$/i);
    if (noMatches) return `No files match "${noMatches[1]}"`;
  }

  const firstLine = result.split('\n').find((line) => line.trim().length > 0)?.trim();
  if (!firstLine) return null;

  // Executor results lead with a factual bracket header such as
  // `[grep: "foo" — 12 matches across 3 files]`. Stripping the bracket outright
  // discarded the only counts the card had, leaving a bare action label.
  const bracketOnly = firstLine.match(/^\[([^\]]+)\]$/);
  if (bracketOnly) {
    // Drop the tool-name prefix; the card header already names the action.
    const facts = bracketOnly[1].replace(/^[a-z_]+:\s*/i, '').trim();
    return facts ? truncate(facts, 110) : null;
  }

  const withoutHeader = firstLine.replace(/^\[[^\]]+\]\s*/, '').trim();
  return truncate(withoutHeader || firstLine, 110);
}

/** Inline spinner SVG for tool call cards */
export function Spinner({ className = '' }: { className?: string }) {
  return (
    <svg
      className={`animate-spin ${className}`}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3" strokeOpacity="0.2" />
      <path d="M12 2a10 10 0 0 1 10 10" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
    </svg>
  );
}

/**
 * Only show a path once it looks like a real file/folder name — not partial
 * stream fragments like "c:" or "src/" mid-type.
 */
export function isDisplayableToolPath(path: string): boolean {
  const cleaned = path
    .replace(/^[{[\s"'`]+|[}\]\s"'`]+$/g, '')
    .replace(/\\\\/g, '\\')
    .trim();
  if (!cleaned) return false;
  // Bare drive / root fragments while JSON is still streaming
  if (/^[a-zA-Z]:\\?$/.test(cleaned)) return false;
  if (/^[/\\]+$/.test(cleaned)) return false;
  if (cleaned.endsWith('/') || cleaned.endsWith('\\')) return false;
  const base = cleaned.split(/[\\/]+/).filter(Boolean).pop() || '';
  if (!base || base.length < 2) return false;
  // Single short token without extension (e.g. "c", "sr") — wait for more
  if (!/[\\/]/.test(cleaned) && !/\.[a-zA-Z0-9]{1,12}$/.test(base) && base.length < 3) {
    return false;
  }
  return true;
}

/**
 * Paths safe to pin as Sources / context files.
 * Rejects shell commands, dirs, stream fragments, and bare words.
 */
export function isPinableContextFilePath(path: string): boolean {
  if (!isDisplayableToolPath(path)) return false;
  const cleaned = path
    .replace(/^[{[\s"'`]+|[}\]\s"'`]+$/g, '')
    .replace(/\\\\/g, '\\')
    .trim();
  // Shell-ish strings are not files
  if (/[|&;<>]/.test(cleaned)) return false;
  if (/\s/.test(cleaned) && !/^[a-zA-Z]:[\\/]/.test(cleaned) && !cleaned.startsWith('/')) {
    return false;
  }
  const base = cleaned.split(/[\\/]+/).filter(Boolean).pop() || '';
  if (/\.[a-zA-Z0-9]{1,16}$/.test(base)) return true;
  return /^(Dockerfile|Makefile|LICENSE|README|Gemfile|Procfile|Cargo\.toml|go\.mod)$/i.test(base);
}

/** Estimate line count from a JSON-escaped content string while streaming. */
export function estimateLinesFromRawJsonString(rawEscaped: string): number {
  if (!rawEscaped) return 0;
  // Count \n escapes plus one for the first line if non-empty
  const newlines = (rawEscaped.match(/\\n/g) || []).length;
  return newlines + (rawEscaped.length > 0 ? 1 : 0);
}

export interface SubagentToolCardProps {
  toolName: string;
  args: Record<string, unknown>;
  status: 'pending' | 'executing' | 'completed' | 'failed';
  resultContent?: string;
  onSelect?: (path: string, args: Record<string, unknown>) => void;
  defaultCollapsed?: boolean;
}

/** Parsed subagent task from streaming or completed args. */
interface SubagentTaskInfo {
  agent: string;
  description: string;
}

function parseSubagentTasks(args: Record<string, unknown>, rawArgs: string): SubagentTaskInfo[] {
  const extract = (key: string): string => {
    if (typeof args[key] === 'string') return args[key] as string;
    const re = new RegExp(`["']${key}["']\\s*:\\s*["']([^"']+)["']`);
    const m = rawArgs.match(re);
    return m ? m[1] : '';
  };
  const agent = extract('agent') || extract('Agent');
  const description = extract('description') || extract('Description') ||
    extract('prompt') || extract('goal');
  if (agent || description) return [{ agent, description }];

  // batch_task: parse tasks array
  const tasksRaw = typeof args.tasks === 'string' ? args.tasks : '';
  if (tasksRaw) {
    try {
      const parsed = JSON.parse(tasksRaw);
      if (Array.isArray(parsed)) {
        return parsed.map((t: { agent?: string; description?: string }) => ({
          agent: t.agent || '',
          description: t.description || '',
        }));
      }
    } catch { /* streaming, not complete yet */ }
  }
  // Try partial extraction from raw
  const tasksMatch = rawArgs.match(/"tasks"\s*:\s*\[/);
  if (tasksMatch) {
    const agentMatches = [...rawArgs.matchAll(/"agent"\s*:\s*"([^"]+)"/g)];
    const descMatches = [...rawArgs.matchAll(/"description"\s*:\s*"([^"]+)"/g)];
    if (agentMatches.length > 0) {
      return agentMatches.map((m, i) => ({
        agent: m[1],
        description: descMatches[i]?.[1] || '',
      }));
    }
  }
  return [];
}

/**
 * Claude Code-style subagent card. Shows a bordered box with one row per
 * subagent: agent name badge + task description, spinner while running,
 * check/x when done. Shows a loading shimmer while the task text is still
 * streaming (never a bare ","). Whole box is clickable → opens the
 * subagents inspector view.
 */
export function SubagentToolCard({
  toolName,
  args,
  status,
  resultContent,
  onSelect,
  defaultCollapsed = true,
}: SubagentToolCardProps) {
  const rawArgs = (args.__raw as string | undefined) || '';
  const tasks = parseSubagentTasks(args, rawArgs);
  const isInProgress = status === 'pending' || status === 'executing';
  const isDone = status === 'completed';
  const isFailed = status === 'failed' ||
    (status === 'completed' && !!resultContent && resultContent.trimStart().startsWith('Error'));
  const isBatch = toolName === 'batch_task';
  const [expanded, setExpanded] = useState(!defaultCollapsed);

  useEffect(() => {
    if (!defaultCollapsed) setExpanded(true);
  }, [defaultCollapsed]);

  const hasTaskInfo = tasks.length > 0 && tasks.some(t => t.description || t.agent);
  const runningCount = isInProgress ? tasks.length : 0;

  const handleClick = () => {
    if (onSelect) {
      onSelect('', args);
    } else {
      setExpanded(!expanded);
    }
  };

  return (
    <div className="flex flex-col mb-1.5 font-sans">
      <div
        className="border border-canvas-hairline rounded-[10px] px-2.5 py-2 cursor-pointer transition-colors bg-canvas-surface hover:bg-canvas-elevated"
        onClick={handleClick}
      >
        {/* Header row */}
        <div className="flex items-center gap-1.5 text-[13px]">
          <svg className="w-3.5 h-3.5 flex-shrink-0 text-ink-muted" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z" />
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
          </svg>
          <span className={cn(
            'font-medium',
            isInProgress ? 'text-ink-muted' : isFailed ? 'text-ink font-semibold' : 'text-ink-soft',
          )}>
            {isBatch
              ? `${tasks.length || 0} parallel subagent${tasks.length !== 1 ? 's' : ''}`
              : 'Subagent'}
          </span>
          {/* Status indicator */}
          {isInProgress && (
            <span className="flex items-center gap-1 text-[12px] text-ink-muted">
              <Spinner className="w-3 h-3" />
              {runningCount > 0 ? `running ${runningCount}…` : 'starting…'}
            </span>
          )}
          {isDone && !isFailed && (
            <svg className="w-3.5 h-3.5 text-ink-dim flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
            </svg>
          )}
          {isFailed && (
            <svg className="w-3.5 h-3.5 text-ink-muted flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          )}
          <div className="flex-1" />
          {/* Inspector chevron */}
          <svg className="w-3 h-3 text-ink-muted flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2} aria-hidden="true">
            <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
          </svg>
        </div>
        {/* Task rows */}
        <div className="mt-1.5 space-y-1">
          {hasTaskInfo ? (
            tasks.map((t, i) => (
              <div key={i} className="flex items-start gap-1.5 text-[12.5px] min-w-0">
                {/* Agent badge */}
                <Badge variant="outline" className="flex-shrink-0 rounded px-1.5 py-0.5 font-mono text-[11px] font-medium">
                  {t.agent || 'agent'}
                </Badge>
                {/* Task description */}
                <span className="text-ink-soft min-w-0 overflow-hidden text-ellipsis whitespace-nowrap">
                  {t.description ? truncate(t.description, 60) : '…'}
                </span>
              </div>
            ))
          ) : (
            /* Loading shimmer when task text hasn't streamed yet */
            <div className="flex items-center gap-1.5 text-[12.5px]">
              <div className="h-4 w-14 rounded bg-canvas-hairline animate-pulse" />
              <div className="h-3.5 flex-1 max-w-[200px] rounded bg-canvas-hairline animate-pulse" />
            </div>
          )}
        </div>
      </div>
    </div>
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
  /** Real elapsed time for this call, when the runner measured it. */
  durationMs?: number | null;
}

/** Unified tool card — used both during live execution and in chat history.
 *  Shows ONE card per tool call with filename, action, and live +/- line info. */
export function UnifiedToolCard({
  toolName,
  args,
  status,
  resultContent,
  onOpenFile,
  onSelect: _onSelect,
  defaultCollapsed = true,
  durationMs,
}: UnifiedToolCardProps) {
  // Delegate subagent tools to the dedicated boxed card (Claude Code style).
  // wait_tasks stays on the generic card: SubagentToolCard only parses
  // agent/description/tasks args and would show an eternal shimmer for
  // task_ids; the generic card has a dedicated wait_tasks label below.
  if (toolName === 'task' || toolName === 'batch_task' || toolName === 'check_subagent' || toolName === 'list_subagents') {
    return (
      <SubagentToolCard
        toolName={toolName}
        args={args}
        status={status}
        resultContent={resultContent}
        onSelect={_onSelect}
        defaultCollapsed={defaultCollapsed}
      />
    );
  }
  const actionMap: Record<string, { active: string; past: string }> = {
    read_file: { active: 'Reading', past: 'Read' },
    write_file: { active: 'Creating', past: 'Created' },
    edit_file: { active: 'Editing', past: 'Edited' },
    apply_patch: { active: 'Patching', past: 'Patched' },
    batch_patch: { active: 'Patching', past: 'Patched' },
    list_directory: { active: 'Listing', past: 'Listed' },
    search_code: { active: 'Searching', past: 'Searched' },
    grep: { active: 'Searching', past: 'Searched' },
    glob: { active: 'Finding', past: 'Found' },
    run_command: { active: 'Running', past: 'Ran' },
    create_directory: { active: 'Creating folder', past: 'Created folder' },
    delete_path: { active: 'Deleting', past: 'Deleted' },
    rename_path: { active: 'Renaming', past: 'Renamed' },
    task: { active: 'Running subagent', past: 'Subagent finished' },
    batch_task: { active: 'Running parallel subagents', past: 'Parallel subagents finished' },
    check_subagent: { active: 'Checking subagent', past: 'Checked subagent' },
    list_subagents: { active: 'Listing subagents', past: 'Listed subagents' },
    wait_tasks: { active: 'Waiting for subagents', past: 'Collected subagent results' },
    websearch: { active: 'Searching the web', past: 'Searched the web' },
    webfetch: { active: 'Fetching page', past: 'Fetched page' },
    memory_store: { active: 'Storing memory', past: 'Stored memory' },
    memory_recall: { active: 'Recalling memory', past: 'Recalled memory' },
    memory_forget: { active: 'Forgetting memory', past: 'Forgot memory' },
    search_codebase: { active: 'Searching codebase', past: 'Searched codebase' },
    find_symbol: { active: 'Finding symbol', past: 'Found symbol' },
    get_callers: { active: 'Finding callers', past: 'Found callers' },
    get_callees: { active: 'Finding callees', past: 'Found callees' },
    get_implementations: { active: 'Finding implementations', past: 'Found implementations' },
    blast_radius: { active: 'Checking blast radius', past: 'Checked blast radius' },
    run_tests: { active: 'Running tests', past: 'Ran tests' },
    lsp: { active: 'Querying language server', past: 'Queried language server' },
    skill: { active: 'Loading skill', past: 'Loaded skill' },
    todowrite: { active: 'Updating tasks', past: 'Updated tasks' },
    start_process: { active: 'Starting process', past: 'Started process' },
    read_process_output: { active: 'Reading process output', past: 'Read process output' },
    kill_process: { active: 'Stopping process', past: 'Stopped process' },
    list_processes: { active: 'Listing processes', past: 'Listed processes' },
    monitor: { active: 'Monitoring', past: 'Monitored' },
    git_status: { active: 'Checking git status', past: 'Checked git status' },
    git_diff: { active: 'Reading git diff', past: 'Read git diff' },
    git_commit: { active: 'Committing', past: 'Committed' },
    git_branch: { active: 'Switching branch', past: 'Switched branch' },
    create_checkpoint: { active: 'Creating checkpoint', past: 'Created checkpoint' },
    undo_checkpoint: { active: 'Restoring checkpoint', past: 'Restored checkpoint' },
    search_mcp_tools: { active: 'Searching MCP tools', past: 'Searched MCP tools' },
    attempt_completion: { active: 'Completing', past: 'Completed' },
  };
  // MCP tools are discovered at runtime, so derive a readable action from the
  // `mcp_<server>_<tool>` naming convention rather than falling back to "Done".
  const mcpAction = ((): { active: string; past: string } | null => {
    if (!toolName.startsWith('mcp_')) return null;
    const readable = toolName.slice(4).replace(/_/g, ' ').trim();
    if (!readable) return null;
    return { active: `Running ${readable}`, past: `Ran ${readable}` };
  })();
  const actionInfo = actionMap[toolName] || mcpAction || { active: 'Working', past: 'Done' };

  // Extract path/filename from args (handles both parsed and raw streaming args)
  const rawArgs = (args.__raw as string | undefined) || '';
  const extractFromRaw = (key: string): string => {
    // Require a closed quote so we don't treat mid-stream `"path":"c:` as final.
    const re = new RegExp(`["']${key}["']\\s*:\\s*["']([^"']+)["']`);
    const m = rawArgs.match(re);
    return m ? m[1] : '';
  };
  // Partial path for line-count only (may still be incomplete for display)
  const extractPartialFromRaw = (key: string): string => {
    const re = new RegExp(`["']${key}["']\\s*:\\s*["']([^"']*)`);
    const m = rawArgs.match(re);
    return m ? m[1] : '';
  };
  const pathKeys = [
    'TargetFile',
    'path',
    'file',
    'file_path',
    'filepath',
    'filename',
    'target_file',
    'old_path',
    'source',
    'AbsolutePath',
    'SearchPath',
    'DirectoryPath',
  ];

  let path = '';
  for (const k of pathKeys) {
    const v = extractFromRaw(k);
    if (v) {
      path = v;
      break;
    }
  }
  if (!path) {
    for (const k of pathKeys) {
      const v = args[k];
      if (typeof v === 'string' && v) {
        path = v;
        break;
      }
    }
  }
  // Prefer fully-closed path; fall back to partial only for stats if needed
  if (!path) {
    for (const k of pathKeys) {
      const v = extractPartialFromRaw(k);
      if (v && isDisplayableToolPath(v)) {
        path = v;
        break;
      }
    }
  }

  const command =
    (typeof args.command === 'string' ? args.command : '') ||
    extractFromRaw('command') ||
    '';
  const commandReady = Boolean(command) || Boolean(extractFromRaw('command'));
  const query =
    (typeof args.query === 'string' ? args.query : '') ||
    extractFromRaw('query') ||
    '';
  const pattern =
    (typeof args.pattern === 'string' ? args.pattern : '') ||
    extractFromRaw('pattern') ||
    '';
  const webUrl =
    (typeof args.url === 'string' ? args.url : '') ||
    extractFromRaw('url') ||
    '';

  const cleanedPath =
    typeof path === 'string'
      ? path
          .replace(/^[{[\s"'`]+|[}\]\s"'`]+$/g, '')
          .replace(/\\\\/g, '\\')
          .replace(/^[/\\]+/, '')
      : '';
  const pathReady = isDisplayableToolPath(cleanedPath);
  const pathParts = cleanedPath.split(/[\\/]+/).filter(Boolean);
  const fileName = pathReady && pathParts.length > 0 ? pathParts[pathParts.length - 1] : '';

  // Auto-detect error/pending from result content
  const effectiveFailed =
    status === 'failed' ||
    (status === 'completed' &&
      resultContent &&
      (resultContent.trimStart().startsWith('Error') || resultContent.includes('Error:')));

  const isDone = status === 'completed' && !effectiveFailed;
  const isFailed = !!effectiveFailed;
  const isInProgress = status === 'pending' || status === 'executing';

  // Prefer exact diff stats from executor; fall back to live estimates from
  // streamed content so the user sees +N -M update in real time.
  const totalLineMatch = resultContent?.match(/\((\d+)\s+lines\)/i);
  const totalLines = totalLineMatch ? Number(totalLineMatch[1]) : null;
  let addedLines: number | null =
    typeof args.__diffAdded === 'number' ? (args.__diffAdded as number) : null;
  let removedLines: number | null =
    typeof args.__diffRemoved === 'number' ? (args.__diffRemoved as number) : null;
  const editKind = typeof args.__editKind === 'string' ? String(args.__editKind) : null;

  if (toolName === 'write_file' && addedLines === null) {
    if (typeof args.content === 'string') {
      addedLines = (args.content as string).split('\n').length;
      removedLines = 0;
    } else {
      const contentMatch = rawArgs.match(/"content"\s*:\s*"((?:[^"\\]|\\.)*)/);
      const rawContent = contentMatch ? contentMatch[1] : '';
      if (rawContent) {
        addedLines = estimateLinesFromRawJsonString(rawContent);
        removedLines = 0;
      }
    }
  } else if ((toolName === 'edit_file' || toolName === 'apply_patch') && addedLines === null) {
    const newStr =
      (typeof args.replace === 'string' ? args.replace : '') ||
      extractFromRaw('replace') ||
      (typeof args.new_string === 'string' ? args.new_string : '') ||
      '';
    const oldStr =
      (typeof args.search === 'string' ? args.search : '') ||
      extractFromRaw('search') ||
      (typeof args.old_string === 'string' ? args.old_string : '') ||
      '';
    if (newStr || oldStr) {
      addedLines = newStr ? newStr.split('\n').length : 0;
      removedLines = oldStr ? oldStr.split('\n').length : 0;
    }
  }

  let lineBadge: string | null = null;
  if (addedLines !== null && removedLines !== null) {
    lineBadge = `+${addedLines} -${removedLines}`;
  } else if (toolName === 'read_file' && totalLines !== null) {
    lineBadge = `${totalLines} lines`;
  } else if (editKind === 'edit' && addedLines !== null && removedLines !== null) {
    lineBadge = `+${addedLines} -${removedLines}`;
  }

  const displayAction =
    typeof args.__displayAction === 'string'
      ? String(args.__displayAction)
      : isDone || isFailed
        ? actionInfo.past
        : actionInfo.active;

  const reviewCount = typeof args.__reviewCount === 'number' ? (args.__reviewCount as number) : null;
  const readOffset = typeof args.offset === 'number' ? (args.offset as number) : 1;
  const readLimit = typeof args.limit === 'number' ? (args.limit as number) : null;
  const readStart = readOffset > 0 ? readOffset : 1;
  const readEnd =
    readLimit !== null ? readStart + Math.max(readLimit, 1) - 1 : totalLines;

  // Build the primary one-line label. Never show past-tense "Created" while
  // the tool is still running; never show incomplete paths like "c:".
  const buildLabel = (): string => {
    if (toolName === 'task') {
      // Support both subagents-branch fields (prompt/goal) and parity `agent`+`description`.
      const taskGoal = (typeof args.description === 'string' ? args.description : '') ||
                       (typeof args.prompt === 'string' ? args.prompt : '') ||
                       (typeof args.goal === 'string' ? args.goal : '') ||
                       extractFromRaw('description') ||
                       extractFromRaw('prompt') ||
                       extractFromRaw('goal') ||
                       extractFromRaw('Prompt') || '';
      const agentName = (typeof args.agent === 'string' ? args.agent : '') ||
                        extractFromRaw('agent') || '';
      const prefix = agentName
        ? `${isInProgress ? 'Running' : 'Ran'} ${agentName}`
        : (isInProgress ? 'Running subagent' : 'Subagent finished');
      if (!taskGoal) return isInProgress ? 'Running subagent…' : 'Subagent finished';
      return `${prefix} "${truncate(taskGoal, 40)}"`;
    }
    if (toolName === 'batch_task') {
      const tasksRaw = (typeof args.tasks === 'string' ? args.tasks : '') || '';
      let count = 0;
      try { count = JSON.parse(tasksRaw).length; } catch { /* ignore */ }
      if (count === 0) return isInProgress ? 'Running parallel subagents…' : 'Parallel subagents finished';
      return `${isInProgress ? 'Running' : 'Finished'} ${count} parallel subagents`;
    }
    if (toolName === 'check_subagent') {
      const subId = (typeof args.subagentId === 'string' ? args.subagentId : '') || '';
      if (!subId) return isInProgress ? 'Checking subagent…' : 'Checked subagent';
      return `${isInProgress ? 'Checking' : 'Checked'} subagent ${subId.slice(0, 16)}`;
    }
    if (toolName === 'list_subagents') {
      return isInProgress ? 'Listing subagents…' : 'Listed subagents';
    }
    if (toolName === 'wait_tasks') {
      const rawIds = (typeof args.task_ids === 'string' ? args.task_ids : '') || '';
      let count = 0;
      try { const p = JSON.parse(rawIds); if (Array.isArray(p)) count = p.length; } catch { count = rawIds.split(',').filter(Boolean).length; }
      const label = count > 0 ? `${count} subagent${count !== 1 ? 's' : ''}` : 'subagents';
      return isInProgress ? `Waiting for ${label}…` : `Collected ${label} results`;
    }
    if (toolName === 'websearch') {
      const q = (typeof args.query === 'string' ? args.query : '') || extractFromRaw('query') || '';
      if (!q) return isInProgress ? 'Searching the web…' : 'Searched the web';
      return `${isInProgress ? 'Searching' : 'Searched'} "${truncate(q, 40)}"`;
    }
    if (toolName === 'webfetch') {
      const u = (typeof args.url === 'string' ? args.url : '') || extractFromRaw('url') || '';
      if (!u) return isInProgress ? 'Fetching page…' : 'Fetched page';
      // Show just the hostname + path start for readability
      let short = u;
      try { short = new URL(u).hostname + new URL(u).pathname.slice(0, 30); } catch { /* keep raw */ }
      return `${isInProgress ? 'Fetching' : 'Fetched'} ${truncate(short, 45)}`;
    }
    if (toolName === 'memory_store') {
      const entity = (typeof args.entity === 'string' ? args.entity : '') || extractFromRaw('entity') || '';
      if (!entity) return isInProgress ? 'Storing memory…' : 'Stored memory';
      return `${isInProgress ? 'Remembering' : 'Remembered'} ${truncate(entity, 35)}`;
    }
    if (toolName === 'memory_recall') {
      const q = (typeof args.query === 'string' ? args.query : '') || extractFromRaw('query') || '';
      if (!q) return isInProgress ? 'Recalling…' : 'Recalled memory';
      return `${isInProgress ? 'Recalling' : 'Recalled'} "${truncate(q, 35)}"`;
    }
    if (toolName === 'memory_forget') {
      return isInProgress ? 'Forgetting…' : 'Forgot memory';
    }
    if (toolName === 'search_code' || toolName === 'grep') {
      const search = query || pattern;
      if (!search) return isInProgress ? 'Searching…' : 'Searched codebase';
      return `${isInProgress ? 'Searching' : 'Searched'} "${truncate(search, 30)}"`;
    }
    if (toolName === 'glob') {
      if (!pattern) return isInProgress ? 'Finding files…' : 'Found files';
      const summary = isDone ? getToolResultSummary(toolName, resultContent) : null;
      return summary ?? `${isInProgress ? 'Finding files matching' : 'Searched for'} "${truncate(pattern, 36)}"`;
    }
    if (toolName === 'run_command') {
      if (!commandReady) return isInProgress ? 'Running…' : 'Ran a command';
      return `${isInProgress ? 'Running' : 'Ran'} ${truncate(command, 40)}`;
    }
    if (toolName === 'list_directory') {
      if (!pathReady) return isInProgress ? 'Listing…' : 'Listed directory';
      return `${isInProgress ? 'Listing' : 'Listed'} ${fileName}`;
    }
    if (toolName === 'create_directory') {
      if (!pathReady) return isInProgress ? 'Creating folder…' : 'Created folder';
      return `${isInProgress ? 'Creating folder' : 'Created folder'} ${fileName}`;
    }
    if (toolName === 'write_file') {
      if (!pathReady) return isInProgress ? 'Creating file…' : 'Created file';
      return `${isInProgress ? 'Creating' : 'Created'} ${fileName}`;
    }
    if (toolName === 'edit_file' || toolName === 'apply_patch' || toolName === 'batch_patch') {
      if (!pathReady) return isInProgress ? 'Editing…' : 'Edited file';
      return `${isInProgress ? 'Editing' : 'Edited'} ${fileName}${
        reviewCount && reviewCount > 1 ? ` (${reviewCount} edits)` : ''
      }`;
    }
    if (toolName === 'read_file') {
      if (!pathReady) return isInProgress ? 'Reading…' : 'Read file';
      return `${isInProgress ? 'Reading' : 'Read'} ${fileName}`;
    }
    if (toolName === 'delete_path') {
      if (!pathReady) return isInProgress ? 'Deleting…' : 'Deleted file';
      return `${isInProgress ? 'Deleting' : 'Deleted'} ${fileName}`;
    }
    if (toolName === 'rename_path') {
      if (!pathReady) return isInProgress ? 'Renaming…' : 'Renamed file';
      return `${isInProgress ? 'Renaming' : 'Renamed'} ${fileName}`;
    }
    if (!pathReady && !command && !query) {
      return isInProgress ? `${actionInfo.active}…` : actionInfo.past;
    }
    return `${displayAction}${fileName ? ` ${fileName}` : ''}`;
  };

  const label = buildLabel();
  const durationLabel = formatToolDuration(durationMs);
  const workedFor = formatWorkedFor(durationMs);
  const resultSummary = getToolResultSummary(toolName, resultContent);
  const resultPreview = resultContent
    ? truncate(resultContent.trim(), 1_200)
    : '';
  const fileText = pathReady
    ? `${fileName}${reviewCount && reviewCount > 1 ? ` (${reviewCount} edits)` : ''}`
    : '';

  const handleOpen =
    pathReady && cleanedPath && onOpenFile
      ? (e: React.MouseEvent) => {
          e.stopPropagation();
          onOpenFile(cleanedPath, args);
        }
      : undefined;
  const [expanded, setExpanded] = useState(!defaultCollapsed);

  // Keep expanded view in sync when defaultCollapsed flips for live cards
  useEffect(() => {
    if (!defaultCollapsed) setExpanded(true);
  }, [defaultCollapsed]);

  const LineBadge = lineBadge ? (
    <span className="flex items-center gap-1.5 whitespace-nowrap flex-shrink-0 ml-0.5 font-mono text-[12px]">
      {lineBadge.split(' ').map((part, i) => {
        let colorClass = 'text-ink-muted';
        if (part.startsWith('+')) colorClass = 'text-ink font-medium';
        if (part.startsWith('-')) colorClass = 'text-ink-muted font-medium';
        return (
          <span key={i} className={colorClass}>
            {part}
          </span>
        );
      })}
    </span>
  ) : null;

  return (
    <div className="flex flex-col mb-2 font-sans">
      <Button
        type="button"
        variant="outline"
        aria-expanded={expanded}
        className="w-full max-w-full justify-start gap-2 rounded-[10px] px-3 py-2 text-left text-[13px] font-normal"
        onClick={() => setExpanded(!expanded)}
      >
        {toolName === 'task' || toolName === 'batch_task' || toolName === 'check_subagent' || toolName === 'list_subagents' ? (
          <svg className="w-3.5 h-3.5 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z" />
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
          </svg>
        ) : toolName === 'run_command' ? (
          <svg className="w-3.5 h-3.5 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 10V3L4 14h7v7l9-11h-7z" />
          </svg>
        ) : toolName === 'search_code' || toolName === 'grep' ? (
          <svg className="w-3.5 h-3.5 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
            <circle cx="11" cy="11" r="8" />
            <line x1="21" y1="21" x2="16.65" y2="16.65" />
          </svg>
        ) : toolName === 'websearch' ? (
          <svg className="w-3.5 h-3.5 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
            <circle cx="12" cy="12" r="10" />
            <line x1="2" y1="12" x2="22" y2="12" />
            <path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" />
          </svg>
        ) : toolName === 'webfetch' ? (
          <svg className="w-3.5 h-3.5 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 12a9 9 0 01-9 9m9-9a9 9 0 00-9-9m9 9H3m9 9a9 9 0 01-9-9m9 9c1.657 0 3-4.03 3-9s-1.343-9-3-9m0 18c-1.657 0-3-4.03-3-9s1.343-9 3-9m-9 9a9 9 0 019-9" />
          </svg>
        ) : toolName === 'memory_store' || toolName === 'memory_recall' || toolName === 'memory_forget' ? (
          <svg className="w-3.5 h-3.5 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9.663 17h4.673M12 3v1m6.364 1.636l-.707.707M21 12h-1M4 12H3m3.343-5.657l-.707-.707m2.828 9.9a5 5 0 117.072 0l-.548.547A3.374 3.374 0 0014 18.469V19a2 2 0 11-4 0v-.531c0-.895-.356-1.754-.988-2.386l-.548-.547z" />
          </svg>
        ) : toolName === 'list_directory' || toolName === 'create_directory' ? (
          <svg className="w-3.5 h-3.5 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={2}
              d="M3 7v10a2 2 0 002 2h14a2 2 0 002-2V9a2 2 0 00-2-2h-6l-2-2H5a2 2 0 00-2 2z"
            />
          </svg>
        ) : toolName === 'read_file' ? (
          <svg className="w-3.5 h-3.5 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={2}
              d="M15 12a3 3 0 11-6 0 3 3 0 016 0z"
            />
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={2}
              d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z"
            />
          </svg>
        ) : toolName === 'write_file' || toolName === 'edit_file' || toolName === 'apply_patch' ? (
          <svg className="w-3.5 h-3.5 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.75} aria-hidden="true">
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              d="M15.232 5.232l3.536 3.536m-2.036-5.036a2.5 2.5 0 113.536 3.536L6.5 21.036H3v-3.572L16.732 3.732z"
            />
          </svg>
        ) : (
          <FileIcon name={fileName || 'file'} size={14} />
        )}

        <span className="max-w-[110px] shrink-0 truncate font-mono text-[11px] text-ink-faint" title={`Tool: ${toolName}`}>
          {toolName}
        </span>
        <span className="flex min-w-0 flex-col items-start">
          <span className={cn('max-w-[320px] truncate', isFailed ? 'font-medium text-ink' : 'text-ink-soft')} title={pathReady ? cleanedPath : label}>
            {label}
          </span>
          {pathReady && (
            <span className="max-w-[260px] truncate font-mono text-[11px] text-ink-faint" title={cleanedPath}>
              {cleanedPath}
            </span>
          )}
        </span>

        {/* Live +/- counts sit next to the filename so progress is visible without expanding */}
        {LineBadge}

        {durationLabel && (
          <span className="flex-shrink-0 font-mono text-[11.5px] tabular-nums text-ink-muted">{durationLabel}</span>
        )}

        <svg
          className={cn('w-3.5 h-3.5 transition-transform duration-200 flex-shrink-0', expanded ? '' : '-rotate-90')}
          fill="none"
          stroke="currentColor"
          viewBox="0 0 24 24"
          strokeWidth={2}
          aria-hidden="true"
        >
          <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
        </svg>

        {/* Always pulse when in-flight; spinner when we have no line progress yet */}
        {isInProgress && !lineBadge && <Spinner className="w-3 h-3 text-ink-muted ml-0.5 flex-shrink-0" />}
        {isInProgress && lineBadge && (
          <span className="ml-0.5 flex-shrink-0 text-[11px] text-ink-muted" title="Still working…">working</span>
        )}
        {isFailed && (
          <svg className="w-3 h-3 text-ink-muted ml-0.5 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-label="Failed" role="img">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
          </svg>
        )}
      </Button>

      {expanded && (pathReady || commandReady || query || pattern || webUrl || lineBadge || resultSummary || toolName.startsWith('memory_')) && (
        <div className="mt-2 space-y-2 px-1">
          {workedFor && (
            <p className="text-[11.5px] font-medium text-ink-muted">{workedFor}</p>
          )}
          <div className="flex items-center gap-1.5 text-[13px] flex-wrap">
          <span className="text-ink-muted">{displayAction}</span>

          {toolName === 'webfetch' && webUrl ? (
            <span className="font-mono text-[12px] text-ink-muted min-w-0 overflow-hidden text-ellipsis whitespace-nowrap" title={webUrl}>
              {truncate(webUrl, 70)}
            </span>
          ) : toolName === 'websearch' && query ? (
            <span className="text-ink-soft font-medium min-w-0 overflow-hidden text-ellipsis whitespace-nowrap">
              "{truncate(query, 50)}"
            </span>
          ) : toolName === 'memory_store' ? (
            <span className="text-ink-soft font-medium min-w-0 overflow-hidden text-ellipsis whitespace-nowrap">
              {(typeof args.entity === 'string' ? args.entity : '') || extractFromRaw('entity') || 'fact'}
              {': '}
              {truncate((typeof args.observation === 'string' ? args.observation : '') || extractFromRaw('observation') || '', 50)}
            </span>
          ) : toolName === 'memory_recall' ? (
            <span className="text-ink-soft font-medium min-w-0 overflow-hidden text-ellipsis whitespace-nowrap">
              "{truncate((typeof args.query === 'string' ? args.query : '') || extractFromRaw('query') || '', 50)}"
            </span>
          ) : handleOpen ? (
            <button
              onClick={handleOpen}
              className="text-ink-soft underline-offset-2 hover:text-ink hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-coral min-w-0 overflow-hidden text-ellipsis whitespace-nowrap"
              title={cleanedPath}
            >
              {fileText || cleanedPath}
            </button>
          ) : pathReady ? (
            <span className="text-ink-soft font-medium min-w-0 overflow-hidden text-ellipsis whitespace-nowrap">
              {fileText}
            </span>
          ) : commandReady ? (
            <span className="text-ink-soft font-medium min-w-0 overflow-hidden text-ellipsis whitespace-nowrap font-mono text-[12px]">
              {truncate(command, 60)}
            </span>
          ) : null}

          {LineBadge}

          {toolName === 'read_file' && readEnd !== null && pathReady && (
            <span className="text-[12px] text-ink-muted whitespace-nowrap flex-shrink-0">
              L{readStart}-L{readEnd}
            </span>
          )}

          </div>
          {resultPreview && (
            <pre className="max-h-52 overflow-auto rounded-[8px] border border-canvas-hairline bg-canvas-inset px-3.5 py-3 text-[12px] leading-[1.6] text-ink-dim font-mono whitespace-pre-wrap break-words">
              {resultPreview}
            </pre>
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
  exitCode?: number | null;
  /** Shows the "needs approval" state; the actual decision lives in ApprovalDialog. */
  isPendingApproval?: boolean;
  onSelect?: () => void;
  /** Collapse the card by default (used for older/historical messages). */
  defaultCollapsed?: boolean;
}

/** Parse exit code markers written by runApprovedCommand / historical results. */
export function parseCommandExitCode(output?: string): number | null {
  if (!output) return null;
  const m =
    output.match(/\[exit\s+(-?\d+)/i) ||
    output.match(/Exit code:\s*(-?\d+)/i) ||
    output.match(/\bexit(?:ed)?\s+(?:with\s+)?code\s+(-?\d+)/i);
  if (!m) {
    if (/\[Command timed out/i.test(output)) return null;
    if (/^Error running command:/m.test(output) || output.includes('skipped by user')) return 1;
    return null;
  }
  return Number(m[1]);
}

/** True when command output should be treated as a failure in the UI. */
export function isCommandOutputFailed(output?: string, status?: string): boolean {
  if (status === 'failed') return true;
  if (!output) return false;
  if (output.trimStart().startsWith('Error') || /skipped by user/i.test(output)) return true;
  if (/\[Command timed out/i.test(output)) return true;
  const code = parseCommandExitCode(output);
  return code !== null && code !== 0;
}

/** Strip the leading `Command: …\n` prefix the runner wraps around results. */
export function stripCommandResultPrefix(output?: string, command?: string): string {
  if (!output) return '';
  let text = output;
  if (command && text.startsWith(`Command: ${command}\n`)) {
    text = text.slice(`Command: ${command}\n`.length);
  } else if (/^Command:\s.+\n/.test(text)) {
    text = text.replace(/^Command:\s.+\n/, '');
  }
  return text;
}

/** Terminal-style command card: header + always-visible compact output box. */
export function CommandRunCard({
  command,
  workspaceRoot,
  status,
  output,
  elapsedSecs,
  exitCode: exitCodeProp,
  isPendingApproval,
  onSelect,
  defaultCollapsed,
}: CommandRunCardProps) {
  const cleanOutput = stripCommandResultPrefix(output, command);
  const parsedExit = exitCodeProp ?? parseCommandExitCode(cleanOutput) ?? parseCommandExitCode(output);
  const isFailed =
    status === 'failed' ||
    isCommandOutputFailed(output, status) ||
    (parsedExit !== null && parsedExit !== 0);
  const isDone = status === 'completed' && !isFailed;
  const isInProgress = status === 'executing';
  const isPending = status === 'pending';
  // Expanded = taller output (full log). Collapsed still shows a small preview box.
  const [expanded, setExpanded] = useState(
    defaultCollapsed === false || isPending || isInProgress,
  );
  const [showFullOutput, setShowFullOutput] = useState(false);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (isPending || isInProgress) setExpanded(true);
  }, [isPending, isInProgress]);

  // Auto-scroll live output to bottom.
  useEffect(() => {
    if (!isInProgress || !scrollRef.current) return;
    scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
  }, [cleanOutput, isInProgress]);

  const PREVIEW_LINES = 8;
  const MAX_DISPLAY_LINES = 200;
  const outputLines = cleanOutput ? cleanOutput.split('\n') : [];
  const lineCap = expanded
    ? showFullOutput
      ? outputLines.length
      : MAX_DISPLAY_LINES
    : PREVIEW_LINES;
  const truncated = outputLines.length > lineCap;
  // Live runs: show the latest lines (tail). Expanded full view: from start when showFullOutput.
  const displayOutput = truncated
    ? (isInProgress || !showFullOutput
        ? outputLines.slice(-lineCap).join('\n')
        : outputLines.slice(0, lineCap).join('\n'))
    : cleanOutput;

  const handleCopyCmd = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    if (!command) return;
    navigator.clipboard.writeText(command).catch(() => {});
  };

  const handleCopyOutput = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    if (!cleanOutput) return;
    navigator.clipboard.writeText(cleanOutput).catch(() => {});
  };

  const statusLabel = isFailed
    ? parsedExit !== null && parsedExit !== 0
      ? `exit ${parsedExit}`
      : 'failed'
    : isDone
      ? parsedExit === 0
        ? 'exit 0'
        : 'done'
      : isPending
        ? isPendingApproval
          ? 'needs approval'
          : 'starting'
        : 'running';
  const statusClass = isFailed
    ? 'border border-canvas-hairline-strong text-ink font-medium'
    : isDone
      ? 'border border-canvas-hairline text-ink-muted'
      : isPending && isPendingApproval
        ? 'border border-canvas-hairline-strong text-ink font-medium'
        : 'border border-canvas-hairline text-ink-muted';

  return (
    <Card
      className="my-2 max-w-full overflow-hidden"
      title={workspaceRoot}
      data-testid="command-run-card"
    >
      {/* Header row */}
      <div
        role="button"
        tabIndex={0}
        aria-label={command ? `Command: ${command}` : 'Command'}
        onClick={() => {
          setExpanded((v) => !v);
          onSelect?.();
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            setExpanded((v) => !v);
          }
        }}
        className="group flex items-center gap-2.5 px-3.5 py-2.5 cursor-pointer hover:bg-canvas-hairline transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-coral"
      >
        <span className="text-[12px] font-mono text-ink-muted flex-shrink-0 select-none">$</span>
        <span
          className="flex-1 min-w-0 whitespace-nowrap overflow-hidden text-ellipsis text-left text-[12.5px] font-mono text-ink"
          title={command}
        >
          {command || (isInProgress || isPending ? '…' : 'command')}
        </span>
        {elapsedSecs !== undefined && (isInProgress || isDone || isFailed) && (
          <span className="text-[11.5px] font-mono text-ink-muted flex-shrink-0 tabular-nums">
            {elapsedSecs}s
          </span>
        )}
        <Badge
          variant="outline"
          className={cn(
            'flex-shrink-0 rounded-[6px] px-2 py-0.5 text-[11.5px] font-medium',
            statusClass,
            isInProgress && 'text-ink',
          )}
        >
          {statusLabel}
        </Badge>
        {isInProgress && <Spinner className="w-3 h-3 text-ink-muted flex-shrink-0" />}
        <button
          type="button"
          onClick={handleCopyCmd}
          className="click-scale flex h-7 w-7 items-center justify-center rounded-lg text-ink-muted hover:text-white hover:bg-canvas-hairline transition-colors flex-shrink-0 opacity-70 group-hover:opacity-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-coral"
          title="Copy command"
          aria-label="Copy command"
        >
          <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
            <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
            <path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1" />
          </svg>
        </button>
        {cleanOutput ? (
          <button
            type="button"
            onClick={handleCopyOutput}
            className="click-scale flex h-7 w-7 items-center justify-center rounded-lg text-ink-muted hover:text-white hover:bg-canvas-hairline transition-colors flex-shrink-0 opacity-70 group-hover:opacity-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-coral"
            title="Copy output"
            aria-label="Copy output"
          >
            <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z" />
            </svg>
          </button>
        ) : null}
        <svg
          className={cn('w-3.5 h-3.5 flex-shrink-0 text-ink-muted transition-transform', expanded && 'rotate-180')}
          fill="none"
          stroke="currentColor"
          viewBox="0 0 24 24"
          aria-hidden
        >
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
        </svg>
      </div>

      {/* Always-visible compact output box */}
      <div
        ref={scrollRef}
        className={cn(
          'bg-canvas-inset mx-1.5 mb-1.5 rounded-[8px] px-3 py-2.5 overflow-y-auto scroll-smooth',
          expanded ? 'max-h-64' : 'max-h-[6.5rem]',
        )}
      >
        {isInProgress && !cleanOutput && (
          <div className="flex items-center gap-2 text-[12px] text-ink-muted">
            <Spinner className="w-3 h-3" />
            Running{elapsedSecs !== undefined ? ` (${elapsedSecs}s)` : ''}…
          </div>
        )}
        {isPending && !isPendingApproval && !cleanOutput && (
          <div className="text-[12px] text-ink-muted">Starting…</div>
        )}
        {isPending && isPendingApproval && !cleanOutput && (
          <div className="text-[12px] font-medium text-ink">Waiting for your approval below</div>
        )}
        {(cleanOutput || isFailed) && (
          <pre
            className={cn(
              'text-[12px] font-mono whitespace-pre-wrap break-words leading-[1.6] m-0',
              isFailed ? 'text-ink' : 'text-ink-dim',
            )}
          >
            {displayOutput || (isFailed ? 'Command failed or was skipped' : '')}
          </pre>
        )}
        {!cleanOutput && !isInProgress && !isPending && !isFailed && (
          <div className="text-[11.5px] text-ink-muted font-mono">No output</div>
        )}
        {truncated && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              if (!expanded) setExpanded(true);
              setShowFullOutput(true);
            }}
            className="mt-2 text-[12px] text-ink-muted hover:text-ink transition-colors"
          >
            Show all {outputLines.length} lines
          </button>
        )}
      </div>
    </Card>
  );
}

/**
 * Codex-style turn activity group: one subtle collapsed row per turn that
 * expands into the individual tool cards. Work tools (reads, greps, commands,
 * edits) collapse; widget cards (todos, plan docs) stay outside the group.
 */
export function TurnToolGroup({
  count,
  live,
  durationMs = null,
  defaultOpen = false,
  failedCount = 0,
  children,
}: {
  count: number;
  live?: boolean;
  durationMs?: number | null;
  defaultOpen?: boolean;
  /** Tool calls in this turn that failed; surfaced on the collapsed row so errors are not hidden. */
  failedCount?: number;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen || Boolean(live));

  // While the turn is live, keep the group open so the user watches work
  // happen; once it completes, collapse to the single summary row.
  const [wasLive, setWasLive] = useState(Boolean(live));
  if (live && !wasLive) setWasLive(true);
  if (!live && wasLive && open) setOpen(false);

  const workedFor = formatWorkedFor(durationMs);
  const verb = count === 1 ? 'Ran 1 tool call' : `Ran ${count} tool calls`;

  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <Card className="mt-3 overflow-hidden">
        <CollapsibleTrigger asChild>
          <button
            type="button"
            className="flex w-full items-center gap-3 px-3.5 py-2.5 text-left transition-colors hover:bg-canvas-elevated focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-coral"
          >
            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-[6px] border border-canvas-hairline">
              {live ? (
                <Spinner className="h-3 w-3 text-ink-muted" />
              ) : failedCount > 0 ? (
                <svg className="h-3 w-3 text-ink-muted" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" aria-hidden="true">
                  <path d="M6 18L18 6M6 6l12 12" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              ) : (
                <svg className="h-3 w-3 text-ink-muted" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" aria-hidden="true">
                  <path d="M5 13l4 4L19 7" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              )}
            </span>
            <span className="text-[13px] font-medium text-ink">{live ? 'Working…' : verb}</span>
            {!live && failedCount > 0 && (
              <Badge variant="outline" className="rounded-[6px] px-2 py-0.5 text-[12px] font-medium">
                {failedCount} failed
              </Badge>
            )}
            <svg
              className={`ml-auto h-4 w-4 text-ink-muted transition-transform ${open ? 'rotate-90' : ''}`}
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              aria-hidden="true"
            >
              <path d="M9 6l6 6-6 6" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
        </CollapsibleTrigger>
        {workedFor && (
          <div className="border-t border-canvas-hairline px-3.5 py-1.5 text-[12px] font-medium text-ink-muted">
            {workedFor}
          </div>
        )}
        <CollapsibleContent>
          <div className="space-y-1 border-t border-canvas-hairline px-2.5 pb-2.5 pt-2">{children}</div>
        </CollapsibleContent>
      </Card>
    </Collapsible>
  );
}

/**
 * Reference-style one-line tool row (verb + arg preview + chevron, no card
 * chrome). Used inside TurnToolGroup so a turn reads as a flat list of
 * actions; clicking expands the full detail card inline.
 */
export function ToolRow({
  toolName,
  args,
  status,
  resultContent,
  onOpenFile,
  durationMs,
}: {
  toolName: string;
  args: Record<string, unknown>;
  status: 'executing' | 'completed' | 'failed';
  resultContent?: string;
  onOpenFile?: (path: string, args: Record<string, unknown>) => void;
  durationMs?: number | null;
}) {
  const [open, setOpen] = useState(false);
  const isInProgress = status === 'executing';
  const isFailed = status === 'failed';

  // Primary arg: the meaningful target of the action (path/query/command).
  const target =
    (args.path as string) ||
    (args.query as string) ||
    (args.pattern as string) ||
    (args.url as string) ||
    (args.command as string) ||
    '';
  const argPreview = truncate(target.split(/[\\/]/).pop() || target, 44);
  const durationLabel = formatToolDuration(durationMs);
  const workedFor = formatWorkedFor(durationMs);

  // Arg kind shown in mono after the verb, like `rg -n "429|rate…` in the ref.
  const argKind = (() => {
    switch (toolName) {
      case 'run_command': return 'sh';
      case 'read_file': case 'write_file': case 'edit_file':
      case 'apply_patch': case 'batch_patch':
        return (args.path as string)?.split('.').pop() || 'file';
      case 'grep': case 'search_code': return 'rg';
      case 'glob': return 'glob';
      case 'list_directory': return 'ls';
      case 'websearch': return 'web';
      case 'webfetch': return 'http';
      default: return toolName.replace(/_/g, ' ');
    }
  })();

  return (
    <div className="min-w-0">
      <Button
        type="button"
        variant="ghost"
        onClick={() => setOpen((o) => !o)}
        className="group/row w-full min-w-0 justify-start gap-3 rounded-[8px] px-2 py-2 text-left font-normal"
        aria-expanded={open}
      >
        <span
          className="flex h-6 w-6 shrink-0 items-center justify-center rounded-[6px] border border-canvas-hairline"
        >
          {isInProgress ? (
            <Spinner className="w-3 h-3 text-ink-muted" />
          ) : isFailed ? (
            <svg className="w-3 h-3 text-ink-muted" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2.6" aria-label="Failed" role="img"><path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" /></svg>
          ) : (
            <svg className="w-3 h-3 text-ink-muted" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2.6" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg>
          )}
        </span>
        <span className="max-w-[110px] shrink-0 truncate font-mono text-[11px] text-ink-faint" title={`Tool: ${toolName}`}>
          {toolName}
        </span>
        <span className="flex min-w-0 flex-col items-start">
          <span className={`text-[13.5px] truncate min-w-0 ${isFailed ? 'font-medium text-ink' : 'text-ink-soft'} transition-colors`}>
            {argPreview || toolName.replace(/_/g, ' ')}
          </span>
          {target && (
            <span className="max-w-[260px] truncate font-mono text-[11px] text-ink-faint" title={target}>
              {target}
            </span>
          )}
        </span>
        <Badge variant="muted" className="shrink-0 rounded-md px-1.5 py-0.5 font-mono text-[11.5px]">{argKind}</Badge>
        {durationLabel && (
          <span className="shrink-0 font-mono text-[11.5px] tabular-nums text-ink-muted">{durationLabel}</span>
        )}
        {workedFor && (
          <span className="sr-only">{workedFor}</span>
        )}
        <svg
          className={`ml-auto h-3.5 w-3.5 flex-shrink-0 text-ink-muted transition-transform ${open ? 'rotate-90' : ''}`}
          viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"
        >
          <path d="M9 6l6 6-6 6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </Button>
      {open && (
        <div className="pl-9 pr-1 pb-1.5 min-w-0">
          {toolName === 'run_command' || toolName === 'run_tests' ? (
            <CommandRunCard
              command={String(args.command || (toolName === 'run_tests' ? 'run_tests' : '') || '')}
              workspaceRoot=""
              status={isFailed ? 'failed' : 'completed'}
              output={resultContent}
              defaultCollapsed={false}
            />
          ) : (
            <UnifiedToolCard
              toolName={toolName}
              args={args}
              status={status}
              resultContent={resultContent}
              onOpenFile={onOpenFile}
              defaultCollapsed={false}
            />
          )}
        </div>
      )}
    </div>
  );
}
