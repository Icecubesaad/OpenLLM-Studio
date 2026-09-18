/**
 * P-5: Session share links + named sessions + resume/fork.
 *
 * Share links: publish a read-only session transcript to a self-hosted link.
 * For B2B: share to the team host, never the public internet.
 *
 * NOTE: there are no Rust handlers for these commands — the module is wired
 * to nothing in the live UI (verified: zero importers). Every function below
 * throws an explicit "not implemented" error instead of an opaque invoke
 * failure, and the module must stay unimported until a backend lands.
 */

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
  _sessionId: string,
  _options?: { expiresAt?: string; teamHost?: string },
): Promise<ShareLink> {
  throw new Error('sessionShare is not implemented: no backend handler');
}

/**
 * Revoke a share link (makes it inaccessible).
 */
export async function revokeShareLink(_token: string): Promise<void> {
  throw new Error('sessionShare is not implemented: no backend handler');
}

/**
 * List all share links for a session.
 */
export async function listShareLinks(_sessionId: string): Promise<ShareLink[]> {
  throw new Error('sessionShare is not implemented: no backend handler');
}

// ── Named sessions ──

/**
 * Rename a session (user-friendly name for the sidebar).
 */
export async function renameSession(_sessionId: string, _name: string): Promise<void> {
  throw new Error('sessionShare is not implemented: no backend handler');
}

/**
 * Search sessions by name, title, or tags.
 */
export async function searchSessions(_query: string): Promise<SessionMeta[]> {
  throw new Error('sessionShare is not implemented: no backend handler');
}

// ── Resume / Fork ──

/**
 * Resume a previous session — loads the full message history
 * and returns it so the agent can continue from where it left off.
 */
export async function resumeSession(
  _sessionId: string,
): Promise<{ messages: Array<{ role: string; content: string }>; meta: SessionMeta }> {
  throw new Error('sessionShare is not implemented: no backend handler');
}

/**
 * Fork a session — creates a new session with a copy of the message
 * history up to the current point. The fork gets a new ID and a
 * `forkedFrom` reference to the original.
 */
export async function forkSession(
  _sessionId: string,
  _options?: { name?: string; atMessageIndex?: number },
): Promise<SessionMeta> {
  throw new Error('sessionShare is not implemented: no backend handler');
}

// ── Session tags ──

/**
 * Add tags to a session for filtering/search.
 */
export async function tagSession(_sessionId: string, _tags: string[]): Promise<void> {
  throw new Error('sessionShare is not implemented: no backend handler');
}
