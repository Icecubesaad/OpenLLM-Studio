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

import React from 'react';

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

const TIER_STYLES: Record<ApprovalTier, { badge: string; label: string; icon: React.ReactNode }> = {
  'read-only': {
    badge: 'bg-[#3fb596]/20 text-[#5fd3b3]',
    label: 'Read-only',
    icon: (
      <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z" />
      </svg>
    ),
  },
  'workspace-write': {
    badge: 'bg-[#e6d25a]/20 text-[#e6d25a]',
    label: 'Workspace write',
    icon: (
      <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" />
      </svg>
    ),
  },
  'network': {
    badge: 'bg-[#4F86E5]/20 text-[#4F86E5]',
    label: 'Network',
    icon: (
      <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3.055 11H5a2 2 0 012 2v1a2 2 0 002 2 2 2 0 012 2v2.945M8 3.935V5.5A2.5 2.5 0 0010.5 8h.5a2 2 0 012 2 2 2 0 104 0 2 2 0 012-2h1.064M15 20.488V18a2 2 0 012-2h3.064" />
      </svg>
    ),
  },
  'dangerous': {
    badge: 'bg-[#E07070]/20 text-[#E07070]',
    label: 'Dangerous',
    icon: (
      <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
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

export function ApprovalDialog({ request, onResolve }: ApprovalDialogProps): React.ReactElement {
  const style = TIER_STYLES[request.tier];
  const prefix = getCommandPrefix(request.command);
  const preview = request.preview;
  return (
    <div className="rounded-xl border border-[rgba(214,228,243,0.07)] bg-[#101820] overflow-hidden" data-testid="approval-dialog">
      <div className="flex items-center gap-2 px-3 py-2 border-b border-[rgba(214,228,243,0.07)]">
        {style.icon}
        <span className="text-[11px] text-[#a5b3c1] font-medium">Approve action</span>
        <span className={`text-[11px] font-mono px-1.5 py-0.5 rounded ${style.badge}`}>{style.label}</span>
      </div>
      <div className="px-3 py-2 bg-[#0b1118] space-y-1">
        <p className="text-[12px] text-[#d6dfe9]">{request.title}</p>
        <p className="text-[11px] text-[#a5b3c1]">{request.description}</p>
        {(request.displayCommand || request.command) && (
          <code className="block mt-1 text-[11px] text-[#d6dfe9] font-mono break-all">
            {request.displayCommand || request.command}
          </code>
        )}
        {preview && (
          <div className="mt-2 rounded-lg border border-[rgba(214,228,243,0.08)] bg-[#101820] overflow-hidden">
            <div className="px-2.5 py-1.5 text-[10px] uppercase tracking-[0.12em] text-[#8e8a82] border-b border-[rgba(214,228,243,0.06)]">
              Proposed {preview.path ? `change · ${preview.path}` : 'change'}
            </div>
            {preview.kind === 'replacement' ? (
              <div className="max-h-48 overflow-auto text-[11px] font-mono leading-relaxed">
                <pre className="m-0 whitespace-pre-wrap break-words bg-[rgba(224,112,112,0.08)] px-2.5 py-2 text-[#e7aaaa]">
                  {preview.before ? `- ${preview.before}` : '- (empty)'}
                </pre>
                <pre className="m-0 whitespace-pre-wrap break-words bg-[rgba(122,192,144,0.08)] px-2.5 py-2 text-[#a8d8b8]">
                  {preview.after ? `+ ${preview.after}` : '+ (empty)'}
                </pre>
              </div>
            ) : (
              <pre className="m-0 max-h-48 overflow-auto whitespace-pre-wrap break-words px-2.5 py-2 text-[11px] leading-relaxed text-[#d8d3ca]">
                {preview.kind === 'content' ? preview.content : preview.patch}
              </pre>
            )}
          </div>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2 px-3 py-2">
        {/* Allow once */}
        <button
          onClick={() => onResolve('allow')}
          className="click-scale flex items-center gap-1 px-3 py-1.5 bg-[#3fb596]/20 hover:bg-[#3fb596]/30 text-[#5fd3b3] text-[11px] font-medium rounded-lg transition-all"
          title="Run this command once"
        >
          <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
          </svg>
          Allow once
        </button>

        {/* Allow prefix */}
        {prefix && !request.command?.startsWith('__') && (
          <button
            onClick={() => onResolve('allow-prefix')}
            className="click-scale flex items-center gap-1 px-3 py-1.5 bg-[#e6d25a]/10 hover:bg-[#e6d25a]/20 text-[#e6d25a] text-[11px] font-medium rounded-lg transition-all"
            title={`Allow all "${prefix}" commands for the rest of this session`}
          >
            <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" />
            </svg>
            Allow "{prefix}" commands
          </button>
        )}

        {/* Allow all for session */}
        <button
          onClick={() => onResolve('allow-session')}
          className="click-scale flex items-center gap-1 px-3 py-1.5 bg-[#4F86E5]/10 hover:bg-[#4F86E5]/20 text-[#4F86E5] text-[11px] font-medium rounded-lg transition-all"
          title="Automatically approve all commands for the rest of this session"
        >
          <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 10V3L4 14h7v7l9-11h-7z" />
          </svg>
          Auto-approve session
        </button>

        {/* Deny — agent must try a different approach */}
        <button
          onClick={() => onResolve('deny')}
          className="click-scale flex items-center gap-1 px-3 py-1.5 bg-[#1c2733] hover:bg-[#223041] text-[#a5b3c1] text-[11px] font-medium rounded-lg transition-all"
          title="Reject — the agent will try a different approach"
        >
          <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
          </svg>
          Deny
        </button>

        {/* Skip — skip this command only, agent continues */}
        <button
          onClick={() => onResolve('skip')}
          className="click-scale flex items-center gap-1 px-3 py-1.5 bg-[#E07070]/10 hover:bg-[#E07070]/20 text-[#E07070] text-[11px] font-medium rounded-lg transition-all ml-auto"
          title="Skip this command — the agent will continue with the next task"
        >
          <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 5l7 7-7 7M5 5l7 7-7 7" />
          </svg>
          Skip
        </button>
      </div>
    </div>
  );
}
