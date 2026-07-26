/**
 * P-1: OS-level sandbox — policy compiler interface.
 *
 * This is the TypeScript-side policy layer. The actual OS isolation
 * (Seatbelt on macOS, bubblewrap on Linux, restricted token on Windows)
 * is implemented in the Rust/Tauri backend. This module:
 *
 * 1. Compiles a SandboxPolicy into per-OS backend configurations
 * 2. Validates paths against the policy before tool execution
 * 3. Provides the "workspace-write" default that Claude Code and Codex use
 *
 * Architecture:
 *   sandbox.ts (this file) = policy compiler + path validation
 *   Rust backend = actual OS isolation (Seatbelt/bubblewrap/restricted token)
 *
 * The Rust side owns the enforcement. This TS side owns the policy definition
 * and pre-validation (fast path before hitting the Rust layer).
 */

// ── Sandbox modes (Claude Code / Codex parity) ──

export type SandboxMode =
  | 'read-only'        // No writes, no network, no terminal
  | 'workspace-write'  // Writes within workspace, no network, terminal with approval
  | 'danger-full'      // Full access (escape hatch, audit logged)
  | 'untrusted';       // Ask for everything (B2B default)

export interface SandboxPolicy {
  mode: SandboxMode;
  /** Workspace root — all writes must be within this path. */
  workspaceRoot: string;
  /** Additional allowed read paths (e.g. node_modules, system libs). */
  allowedReadPaths?: string[];
  /** Additional allowed write paths (e.g. temp dir for build artifacts). */
  allowedWritePaths?: string[];
  /** Network access: off by default, allowlist domains when enabled. */
  network: {
    enabled: boolean;
    allowedDomains?: string[];
  };
  /** Terminal access policy. */
  terminal: {
    enabled: boolean;
    /** Commands that are always allowed without approval. */
    allowedCommands?: string[];
    /** Commands that are always denied. */
    deniedCommands?: string[];
  };
}

/** Default policy: workspace-write (matches Claude Code / Codex default). */
export function getDefaultPolicy(workspaceRoot: string): SandboxPolicy {
  return {
    mode: 'workspace-write',
    workspaceRoot,
    allowedReadPaths: [],
    allowedWritePaths: [],
    network: { enabled: false },
    terminal: {
      enabled: true,
      allowedCommands: ['npm', 'npx', 'node', 'tsc', 'cargo', 'go', 'python', 'pip', 'git'],
      deniedCommands: ['rm -rf /', 'format', 'del /f /s', 'shutdown', 'reboot'],
    },
  };
}

// ── Path validation (fast path, before Rust enforcement) ──

/**
 * Validate a file path against the sandbox policy.
 * Returns null if allowed, or an error string if denied.
 */
export function validateSandboxPath(
  filePath: string,
  operation: 'read' | 'write' | 'delete',
  policy: SandboxPolicy,
): string | null {
  const normalized = filePath.replace(/\\/g, '/');
  const wsRoot = policy.workspaceRoot.replace(/\\/g, '/');

  // Read-only mode: deny all writes and deletes.
  if (policy.mode === 'read-only' && (operation === 'write' || operation === 'delete')) {
    return `Sandbox policy is read-only. Cannot ${operation} "${filePath}".`;
  }

  // Check if path is within workspace.
  const isWithinWorkspace = normalized.startsWith(wsRoot + '/') || normalized === wsRoot;

  // Check additional allowed paths.
  const allowedPaths = operation === 'read'
    ? [...(policy.allowedReadPaths || []), wsRoot]
    : [...(policy.allowedWritePaths || []), wsRoot];

  const isAllowed = allowedPaths.some((p) => {
    const normalizedAllowed = p.replace(/\\/g, '/');
    return normalized.startsWith(normalizedAllowed + '/') || normalized === normalizedAllowed;
  });

  if (!isAllowed && !isWithinWorkspace) {
    return `Path "${filePath}" is outside the sandbox. Allowed: ${policy.workspaceRoot}`;
  }

  // Deny path traversal.
  if (normalized.includes('..')) {
    return `Path traversal detected in "${filePath}". Paths with ".." are not allowed.`;
  }

  return null;
}

// ── Terminal command validation ──

/**
 * Validate a terminal command against the sandbox policy.
 * Returns 'allow' | 'ask' | 'deny'.
 */
