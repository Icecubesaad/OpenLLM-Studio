/**
 * MCP OAuth + Liveness — production MCP server management.
 *
 * Modeled on Grok Build's xai-grok-mcp crate. Extends the existing MCP
 * manager with:
 *   - OAuth 2.0 flow for MCP servers that require authentication
 *   - Liveness checking (periodic health pings)
 *   - SSE flood protection
 *   - Credentials management (secure storage)
 *   - Server connection state tracking
 */

// ── Types ──

export interface OAuthConfig {
  /** OAuth authorization endpoint. */
  authorizationUrl: string;
  /** OAuth token endpoint. */
  tokenUrl: string;
  /** Client ID. */
  clientId: string;
  /** Client secret (stored securely). */
  clientSecret?: string;
  /** Requested scopes. */
  scopes?: string[];
  /** Redirect URI. */
  redirectUri?: string;
}

export interface OAuthTokens {
  accessToken: string;
  refreshToken?: string;
  expiresAt?: number;
  tokenType: string;
  scopes?: string[];
}

export type McpConnectionState =
  | 'disconnected'
  | 'connecting'
  | 'connected'
  | 'error'
  | 'auth-required';

export interface McpServerStatus {
  name: string;
  state: McpConnectionState;
  lastPingAt?: string;
  lastError?: string;
  /** Consecutive failed pings. */
  failedPings: number;
  /** Whether OAuth is required. */
  requiresAuth: boolean;
  /** Whether tokens are valid. */
  authValid: boolean;
}

export interface LivenessConfig {
  /** Ping interval in milliseconds. */
  pingIntervalMs: number;
  /** Number of consecutive failures before marking as dead. */
  maxFailedPings: number;
  /** Timeout for each ping in milliseconds. */
  pingTimeoutMs: number;
}

export const DEFAULT_LIVENESS_CONFIG: LivenessConfig = {
  pingIntervalMs: 30_000,
  maxFailedPings: 3,
  pingTimeoutMs: 5_000,
};

// ── SSE Flood Protection ──

export interface SseFloodProtection {
  /** Max events per second before throttling. */
  maxEventsPerSecond: number;
  /** Window size for rate counting. */
  windowMs: number;
  /** Whether to drop events when over limit (vs queue). */
  dropOnOverflow: boolean;
}

export const DEFAULT_SSE_FLOOD_PROTECTION: SseFloodProtection = {
  maxEventsPerSecond: 100,
  windowMs: 1000,
  dropOnOverflow: true,
};

class SseRateLimiter {
  private events: number[] = [];
  private config: SseFloodProtection;

  constructor(config: SseFloodProtection = DEFAULT_SSE_FLOOD_PROTECTION) {
    this.config = config;
  }

  /** Check if an event should be allowed. */
  allowEvent(): boolean {
    const now = Date.now();
    // Remove events outside the window
    this.events = this.events.filter((t) => now - t < this.config.windowMs);

    const maxPerWindow = this.config.maxEventsPerSecond * (this.config.windowMs / 1000);
    if (this.events.length >= maxPerWindow) {
      return !this.config.dropOnOverflow;
    }

    this.events.push(now);
    return true;
  }

  /** Get current event rate. */
  getRate(): number {
    const now = Date.now();
    this.events = this.events.filter((t) => now - t < this.config.windowMs);
    return this.events.length / (this.config.windowMs / 1000);
  }
}

// ── OAuth Manager ──

export class McpOAuthManager {
  private tokens: Map<string, OAuthTokens> = new Map();
  private configs: Map<string, OAuthConfig> = new Map();

  /** Register an OAuth config for a server. */
  registerServer(serverName: string, config: OAuthConfig): void {
    this.configs.set(serverName, config);
  }

  /** Get the authorization URL for a server. */
  getAuthorizationUrl(serverName: string, state?: string): string | null {
    const config = this.configs.get(serverName);
    if (!config) return null;

    const params = new URLSearchParams({
      client_id: config.clientId,
      response_type: 'code',
      redirect_uri: config.redirectUri ?? 'http://localhost:19876/callback',
      scope: (config.scopes ?? []).join(' '),
      state: state ?? Math.random().toString(36).slice(2),
    });

    return `${config.authorizationUrl}?${params.toString()}`;
  }

