/**
 * Command risk policy — classification and workspace path checks for shell commands.
 *
 * IMPORTANT (RT-01): This is **not** an OS sandbox. Dangerous/network commands are
 * classified and may be blocked or require approval, but approved `run_command`
 * still executes on the real host OS. Do not market this as "sandboxed agent"
 * execution. True OS-level isolation (seccomp, Docker, sandbox-exec, AppContainer)
 * can be added later behind the same `SandboxPolicy` interface.
 *
 * Default policy: shell commands are workspace-scoped and dangerous/network
 * commands require explicit escalation.
 */

/** Normalize a path: unify separators, remove trailing slashes, and resolve `.`/`..`. */
function normalizePath(input: string): string {
  let path = input.replace(/\\/g, '/').replace(/[/]+$/, '');
  const parts = path.split('/').filter((p) => p !== '' && p !== '.');
  const stack: string[] = [];
  for (const part of parts) {
    if (part === '..') {
      if (stack.length > 0 && stack[stack.length - 1] !== '..') {
        stack.pop();
      } else if (!path.startsWith('/')) {
        stack.push('..');
      }
    } else {
      stack.push(part);
    }
  }
  const prefix = path.startsWith('/') ? '/' : '';
  return prefix + stack.join('/');
}

export type CommandRisk = 'read-only' | 'workspace-write' | 'network' | 'dangerous';

export interface SandboxPolicy {
  /** Default risk tier allowed without escalation. */
  defaultTier: CommandRisk;
  /** Whether network commands require explicit approval. */
  networkRequiresApproval: boolean;
  /** Whether dangerous commands are flatly blocked (not just prompted). */
  blockDangerous: boolean;
  /** Allowed network hosts/domains when network is permitted. */
  networkAllowlist?: string[];
}

export interface SandboxResult {
  allowed: boolean;
  risk: CommandRisk;
  reason?: string;
  needsApproval?: boolean;
}

const DANGEROUS_PATTERNS = [
  // Filesystem destruction
  /rm\s+-rf\s+\//,
  /rm\s+.*-\w*[rf]/, // any rm with recursive/force flags is dangerous outside workspace
  /\bdel\s+\/s\s+\/q\s+[A-Z]:\\/i,
  /format\s+[A-Z]:/i,
  /\bmkfs\b/,
  /\bdd\s+if=/,
  /:\(\)\s*\{\s*:\|:&\s*\}\s*;\s*:/, // fork bomb
  /\bshutdown\b/i,
  /\breboot\b/i,
  /\bpoweroff\b/i,
  // Database destruction
  /\bDROP\s+DATABASE\b/i,
  /\bDROP\s+TABLE\b(?!.*WHERE)/i,
  // Git destructive
  /git\s+push\s+--force/i,
  /git\s+reset\s+--hard/i,
  // Misc
  />\s*\/dev\/(null|zero|random|urandom)\s+of=/,
  /mkfs\.\w+/,
  /chattr\s+\+i/,
];

const NETWORK_PATTERNS = [
  /\bcurl\b/,
  /\bwget\b/,
  /\bhttp\b/,
  /\bhttps:\/\//,
  /\bftp\b/,
  /\bssh\b/,
  /\bscp\b/,
];

const READ_ONLY_PATTERNS = [
  /^\s*(ls|cat|find|grep|echo|pwd|whoami|which|whereis|file|head|tail|less|more|stat|du|df|printenv|env\s+\|)\b/,
];

export const DEFAULT_SANDBOX_POLICY: SandboxPolicy = {
  defaultTier: 'workspace-write',
  networkRequiresApproval: true,
  blockDangerous: true,
};

export class Sandbox {
  private workspaceRoot: string;
  private policy: SandboxPolicy;

  constructor(workspaceRoot: string, policy: SandboxPolicy = DEFAULT_SANDBOX_POLICY) {
    this.workspaceRoot = workspaceRoot.replace(/[/\\]+$/, '');
    this.policy = policy;
  }

  /** Classify a shell command and decide whether it may run. */
  evaluate(command: string): SandboxResult {
    if (!command || command.trim().length === 0) {
      return { allowed: false, risk: 'dangerous', reason: 'Empty command' };
    }

    const normalized = command.toLowerCase();

    // 1. Always block known dangerous patterns.
    for (const pattern of DANGEROUS_PATTERNS) {
      if (pattern.test(command)) {
        return {
          allowed: false,
          risk: 'dangerous',
          reason: `Blocked dangerous command pattern: ${command}`,
        };
      }
    }

    // 2. Network commands.
    if (NETWORK_PATTERNS.some((p) => p.test(normalized))) {
      if (this.policy.blockDangerous) {
        // Keep network in prompt tier, not blocked.
      }
      if (this.policy.networkRequiresApproval) {
        return {
          allowed: false,
          risk: 'network',
          needsApproval: true,
          reason: 'Network command requires approval',
        };
      }
      return { allowed: true, risk: 'network' };
    }

    // 3. Read-only commands are allowed.
    if (READ_ONLY_PATTERNS.some((p) => p.test(command))) {
      return { allowed: true, risk: 'read-only' };
    }

    // 4. Everything else defaults to workspace-write and requires approval at that tier
    // unless the policy default tier is read-only (then it requires escalation).
    if (this.policy.defaultTier === 'read-only') {
      return {
        allowed: false,
        risk: 'workspace-write',
        needsApproval: true,
        reason: 'Workspace-write command requires approval in read-only sandbox mode',
      };
    }

    // 5. Workspace-write commands are allowed but still require user approval because
    // they mutate the workspace. The approval is surfaced by ToolExecutor.
    return {
      allowed: false,
      risk: 'workspace-write',
      needsApproval: true,
      reason: 'Shell command requires user approval',
    };
  }

  /** Returns true if the path is inside the workspace root. */
  isInsideWorkspace(path: string): boolean {
    const normalizedPath = normalizePath(path);
    const normalizedRoot = normalizePath(this.workspaceRoot);
    return (
      normalizedPath === normalizedRoot ||
      normalizedPath.startsWith(normalizedRoot + '/')
    );
  }

  /** Update policy at runtime (e.g., user toggles trust tier). */
  setPolicy(policy: Partial<SandboxPolicy>): void {
    this.policy = { ...this.policy, ...policy };
  }
}

export function classifyCommand(command: string): CommandRisk {
  const sandbox = new Sandbox('/tmp');
  return sandbox.evaluate(command).risk;
}
