/** Approval request shared by the main runner and delegated subagents. */
export interface ToolApprovalRequest {
  sessionId?: string;
  toolName: string;
  args: Record<string, unknown>;
  command: string;
  toolCallId: string;
}

/** Scope of an approval decision. The default UI action is one-shot. */
export type ToolApprovalScope = 'once' | 'prefix' | 'session' | 'durable';

/** Approval result that keeps the UI's scope choice attached to the replay. */
export interface ToolApprovalDecision {
  approved: boolean;
  scope?: ToolApprovalScope;
}

export type ToolApprovalResult = boolean | 'skip' | ToolApprovalDecision;

export type ToolApprovalHandler = (
  request: ToolApprovalRequest,
) => Promise<ToolApprovalResult>;

export function approvalGranted(result: ToolApprovalResult): boolean {
  return result === true || (typeof result === 'object' && result.approved);
}

export function approvalScope(result: ToolApprovalResult): ToolApprovalScope {
  return typeof result === 'object' && result.scope ? result.scope : 'once';
}