export function validateSandboxCommand(
  command: string,
  policy: SandboxPolicy,
): 'allow' | 'ask' | 'deny' {
  if (!policy.terminal.enabled) return 'deny';

  const trimmed = command.trim().toLowerCase();

  // Check denied commands first.
  if (policy.terminal.deniedCommands?.some((c) => trimmed.startsWith(c.toLowerCase()))) {
    return 'deny';
  }

  // Check allowed commands.
  if (policy.terminal.allowedCommands?.some((c) => trimmed.startsWith(c.toLowerCase()))) {
    return 'allow';
  }

  // Unknown commands require approval.
  return 'ask';
}

// ── Network validation ──

/**
 * Validate a network request against the sandbox policy.
 * Returns null if allowed, or an error string if denied.
 */
export function validateSandboxNetwork(
  url: string,
  policy: SandboxPolicy,
): string | null {
  if (!policy.network.enabled) {
    return `Network access is disabled in sandbox mode. Cannot fetch "${url}".`;
  }

  if (policy.network.allowedDomains && policy.network.allowedDomains.length > 0) {
    try {
      const hostname = new URL(url).hostname;
      const isAllowed = policy.network.allowedDomains.some(
        (d) => hostname === d || hostname.endsWith('.' + d)
      );
      if (!isAllowed) {
        return `Domain "${hostname}" is not in the network allowlist. Allowed: ${policy.network.allowedDomains.join(', ')}`;
      }
    } catch {
      return `Invalid URL: "${url}"`;
    }
  }

  return null;
}

// ── Per-OS backend configuration (for Rust side) ──

export interface OsBackendConfig {
  os: 'macos' | 'linux' | 'windows';
  /** macOS: Seatbelt profile path. */
  seatbeltProfile?: string;
  /** Linux: bubblewrap args. */
  bubblewrapArgs?: string[];
  /** Windows: restricted token configuration. */
  windowsRestrictedToken?: boolean;
  /** Common: filesystem bind mounts. */
  bindMounts: Array<{ source: string; target: string; readOnly: boolean }>;
  /** Common: network namespace (Linux) or firewall rules (macOS/Windows). */
  networkIsolation: boolean;
}

/**
 * Compile a SandboxPolicy into an OS-specific backend configuration.
 * This is passed to the Rust side which creates the actual isolation.
 */
export function compileOsBackendConfig(
  policy: SandboxPolicy,
  os: 'macos' | 'linux' | 'windows',
): OsBackendConfig {
  const bindMounts: OsBackendConfig['bindMounts'] = [
    { source: policy.workspaceRoot, target: policy.workspaceRoot, readOnly: policy.mode === 'read-only' },
  ];

  // Add read-only mounts for allowed read paths.
  for (const p of policy.allowedReadPaths || []) {
    bindMounts.push({ source: p, target: p, readOnly: true });
  }

  // Add write mounts for allowed write paths.
  for (const p of policy.allowedWritePaths || []) {
    bindMounts.push({ source: p, target: p, readOnly: false });
  }

  const config: OsBackendConfig = {
    os,
    bindMounts,
    networkIsolation: !policy.network.enabled,
  };

  switch (os) {
    case 'macos':
      config.seatbeltProfile = generateSeatbeltProfile(policy);
      break;
    case 'linux':
      config.bubblewrapArgs = generateBubblewrapArgs(policy, bindMounts);
      break;
    case 'windows':
      config.windowsRestrictedToken = policy.mode !== 'danger-full';
      break;
  }

  return config;
}

function generateSeatbeltProfile(policy: SandboxPolicy): string {
  const lines = [
    '(version 1)',
    '(deny default)',
    '(allow process-fork)',
    '(allow signal (target self))',
    // Allow reading the workspace.
    `(allow file-read* (subpath "${policy.workspaceRoot}"))`,
  ];

  if (policy.mode !== 'read-only') {
    lines.push(`(allow file-write* (subpath "${policy.workspaceRoot}"))`);
  }

  for (const p of policy.allowedReadPaths || []) {
    lines.push(`(allow file-read* (subpath "${p}"))`);
  }

  if (!policy.network.enabled) {
    lines.push('(deny network*)');
  }

  return lines.join('\n');
}

function generateBubblewrapArgs(
  policy: SandboxPolicy,
  bindMounts: OsBackendConfig['bindMounts'],
): string[] {
  const args = ['--unshare-all', '--die-with-parent'];

  for (const mount of bindMounts) {
    if (mount.readOnly) {
      args.push('--ro-bind', mount.source, mount.target);
    } else {
      args.push('--bind', mount.source, mount.target);
    }
  }

  // Always bind /usr, /lib, /bin for tool execution.
  args.push('--ro-bind', '/usr', '/usr');
  args.push('--ro-bind', '/bin', '/bin');
  args.push('--ro-bind', '/lib', '/lib');

  if (policy.network.enabled) {
    args.push('--share-net');
  }

  return args;
}
