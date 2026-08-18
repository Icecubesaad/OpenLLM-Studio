/**
 * P-5: Session share links + named sessions + resume/fork.
 *
 * Share links: publish a read-only session transcript to a self-hosted link.
 * For B2B: share to the team host, never the public internet.
 *
 * Named sessions: user-friendly names instead of UUIDs.
 * Resume: continue a previous session from where it left off.
 * Fork: branch a session into a new conversation with the same history.
 */

import { invoke } from '@tauri-apps/api/core';

// ── Session metadata ──

export interface SessionMeta {
  id: string;
  /** User-friendly name (e.g. "fix-auth-bug", "refactor-api"). */
  name?: string;
  title: string;
  modelName: string;
  workspaceRoot: string;
  createdAt: string;
  updatedAt: string;
  /** Parent session ID if this is a fork. */
  forkedFrom?: string;
  /** Tags for filtering/search. */
  tags?: string[];
}

// ── Share links ──

export interface ShareLink {
  /** Unique share token (URL-safe). */
  token: string;
  sessionId: string;
  /** Read-only transcript snapshot at share time. */
  createdAt: string;
  /** Expiry (null = never expires). */
  expiresAt?: string | null;
  /** Access count. */
  views: number;
}

/**
 * Create a share link for a session.
 * The transcript is snapshotted at share time — subsequent messages
 * are NOT included (read-only snapshot, like opencode share).
 */
export async function createShareLink(
  sessionId: string,
  options?: { expiresAt?: string; teamHost?: string },
): Promise<ShareLink> {
  return await invoke<ShareLink>('create_share_link', {
    sessionId,
    expiresAt: options?.expiresAt ?? null,
    teamHost: options?.teamHost ?? null,
  });
}

/**
 * Revoke a share link (makes it inaccessible).
 */
export async function revokeShareLink(token: string): Promise<void> {
  await invoke('revoke_share_link', { token });
}

/**
 * List all share links for a session.
 */
export async function listShareLinks(sessionId: string): Promise<ShareLink[]> {
  return await invoke<ShareLink[]>('list_share_links', { sessionId });
}

// ── Named sessions ──

/**
 * Rename a session (user-friendly name for the sidebar).
 */
export async function renameSession(sessionId: string, name: string): Promise<void> {
  await invoke('rename_session', { sessionId, name });
}

/**
 * Search sessions by name, title, or tags.
 */
export async function searchSessions(query: string): Promise<SessionMeta[]> {
  return await invoke<SessionMeta[]>('search_sessions', { query });
}

// ── Resume / Fork ──

/**
 * Resume a previous session — loads the full message history
 * and returns it so the agent can continue from where it left off.
 */
export async function resumeSession(
  sessionId: string,
): Promise<{ messages: Array<{ role: string; content: string }>; meta: SessionMeta }> {
  return await invoke('resume_session', { sessionId });
}

/**
 * Fork a session — creates a new session with a copy of the message
 * history up to the current point. The fork gets a new ID and a
 * `forkedFrom` reference to the original.
 */
export async function forkSession(
  sessionId: string,
  options?: { name?: string; atMessageIndex?: number },
): Promise<SessionMeta> {
  return await invoke<SessionMeta>('fork_session', {
    sessionId,
    name: options?.name ?? null,
    atMessageIndex: options?.atMessageIndex ?? null,
  });
}

// ── Session tags ──

/**
 * Add tags to a session for filtering/search.
 */
export async function tagSession(sessionId: string, tags: string[]): Promise<void> {
  await invoke('tag_session', { sessionId, tags });
}
