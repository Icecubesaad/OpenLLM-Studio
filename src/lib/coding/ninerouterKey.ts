/**
 * 9router local-proxy key — intentionally undefined.
 * The local proxy accepts any Bearer token; the Rust backend falls back to
 * "ninerouter-local" when no key is supplied (see coding_commands.rs), so no
 * secret is ever hardcoded or shipped in the frontend bundle.
 */
export const NINEROUTER_API_KEY: string | undefined = undefined;

/** Base URL of the local 9router proxy (OpenAI-compatible). */
export const NINEROUTER_PROXY_BASE_URL = 'http://localhost:20128/v1';
