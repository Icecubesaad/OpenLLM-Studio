import { invoke } from '@tauri-apps/api/core';
import type { FileNode, SearchResult, ToolCallResult } from './types';

export async function openFolderDialog(): Promise<string | null> {
  const selected = await invoke<string | null>('open_folder_dialog');
  if (!selected) {
    return null;
  }

  // Normalize Windows extended-length paths for downstream tools/components.
  if (selected.startsWith('\\\\?\\')) {
    return selected.slice(4);
  }

  return selected;
}

export async function readWorkspaceFile(
  path: string,
  workspaceRoot: string
): Promise<string> {
  return await invoke<string>('read_workspace_file', { path, workspaceRoot });
}

export async function writeWorkspaceFile(
  path: string,
  content: string,
  workspaceRoot: string
): Promise<void> {
  return await invoke<void>('write_workspace_file', { path, content, workspaceRoot });
}

export async function listWorkspaceFiles(
  dir: string,
  workspaceRoot: string
): Promise<FileNode[]> {
  return await invoke<FileNode[]>('list_workspace_files', { dir, workspaceRoot });
}

export async function applyDiff(
  search: string,
  replace: string,
  path: string,
  workspaceRoot: string
): Promise<string> {
  return await invoke<string>('apply_diff', { search, replace, path, workspaceRoot });
}

export interface ChatCompletionResult {
  content: string;
  tool_calls: ToolCallResult[];
  finish_reason?: string;
}

export async function codingAgentChat(
  modelName: string,
  messages: { role: string; content: string; tool_call_id?: string; tool_calls?: ToolCallResult[] }[],
  tools?: unknown[],
  apiKey?: string | null,
  forceGrammar?: boolean,
): Promise<ChatCompletionResult> {
  return await invoke<ChatCompletionResult>('coding_agent_chat', {
    modelName,
    messages,
    tools: tools ?? null,
    apiKey: apiKey ?? null,
    forceGrammar: forceGrammar ?? false,
  });
}

export async function searchCode(
  query: string,
  workspaceRoot: string,
  filePattern?: string
): Promise<SearchResult[]> {
  return await invoke<SearchResult[]>('search_code', {
    query,
    workspaceRoot,
    filePattern: filePattern || null,
  });
}

export interface LintIssue {
  path: string;
  line: number | null;
  message: string;
  severity: string;
}

export async function runLinter(path: string, workspaceRoot: string): Promise<LintIssue[]> {
  return await invoke<LintIssue[]>('run_linter', { path, workspaceRoot });
}

export interface AgentSession {
  id: string;
  title: string;
  model_name: string;
  workspace_root: string;
  created_at: string;
  updated_at: string;
}

export interface AgentMessageRow {
  id: string;
  session_id: string;
  role: string;
  content: string;
  tool_calls_json: string | null;
  created_at: string;
}

export async function createAgentSession(title: string, modelName: string, workspaceRoot: string): Promise<AgentSession> {
  return await invoke<AgentSession>('create_agent_session', { title, modelName, workspaceRoot });
}

export async function listAgentSessions(workspaceRoot: string): Promise<AgentSession[]> {
  return await invoke<AgentSession[]>('list_agent_sessions', { workspaceRoot });
}

export async function getAgentMessages(sessionId: string): Promise<AgentMessageRow[]> {
  return await invoke<AgentMessageRow[]>('get_agent_messages', { sessionId });
}

export async function saveAgentMessage(sessionId: string, role: string, content: string, toolCallsJson?: string): Promise<AgentMessageRow> {
  return await invoke<AgentMessageRow>('save_agent_message', { sessionId, role, content, toolCallsJson: toolCallsJson ?? null });
}

export async function renameAgentSession(sessionId: string, title: string): Promise<void> {
  return await invoke<void>('rename_agent_session', { sessionId, title });
}

export async function deleteAgentSession(sessionId: string): Promise<void> {
  return await invoke<void>('delete_agent_session', { sessionId });
}

export async function createWorkspaceDirectory(path: string, workspaceRoot: string): Promise<void> {
  return await invoke<void>('create_workspace_directory', { path, workspaceRoot });
}

export async function deleteWorkspacePath(path: string, workspaceRoot: string): Promise<void> {
  return await invoke<void>('delete_workspace_path', { path, workspaceRoot });
}

export async function renameWorkspacePath(oldPath: string, newPath: string, workspaceRoot: string): Promise<void> {
  return await invoke<void>('rename_workspace_path', { oldPath, newPath, workspaceRoot });
}

export async function gitCheckpoint(workspaceRoot: string, message: string): Promise<void> {
  return await invoke<void>('git_checkpoint', { workspaceRoot, message });
}

export async function gitUndoCheckpoint(workspaceRoot: string): Promise<void> {
  return await invoke<void>('git_undo_checkpoint', { workspaceRoot });
}

export async function agentLog(message: string): Promise<void> {
  return await invoke<void>('agent_log', { message });
}

export async function startWorkspaceWatch(workspaceRoot: string): Promise<void> {
  return await invoke<void>('start_workspace_watch', { workspaceRoot });
}

export async function stopWorkspaceWatch(workspaceRoot: string): Promise<void> {
  return await invoke<void>('stop_workspace_watch', { workspaceRoot });
}

export interface GlobMatch {
  path: string;
  size: number;
  is_dir: boolean;
}

export async function globSearch(
  workspaceRoot: string,
  pattern: string,
  limit?: number,
): Promise<GlobMatch[]> {
  return await invoke<GlobMatch[]>('glob_search', { workspaceRoot, pattern, limit: limit ?? null });
}

export interface GrepMatch {
  path: string;
  line_number: number;
  line_content: string;
}

export async function grepSearch(
  workspaceRoot: string,
  pattern: string,
  filePattern?: string,
  caseInsensitive?: boolean,
  limit?: number,
): Promise<GrepMatch[]> {
  return await invoke<GrepMatch[]>('grep_search', {
    workspaceRoot,
    pattern,
    filePattern: filePattern ?? null,
    caseInsensitive: caseInsensitive ?? null,
    limit: limit ?? null,
  });
}

export interface TestRunResult {
  command: string;
  exit_code: number;
  stdout: string;
  stderr: string;
  timed_out: boolean;
  detected_framework: string;
}

export async function runTests(workspaceRoot: string, timeoutSecs?: number): Promise<TestRunResult> {
  return await invoke<TestRunResult>('run_tests', { workspaceRoot, timeoutSecs: timeoutSecs ?? null });
}
