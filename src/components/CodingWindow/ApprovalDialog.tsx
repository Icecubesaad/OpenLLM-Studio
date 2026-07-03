/**
 * ApprovalDialog — tiered approval UI for agent actions.
 *
 * Displays a risk-tier badge, the action description, and Allow / Deny buttons.
 * Supports read-only, workspace-write, network, and dangerous tiers.
 */

import React from 'react';

export type ApprovalTier = 'read-only' | 'workspace-write' | 'network' | 'dangerous';

export interface ApprovalRequest {
  id: string;
  tier: ApprovalTier;
  title: string;
  description: string;
  command?: string;
}

interface ApprovalDialogProps {
  request: ApprovalRequest;
  onAllow: () => void;
  onDeny: () => void;
  onAutoApproveSession?: () => void;
}

const TIER_STYLES: Record<ApprovalTier, { badge: string; label: string; icon: React.ReactNode }> = {
  'read-only': {
    badge: 'bg-[#5a9a6e]/20 text-[#7AC090]',
    label: 'Read-only',
    icon: (
      <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z" />
      </svg>
    ),
  },
  'workspace-write': {
    badge: 'bg-[#D4A843]/20 text-[#D4A843]',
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

export function ApprovalDialog({ request, onAllow, onDeny, onAutoApproveSession }: ApprovalDialogProps): React.ReactElement {
  const style = TIER_STYLES[request.tier];
  return (
    <div className="rounded-xl border border-[rgba(250,249,245,0.07)] bg-[#1a1a18] overflow-hidden" data-testid="approval-dialog">
      <div className="flex items-center gap-2 px-3 py-2 border-b border-[rgba(250,249,245,0.07)]">
        {style.icon}
        <span className="text-[11px] text-[#B1ADA1] font-medium">Approve action</span>
        <span className={`text-[11px] font-mono px-1.5 py-0.5 rounded ${style.badge}`}>{style.label}</span>
      </div>
      <div className="px-3 py-2 bg-[#141413] space-y-1">
        <p className="text-[12px] text-[#e8e4dc]">{request.title}</p>
        <p className="text-[11px] text-[#B1ADA1]">{request.description}</p>
        {request.command && (
          <code className="block mt-1 text-[11px] text-[#e8e4dc] font-mono">{request.command}</code>
        )}
      </div>
      <div className="flex items-center gap-2 px-3 py-2">
        <button
          onClick={onAllow}
          className="click-scale flex items-center gap-1 px-3 py-1 bg-[#5a9a6e]/20 hover:bg-[#5a9a6e]/30 text-[#7AC090] text-[11px] font-medium rounded-lg transition-all"
        >
          <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
          </svg>
          Allow
        </button>
        <button
          onClick={onDeny}
          className="click-scale flex items-center gap-1 px-3 py-1 bg-[#252320] hover:bg-[#2c2a26] text-[#B1ADA1] text-[11px] font-medium rounded-lg transition-all"
        >
          <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
          </svg>
          Deny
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
    </div>
  );
}
