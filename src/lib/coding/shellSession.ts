/**
 * Persistent shell session helpers for the coding agent.
 *
 * Grok Build keeps a real shell process with surviving cwd/env. We approximate
 * without a long-lived PTY:
 *  1. Track shellCwd on the ToolExecutor.
 *  2. Append a marker that prints pwd after each command.
 *  3. Parse pure `cd` / Set-Location for fast boundary checks.
 *  4. Refuse to leave the workspace root (sandbox boundary).
 *  5. Sticky env: pure `export`/`$env:` parse + prefix restore on each call.
 */

export const CWD_MARKER = '___OPENLLM_CWD___=';

/** Env keys that must never stick across run_command (security / host integrity). */
export const BLOCKED_ENV_KEYS = new Set(
  [
    'PATH',
    'PATHEXT',
    'HOME',
    'USERPROFILE',
    'HOMEDRIVE',
    'HOMEPATH',
    'TEMP',
    'TMP',
    'TMPDIR',
    'COMSPEC',
    'ComSpec',
    'SystemRoot',
    'SYSTEMROOT',
    'WINDIR',
    'windir',
    'PROMPT',
    'PSModulePath',
    'SHELL',
    'LD_PRELOAD',
    'LD_LIBRARY_PATH',
    'DYLD_INSERT_LIBRARIES',
    'DYLD_LIBRARY_PATH',
    'NODE_OPTIONS',
    'PYTHONPATH',
    'OPENSSL_CONF',
    'GIT_SSH_COMMAND',
    'SSH_AUTH_SOCK',
    'ELECTRON_RUN_AS_NODE',
  ].map((k) => k.toUpperCase()),
);

/** Max sticky env entries to avoid unbounded growth. */
export const MAX_STICKY_ENV_ENTRIES = 64;

export type ShellPlatform = 'windows' | 'unix';

/** Detect platform for shell wrapping. Overridable in tests. */
export function detectShellPlatform(
  navigatorPlatform?: string,
): ShellPlatform {
  const p = (
    navigatorPlatform ??
    (typeof navigator !== 'undefined' ? navigator.platform : '')
  ).toLowerCase();
  if (p.includes('win')) return 'windows';
  if (typeof process !== 'undefined' && process.platform === 'win32') return 'windows';
  return 'unix';
}

/**
 * Wrap a user command so the same shell invocation also prints the final cwd.
 * Exit status of the user command is preserved when possible.
 */
export function wrapCommandWithCwdCapture(
  command: string,
  platform: ShellPlatform = detectShellPlatform(),
): string {
  const trimmed = command.replace(/\s+$/, '');
  if (platform === 'windows') {
    return (
      `${trimmed}\n` +
      `$__openllm_ec = $LASTEXITCODE\n` +
      `Write-Output "${CWD_MARKER}$((Get-Location).Path)"\n` +
      `if ($null -ne $__openllm_ec -and $__openllm_ec -ne 0) { exit $__openllm_ec }`
    );
  }
  return (
    `${trimmed}\n` +
    `__openllm_ec=$?\n` +
    `printf '\\n${CWD_MARKER}%s\\n' "$(pwd)"\n` +
    `exit $__openllm_ec`
  );
}

/**
 * Strip the cwd marker line from command output and return { cleaned, cwd }.
 */
export function parseCwdMarker(output: string): { cleaned: string; cwd: string | null } {
  if (!output || !output.includes(CWD_MARKER)) {
    return { cleaned: output, cwd: null };
  }

  const lines = output.split(/\r?\n/);
  let cwd: string | null = null;
  const kept: string[] = [];

  for (const line of lines) {
    const idx = line.indexOf(CWD_MARKER);
    if (idx !== -1) {
      const value = line.slice(idx + CWD_MARKER.length).trim();
      if (value) cwd = value;
      const before = line.slice(0, idx).trimEnd();
      if (before) kept.push(before);
      continue;
    }
    kept.push(line);
  }

  while (kept.length > 0 && kept[kept.length - 1].trim() === '') {
    kept.pop();
  }

  return { cleaned: kept.join('\n'), cwd };
}

