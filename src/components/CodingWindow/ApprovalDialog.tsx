/**
 * ApprovalDialog — tiered approval UI for agent actions.
 *
 * Displays a risk-tier badge, the action description, and tiered approval:
 * - Allow (run once)
 * - Allow prefix (allow all commands with the same first token, e.g. "npm")
 * - Auto-approve for session (allow all commands for the rest of the session)
 * - Deny (reject, agent must find another approach)
 * - Skip (reject and tell the agent to wrap up / generate final summary)
 */

import React, { useEffect, useRef } from 'react';

export type ApprovalTier = 'read-only' | 'workspace-write' | 'network' | 'dangerous';

export interface ApprovalPreview {
  kind: 'content' | 'replacement' | 'patch';
  path?: string;
  content?: string;
  before?: string;
  after?: string;
  patch?: string;
}

export interface ApprovalRequest {
  id: string;
  tier: ApprovalTier;
  title: string;
  description: string;
  command?: string;
  /** Human-readable preview; command remains an internal replay token. */
  displayCommand?: string;
  /** The actual proposed workspace content/diff, when the action is a mutation. */
  preview?: ApprovalPreview;
}

/** The resolution the user chose for an approval request. */
export type ApprovalResolution =
  | 'allow'        // Run this one command
  | 'allow-prefix' // Allow all commands with the same first token this session
  | 'allow-session' // Allow all commands for the rest of the session
  | 'deny'         // Reject — agent should try a different approach
  | 'skip';        // Skip this ONE command only — agent continues with the next task

interface ApprovalDialogProps {
  request: ApprovalRequest;
  onResolve: (resolution: ApprovalResolution) => void;
}

interface TierInfo {
  label: string;
  consequence: string;
  chip: string;
  frame: string;
  icon: React.ReactNode;
}

const ICON_PROPS = { className: 'w-3.5 h-3.5', fill: 'none', stroke: 'currentColor', viewBox: '0 0 24 24', 'aria-hidden': true } as const;

/** Risk wording is plain on purpose: what will happen, not an internal tier name. */
const TIER_INFO: Record<ApprovalTier, TierInfo> = {
  'read-only': {
    label: 'Read-only',
    consequence: 'Reads files or output. Nothing in your project changes.',
    chip: 'bg-[rgba(122,192,144,0.14)] text-[#7ac090]',
    frame: 'border-[rgba(193,95,60,0.3)]',
    icon: (
      <svg {...ICON_PROPS}>
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z" />
      </svg>
    ),
  },
  'workspace-write': {
    label: 'Workspace write',
    consequence: 'Creates, edits or deletes files inside this project.',
    chip: 'bg-[rgba(212,168,67,0.14)] text-[#d4a843]',
    frame: 'border-[rgba(193,95,60,0.3)]',
    icon: (
      <svg {...ICON_PROPS}>
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" />
      </svg>
    ),
  },
  network: {
    label: 'Network',
    consequence: 'Sends or fetches data over the internet. Data leaves this machine.',
    chip: 'bg-[rgba(193,95,60,0.14)] text-[#D47A5A]',
    frame: 'border-[rgba(193,95,60,0.3)]',
    icon: (
      <svg {...ICON_PROPS}>
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3.055 11H5a2 2 0 012 2v1a2 2 0 002 2 2 2 0 012 2v2.945M8 3.935V5.5A2.5 2.5 0 0010.5 8h.5a2 2 0 012 2 2 2 0 104 0 2 2 0 012-2h1.064M15 20.488V18a2 2 0 012-2h3.064" />
      </svg>
    ),
  },
  dangerous: {
    label: 'Dangerous',
    consequence: 'Could delete data or change your system. Read the command before you allow it.',
    chip: 'bg-[rgba(224,112,112,0.14)] text-[#e07070]',
    frame: 'border-[rgba(224,112,112,0.6)]',
    icon: (
      <svg {...ICON_PROPS}>
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
      </svg>
    ),
  },
};

