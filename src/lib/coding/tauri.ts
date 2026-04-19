import { invoke } from '@tauri-apps/api/core';
import { open } from '@tauri-apps/plugin-dialog';
import type { FileNode, SearchResult } from './types';

export async function openFolderDialog(): Promise<string | null> {
  const selected = await open({
    directory: true,
    multiple: false,
    title: 'Open Folder',
  });
  return selected ?? null;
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

export async function codingAgentChat(
  modelName: string,
  messages: { role: string; content: string }[]
): Promise<string> {
  return await invoke<string>('coding_agent_chat', { modelName, messages });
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
