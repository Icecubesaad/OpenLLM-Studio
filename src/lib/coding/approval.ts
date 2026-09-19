/** Approval request shared by the main runner and delegated subagents. */
export interface ToolApprovalRequest {
  sessionId?: string;
  toolName: string;
  args: Record<string, unknown>;
  command: string;
  toolCallId: string;
}

export type ToolApprovalHandler = (
  request: ToolApprovalRequest,
) => Promise<boolean | 'skip'>;
