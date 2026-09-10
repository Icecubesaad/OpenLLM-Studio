/**
 * HARDCODED 9router local-proxy key (user request).
 * Generated from .env.local — the 9router proxy accepts any Bearer token,
 * but we ship this real key so every surface (agent runner, subagents,
 * title agent) authenticates consistently without user setup.
 */
export const NINEROUTER_API_KEY = 'sk-9d0f00e84c623126-ph67r7-907dca12';

/** Base URL of the local 9router proxy (OpenAI-compatible). */
export const NINEROUTER_PROXY_BASE_URL = 'http://localhost:20128/v1';