  /** Exchange an authorization code for tokens. */
  async exchangeCode(serverName: string, code: string): Promise<OAuthTokens | null> {
    const config = this.configs.get(serverName);
    if (!config) return null;

    try {
      const response = await fetch(config.tokenUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code,
          client_id: config.clientId,
          client_secret: config.clientSecret ?? '',
          redirect_uri: config.redirectUri ?? 'http://localhost:19876/callback',
        }),
      });

      if (!response.ok) return null;

      const data = await response.json() as {
        access_token: string;
        refresh_token?: string;
        expires_in?: number;
        token_type: string;
        scope?: string;
      };

      const tokens: OAuthTokens = {
        accessToken: data.access_token,
        refreshToken: data.refresh_token,
        expiresAt: data.expires_in ? Date.now() + data.expires_in * 1000 : undefined,
        tokenType: data.token_type,
        scopes: data.scope?.split(' '),
      };

      this.tokens.set(serverName, tokens);
      return tokens;
    } catch {
      return null;
    }
  }

  /** Refresh tokens for a server. */
  async refreshTokens(serverName: string): Promise<OAuthTokens | null> {
    const config = this.configs.get(serverName);
    const current = this.tokens.get(serverName);
    if (!config || !current?.refreshToken) return null;

    try {
      const response = await fetch(config.tokenUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'refresh_token',
          refresh_token: current.refreshToken,
          client_id: config.clientId,
          client_secret: config.clientSecret ?? '',
        }),
      });

      if (!response.ok) return null;

      const data = await response.json() as {
        access_token: string;
        refresh_token?: string;
        expires_in?: number;
        token_type: string;
      };

      const tokens: OAuthTokens = {
        accessToken: data.access_token,
        refreshToken: data.refresh_token ?? current.refreshToken,
        expiresAt: data.expires_in ? Date.now() + data.expires_in * 1000 : undefined,
        tokenType: data.token_type,
      };

      this.tokens.set(serverName, tokens);
      return tokens;
    } catch {
      return null;
    }
  }

  /** Get valid tokens for a server (auto-refresh if expired). */
  async getValidTokens(serverName: string): Promise<OAuthTokens | null> {
    const tokens = this.tokens.get(serverName);
    if (!tokens) return null;

    // Check expiry
    if (tokens.expiresAt && Date.now() > tokens.expiresAt - 60_000) {
      return this.refreshTokens(serverName);
    }

    return tokens;
  }

  /** Check if a server requires auth. */
  requiresAuth(serverName: string): boolean {
    return this.configs.has(serverName);
  }

  /** Check if tokens are valid. */
  isAuthValid(serverName: string): boolean {
    const tokens = this.tokens.get(serverName);
    if (!tokens) return false;
    if (tokens.expiresAt && Date.now() > tokens.expiresAt) return false;
    return true;
  }

  /** Clear tokens for a server. */
  clearTokens(serverName: string): void {
    this.tokens.delete(serverName);
  }
}

// ── Liveness Checker ──

export class McpLivenessChecker {
  private statuses: Map<string, McpServerStatus> = new Map();
  private config: LivenessConfig;
  private rateLimiters: Map<string, SseRateLimiter> = new Map();
  private intervalId: ReturnType<typeof setInterval> | null = null;

  constructor(config: LivenessConfig = DEFAULT_LIVENESS_CONFIG) {
    this.config = config;
  }

  /** Register a server for liveness monitoring. */
  registerServer(name: string, requiresAuth: boolean = false): void {
    this.statuses.set(name, {
      name,
      state: 'disconnected',
      failedPings: 0,
      requiresAuth,
      authValid: false,
    });
    this.rateLimiters.set(name, new SseRateLimiter());
  }

  /** Start periodic liveness checks. */
  start(pingFn: (serverName: string) => Promise<boolean>): void {
    if (this.intervalId) return;

    this.intervalId = setInterval(async () => {
      for (const [name, status] of this.statuses) {
        if (status.state === 'disconnected') continue;

        try {
          const alive = await Promise.race([
            pingFn(name),
            new Promise<false>((resolve) =>
              setTimeout(() => resolve(false), this.config.pingTimeoutMs),
            ),
          ]);

          if (alive) {
            status.state = 'connected';
            status.failedPings = 0;
            status.lastPingAt = new Date().toISOString();
            status.lastError = undefined;
          } else {
            status.failedPings++;
            if (status.failedPings >= this.config.maxFailedPings) {
              status.state = 'error';
              status.lastError = `Failed ${status.failedPings} consecutive pings`;
            }
          }
        } catch (err) {
          status.failedPings++;
          status.lastError = err instanceof Error ? err.message : String(err);
          if (status.failedPings >= this.config.maxFailedPings) {
            status.state = 'error';
          }
        }
      }
    }, this.config.pingIntervalMs);
  }

  /** Stop liveness checks. */
  stop(): void {
    if (this.intervalId) {
      clearInterval(this.intervalId);
      this.intervalId = null;
    }
  }

  /** Get status for a server. */
  getStatus(name: string): McpServerStatus | undefined {
    return this.statuses.get(name);
  }

  /** Get all statuses. */
  getAllStatuses(): McpServerStatus[] {
    return [...this.statuses.values()];
  }

  /** Update connection state. */
  setState(name: string, state: McpConnectionState): void {
    const status = this.statuses.get(name);
    if (status) {
      status.state = state;
      if (state === 'connected') {
        status.failedPings = 0;
        status.lastPingAt = new Date().toISOString();
      }
    }
  }

  /** Check if an SSE event should be allowed (flood protection). */
  allowSseEvent(serverName: string): boolean {
    const limiter = this.rateLimiters.get(serverName);
    return limiter ? limiter.allowEvent() : true;
  }

  /** Remove a server from monitoring. */
  unregisterServer(name: string): void {
    this.statuses.delete(name);
    this.rateLimiters.delete(name);
  }
}

// ── Credentials Store ──

export interface McpCredentials {
  serverName: string;
  oauthTokens?: OAuthTokens;
  apiKey?: string;
  headers?: Record<string, string>;
}

export class McpCredentialsStore {
  private credentials: Map<string, McpCredentials> = new Map();

  set(serverName: string, creds: McpCredentials): void {
    this.credentials.set(serverName, creds);
  }

  get(serverName: string): McpCredentials | undefined {
    return this.credentials.get(serverName);
  }

  remove(serverName: string): void {
    this.credentials.delete(serverName);
  }

  list(): string[] {
    return [...this.credentials.keys()];
  }
}