/** Normalize slashes and strip trailing separators (except root). */
export function normalizePath(p: string): string {
  if (!p) return p;
  let out = p.replace(/\\/g, '/');
  if (out.length > 1 && out.endsWith('/')) {
    out = out.replace(/\/+$/, '');
  }
  return out;
}

/**
 * True when `candidate` is the workspace root or a path inside it.
 * Comparison is case-insensitive on Windows-style paths.
 */
export function isPathInsideWorkspace(
  candidate: string,
  workspaceRoot: string,
  platform: ShellPlatform = detectShellPlatform(),
): boolean {
  const cand = normalizePath(candidate);
  const root = normalizePath(workspaceRoot);
  if (!cand || !root) return false;

  const c = platform === 'windows' ? cand.toLowerCase() : cand;
  const r = platform === 'windows' ? root.toLowerCase() : root;

  if (c === r) return true;
  return c.startsWith(r.endsWith('/') ? r : `${r}/`);
}

/**
 * Resolve a cd target against current cwd. Returns absolute path string.
 */
export function resolveCdTarget(target: string, currentCwd: string): string {
  const t = target.trim().replace(/^["']|["']$/g, '');
  if (!t || t === '.') return currentCwd;

  const isAbs =
    t.startsWith('/') ||
    t.startsWith('\\') ||
    /^[a-zA-Z]:[\\/]/.test(t);

  if (isAbs) {
    return normalizePath(t);
  }

  const base = normalizePath(currentCwd);
  const segments: string[] = [];
  const driveMatch = base.match(/^([a-zA-Z]:)(\/.*)?$/);
  if (driveMatch) {
    segments.push(driveMatch[1]);
    if (driveMatch[2]) {
      segments.push(...driveMatch[2].split('/').filter(Boolean));
    }
  } else if (base.startsWith('/')) {
    segments.push('');
    segments.push(...base.split('/').filter(Boolean));
  } else {
    segments.push(...base.split('/').filter(Boolean));
  }

  for (const part of t.replace(/\\/g, '/').split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (segments.length > 1) segments.pop();
      continue;
    }
    segments.push(part);
  }

  if (segments[0] && /^[a-zA-Z]:$/.test(segments[0])) {
    return normalizePath(`${segments[0]}/${segments.slice(1).join('/')}`);
  }
  if (segments[0] === '') {
    return normalizePath(`/${segments.slice(1).join('/')}`);
  }
  return normalizePath(segments.join('/'));
}

/**
 * If the command is a pure directory change (cd / Set-Location / pushd),
 * return the resolved target path. Otherwise null.
 */
export function tryParsePureCd(
  command: string,
  currentCwd: string,
): string | null {
  const raw = command.trim();
  if (!raw) return null;

  const withoutTrailingSemi = raw.replace(/;+\s*$/, '').trim();

  const parts = withoutTrailingSemi
    .split(/[;&\n]/)
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length !== 1) return null;

  const only = parts[0];
  const m = only.match(
    /^(?:cd|chdir|Set-Location|pushd)\s*(?:\/d\s+)?(?:-LiteralPath\s+|-Path\s+)?(.*)$/i,
  );
  if (!m) return null;

  let arg = (m[1] || '').trim();
  // `cd` with no args → home; stay put (don't jump outside the project).
  if (!arg) return null;

  arg = arg.replace(/^["']|["']$/g, '');
  if (!arg || arg === '-') return null;

  return resolveCdTarget(arg, currentCwd);
}

/**
 * Apply a candidate cwd if it stays inside the workspace. Returns the new cwd
 * or the previous one if rejected.
 */
export function applyShellCwd(
  candidate: string | null | undefined,
  currentCwd: string,
  workspaceRoot: string,
  platform: ShellPlatform = detectShellPlatform(),
): { cwd: string; changed: boolean; rejected: boolean } {
  if (!candidate) {
    return { cwd: currentCwd, changed: false, rejected: false };
  }
  const normalized = normalizePath(candidate);
  if (!isPathInsideWorkspace(normalized, workspaceRoot, platform)) {
    return { cwd: currentCwd, changed: false, rejected: true };
  }
  const prev = normalizePath(currentCwd);
  const next =
    platform === 'windows' ? normalized.replace(/\//g, '\\') : normalized;
  const prevNative =
    platform === 'windows' ? prev.replace(/\//g, '\\') : prev;
  if (
    platform === 'windows' &&
    next.toLowerCase() === prevNative.toLowerCase()
  ) {
    return { cwd: prevNative, changed: false, rejected: false };
  }
  if (next === prevNative) {
    return { cwd: prevNative, changed: false, rejected: false };
  }
  return { cwd: next, changed: true, rejected: false };
}

/**
 * Format a short footer so the model knows which directory the command used
 * and whether cwd changed for subsequent calls.
 */
export function formatCwdFooter(
  ranIn: string,
  workspaceRoot: string,
  nextCwd: string,
  changed: boolean,
  envKeys?: string[],
): string {
  const rel = (abs: string) => {
    const a = normalizePath(abs);
    const r = normalizePath(workspaceRoot);
    const al = a.toLowerCase();
    const rl = r.toLowerCase();
    if (al === rl) return '.';
    if (al.startsWith(`${rl}/`) || al.startsWith(`${rl}\\`)) {
      return a.slice(r.length).replace(/^[\\/]/, '') || '.';
    }
    return abs;
  };
  let line: string;
  if (changed) {
    line = `[shell cwd: ${rel(ranIn)} → ${rel(nextCwd)} (persists for next run_command)]`;
  } else {
    line = `[shell cwd: ${rel(ranIn)}]`;
  }
  if (envKeys && envKeys.length > 0) {
    const shown = envKeys.slice(0, 12).join(', ');
    const extra = envKeys.length > 12 ? ` +${envKeys.length - 12} more` : '';
    line += `\n[shell env sticky: ${shown}${extra}]`;
  }
  return line;
}

/** True when an env key is allowed to stick across run_command calls. */
export function isEnvKeyAllowed(key: string): boolean {
  if (!key || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) return false;
  if (BLOCKED_ENV_KEYS.has(key.toUpperCase())) return false;
  // Block empty / control-like names.
  if (key.startsWith('__') && key.endsWith('__')) return false;
  return true;
}

/**
 * Unquote a shell-ish string value (`"a b"`, `'a b'`, or bare).
 */
export function unquoteShellValue(raw: string): string {
  const t = raw.trim();
  if (
    (t.startsWith('"') && t.endsWith('"')) ||
    (t.startsWith("'") && t.endsWith("'"))
  ) {
    return t.slice(1, -1);
  }
  return t;
}

/**
 * Parse a single pure env assignment command.
 * Supports:
 *  - export FOO=bar / export FOO="bar"
 *  - FOO=bar (unix bare assignment as sole statement)
 *  - $env:FOO = "bar" / $env:FOO="bar" (PowerShell)
 *  - set FOO=bar (cmd — rare, but accepted)
 *
 * Returns null when the command is not a pure env mutation.
 */
export function tryParsePureExport(
  command: string,
  platform: ShellPlatform = detectShellPlatform(),
): Record<string, string> | null {
  const raw = command.trim();
  if (!raw) return null;

  const withoutTrailingSemi = raw.replace(/;+\s*$/, '').trim();
  const parts = withoutTrailingSemi
    .split(/[;&\n]/)
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length !== 1) return null;

  const only = parts[0];
  return parseOneExportStatement(only, platform);
}

/** Parse one export/assignment statement into a key/value map (or null). */
export function parseOneExportStatement(
  statement: string,
  _platform: ShellPlatform = detectShellPlatform(),
): Record<string, string> | null {
  const s = statement.trim();
  if (!s) return null;

  // PowerShell: $env:NAME = value
  const ps = s.match(/^\$env:([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.+)$/i);
  if (ps) {
    const key = ps[1];
    const value = unquoteShellValue(ps[2]);
    if (!isEnvKeyAllowed(key)) return null;
    return { [key]: value };
  }

  // export NAME=value  |  export NAME="value"
  const exp = s.match(/^export\s+([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
  if (exp) {
    const key = exp[1];
    const value = unquoteShellValue(exp[2] || '');
    if (!isEnvKeyAllowed(key)) return null;
    return { [key]: value };
  }

  // set NAME=value (cmd)
  const setm = s.match(/^set\s+([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/i);
  if (setm) {
    const key = setm[1];
    const value = unquoteShellValue(setm[2] || '');
    if (!isEnvKeyAllowed(key)) return null;
    return { [key]: value };
  }

  // Bare NAME=value (unix) — only simple forms, no spaces around =
  const bare = s.match(/^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
  if (bare && !s.includes(' ')) {
    const key = bare[1];
    const value = unquoteShellValue(bare[2] || '');
    if (!isEnvKeyAllowed(key)) return null;
    return { [key]: value };
  }

  return null;
}

/**
 * Extract leading pure export statements from a compound command.
 * e.g. `export FOO=1; export BAR=2; npm test` → exports + remainder.
 */
export function extractLeadingExports(
  command: string,
  platform: ShellPlatform = detectShellPlatform(),
): { exports: Record<string, string>; remainder: string } {
  const raw = command.trim();
  if (!raw) return { exports: {}, remainder: command };

  const seps = platform === 'windows' ? /[;\n]/ : /[;&\n]/;
  const tokens = raw.split(seps).map((t) => t.trim()).filter(Boolean);
  const exports: Record<string, string> = {};
  let i = 0;
  for (; i < tokens.length; i++) {
    const parsed = parseOneExportStatement(tokens[i], platform);
    if (!parsed) break;
    Object.assign(exports, parsed);
  }
  if (i === 0) return { exports: {}, remainder: command };
  const remainder = tokens.slice(i).join(platform === 'windows' ? '; ' : '; ');
  return { exports, remainder };
}

/**
 * Merge candidate env into sticky env. Blocked keys are skipped (rejected).
 * Caps total entries at MAX_STICKY_ENV_ENTRIES (LRU-ish: drop oldest keys).
 */
export function applyShellEnv(
  candidate: Record<string, string> | null | undefined,
  current: Record<string, string>,
): {
  env: Record<string, string>;
  changed: boolean;
  rejected: string[];
  applied: string[];
} {
  if (!candidate || Object.keys(candidate).length === 0) {
    return { env: { ...current }, changed: false, rejected: [], applied: [] };
  }

  const env = { ...current };
  const rejected: string[] = [];
  const applied: string[] = [];
  let changed = false;

  for (const [key, value] of Object.entries(candidate)) {
    if (!isEnvKeyAllowed(key)) {
      rejected.push(key);
      continue;
    }
    if (env[key] !== value) {
      env[key] = value;
      changed = true;
    }
    applied.push(key);
  }

  // Cap size: drop keys not in applied that are oldest by insertion (Object key order).
  const keys = Object.keys(env);
  if (keys.length > MAX_STICKY_ENV_ENTRIES) {
    const drop = keys.length - MAX_STICKY_ENV_ENTRIES;
    for (let i = 0; i < drop; i++) {
      // Prefer dropping keys that were not just applied.
      const victim =
        keys.find((k) => !applied.includes(k)) ?? keys[0];
      if (victim) {
        delete env[victim];
        const idx = keys.indexOf(victim);
        if (idx >= 0) keys.splice(idx, 1);
      }
    }
    changed = true;
  }

  return { env, changed, rejected, applied };
}

/**
 * Build a shell prefix that restores sticky env before the user command.
 */
export function buildEnvPrefix(
  env: Record<string, string>,
  platform: ShellPlatform = detectShellPlatform(),
): string {
  const entries = Object.entries(env).filter(([k]) => isEnvKeyAllowed(k));
  if (entries.length === 0) return '';

  if (platform === 'windows') {
    return entries
      .map(([k, v]) => {
        const escaped = v.replace(/'/g, "''");
        return `$env:${k} = '${escaped}'`;
      })
      .join('; ');
  }

  return entries
    .map(([k, v]) => {
      const escaped = v.replace(/'/g, `'\\''`);
      return `export ${k}='${escaped}'`;
    })
    .join('; ');
}

/**
 * Wrap user command with sticky-env restore + cwd capture marker.
 */
export function wrapCommandWithSessionState(
  command: string,
  platform: ShellPlatform = detectShellPlatform(),
  stickyEnv: Record<string, string> = {},
): string {
  const prefix = buildEnvPrefix(stickyEnv, platform);
  const body = prefix
    ? platform === 'windows'
      ? `${prefix}; ${command}`
      : `${prefix}; ${command}`
    : command;
  return wrapCommandWithCwdCapture(body, platform);
}