/** Extract the prefix (first token) from a command string for "allow prefix" */
function getCommandPrefix(command?: string): string {
  if (!command) return '';
  // Strip __TOOL__/__DELETE__/__RENAME__ prefixes
  const cleaned = command.replace(/^__[A-Z]+__/, '');
  const tokens = cleaned.trim().split(/\s+/);
  if (tokens.length === 0) return '';
  // For npx/node, include the next token so "npx vitest" is the prefix, not just "npx"
  if (tokens[0] === 'npx' || tokens[0] === 'node' || tokens[0] === 'python' || tokens[0] === 'python3') {
    return tokens.slice(0, 2).join(' ');
  }
  return tokens[0];
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
}

const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/i.test(navigator.platform || '');

function Kbd({ children }: { children: React.ReactNode }) {
  return (
    <kbd
      aria-hidden="true"
      className="rounded-md border border-current/30 px-1.5 font-mono text-[11px] leading-5 opacity-75"
    >
      {children}
    </kbd>
  );
}

export function ApprovalDialog({ request, onResolve }: ApprovalDialogProps): React.ReactElement {
  const info = TIER_INFO[request.tier];
  const dangerous = request.tier === 'dangerous';
  const prefix = getCommandPrefix(request.command);
  const preview = request.preview;
  const rootRef = useRef<HTMLDivElement>(null);
  const resolveRef = useRef(onResolve);
  resolveRef.current = onResolve;

  // Bring a new request into view; the agent is blocked until it is answered.
  useEffect(() => {
    const el = rootRef.current;
    if (el && typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'nearest' });
  }, [request.id]);

  // Keyboard: Ctrl/Cmd+Enter allows once, Esc denies. Both stay out of the way
  // while the user is typing a follow-up (there Enter sends and Esc stops the
  // agent), and Esc ignores other dialogs, so nothing fires by accident.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target;
      const typing = isEditableTarget(target) && !(target instanceof HTMLTextAreaElement && target.value.trim() === '');
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !dangerous && !typing) {
        e.preventDefault();
        resolveRef.current('allow');
      } else if (
        e.key === 'Escape' &&
        (target === document.body || (target instanceof Node && rootRef.current?.contains(target)))
      ) {
        e.preventDefault();
        resolveRef.current('deny');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [dangerous]);

  const secondaryBtn =
    'click-scale flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[12.5px] font-medium text-[#a09d96] transition-colors hover:bg-[rgba(250,249,245,0.08)] hover:text-[#faf9f5] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#C15F3C]';

  return (
    <div
      ref={rootRef}
      role="alertdialog"
      aria-label={`Approval needed: ${request.title}`}
      className={`overflow-hidden ${
        dangerous
          ? 'rounded-[20px] border bg-[radial-gradient(120%_140%_at_0%_0%,rgba(224,112,112,0.16)_0%,transparent_60%),linear-gradient(180deg,rgba(37,35,32,0.7)_0%,rgba(31,30,27,0.95)_100%)] shadow-[0_18px_40px_-20px_rgba(224,112,112,0.5)]'
          : 'panel-warm !rounded-[20px]'
      } ${info.frame}`}
      data-testid="approval-dialog"
    >
      <div className="flex items-start gap-3.5 px-5 pt-5">
        <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${info.chip}`}>
          <span className="[&_svg]:h-5 [&_svg]:w-5">{info.icon}</span>
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className={`text-[12.5px] font-medium ${dangerous ? 'text-[#e07070]' : 'text-[#D47A5A]'}`}>Approval needed</span>
            <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[12px] font-medium ${info.chip}`}>
              {info.label}
            </span>
          </div>
          <p className="mt-1 text-[16px] font-semibold leading-snug text-[#faf9f5]">{request.title}</p>
        </div>
      </div>
      <div className="space-y-2.5 px-5 pb-4 pt-2.5">
        <p className="text-[14px] leading-relaxed text-[#a09d96]">{request.description}</p>
        {(request.displayCommand || request.command) && (
          <code className="mt-1 block max-h-32 overflow-auto rounded-xl border border-[rgba(250,249,245,0.06)] bg-[#0e0e0d] px-3.5 py-3 font-mono text-[12.5px] leading-relaxed text-[#faf9f5] break-all">
            {request.displayCommand || request.command}
          </code>
        )}
        {preview && (
          <div className="mt-2 overflow-hidden rounded-xl border border-[rgba(250,249,245,0.08)] bg-[#0e0e0d]">
            <div className="bg-[rgba(250,249,245,0.04)] px-3.5 py-2 text-[12.5px] font-medium text-[#a09d96]">
              Proposed {preview.path ? `change · ${preview.path}` : 'change'}
            </div>
            {preview.kind === 'replacement' ? (
              <div className="max-h-52 overflow-auto font-mono text-[12.5px] leading-relaxed">
                <pre className="m-0 whitespace-pre-wrap break-words bg-[rgba(224,112,112,0.08)] px-3.5 py-2 text-[#e7aaaa]">
                  {preview.before ? `- ${preview.before}` : '- (empty)'}
                </pre>
                <pre className="m-0 whitespace-pre-wrap break-words bg-[rgba(122,192,144,0.09)] px-3.5 py-2 text-[#b4ffcd]">
                  {preview.after ? `+ ${preview.after}` : '+ (empty)'}
                </pre>
              </div>
            ) : (
              <pre className="m-0 max-h-52 overflow-auto whitespace-pre-wrap break-words px-3.5 py-2.5 font-mono text-[12.5px] leading-relaxed text-[#e8e4dc]">
                {preview.kind === 'content' ? preview.content : preview.patch}
              </pre>
            )}
          </div>
        )}
        <p className={`pt-0.5 text-[13px] ${dangerous ? 'text-[#f0a0a0]' : 'text-[#a09d96]'}`}>{info.consequence}</p>
      </div>
      <div className="flex flex-wrap items-center gap-2.5 border-t border-[rgba(250,249,245,0.07)] bg-[rgba(14,14,13,0.25)] px-5 py-3.5">
        <button
          type="button"
          onClick={() => onResolve('allow')}
          aria-label="Allow once"
          title={dangerous ? 'Run this once' : `Run this once (${IS_MAC ? '⌘' : 'Ctrl'}+Enter)`}
          className={`click-scale flex items-center gap-2.5 rounded-xl px-5 py-2.5 text-[14px] font-semibold transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#C15F3C] ${
            dangerous
              ? 'border border-[rgba(224,112,112,0.5)] bg-[rgba(224,112,112,0.08)] text-[#e07070] hover:bg-[rgba(224,112,112,0.16)]'
              : 'btn-primary !px-5 !py-2.5 !text-[14px]'
          }`}
        >
          Allow once
          {!dangerous && <Kbd>{IS_MAC ? '⌘↵' : 'Ctrl↵'}</Kbd>}
        </button>
        <button
          type="button"
          onClick={() => onResolve('deny')}
          aria-label="Deny"
          title="Reject. The agent will try a different approach (Esc)"
          className={`click-scale btn-secondary !px-5 !py-2.5 !text-[14px] !font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#C15F3C] ${
            dangerous ? '!bg-[rgba(250,249,245,0.1)]' : ''
          }`}
        >
          Deny
          <Kbd>Esc</Kbd>
        </button>

        <div className="ml-auto flex flex-wrap items-center gap-1">
          {prefix && !request.command?.startsWith('__') && (
            <button
              type="button"
              onClick={() => onResolve('allow-prefix')}
              className={secondaryBtn}
              title={`Allow every "${prefix}" command for the rest of this session`}
            >
              Allow &quot;{prefix}&quot; commands
            </button>
          )}
          <button
            type="button"
            onClick={() => onResolve('allow-session')}
            className={secondaryBtn}
            title="Approve every action without asking for the rest of this session"
          >
            Auto-approve session
          </button>
          <button
            type="button"
            onClick={() => onResolve('skip')}
            className={secondaryBtn}
            title="Skip this one action. The agent continues with the next step"
          >
            Skip
          </button>
        </div>
      </div>
    </div>
  );
}
