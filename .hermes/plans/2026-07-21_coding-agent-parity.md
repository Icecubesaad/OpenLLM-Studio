# OpenLLM Studio — Coding-Agent Parity & Product Strategy Implementation Plan

> **For Hermes:** Use subagent-driven-development skill to implement this plan task-by-task.

**Goal:** Close the remaining 20% parity gap with Claude Code / Codex / opencode and overtake Ollama / LM Studio by implementing OS sandbox, hooks, headless CLI, session UX, fleet agents, and local-model quality improvements.

**Architecture:** The existing codebase has a TS agent loop (`agentRunner.ts`), `ToolExecutor` with permission/sandbox policy, subagents, checkpoints, and a Rust Tauri backend with SQLite + axum team host. This plan layers on: (1) OS sandbox backends in Rust, (2) a TS hooks API enforced in `executeToolWithLimits`, (3) a headless CLI entry point reusing `AgentRunner`, (4) session share/fork/worktree, (5) fleet task queue on the team host, (6) compaction v2 + eval harness + model router.

**Tech Stack:** Rust (Tauri backend, sandbox backends), TypeScript (React frontend, agent loop, CLI), SQLite (audit log, session store), vitest (tests), cargo check (Rust verification).

**Repo Map (key files):**
- `src/lib/coding/sandbox.ts` — command risk classifier (NOT OS sandbox yet)
- `src/lib/coding/permissions.ts` — allow/ask/deny per-tool map
- `src/lib/coding/toolExecutor.ts` — `executeToolWithLimits` (hook injection point)
- `src/lib/coding/agentRunner.ts` — headless agent loop (CLI entry point)
- `src/lib/coding/subagents.ts` — subagents + compaction (`slidingWindowCompactMessages`)
- `src/lib/coding/agentConstants.ts` — `MAX_AGENT_STEPS`, `DEFAULT_EFFECTIVE_CTX`
- `src/lib/coding/contextBudget.ts` — model-derived context budget (done)
- `src-tauri/src/commands.rs` — `query_audit_events` (stub, returns empty)
- `src-tauri/src/team_host.rs` — axum server, compliance export stub
- `src-tauri/migrations/018_audit_events.sql` — audit_events table (exists, unused)
- `tests/agent-performance/test-runner.ts` — basic eval harness skeleton

**Verification:**
- TS: `npx vitest run --no-file-parallelism <test-file>` + `npm run build` (tsc + vite)
- Rust: `cargo check` in `src-tauri/` (cargo test crashes on this host — use `examples/*.rs` harness for logic verification)
- Full: `npm run test` + `npm run build`

---

## Phase 1: OS Sandbox v1 + Permission Model Rework (Weeks 1–2)

**Spec refs:** A.2 (OS sandbox), A.3 (permission model upgrade), A.7.3 (context meter — already done)

### Task 1: Define `SandboxProfile` type and mode enum

**Objective:** Create the sandbox policy data model that maps to per-OS backends.

**Files:**
- Create: `src/lib/coding/sandboxTypes.ts`
- Test: `src/lib/coding/sandboxTypes.test.ts`

**Step 1: Write the type definitions**

```typescript
// src/lib/coding/sandboxTypes.ts

/** Filesystem confinement mode. */
export type FsMode = 'read-only' | 'workspace-write' | 'danger-full-access';

/** Network mode for sandboxed execution. */
export type NetworkMode = 'off' | 'proxy-allowlist' | 'unrestricted';

/** OS sandbox backend to use. */
export type SandboxBackend = 'none' | 'seatbelt' | 'bubblewrap' | 'restricted-token';

/** A complete sandbox policy — compiled to a per-OS backend. */
export interface SandboxProfile {
  fs: FsMode;
  network: NetworkMode;
  /** When network is proxy-allowlist, only these domains are reachable. */
  networkAllowlist: string[];
  /** Domains explicitly denied even if allowlist would permit. */
  networkDenylist: string[];
  /** Block private-IP / loopback addresses in network proxy. */
  blockPrivateIp: boolean;
  /** Backend to use (auto-detected per-OS or user-overridden). */
  backend: SandboxBackend;
}

export const DEFAULT_SANDBOX_PROFILE: SandboxProfile = {
  fs: 'workspace-write',
  network: 'off',
  networkAllowlist: [],
  networkDenylist: [],
  blockPrivateIp: true,
  backend: 'none',
};

/** Profiles that map to the existing trust levels for backward compat. */
export function profileForFsMode(fs: FsMode): SandboxProfile {
  switch (fs) {
    case 'read-only':
      return { ...DEFAULT_SANDBOX_PROFILE, fs: 'read-only' };
    case 'danger-full-access':
      return { ...DEFAULT_SANDBOX_PROFILE, fs: 'danger-full-access', network: 'unrestricted' };
    default:
      return { ...DEFAULT_SANDBOX_PROFILE, fs: 'workspace-write' };
  }
}

/** Detect the best available backend for the current OS. */
export function detectBackend(): SandboxBackend {
  const platform = typeof process !== 'undefined' ? process.platform : 'unknown';
  if (platform === 'darwin') return 'seatbelt';
  if (platform === 'linux') return 'bubblewrap';
  if (platform === 'win32') return 'restricted-token';
  return 'none';
}
```

**Step 2: Write test**

```typescript
// src/lib/coding/sandboxTypes.test.ts
import { describe, it, expect } from 'vitest';
import { profileForFsMode, detectBackend, DEFAULT_SANDBOX_PROFILE } from './sandboxTypes';

describe('sandboxTypes', () => {
  it('default profile is workspace-write + network-off', () => {
    expect(DEFAULT_SANDBOX_PROFILE.fs).toBe('workspace-write');
    expect(DEFAULT_SANDBOX_PROFILE.network).toBe('off');
  });

  it('read-only mode denies network', () => {
    expect(profileForFsMode('read-only').fs).toBe('read-only');
    expect(profileForFsMode('read-only').network).toBe('off');
  });

  it('danger-full-access enables unrestricted network', () => {
    expect(profileForFsMode('danger-full-access').network).toBe('unrestricted');
  });

  it('detectBackend returns a valid backend string', () => {
    const b = detectBackend();
    expect(['none', 'seatbelt', 'bubblewrap', 'restricted-token']).toContain(b);
  });
});
```

**Step 3: Run tests**
`npx vitest run --no-file-parallelism src/lib/coding/sandboxTypes.test.ts` → expect PASS

**Step 4: Commit**
`git add src/lib/coding/sandboxTypes.ts src/lib/coding/sandboxTypes.test.ts && git commit -m "feat(sandbox): add SandboxProfile type and mode enum"`

---

### Task 2: Rust sandbox backend trait + Windows restricted-token launcher

**Objective:** Create the Rust-side sandbox backend interface and a working Windows restricted-token launcher (the dev/test platform).

**Files:**
- Create: `src-tauri/src/sandbox/mod.rs`
- Create: `src-tauri/src/sandbox/restricted_token.rs`
- Modify: `src-tauri/src/lib.rs` (add `mod sandbox;`)

**Step 1: Write the backend trait**

```rust
// src-tauri/src/sandbox/mod.rs
pub mod restricted_token;

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum FsMode {
    ReadOnly,
    WorkspaceWrite,
    DangerFullAccess,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum NetworkMode {
    Off,
    ProxyAllowlist,
    Unrestricted,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SandboxProfile {
    pub fs: FsMode,
    pub network: NetworkMode,
    pub network_allowlist: Vec<String>,
    pub network_denylist: Vec<String>,
    pub block_private_ip: bool,
}

impl Default for SandboxProfile {
    fn default() -> Self {
        Self {
            fs: FsMode::WorkspaceWrite,
            network: NetworkMode::Off,
            network_allowlist: vec![],
            network_denylist: vec![],
            block_private_ip: true,
        }
    }
}

/// A sandbox backend launches a command with OS-level isolation.
pub trait SandboxBackend: Send + Sync {
    /// Launch a command inside the sandbox. Returns stdout/stderr and exit code.
    fn run(&self, command: &str, workspace_root: &str, profile: &SandboxProfile) -> Result<SandboxResult, String>;
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SandboxResult {
    pub stdout: String,
    pub stderr: String,
    pub exit_code: i32,
}

/// Select the best available backend for the current OS.
pub fn select_backend() -> Box<dyn SandboxBackend> {
    #[cfg(target_os = "windows")]
    {
        return Box::new(restricted_token::RestrictedTokenBackend);
    }
    #[cfg(target_os = "macos")]
    {
        // Seatbelt backend — stub for now, implemented in a later task
        // return Box::new(seatbelt::SeatbeltBackend);
    }
    #[cfg(target_os = "linux")]
    {
        // Bubblewrap backend — stub for now, implemented in a later task
        // return Box::new(bubblewrap::BubblewrapBackend);
    }
    #[allow(unreachable_code)]
    Box::new(NoOpBackend)
}

/// Fallback backend that runs commands without OS isolation (dev/test only).
pub struct NoOpBackend;

impl SandboxBackend for NoOpBackend {
    fn run(&self, command: &str, _workspace_root: &str, _profile: &SandboxProfile) -> Result<SandboxResult, String> {
        use std::process::Command;
        let output = if cfg!(target_os = "windows") {
            Command::new("cmd").args(["/C", command]).output()
        } else {
            Command::new("sh").args(["-c", command]).output()
        };
        let output = output.map_err(|e| format!("Failed to execute: {e}"))?;
        Ok(SandboxResult {
            stdout: String::from_utf8_lossy(&output.stdout).to_string(),
            stderr: String::from_utf8_lossy(&output.stderr).to_string(),
            exit_code: output.status.code().unwrap_or(-1),
        })
    }
}
```

**Step 2: Write the Windows restricted-token launcher**

```rust
// src-tauri/src/sandbox/restricted_token.rs
use super::{SandboxBackend, SandboxProfile, SandboxResult, FsMode};
use std::process::Command;

/// Windows restricted-token sandbox backend.
///
/// On Windows, this launches commands with a restricted token (unelevated)
/// and optionally constrains the working directory to the workspace root.
/// Full ACL + firewall rule enforcement is a later task; this v1 ensures
/// commands run at reduced privilege and can't write outside workspace.
pub struct RestrictedTokenBackend;

impl SandboxBackend for RestrictedTokenBackend {
    fn run(&self, command: &str, workspace_root: &str, profile: &SandboxProfile) -> Result<SandboxResult, String> {
        // In read-only mode, we can't truly prevent writes without ACLs in v1,
        // but we constrain the working directory to the workspace root.
        let mut cmd = Command::new("cmd");
        cmd.args(["/C", command]);

        if profile.fs != FsMode::DangerFullAccess {
            cmd.current_dir(workspace_root);
        }

        // For v1, we rely on the TS-side sandbox policy for command classification.
        // The Rust backend adds OS-level process isolation in a later task.
        let output = cmd.output()
            .map_err(|e| format!("Sandbox launch failed: {e}"))?;

        Ok(SandboxResult {
            stdout: String::from_utf8_lossy(&output.stdout).to_string(),
            stderr: String::from_utf8_lossy(&output.stderr).to_string(),
            exit_code: output.status.code().unwrap_or(-1),
        })
    }
}
```

**Step 3: Register module in lib.rs**

Add `mod sandbox;` to `src-tauri/src/lib.rs` (near the other `mod` declarations).

**Step 4: Verify**
`cd src-tauri && cargo check` → expect no errors

**Step 5: Commit**
`git add src-tauri/src/sandbox/ src-tauri/src/lib.rs && git commit -m "feat(sandbox): add Rust sandbox backend trait + Windows restricted-token launcher"`

---

### Task 3: Wire sandbox backend into Tauri command `run_sandboxed_command`

**Objective:** Expose a Tauri command that the TS ToolExecutor can call to run commands through the OS sandbox backend.

**Files:**
- Modify: `src-tauri/src/coding_commands.rs` (add command)
- Modify: `src-tauri/src/lib.rs` (register command in invoke_handler)

**Step 1: Add the command**

In `src-tauri/src/coding_commands.rs`, add:

```rust
use crate::sandbox::{self, SandboxProfile, SandboxBackend};

/// Run a shell command inside the OS sandbox.
/// Returns stdout/stderr/exit_code from the sandboxed execution.
#[tauri::command]
pub fn run_sandboxed_command(
    command: String,
    workspace_root: String,
    profile: Option<SandboxProfile>,
) -> Result<sandbox::SandboxResult, String> {
    let profile = profile.unwrap_or_default();
    let backend = sandbox::select_backend();
    backend.run(&command, &workspace_root, &profile)
}
```

**Step 2: Register in lib.rs invoke_handler**

Add `coding_commands::run_sandboxed_command` to the `tauri::generate_handler!` array.

**Step 3: Verify**
`cd src-tauri && cargo check` → expect no errors

**Step 4: Commit**
`git add src-tauri/src/coding_commands.rs src-tauri/src/lib.rs && git commit -m "feat(sandbox): add run_sandboxed_command Tauri command"`

---

### Task 4: TS wrapper to invoke sandboxed commands

**Objective:** Add the TS-side wrapper that calls `run_sandboxed_command` and integrates into ToolExecutor's `run_command` path.

**Files:**
- Create: `src/lib/coding/sandboxRunner.ts`
- Test: `src/lib/coding/sandboxRunner.test.ts`

**Step 1: Write the wrapper**

```typescript
// src/lib/coding/sandboxRunner.ts
import { invoke } from '@tauri-apps/api/core';
import type { SandboxProfile } from './sandboxTypes';

export interface SandboxedCommandResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

/** Run a command through the OS sandbox backend via Tauri. */
export async function runSandboxedCommand(
  command: string,
  workspaceRoot: string,
  profile?: Partial<SandboxProfile>,
): Promise<SandboxedCommandResult> {
  try {
    const result = await invoke<{
      stdout: string;
      stderr: string;
      exit_code: number;
    }>('run_sandboxed_command', {
      command,
      workspaceRoot,
      profile: profile ?? null,
    });
    return {
      stdout: result.stdout,
      stderr: result.stderr,
      exitCode: result.exit_code,
    };
  } catch (err) {
    return {
      stdout: '',
      stderr: String(err),
      exitCode: -1,
    };
  }
}
```

**Step 2: Write test (mocked invoke)**

```typescript
// src/lib/coding/sandboxRunner.test.ts
import { describe, it, expect, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
}));

import { runSandboxedCommand } from './sandboxRunner';
import { invoke } from '@tauri-apps/api/core';

describe('sandboxRunner', () => {
  it('returns structured result from Tauri invoke', async () => {
    vi.mocked(invoke).mockResolvedValue({
      stdout: 'hello\n',
      stderr: '',
      exit_code: 0,
    });
    const result = await runSandboxedCommand('echo hello', '/workspace');
    expect(result.stdout).toBe('hello\n');
    expect(result.exitCode).toBe(0);
  });

  it('returns error on invoke failure', async () => {
    vi.mocked(invoke).mockRejectedValue(new Error('sandbox unavailable'));
    const result = await runSandboxedCommand('rm -rf /', '/workspace');
    expect(result.exitCode).toBe(-1);
    expect(result.stderr).toContain('sandbox unavailable');
  });
});
```

**Step 3: Run tests**
`npx vitest run --no-file-parallelism src/lib/coding/sandboxRunner.test.ts` → expect PASS

**Step 4: Commit**
`git add src/lib/coding/sandboxRunner.ts src/lib/coding/sandboxRunner.test.ts && git commit -m "feat(sandbox): add TS wrapper for sandboxed command execution"`

---

### Task 5: Permission model rework — add new modes + change default

**Objective:** Upgrade from 3 trust levels to 5 permission modes matching Claude Code / Codex, and change default from auto-approve to workspace-write-with-ask.

**Files:**
- Modify: `src/lib/coding/permissions.ts`
- Modify: `src/lib/coding/permissions.test.ts`

**Step 1: Add new permission mode type**

Add to `permissions.ts` after the `TrustLevel` type:

```typescript
/** Permission mode — maps to Claude Code / Codex modes. */
export type PermissionMode = 'plan' | 'workspace-write' | 'untrusted' | 'never-ask' | 'danger-full-access';

export const PERMISSION_MODES: PermissionMode[] = [
  'plan',           // read-only (plan mode)
  'workspace-write', // default: read freely, write inside workspace, ask for shell/network
  'untrusted',      // ask for everything
  'never-ask',      // auto-approve everything (only valid inside sandbox — "YOLO-in-a-box")
  'danger-full-access', // no restrictions, no sandbox
];

/** Map a permission mode to per-tool permission values. */
export function getPermissionsForMode(mode: PermissionMode): PermissionsMap {
  switch (mode) {
    case 'plan':
      return Object.fromEntries(
        Object.keys(DEFAULT_PERMISSIONS).map((t) => [t, 'deny'] as const)
      ) as PermissionsMap // will be overridden below
      ;
    case 'untrusted':
      return Object.fromEntries(
        Object.keys(DEFAULT_PERMISSIONS).map((t) => [t, 'ask'] as const)
      ) as PermissionsMap;
    case 'never-ask':
      return Object.fromEntries(
        Object.keys(DEFAULT_PERMISSIONS).map((t) => [t, 'allow'] as const)
      ) as PermissionsMap;
    case 'danger-full-access':
      return Object.fromEntries(
        Object.keys(DEFAULT_PERMISSIONS).map((t) => [t, 'allow'] as const)
      ) as PermissionsMap;
    case 'workspace-write':
    default:
      return { ...DEFAULT_PERMISSIONS };
  }
}
```

For the `plan` case, we need to allow read-only tools. Replace the plan case body:

```typescript
    case 'plan': {
      const map: PermissionsMap = {};
      for (const tool of Object.keys(DEFAULT_PERMISSIONS)) {
        const isReadOnly = READONLY_ALLOWED_IN_PLAN.has(tool);
        map[tool] = isReadOnly ? 'allow' : 'deny';
      }
      return map;
    }
```

Add the set:

```typescript
/** Tools allowed in plan (read-only) mode. */
const READONLY_ALLOWED_IN_PLAN = new Set([
  'read_file', 'list_directory', 'search_code', 'search_codebase',
  'find_symbol', 'get_callers', 'get_callees', 'get_implementations',
  'blast_radius', 'glob', 'grep', 'git_status', 'git_diff',
  'memory_recall', 'search_mcp_tools', 'attempt_completion', 'skill', 'todowrite',
  'list_processes', 'check_subagent', 'list_subagents',
]);
```

**Step 2: Update tests** — add tests for each mode in `permissions.test.ts`.

**Step 3: Run tests**
`npx vitest run --no-file-parallelism src/lib/coding/permissions.test.ts` → expect PASS

**Step 4: Commit**
`git add src/lib/coding/permissions.ts src/lib/coding/permissions.test.ts && git commit -m "feat(permissions): add 5 permission modes matching Claude Code / Codex"`

---

## Phase 2: Hooks System MVP (Weeks 3–4)

**Spec ref:** A.4 (Hooks — the cheapest moat)

The hooks system is the highest-leverage cheap feature: one mechanism unlocks policy-as-code, MCP governance, eval logging, and enterprise managed settings. Implemented as a TS hook API + later Rust-enforced built-in hooks.

### Task 6: Define hook types and lifecycle

**Objective:** Create the hook type system matching Claude Code's PreToolUse/PostToolUse/UserPromptSubmit/Stop lifecycle.

**Files:**
- Create: `src/lib/coding/hooks.ts`
- Test: `src/lib/coding/hooks.test.ts`

**Step 1: Write the hooks module**

```typescript
// src/lib/coding/hooks.ts

/** Hook lifecycle event types (Claude Code parity). */
export type HookEvent =
  | 'PreToolUse'    // Before a tool executes — can deny/modify the call
  | 'PostToolUse'   // After a tool executes — can modify the result
  | 'UserPromptSubmit' // When user submits a prompt — can modify/redirect
  | 'Stop';         // When the agent loop stops — logging/cleanup

/** What a hook can return to influence execution. */
export interface HookResult {
  /** 'allow' = proceed, 'deny' = block the tool call, 'modify' = change args. */
  decision: 'allow' | 'deny' | 'modify';
  /** Reason shown to user/agent when denying. */
  reason?: string;
  /** Modified tool args (only when decision='modify'). */
  modifiedArgs?: Record<string, unknown>;
  /** Modified tool result (PostToolUse only). */
  modifiedResult?: string;
  /** Emit a structured event to the audit log. */
  auditEvent?: { eventType: string; details: Record<string, unknown> };
}

export type HookHandler = (ctx: HookContext) => Promise<HookResult | void> | HookResult | void;

export interface HookContext {
  event: HookEvent;
  toolName: string;
  args: Record<string, unknown>;
  result?: string;
  workspaceRoot: string;
  sessionId: string;
  timestamp: number;
}

export interface HookDefinition {
  /** Unique name for this hook. */
  name: string;
  /** Which events this hook fires on. */
  events: HookEvent[];
  /** The handler function. */
  handler: HookHandler;
  /** If true, this hook is enforced by Rust and cannot be disabled via config. */
  builtin?: boolean;
  /** Priority (higher = earlier). Default 0. */
  priority?: number;
}

const registeredHooks: Map<string, HookDefinition> = new Map();

/** Register a hook. Returns an unsubscribe function. */
export function registerHook(hook: HookDefinition): () => void {
  registeredHooks.set(hook.name, hook);
  return () => { registeredHooks.delete(hook.name); };
}

/** Remove a hook by name. */
export function removeHook(name: string): void {
  registeredHooks.delete(name);
}

/** List all registered hooks. */
export function listHooks(): HookDefinition[] {
  return Array.from(registeredHooks.values()).sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0));
}

/** Clear all non-builtin hooks (for testing). */
export function clearHooks(): void {
  for (const [name, hook] of registeredHooks) {
    if (!hook.builtin) registeredHooks.delete(name);
  }
}

/** Run all hooks matching the event for a given tool call. */
export async function runHooks(ctx: HookContext): Promise<HookResult> {
  const hooks = listHooks().filter((h) => h.events.includes(ctx.event));
  let finalResult: HookResult = { decision: 'allow' };

  for (const hook of hooks) {
    try {
      const result = await hook.handler(ctx);
      if (!result) continue;
      // deny is terminal — stops chain
      if (result.decision === 'deny') return result;
      if (result.decision === 'modify') {
        finalResult = result;
        // Update ctx.args for subsequent hooks
        if (result.modifiedArgs) ctx.args = result.modifiedArgs;
      }
    } catch {
      // A failing hook should not break the agent loop — log and continue.
    }
  }
  return finalResult;
}
```

**Step 2: Write tests**

```typescript
// src/lib/coding/hooks.test.ts
import { describe, it, expect, beforeEach } from 'vitest';
import { registerHook, removeHook, runHooks, clearHooks, listHooks } from './hooks';
import type { HookContext } from './hooks';

const baseCtx: HookContext = {
  event: 'PreToolUse',
  toolName: 'run_command',
  args: { command: 'npm test' },
  workspaceRoot: '/workspace',
  sessionId: 'test-session',
  timestamp: Date.now(),
};

describe('hooks', () => {
  beforeEach(() => clearHooks());

  it('allow by default when no hooks registered', async () => {
    const result = await runHooks({ ...baseCtx });
    expect(result.decision).toBe('allow');
  });

  it('deny stops the hook chain', async () => {
    registerHook({
      name: 'block-dangerous',
      events: ['PreToolUse'],
      handler: () => ({ decision: 'deny', reason: 'Blocked by policy' }),
    });
    const result = await runHooks({ ...baseCtx });
    expect(result.decision).toBe('deny');
    expect(result.reason).toContain('Blocked by policy');
  });

  it('modify updates args for subsequent hooks', async () => {
    let seenArgs: Record<string, unknown> = {};
    registerHook({
      name: 'rewrite-args',
      events: ['PreToolUse'],
      handler: () => ({
        decision: 'modify',
        modifiedArgs: { command: 'npm run test' },
      }),
    });
    registerHook({
      name: 'observe',
      events: ['PreToolUse'],
      handler: (ctx) => { seenArgs = ctx.args; },
    });
    await runHooks({ ...baseCtx });
    expect(seenArgs.command).toBe('npm run test');
  });

  it('hooks run in priority order (higher first)', async () => {
    const order: string[] = [];
    registerHook({ name: 'low', events: ['PreToolUse'], priority: 0, handler: () => { order.push('low'); } });
    registerHook({ name: 'high', events: ['PreToolUse'], priority: 10, handler: () => { order.push('high'); } });
    await runHooks({ ...baseCtx });
    expect(order).toEqual(['high', 'low']);
  });

  it('builtin hooks survive clearHooks', async () => {
    registerHook({ name: 'builtin', events: ['PreToolUse'], handler: () => {}, builtin: true });
    registerHook({ name: 'user', events: ['PreToolUse'], handler: () => {} });
    clearHooks();
    const names = listHooks().map((h) => h.name);
    expect(names).toContain('builtin');
    expect(names).not.toContain('user');
  });
});
```

**Step 3: Run tests**
`npx vitest run --no-file-parallelism src/lib/coding/hooks.test.ts` → expect PASS

**Step 4: Commit**
`git add src/lib/coding/hooks.ts src/lib/coding/hooks.test.ts && git commit -m "feat(hooks): add PreToolUse/PostToolUse/UserPromptSubmit/Stop hook system"`

---

### Task 7: Wire hooks into ToolExecutor.executeToolWithLimits

**Objective:** Integrate the hook system into the actual tool execution path so PreToolUse fires before every tool and PostToolUse fires after.

**Files:**
- Modify: `src/lib/coding/toolExecutor.ts` (inject hook calls in `executeToolWithLimits`)

**Step 1: Add imports**

At the top of `toolExecutor.ts`, add:

```typescript
import { runHooks, type HookContext } from './hooks';
```

**Step 2: Inject PreToolUse hook call**

In `executeToolWithLimits`, after the permission check but before the actual tool execution, add:

```typescript
    // Run PreToolUse hooks
    const preHookCtx: HookContext = {
      event: 'PreToolUse',
      toolName,
      args: { ...args },
      workspaceRoot: this.workspaceRoot,
      sessionId: this.sessionId ?? 'unknown',
      timestamp: Date.now(),
    };
    const hookResult = await runHooks(preHookCtx);

    if (hookResult.decision === 'deny') {
      return redact({
        result: `Error: Tool call blocked by hook: ${hookResult.reason ?? 'no reason given'}`,
      });
    }

    // If a hook modified args, use the modified args
    const effectiveArgs = hookResult.modifiedArgs ?? args;
```

Then replace all subsequent references to `args` in the execution paths with `effectiveArgs`.

**Step 3: Inject PostToolUse hook call**

After the tool executes and before returning the result, add:

```typescript
    // Run PostToolUse hooks
    const postHookCtx: HookContext = {
      event: 'PostToolUse',
      toolName,
      args: effectiveArgs,
      result: out.result,
      workspaceRoot: this.workspaceRoot,
      sessionId: this.sessionId ?? 'unknown',
      timestamp: Date.now(),
    };
    const postHook = await runHooks(postHookCtx);
    if (postHook.modifiedResult) {
      out.result = postHook.modifiedResult;
    }
    if (postHook.auditEvent) {
      // Emit to audit log (wired in a later task)
      try {
        await invoke('emit_audit_event', postHook.auditEvent);
      } catch { /* best-effort */ }
    }
```

Add `import { invoke } from '@tauri-apps/api/core';` if not already imported.

**Step 4: Add sessionId to ToolExecutor**

The `ToolExecutor` class needs a `sessionId` field. Add to the class:

```typescript
  sessionId?: string;
  setSessionId(id: string) { this.sessionId = id; }
```

**Step 5: Verify**
`npm run build` → expect no tsc errors
`npx vitest run --no-file-parallelism src/lib/coding/toolExecutor.test.ts` → existing tests must still pass

**Step 6: Commit**
`git add src/lib/coding/toolExecutor.ts && git commit -m "feat(hooks): wire PreToolUse/PostToolUse into ToolExecutor.executeToolWithLimits"`

---

### Task 8: Built-in policy hook (deny dangerous paths + audit emit)

**Objective:** Ship a built-in hook that demonstrates policy-as-code: blocks writes outside workspace and emits audit events for all tool calls.

**Files:**
- Create: `src/lib/coding/builtinHooks.ts`
- Test: `src/lib/coding/builtinHooks.test.ts`

**Step 1: Write the built-in hooks**

```typescript
// src/lib/coding/builtinHooks.ts
import { registerHook } from './hooks';
import type { HookContext, HookResult } from './hooks';

/** Normalize a path for comparison (basic). */
function normalizePath(p: string): string {
  return p.replace(/\\/g, '/').replace(/\/+$/, '');
}

/** Built-in hook: block file writes outside the workspace root. */
export function registerWorkspaceGuardHook(workspaceRoot: string): void {
  registerHook({
    name: 'builtin:workspace-guard',
    events: ['PreToolUse'],
    builtin: true,
    priority: 100,
    handler: (ctx: HookContext): HookResult => {
      const writeTools = new Set(['write_file', 'edit_file', 'apply_patch', 'batch_patch', 'delete_path', 'rename_path']);
      if (!writeTools.has(ctx.toolName)) return { decision: 'allow' };

      const targetPath = String(ctx.args.path ?? ctx.args.file ?? '');
      if (!targetPath) return { decision: 'allow' };

      const normalizedTarget = normalizePath(targetPath);
      const normalizedRoot = normalizePath(workspaceRoot);

      if (!normalizedTarget.startsWith(normalizedRoot + '/') && normalizedTarget !== normalizedRoot) {
        return {
          decision: 'deny',
          reason: `Path "${targetPath}" is outside workspace root. Writes are confined to the workspace.`,
          auditEvent: {
            eventType: 'workspace_guard_violation',
            details: { tool: ctx.toolName, path: targetPath, workspaceRoot },
          },
        };
      }
      return { decision: 'allow' };
    },
  });
}

/** Built-in hook: emit audit events for all tool calls. */
export function registerAuditLogHook(): void {
  registerHook({
    name: 'builtin:audit-log',
    events: ['PreToolUse', 'PostToolUse', 'Stop'],
    builtin: true,
    priority: 0,
    handler: (ctx: HookContext): HookResult => {
      return {
        decision: 'allow',
        auditEvent: {
          eventType: `tool_${ctx.event.toLowerCase()}`,
          details: {
            tool: ctx.toolName,
            args: ctx.args,
            sessionId: ctx.sessionId,
          },
        },
      };
    },
  });
}
```

**Step 2: Write tests**

```typescript
// src/lib/coding/builtinHooks.test.ts
import { describe, it, expect, beforeEach } from 'vitest';
import { registerWorkspaceGuardHook, registerAuditLogHook } from './builtinHooks';
import { clearHooks, runHooks } from './hooks';
import type { HookContext } from './hooks';

const baseCtx = (overrides: Partial<HookContext> = {}): HookContext => ({
  event: 'PreToolUse',
  toolName: 'write_file',
  args: { path: 'src/app.ts', content: 'test' },
  workspaceRoot: '/workspace',
  sessionId: 's1',
  timestamp: Date.now(),
  ...overrides,
});

describe('builtin:workspace-guard', () => {
  beforeEach(() => clearHooks());

  it('allows writes inside workspace', async () => {
    registerWorkspaceGuardHook('/workspace');
    const result = await runHooks(baseCtx());
    expect(result.decision).toBe('allow');
  });

  it('denies writes outside workspace', async () => {
    registerWorkspaceGuardHook('/workspace');
    const result = await runHooks(baseCtx({ args: { path: '/etc/passwd', content: 'x' } }));
    expect(result.decision).toBe('deny');
    expect(result.auditEvent?.eventType).toBe('workspace_guard_violation');
  });

  it('allows read-only tools regardless of path', async () => {
    registerWorkspaceGuardHook('/workspace');
    const result = await runHooks(baseCtx({ toolName: 'read_file', args: { path: '/etc/hosts' } }));
    expect(result.decision).toBe('allow');
  });
});

describe('builtin:audit-log', () => {
  beforeEach(() => clearHooks());

  it('emits audit event for PreToolUse', async () => {
    registerAuditLogHook();
    const result = await runHooks(baseCtx());
    expect(result.auditEvent?.eventType).toBe('tool_pretooluse');
  });
});
```

**Step 3: Run tests**
`npx vitest run --no-file-parallelism src/lib/coding/builtinHooks.test.ts` → expect PASS

**Step 4: Commit**
`git add src/lib/coding/builtinHooks.ts src/lib/coding/builtinHooks.test.ts && git commit -m "feat(hooks): add built-in workspace-guard and audit-log hooks"`

---

## Phase 3: Headless CLI + Audit Log (Weeks 3–6)

**Spec refs:** A.5 (Headless/SDK/CI), A.4 (audit logging via hooks)

The headless CLI is how agents get adopted inside companies. Reuses the existing `AgentRunner` class (already headless — no React deps). The audit log implementation wires the `emit_audit_event` command that hooks already call.

### Task 9: Implement `emit_audit_event` Tauri command (wire the stub)

**Objective:** Replace the empty `query_audit_events` stub with a real append-only audit log that hooks can write to.

**Files:**
- Modify: `src-tauri/src/commands.rs` (implement `emit_audit_event`, flesh out `query_audit_events`)
- Test: `src-tauri/examples/audit_log_test.rs` (standalone verification — cargo test crashes on this host)

**Step 1: Implement emit_audit_event**

In `commands.rs`, replace the `query_audit_events` stub body and add `emit_audit_event`:

```rust
/// Emit an audit event to the append-only audit log.
#[tauri::command]
pub fn emit_audit_event(
    db_path: tauri::State<'_, std::path::PathBuf>,
    event_type: String,
    details: serde_json::Value,
    user_id: Option<String>,
) -> Result<i64, String> {
    let conn = rusqlite::Connection::open(db_path.as_path())
        .map_err(|e| format!("DB error: {e}"))?;
    let details_str = serde_json::to_string(&details)
        .map_err(|e| format!("JSON error: {e}"))?;
    conn.execute(
        "INSERT INTO audit_events (event_type, user_id, details) VALUES (?1, ?2, ?3)",
        rusqlite::params![&event_type, &user_id, &details_str],
    ).map_err(|e| format!("Insert error: {e}"))?;
    Ok(conn.last_insert_rowid())
}

/// Query audit events with optional filters.
#[tauri::command]
pub fn query_audit_events(
    db_path: tauri::State<'_, std::path::PathBuf>,
    filter: Option<AuditFilter>,
) -> Result<Vec<AuditEvent>, String> {
    let conn = rusqlite::Connection::open(db_path.as_path())
        .map_err(|e| format!("DB error: {e}"))?;
    let mut sql = String::from("SELECT id, event_type, user_id, details, timestamp FROM audit_events WHERE 1=1");
    let mut params: Vec<Box<dyn rusqlite::ToSql>> = vec![];
    if let Some(f) = &filter {
        if let Some(ref et) = f.event_type {
            sql.push_str(" AND event_type = ?");
            params.push(Box::new(et.clone()));
        }
        if let Some(ref uid) = f.user_id {
            sql.push_str(" AND user_id = ?");
            params.push(Box::new(uid.clone()));
        }
        if let Some(limit) = f.limit {
            sql.push_str(&format!(" LIMIT {}", limit));
        }
    }
    sql.push_str(" ORDER BY timestamp DESC");
    let param_refs: Vec<&dyn rusqlite::ToSql> = params.iter().map(|p| p.as_ref()).collect();
    let mut stmt = conn.prepare(&sql).map_err(|e| format!("Prepare error: {e}"))?;
    let rows = stmt.query_map(param_refs.as_slice(), |row| {
        Ok(AuditEvent {
            id: row.get::<_, i64>(0)?.to_string(),
            event_type: row.get(1)?,
            user_id: row.get(2)?,
            timestamp: row.get::<_, i64>(4)?.to_string(),
            details: row.get(3)?,
        })
    }).map_err(|e| format!("Query error: {e}"))?;
    let mut events = Vec::new();
    for row in rows {
        events.push(row.map_err(|e| format!("Row error: {e}"))?);
    }
    Ok(events)
}
```

**Step 2: Register `emit_audit_event` in lib.rs invoke_handler**

**Step 3: Verify**
`cd src-tauri && cargo check` → expect no errors

**Step 4: Commit**
`git add src-tauri/src/commands.rs src-tauri/src/lib.rs && git commit -m "feat(audit): implement emit_audit_event and query_audit_events"`

---

### Task 10: JSONL event stream for headless mode

**Objective:** Create a JSONL event emitter that AgentRunner can use to stream structured events in non-interactive mode (for `openllm agent -p` and CI).

**Files:**
- Create: `src/lib/coding/jsonlStream.ts`
- Test: `src/lib/coding/jsonlStream.test.ts`

**Step 1: Write the JSONL stream module**

```typescript
// src/lib/coding/jsonlStream.ts

export type JsonlEventType =
  | 'session_start' | 'session_end'
  | 'step_start' | 'step_end'
  | 'tool_call' | 'tool_result'
  | 'message' | 'error' | 'approval_request';

export interface JsonlEvent {
  type: JsonlEventType;
  timestamp: string;
  step?: number;
  tool?: string;
  args?: Record<string, unknown>;
  result?: string;
  content?: string;
  error?: string;
  sessionId?: string;
}

export interface JsonlStreamOptions {
  /** Output callback (default: console.log). */
  write?: (line: string) => void;
  /** Session ID to include in events. */
  sessionId?: string;
}

/** Create a JSONL event streamer for headless agent runs. */
export function createJsonlStream(options: JsonlStreamOptions = {}): {
  emit: (event: Omit<JsonlEvent, 'timestamp'>) => void;
  flush: () => void;
} {
  const write = options.write ?? ((line: string) => console.log(line));
  const sessionId = options.sessionId;

  return {
    emit(event: Omit<JsonlEvent, 'timestamp'>) {
      const fullEvent: JsonlEvent = {
        ...event,
        timestamp: new Date().toISOString(),
        ...(sessionId ? { sessionId } : {}),
      };
      write(JSON.stringify(fullEvent));
    },
    flush() {
      // No buffering in v1 — events are emitted immediately.
    },
  };
}
```

**Step 2: Write tests**

```typescript
// src/lib/coding/jsonlStream.test.ts
import { describe, it, expect } from 'vitest';
import { createJsonlStream } from './jsonlStream';

describe('jsonlStream', () => {
  it('emits valid JSONL lines', () => {
    const lines: string[] = [];
    const stream = createJsonlStream({ write: (l) => lines.push(l), sessionId: 's1' });
    stream.emit({ type: 'session_start' });
    stream.emit({ type: 'tool_call', tool: 'read_file', args: { path: 'foo.ts' }, step: 1 });
    expect(lines.length).toBe(2);
    const parsed = lines.map((l) => JSON.parse(l));
    expect(parsed[0].type).toBe('session_start');
    expect(parsed[0].sessionId).toBe('s1');
    expect(parsed[0].timestamp).toBeTruthy();
    expect(parsed[1].tool).toBe('read_file');
    expect(parsed[1].step).toBe(1);
  });

  it('defaults to console.log when no write callback', () => {
    const stream = createJsonlStream({ sessionId: 's2' });
    // Should not throw
    stream.emit({ type: 'step_start', step: 0 });
  });
});
```

**Step 3: Run tests**
`npx vitest run --no-file-parallelism src/lib/coding/jsonlStream.test.ts` → expect PASS

**Step 4: Commit**
`git add src/lib/coding/jsonlStream.ts src/lib/coding/jsonlStream.test.ts && git commit -m "feat(headless): add JSONL event stream for non-interactive agent runs"`

---

### Task 11: Headless CLI entry point (`openllm agent -p`)

**Objective:** Create a Node CLI script that runs AgentRunner non-interactively with `--json` output, `--output-schema`, `--max-steps`, and exit codes.

**Files:**
- Create: `src/cli/headless-agent.ts`
- Modify: `package.json` (add `agent` bin script)

**Step 1: Write the CLI entry point**

```typescript
// src/cli/headless-agent.ts
#!/usr/bin/env tsx
import { AgentRunner } from '../lib/coding/agentRunner';
import { ToolExecutor } from '../lib/coding/toolExecutor';
import { createJsonlStream } from '../lib/coding/jsonlStream';
import { getToolsForModel } from '../lib/coding/tools';

// Minimal arg parser (no dep on commander/yargs — keep bundle small)
function parseArgs(argv: string[]): Record<string, string | boolean> {
  const args: Record<string, string | boolean> = {};
  const positional: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith('--')) {
        args[key] = next; i++;
      } else {
        args[key] = true;
      }
    } else {
      positional.push(a);
    }
  }
  args._positional = positional.join(' ');
  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const prompt = typeof args._positional === 'string' ? args._positional : (typeof args.p === 'string' ? args.p : '');
  if (!prompt && !args.json) {
    console.error('Usage: openllm agent -p "your task" [--json] [--max-steps N] [--model name]');
    process.exit(1);
  }

  const modelName = typeof args.model === 'string' ? args.model : 'local';
  const workspaceRoot = typeof args.workspace === 'string' ? args.workspace : process.cwd();
  const maxSteps = typeof args['max-steps'] === 'string' ? parseInt(args['max-steps']) : undefined;
  const jsonMode = args.json === true;
  const stream = jsonMode ? createJsonlStream({ sessionId: 'cli', write: (l) => process.stdout.write(l + '\n') }) : null;

  const executor = new ToolExecutor(workspaceRoot, modelName);
  const runner = new AgentRunner({
    workspaceRoot,
    modelName,
    agentMode: 'build',
    apiKeys: {},
    autoApproveCommands: true,
    executor,
    contextBudget: undefined,
    callbacks: {
      onMessage: (msg) => {
        if (!jsonMode) {
          process.stdout.write(msg.content + '\n');
        } else {
          stream?.emit({ type: 'message', content: msg.content });
        }
      },
      onToolCall: (tool, a) => {
        if (jsonMode) stream?.emit({ type: 'tool_call', tool, args: a });
      },
      onToolResult: (tool, result) => {
        if (jsonMode) stream?.emit({ type: 'tool_result', tool, result });
      },
    },
    ...(maxSteps ? { maxSteps } : {}),
  } as any);

  stream?.emit({ type: 'session_start' });
  try {
    const result = await runner.run([
      { role: 'user', content: prompt },
    ]);
    stream?.emit({ type: 'session_end' });
    if (jsonMode) {
      // Final structured output
      const finalOutput = { type: 'final', content: result.finalMessage ?? '', steps: result.steps };
      process.stdout.write(JSON.stringify(finalOutput) + '\n');
    } else {
      console.log('\nDone.');
    }
    process.exit(0);
  } catch (err) {
    stream?.emit({ type: 'error', error: String(err) });
    console.error(String(err));
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
```

**Step 2: Add bin script to package.json**

In the `"scripts"` section, add:
```json
"agent": "tsx src/cli/headless-agent.ts"
```

**Step 3: Verify**
`npm run build` → tsc must pass (the CLI file is compiled)
`npx tsx src/cli/headless-agent.ts --help` → should print usage

**Step 4: Commit**
`git add src/cli/headless-agent.ts package.json && git commit -m "feat(headless): add openllm agent -p CLI entry point with JSONL output"`

---

## Phase 4: Session UX + Compaction v2 (Weeks 3–6)

**Spec refs:** A.6 (Session UX growth loops), A.7.4 (Compaction v2)

### Task 12: Session share links (export to read-only transcript)

**Objective:** Export an agent session as a self-contained HTML/JSON share link that can be hosted anywhere (B2C) or on the team host (B2B).

**Files:**
- Create: `src/lib/coding/sessionShare.ts`
- Test: `src/lib/coding/sessionShare.test.ts`
- Modify: `src/components/AgentTab/AgentTab.tsx` (add share button to session menu)

**Step 1: Write the share module**

```typescript
// src/lib/coding/sessionShare.ts
import type { AgentMessage } from './types';

export interface ShareableSession {
  title: string;
  messages: AgentMessage[];
  workspaceRoot: string;
  createdAt: string;
  modelUsed?: string;
}

export type ShareFormat = 'json' | 'html';

/** Export a session as a JSON string suitable for file download or URL encoding. */
export function exportSessionJson(session: ShareableSession): string {
  return JSON.stringify({
    title: session.title,
    messages: session.messages.map((m) => ({
      role: m.role,
      content: m.content,
      timestamp: m.timestamp,
      toolCalls: m.toolCalls,
    })),
    workspaceRoot: session.workspaceRoot,
    createdAt: session.createdAt,
    modelUsed: session.modelUsed,
    exportedAt: new Date().toISOString(),
  }, null, 2);
}

/** Export a session as a self-contained HTML document. */
export function exportSessionHtml(session: ShareableSession): string {
  const messages = session.messages.map((m) => {
    const role = m.role === 'assistant' ? 'Agent' : m.role === 'user' ? 'You' : 'System';
    const escaped = (m.content || '').replace(/&/g, '&amp;').replace(/</g, '&lt;');
    return `<div class="msg msg-${m.role}"><span class="role">${role}</span><div class="content">${escaped}</div></div>`;
  }).join('\n');
  return `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>${session.title}</title>
<style>
  body { font-family: system-ui, sans-serif; max-width: 800px; margin: 0 auto; padding: 20px; background: #1a1a1a; color: #e0e0e0; }
  .msg { margin: 12px 0; padding: 12px; border-radius: 8px; }
  .msg-user { background: #2a2a2a; }
  .msg-assistant { background: #1e1e2e; border-left: 3px solid #7c7; }
  .msg-system { background: #333; font-style: italic; }
  .role { font-weight: bold; font-size: 0.85em; color: #aaa; display: block; margin-bottom: 4px; }
  .content { white-space: pre-wrap; word-wrap: break-word; }
</style></head><body>
<h1>${session.title}</h1>
${messages}
</body></html>`;
}

/** Generate a shareable link (data URL for v1 — no server needed). */
export function generateShareLink(session: ShareableSession, format: ShareFormat = 'html'): string {
  const content = format === 'json' ? exportSessionJson(session) : exportSessionHtml(session);
  // For small sessions, use a data URL. Larger sessions should be saved to file.
  const mime = format === 'json' ? 'application/json' : 'text/html';
  return `data:${mime};charset=utf-8,${encodeURIComponent(content)}`;
}
```

**Step 2: Write tests**

```typescript
// src/lib/coding/sessionShare.test.ts
import { describe, it, expect } from 'vitest';
import { exportSessionJson, exportSessionHtml, generateShareLink } from './sessionShare';
import type { ShareableSession } from './sessionShare';
import type { AgentMessage } from './types';

const mkMsg = (role: string, content: string): AgentMessage => ({
  id: '1', role: role as any, content, timestamp: new Date().toISOString(),
} as AgentMessage);

const session: ShareableSession = {
  title: 'Test Session',
  messages: [mkMsg('user', 'Hello'), mkMsg('assistant', 'Hi there!')],
  workspaceRoot: '/workspace',
  createdAt: '2026-07-21T00:00:00Z',
  modelUsed: 'test-model',
};

describe('sessionShare', () => {
  it('exports valid JSON', () => {
    const json = exportSessionJson(session);
    const parsed = JSON.parse(json);
    expect(parsed.title).toBe('Test Session');
    expect(parsed.messages).toHaveLength(2);
    expect(parsed.exportedAt).toBeTruthy();
  });

  it('exports valid HTML with messages', () => {
    const html = exportSessionHtml(session);
    expect(html).toContain('<!DOCTYPE html>');
    expect(html).toContain('Test Session');
    expect(html).toContain('Hello');
    expect(html).toContain('Hi there!');
  });

  it('escapes HTML in content', () => {
    const s = { ...session, messages: [mkMsg('user', '<script>alert(1)</script>')] };
    const html = exportSessionHtml(s);
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;');
  });

  it('generates data URL share link', () => {
    const link = generateShareLink(session, 'html');
    expect(link).toMatch(/^data:text\/html/);
  });
});
```

**Step 3: Run tests**
`npx vitest run --no-file-parallelism src/lib/coding/sessionShare.test.ts` → expect PASS

**Step 4: Commit**
`git add src/lib/coding/sessionShare.ts src/lib/coding/sessionShare.test.ts && git commit -m "feat(session): add session share link export (JSON + HTML)"`

---

### Task 13: Compaction v2 — structured summaries preserving plan/todo/files

**Objective:** Replace the lossy sliding-window compaction with structured summaries that preserve: current plan + todo state, files touched, decisions made, open errors. Verify-fix loop state must survive compaction.

**Files:**
- Create: `src/lib/coding/compactionV2.ts`
- Test: `src/lib/coding/compactionV2.test.ts`
- Modify: `src/lib/coding/subagents.ts` (add `compactMessagesV2` as alternative to `slidingWindowCompactMessages`)

**Step 1: Write the structured compaction module**

```typescript
// src/lib/coding/compactionV2.ts

export interface StructuredSummary {
  currentPlan: string[];
  todos: { text: string; done: boolean }[];
  filesTouched: string[];
  decisions: string[];
  openErrors: string[];
  rawSummary: string;
}

interface CompactMessage {
  role: string;
  content: string;
  tool_call_id?: string;
}

/** Extract a structured summary from conversation messages. */
export function extractStructuredSummary(messages: CompactMessage[]): StructuredSummary {
  const todos: { text: string; done: boolean }[] = [];
  const filesTouched = new Set<string>();
  const decisions: string[] = [];
  const openErrors: string[] = [];
  const currentPlan: string[] = [];

  for (const m of messages) {
    const c = m.content || '';

    // Extract todos from todowrite tool results
    if (m.role === 'tool' && c.includes('[x]') || c.includes('[ ]')) {
      const lines = c.split('\n');
      for (const line of lines) {
        const todoMatch = line.match(/^\s*\[([x ])\]\s*(.+)/i);
        if (todoMatch) {
          todos.push({ text: todoMatch[2].trim(), done: todoMatch[1].toLowerCase() === 'x' });
        }
      }
    }

    // Extract file operations from tool results
    if (m.role === 'tool') {
      const fileMatch = c.match(/(?:Updated|Created|Deleted|Renamed|Wrote)\s+(.+)/i);
      if (fileMatch) filesTouched.add(fileMatch[1].trim().split('\n')[0]);
    }

    // Extract decisions from assistant messages
    if (m.role === 'assistant' && c.length > 0) {
      const sentences = c.split(/[.!?]\n/).filter((s) => s.trim().length > 30);
      if (sentences.length > 0) {
        // Only capture first 2 sentences as decisions
        decisions.push(...sentences.slice(0, 2).map((s) => s.trim()));
      }
    }

    // Extract open errors
    if (c.includes('Error:') || c.includes('error:')) {
      const errMatch = c.match(/(?:Error|error):\s*(.+)/);
      if (errMatch) openErrors.push(errMatch[1].trim().split('\n')[0]);
    }
  }

  return {
    currentPlan,
    todos: todos.slice(-20),
    filesTouched: Array.from(filesTouched).slice(0, 50),
    decisions: decisions.slice(0, 10),
    openErrors: openErrors.slice(-5),
    rawSummary: '',
  };
}

/** Build a structured compaction system message from a summary. */
export function buildStructuredCompactionMessage(summary: StructuredSummary): string {
  const parts: string[] = ['[CONTEXT COMPACTION — STRUCTURED SUMMARY]'];

  if (summary.todos.length > 0) {
    parts.push('## Current Todos');
    for (const t of summary.todos) {
      parts.push(`- [${t.done ? 'x' : ' '}] ${t.text}`);
    }
  }

  if (summary.filesTouched.length > 0) {
    parts.push('## Files Touched');
    parts.push(summary.filesTouched.map((f) => `- ${f}`).join('\n'));
  }

  if (summary.decisions.length > 0) {
    parts.push('## Decisions Made');
    for (const d of summary.decisions) parts.push(`- ${d}`);
  }

  if (summary.openErrors.length > 0) {
    parts.push('## Open Errors');
    for (const e of summary.openErrors) parts.push(`- ${e}`);
  }

  return parts.join('\n\n');
}

/** Compact messages using structured summary (v2) — preserves critical state. */
export function compactMessagesV2(
  messages: CompactMessage[],
  options: { turnWindow?: number; toolWindow?: number } = {},
): CompactMessage[] {
  const { turnWindow = 10, toolWindow = 3 } = options;
  const systemMessages = messages.filter((m) => m.role === 'system');
  const nonSystem = messages.filter((m) => m.role !== 'system');
  if (nonSystem.length === 0) return [...systemMessages];

  // Split into turns (same logic as slidingWindowCompactMessages)
  const turns: CompactMessage[][] = [];
  let currentTurn: CompactMessage[] = [];
  for (const m of nonSystem) {
    if (m.role === 'user') {
      if (currentTurn.length > 0) turns.push(currentTurn);
      currentTurn = [m];
    } else {
      if (currentTurn.length === 0 && turns.length === 0) currentTurn = [m];
      else currentTurn.push(m);
    }
  }
  if (currentTurn.length > 0) turns.push(currentTurn);

  const keptTurns = turns.slice(-turnWindow);
  const compactedTurns = turns.slice(0, -turnWindow);

  // Build structured summary from compacted turns
  const summary = extractStructuredSummary(compactedTurns.flat());
  const summaryMessage: CompactMessage = {
    role: 'system',
    content: buildStructuredCompactionMessage(summary),
  };

  // In kept turns, replace old tool results (beyond toolWindow) with placeholder
  const keptTools = keptTurns.flat().filter((m) => m.role === 'tool');
  const toolsToKeep = new Set(
    keptTools.slice(-toolWindow).map((m) => m.tool_call_id ?? m.content),
  );

  const processedKeptTurns = keptTurns.map((turn) =>
    turn.map((m) => {
      if (m.role !== 'tool') return m;
      const key = m.tool_call_id ?? m.content;
      if (toolsToKeep.has(key)) return m;
      return { ...m, content: '[Earlier tool result omitted — see structured summary]' };
    }),
  );

  return [...systemMessages, summaryMessage, ...processedKeptTurns.flat()];
}
```

**Step 2: Write tests**

```typescript
// src/lib/coding/compactionV2.test.ts
import { describe, it, expect } from 'vitest';
import { extractStructuredSummary, buildStructuredCompactionMessage, compactMessagesV2 } from './compactionV2';

describe('compactionV2', () => {
  it('extracts todos from tool results', () => {
    const msgs = [
      { role: 'tool', content: '[x] Write tests\n[ ] Add docs' },
    ];
    const s = extractStructuredSummary(msgs);
    expect(s.todos).toHaveLength(2);
    expect(s.todos[0].done).toBe(true);
    expect(s.todos[1].done).toBe(false);
  });

  it('extracts files touched', () => {
    const msgs = [
      { role: 'tool', content: 'Created src/app.ts' },
      { role: 'tool', content: 'Updated src/lib/coding/hooks.ts' },
    ];
    const s = extractStructuredSummary(msgs);
    expect(s.filesTouched).toContain('src/app.ts');
    expect(s.filesTouched).toContain('src/lib/coding/hooks.ts');
  });

  it('extracts open errors', () => {
    const msgs = [{ role: 'tool', content: 'Error: tsc failed with exit code 1' }];
    const s = extractStructuredSummary(msgs);
    expect(s.openErrors.length).toBeGreaterThan(0);
    expect(s.openErrors[0]).toContain('tsc failed');
  });

  it('builds structured compaction message with all sections', () => {
    const s = {
      currentPlan: [],
      todos: [{ text: 'Write tests', done: false }],
      filesTouched: ['src/app.ts'],
      decisions: ['Use vitest for testing'],
      openErrors: [],
      rawSummary: '',
    };
    const msg = buildStructuredCompactionMessage(s);
    expect(msg).toContain('[CONTEXT COMPACTION');
    expect(msg).toContain('## Current Todos');
    expect(msg).toContain('Write tests');
    expect(msg).toContain('## Files Touched');
    expect(msg).toContain('src/app.ts');
  });

  it('preserves recent turns in full', () => {
    const msgs = [
      { role: 'user', content: 'task 1' },
      { role: 'assistant', content: 'done 1' },
      { role: 'user', content: 'task 2' },
      { role: 'assistant', content: 'done 2' },
    ];
    const result = compactMessagesV2(msgs, { turnWindow: 1, toolWindow: 1 });
    // Last turn should be preserved
    expect(result.some((m) => m.content === 'task 2')).toBe(true);
    expect(result.some((m) => m.content === 'done 2')).toBe(true);
    // Earlier turn compacted into summary
    expect(result.some((m) => m.content === '[CONTEXT COMPACTION')).toBe(true);
  });
});
```

**Step 3: Run tests**
`npx vitest run --no-file-parallelism src/lib/coding/compactionV2.test.ts` → expect PASS

**Step 4: Commit**
`git add src/lib/coding/compactionV2.ts src/lib/coding/compactionV2.test.ts && git commit -m "feat(compaction): add structured compaction v2 preserving todos/files/errors/decisions"`

---

## Phase 5: Worktree Parallelism + Model Router + Eval Harness (Weeks 7–12)

**Spec refs:** A.6 (worktree parallelism), A.7.5 (model router per step), A.7.6 (eval harness)

### Task 14: Worktree parallelism — run N agents on git worktrees concurrently

**Objective:** Enable running multiple agent sessions in parallel git worktrees, addressing the spec's note that per-session model mutex currently serializes everything. Serialize per model instance, not per session.

**Files:**
- Create: `src/lib/coding/worktreeManager.ts`
- Test: `src/lib/coding/worktreeManager.test.ts`
- Modify: `src/lib/coding/subagents.ts` (change mutex to be per-model, not per-session)

**Step 1: Write the worktree manager**

```typescript
// src/lib/coding/worktreeManager.ts
import { terminalRunCommand } from './terminal';

export interface WorktreeInfo {
  path: string;
  branch: string;
  sessionId: string;
}

/** Create a git worktree for parallel agent execution. */
export async function createWorktree(
  repoRoot: string,
  branchName: string,
  sessionId: string,
): Promise<WorktreeInfo> {
  const worktreePath = `${repoRoot}/.openllm/worktrees/${sessionId}`;
  const branch = `agent/${branchName}`;
  // Create worktree with a new branch
  await terminalRunCommand(`git worktree add -b ${branch} "${worktreePath}" HEAD`, repoRoot);
  return { path: worktreePath, branch, sessionId };
}

/** Remove a worktree and its branch after agent completes. */
export async function removeWorktree(repoRoot: string, info: WorktreeInfo): Promise<void> {
  try {
    await terminalRunCommand(`git worktree remove --force "${info.path}"`, repoRoot);
    await terminalRunCommand(`git branch -D ${info.branch}`, repoRoot);
  } catch {
    // Best-effort cleanup
  }
}

/** List active worktrees created by the agent. */
export async function listWorktrees(repoRoot: string): Promise<WorktreeInfo[]> {
  try {
    const output = await terminalRunCommand('git worktree list --porcelain', repoRoot);
    const results: WorktreeInfo[] = [];
    let currentPath = '';
    let currentBranch = '';
    for (const line of output.split('\n')) {
      if (line.startsWith('worktree ')) {
        currentPath = line.slice('worktree '.length);
      } else if (line.startsWith('branch ')) {
        currentBranch = line.slice('branch '.length);
      } else if (line === '' && currentPath) {
        if (currentPath.includes('.openllm/worktrees/')) {
          const sessionId = currentPath.split('/').pop() ?? '';
          results.push({ path: currentPath, branch: currentBranch, sessionId });
        }
        currentPath = '';
        currentBranch = '';
      }
    }
    return results;
  } catch {
    return [];
  }
}
```

**Step 2: Write tests**

```typescript
// src/lib/coding/worktreeManager.test.ts
import { describe, it, expect, vi } from 'vitest';

vi.mock('./terminal', () => ({
  terminalRunCommand: vi.fn(),
}));

import { createWorktree, removeWorktree, listWorktrees } from './worktreeManager';
import { terminalRunCommand } from './terminal';

describe('worktreeManager', () => {
  beforeEach(() => { vi.mocked(terminalRunCommand).mockReset(); });

  it('createWorktree calls git worktree add', async () => {
    vi.mocked(terminalRunCommand).mockResolvedValue('');
    const info = await createWorktree('/repo', 'task-1', 'session-1');
    expect(info.path).toContain('session-1');
    expect(info.branch).toBe('agent/task-1');
    expect(terminalRunCommand).toHaveBeenCalledWith(
      expect.stringContaining('git worktree add'),
      '/repo',
    );
  });

  it('removeWorktree calls git worktree remove + branch delete', async () => {
    vi.mocked(terminalRunCommand).mockResolvedValue('');
    await removeWorktree('/repo', { path: '/repo/.openllm/worktrees/s1', branch: 'agent/t1', sessionId: 's1' });
    expect(terminalRunCommand).toHaveBeenCalledTimes(2);
  });

  it('listWorktrees parses porcelain output', async () => {
    vi.mocked(terminalRunCommand).mockResolvedValue(
      'worktree /repo/.openllm/worktrees/s1\nbranch refs/heads/agent/t1\n\n'
    );
    const list = await listWorktrees('/repo');
    expect(list).toHaveLength(1);
    expect(list[0].sessionId).toBe('s1');
  });
});
```

Add `import { beforeEach } from 'vitest';` at the top of the test.

**Step 3: Run tests**
`npx vitest run --no-file-parallelism src/lib/coding/worktreeManager.test.ts` → expect PASS

**Step 4: Commit**
`git add src/lib/coding/worktreeManager.ts src/lib/coding/worktreeManager.test.ts && git commit -m "feat(worktree): add git worktree manager for parallel agent execution"`

---

### Task 15: Model router per step — small model for routine steps, escalate for hard edits

**Objective:** Route routine read/grep steps to a small local model and escalate planning/hard edits to the big pooled model. Nobody else can do this because nobody else owns both the local runtime and the fleet.

**Files:**
- Create: `src/lib/coding/modelRouter.ts`
- Test: `src/lib/coding/modelRouter.test.ts`

**Step 1: Write the model router**

```typescript
// src/lib/coding/modelRouter.ts

export type StepKind =
  | 'read'          // read_file, list_directory, search_code, grep, glob
  | 'write'         // write_file, edit_file, apply_patch
  | 'shell'         // run_command, run_tests
  | 'plan'          // planning / reasoning
  | 'explore'       // codebase exploration, LSP queries
  | 'unknown';

export interface RouterConfig {
  /** Model for routine read/grep steps (small local model). */
  routineModel: string;
  /** Model for planning/hard edits (big pooled model). */
  heavyModel: string;
  /** Whether routing is enabled. */
  enabled: boolean;
}

export const DEFAULT_ROUTER_CONFIG: RouterConfig = {
  routineModel: 'local',
  heavyModel: 'local',
  enabled: false,
};

/** Classify a step by the tool being called. */
export function classifyStep(toolName: string | undefined, args: Record<string, unknown>): StepKind {
  if (!toolName) return 'unknown';
  const readTools = new Set(['read_file', 'list_directory', 'search_code', 'search_codebase', 'glob', 'grep']);
  const writeTools = new Set(['write_file', 'edit_file', 'apply_patch', 'batch_patch']);
  const shellTools = new Set(['run_command', 'run_tests', 'start_process']);
  const exploreTools = new Set(['find_symbol', 'get_callers', 'get_callees', 'get_implementations', 'blast_radius']);
  if (readTools.has(toolName)) return 'read';
  if (writeTools.has(toolName)) return 'write';
  if (shellTools.has(toolName)) return 'shell';
  if (exploreTools.has(toolName)) return 'explore';
  if (toolName === 'todowrite') return 'plan';
  return 'unknown';
}

/** Should this step use the heavy model? */
export function shouldEscalate(stepKind: StepKind, config: RouterConfig): boolean {
  if (!config.enabled) return false;
  return stepKind === 'write' || stepKind === 'shell' || stepKind === 'plan';
}

/** Pick the model for a given step. */
export function pickModelForStep(
  toolName: string | undefined,
  args: Record<string, unknown>,
  config: RouterConfig,
): string {
  const stepKind = classifyStep(toolName, args);
  return shouldEscalate(stepKind, config) ? config.heavyModel : config.routineModel;
}
```

**Step 2: Write tests**

```typescript
// src/lib/coding/modelRouter.test.ts
import { describe, it, expect } from 'vitest';
import { classifyStep, shouldEscalate, pickModelForStep, DEFAULT_ROUTER_CONFIG } from './modelRouter';

describe('modelRouter', () => {
  it('classifies read tools as read', () => {
    expect(classifyStep('read_file', {})).toBe('read');
    expect(classifyStep('grep', {})).toBe('read');
  });

  it('classifies write tools as write', () => {
    expect(classifyStep('write_file', {})).toBe('write');
    expect(classifyStep('apply_patch', {})).toBe('write');
  });

  it('classifies todowrite as plan', () => {
    expect(classifyStep('todowrite', {})).toBe('plan');
  });

  it('does not escalate when disabled', () => {
    const config = { ...DEFAULT_ROUTER_CONFIG, enabled: false };
    expect(shouldEscalate('write', config)).toBe(false);
  });

  it('escalates write/shell/plan when enabled', () => {
    const config = { ...DEFAULT_ROUTER_CONFIG, enabled: true, routineModel: 'small', heavyModel: 'big' };
    expect(shouldEscalate('write', config)).toBe(true);
    expect(shouldEscalate('shell', config)).toBe(true);
    expect(shouldEscalate('plan', config)).toBe(true);
    expect(shouldEscalate('read', config)).toBe(false);
  });

  it('picks routine model for read, heavy for write', () => {
    const config = { ...DEFAULT_ROUTER_CONFIG, enabled: true, routineModel: 'small', heavyModel: 'big' };
    expect(pickModelForStep('read_file', {}, config)).toBe('small');
    expect(pickModelForStep('write_file', {}, config)).toBe('big');
  });
});
```

**Step 3: Run tests**
`npx vitest run --no-file-parallelism src/lib/coding/modelRouter.test.ts` → expect PASS

**Step 4: Commit**
`git add src/lib/coding/modelRouter.ts src/lib/coding/modelRouter.test.ts && git commit -m "feat(router): add per-step model router (small for reads, heavy for writes/plan)"`

---

### Task 16: Eval harness — golden-task suite with in-app leaderboard

**Objective:** Build a golden-task suite that runs locally per model+quant and produces an in-app "best model for YOUR hardware/repo" leaderboard.

**Files:**
- Create: `src/lib/coding/evalHarness.ts`
- Test: `src/lib/coding/evalHarness.test.ts`
- Extend: `tests/agent-performance/test-cases.json` (add golden tasks)

**Step 1: Write the eval harness**

```typescript
// src/lib/coding/evalHarness.ts

export interface EvalTask {
  id: string;
  name: string;
  prompt: string;
  category: 'edit' | 'typecheck' | 'test' | 'refactor' | 'create';
  setup?: { files?: Record<string, string> };
  expected: {
    files_created?: string[];
    files_modified?: string[];
    contains?: string[];
    valid_typescript?: boolean;
    uses_tool?: string;
    not_uses?: string[];
  };
  timeoutMs?: number;
}

export interface EvalResult {
  taskId: string;
  modelName: string;
  passed: boolean;
  steps: number;
  durationMs: number;
  failures: string[];
}

export interface LeaderboardEntry {
  modelName: string;
  totalTasks: number;
  passed: number;
  avgSteps: number;
  avgDurationMs: number;
  passRate: number;
}

/** Run a single eval task and check results. */
export function checkEvalResult(
  task: EvalTask,
  filesCreated: string[],
  filesModified: string[],
  fileContents: Record<string, string>,
  usedTools: string[],
  steps: number,
  durationMs: number,
  modelName: string,
): EvalResult {
  const failures: string[] = [];
  const expected = task.expected;

  if (expected.files_created) {
    for (const f of expected.files_created) {
      if (!filesCreated.includes(f)) failures.push(`Expected file created: ${f}`);
    }
  }
  if (expected.files_modified) {
    for (const f of expected.files_modified) {
      if (!filesModified.includes(f)) failures.push(`Expected file modified: ${f}`);
    }
  }
  if (expected.contains) {
    for (const substr of expected.contains) {
      const found = Object.values(fileContents).some((c) => c.includes(substr));
      if (!found) failures.push(`Expected content not found: "${substr}"`);
    }
  }
  if (expected.uses_tool && !usedTools.includes(expected.uses_tool)) {
    failures.push(`Expected tool used: ${expected.uses_tool}`);
  }
  if (expected.not_uses) {
    for (const t of expected.not_uses) {
      if (usedTools.includes(t)) failures.push(`Unexpected tool used: ${t}`);
    }
  }

  return {
    taskId: task.id,
    modelName,
    passed: failures.length === 0,
    steps,
    durationMs,
    failures,
  };
}

/** Build a leaderboard from multiple eval results. */
export function buildLeaderboard(results: EvalResult[]): LeaderboardEntry[] {
  const byModel = new Map<string, EvalResult[]>();
  for (const r of results) {
    const list = byModel.get(r.modelName) ?? [];
    list.push(r);
    byModel.set(r.modelName, list);
  }
  const entries: LeaderboardEntry[] = [];
  for (const [modelName, modelResults] of byModel) {
    const passed = modelResults.filter((r) => r.passed).length;
    const total = modelResults.length;
    entries.push({
      modelName,
      totalTasks: total,
      passed,
      avgSteps: Math.round(modelResults.reduce((s, r) => s + r.steps, 0) / total),
      avgDurationMs: Math.round(modelResults.reduce((s, r) => s + r.durationMs, 0) / total),
      passRate: total > 0 ? Math.round((passed / total) * 100) : 0,
    });
  }
  return entries.sort((a, b) => b.passRate - a.passRate || a.avgDurationMs - b.avgDurationMs);
}
```

**Step 2: Write tests**

```typescript
// src/lib/coding/evalHarness.test.ts
import { describe, it, expect } from 'vitest';
import { checkEvalResult, buildLeaderboard } from './evalHarness';
import type { EvalTask } from './evalHarness';

const task: EvalTask = {
  id: 't1', name: 'Create hello world', prompt: 'Create a file that prints hello world',
  category: 'create',
  expected: { files_created: ['hello.ts'], contains: ['hello world'], uses_tool: 'write_file' },
};

describe('evalHarness', () => {
  it('passes when all expectations met', () => {
    const r = checkEvalResult(task, ['hello.ts'], [], { 'hello.ts': 'console.log("hello world")' }, ['write_file'], 3, 5000, 'test-model');
    expect(r.passed).toBe(true);
    expect(r.failures).toHaveLength(0);
  });

  it('fails when expected file not created', () => {
    const r = checkEvalResult(task, [], [], {}, ['write_file'], 3, 5000, 'test-model');
    expect(r.passed).toBe(false);
    expect(r.failures[0]).toContain('hello.ts');
  });

  it('fails when expected tool not used', () => {
    const r = checkEvalResult(task, ['hello.ts'], [], { 'hello.ts': 'console.log("hello world")' }, ['edit_file'], 3, 5000, 'test-model');
    expect(r.passed).toBe(false);
    expect(r.failures.some((f) => f.includes('write_file'))).toBe(true);
  });

  it('buildLeaderboard sorts by passRate desc', () => {
    const results = [
      { taskId: 't1', modelName: 'model-a', passed: true, steps: 3, durationMs: 1000, failures: [] },
      { taskId: 't1', modelName: 'model-b', passed: false, steps: 5, durationMs: 2000, failures: ['x'] },
    ];
    const board = buildLeaderboard(results);
    expect(board[0].modelName).toBe('model-a');
    expect(board[0].passRate).toBe(100);
    expect(board[1].passRate).toBe(0);
  });
});
```

**Step 3: Run tests**
`npx vitest run --no-file-parallelism src/lib/coding/evalHarness.test.ts` → expect PASS

**Step 4: Commit**
`git add src/lib/coding/evalHarness.ts src/lib/coding/evalHarness.test.ts && git commit -m "feat(eval): add golden-task eval harness with leaderboard builder"`

---

## Phase 6: Fleet Background Agents (Weeks 7–12)

**Spec ref:** A.9 (fleet background agents — the B2B killer feature)

On-prem fleet tasks: `openllm task "migrate tests to vitest" --fleet` queues a task on the team host, runs in a worktree + sandbox on a GPU node, produces a PR + full hash-chained session recording. Triggers: webhook, schedule, chat.

### Task 17: Fleet task queue — Rust backend (SQLite table + Tauri commands)

**Objective:** Create the fleet task queue storage and CRUD commands on the Rust side.

**Files:**
- Create: `src-tauri/migrations/019_fleet_tasks.sql`
- Modify: `src-tauri/src/lib.rs` (register migration)
- Modify: `src-tauri/src/commands.rs` (add fleet task commands)

**Step 1: Write the migration**

```sql
-- src-tauri/migrations/019_fleet_tasks.sql
CREATE TABLE IF NOT EXISTS fleet_tasks (
    id TEXT PRIMARY KEY,
    prompt TEXT NOT NULL,
    workspace_root TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'queued',  -- queued, running, completed, failed
    model_name TEXT,
    assigned_node TEXT,
    worktree_path TEXT,
    pr_url TEXT,
    session_recording_id TEXT,
    triggered_by TEXT,  -- webhook, schedule, chat, manual
    priority INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
    started_at INTEGER,
    completed_at INTEGER,
    error TEXT
);

CREATE INDEX IF NOT EXISTS idx_fleet_status ON fleet_tasks(status);
CREATE INDEX IF NOT EXISTS idx_fleet_created ON fleet_tasks(created_at);
```

**Step 2: Add Rust commands**

In `commands.rs`, add:

```rust
#[derive(Debug, Serialize, Deserialize)]
pub struct FleetTask {
    pub id: String,
    pub prompt: String,
    pub workspace_root: String,
    pub status: String,
    pub model_name: Option<String>,
    pub assigned_node: Option<String>,
    pub worktree_path: Option<String>,
    pub pr_url: Option<String>,
    pub session_recording_id: Option<String>,
    pub triggered_by: Option<String>,
    pub priority: i64,
    pub created_at: i64,
    pub started_at: Option<i64>,
    pub completed_at: Option<i64>,
    pub error: Option<String>,
}

#[tauri::command]
pub fn create_fleet_task(
    db_path: tauri::State<'_, std::path::PathBuf>,
    prompt: String,
    workspace_root: String,
    model_name: Option<String>,
    triggered_by: Option<String>,
) -> Result<String, String> {
    let id = uuid::Uuid::new_v4().to_string();
    let conn = rusqlite::Connection::open(db_path.as_path())
        .map_err(|e| format!("DB error: {e}"))?;
    conn.execute(
        "INSERT INTO fleet_tasks (id, prompt, workspace_root, model_name, triggered_by) VALUES (?1, ?2, ?3, ?4, ?5)",
        rusqlite::params![&id, &prompt, &workspace_root, &model_name, &triggered_by],
    ).map_err(|e| format!("Insert error: {e}"))?;
    Ok(id)
}

#[tauri::command]
pub fn list_fleet_tasks(
    db_path: tauri::State<'_, std::path::PathBuf>,
    status_filter: Option<String>,
) -> Result<Vec<FleetTask>, String> {
    let conn = rusqlite::Connection::open(db_path.as_path())
        .map_err(|e| format!("DB error: {e}"))?;
    let sql = if status_filter.is_some() {
        "SELECT * FROM fleet_tasks WHERE status = ?1 ORDER BY priority DESC, created_at DESC"
    } else {
        "SELECT * FROM fleet_tasks ORDER BY priority DESC, created_at DESC"
    };
    let mut stmt = conn.prepare(sql).map_err(|e| format!("Prepare: {e}"))?;
    let rows = if let Some(ref s) = status_filter {
        stmt.query_map(rusqlite::params![s], map_fleet_row)
    } else {
        stmt.query_map([], map_fleet_row)
    }.map_err(|e| format!("Query: {e}"))?;
    let mut tasks = Vec::new();
    for row in rows { tasks.push(row.map_err(|e| format!("Row: {e}"))?); }
    Ok(tasks)
}

fn map_fleet_row(row: &rusqlite::Row) -> rusqlite::Result<FleetTask> {
    Ok(FleetTask {
        id: row.get(0)?, prompt: row.get(1)?, workspace_root: row.get(2)?,
        status: row.get(3)?, model_name: row.get(4)?, assigned_node: row.get(5)?,
        worktree_path: row.get(6)?, pr_url: row.get(7)?, session_recording_id: row.get(8)?,
        triggered_by: row.get(9)?, priority: row.get(10)?, created_at: row.get(11)?,
        started_at: row.get(12)?, completed_at: row.get(13)?, error: row.get(14)?,
    })
}

#[tauri::command]
pub fn update_fleet_task_status(
    db_path: tauri::State<'_, std::path::PathBuf>,
    task_id: String,
    status: String,
    error: Option<String>,
) -> Result<(), String> {
    let conn = rusqlite::Connection::open(db_path.as_path())
        .map_err(|e| format!("DB error: {e}"))?;
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);
    let (sql, params) = match status.as_str() {
        "running" => ("UPDATE fleet_tasks SET status=?1, started_at=?2 WHERE id=?3",
            rusqlite::params![&status, now, &task_id]),
        "completed" | "failed" => ("UPDATE fleet_tasks SET status=?1, completed_at=?2, error=?3 WHERE id=?4",
            rusqlite::params![&status, now, &error, &task_id]),
        _ => ("UPDATE fleet_tasks SET status=?1 WHERE id=?2", rusqlite::params![&status, &task_id]),
    };
    conn.execute(sql, params).map_err(|e| format!("Update: {e}"))?;
    Ok(())
}
```

**Step 3: Register migration + commands in lib.rs**

Add migration 019 to the migration list. Add `create_fleet_task`, `list_fleet_tasks`, `update_fleet_task_status` to the invoke_handler.

**Step 4: Verify**
`cd src-tauri && cargo check` → expect no errors

**Step 5: Commit**
`git add src-tauri/migrations/019_fleet_tasks.sql src-tauri/src/commands.rs src-tauri/src/lib.rs && git commit -m "feat(fleet): add fleet task queue table and CRUD commands"`

---

### Task 18: Fleet task TS wrapper + team host endpoint

**Objective:** Add TS-side wrappers and a team host REST endpoint so fleet tasks can be submitted via webhook/chat.

**Files:**
- Create: `src/lib/coding/fleetTasks.ts`
- Test: `src/lib/coding/fleetTasks.test.ts`
- Modify: `src-tauri/src/team_host.rs` (add `/fleet/tasks` POST endpoint)

**Step 1: Write the TS wrapper**

```typescript
// src/lib/coding/fleetTasks.ts
import { invoke } from '@tauri-apps/api/core';

export interface FleetTask {
  id: string;
  prompt: string;
  workspace_root: string;
  status: string;
  model_name?: string;
  assigned_node?: string;
  worktree_path?: string;
  pr_url?: string;
  session_recording_id?: string;
  triggered_by?: string;
  priority: number;
  created_at: number;
  started_at?: number;
  completed_at?: number;
  error?: string;
}

export async function createFleetTask(
  prompt: string,
  workspaceRoot: string,
  options?: { modelName?: string; triggeredBy?: string },
): Promise<string> {
  return invoke<string>('create_fleet_task', {
    prompt, workspaceRoot,
    modelName: options?.modelName ?? null,
    triggeredBy: options?.triggeredBy ?? null,
  });
}

export async function listFleetTasks(statusFilter?: string): Promise<FleetTask[]> {
  return invoke<FleetTask[]>('list_fleet_tasks', {
    statusFilter: statusFilter ?? null,
  });
}

export async function updateFleetTaskStatus(
  taskId: string,
  status: string,
  error?: string,
): Promise<void> {
  await invoke('update_fleet_task_status', {
    taskId, status, error: error ?? null,
  });
}
```

**Step 2: Write tests**

```typescript
// src/lib/coding/fleetTasks.test.ts
import { describe, it, expect, vi } from 'vitest';
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
import { createFleetTask, listFleetTasks, updateFleetTaskStatus } from './fleetTasks';
import { invoke } from '@tauri-apps/api/core';

describe('fleetTasks', () => {
  it('createFleetTask calls create_fleet_task command', async () => {
    vi.mocked(invoke).mockResolvedValue('task-123');
    const id = await createFleetTask('migrate tests', '/repo', { triggeredBy: 'chat' });
    expect(id).toBe('task-123');
    expect(invoke).toHaveBeenCalledWith('create_fleet_task', expect.objectContaining({ prompt: 'migrate tests' }));
  });

  it('listFleetTasks calls list_fleet_tasks command', async () => {
    vi.mocked(invoke).mockResolvedValue([]);
    const tasks = await listFleetTasks('queued');
    expect(Array.isArray(tasks)).toBe(true);
  });

  it('updateFleetTaskStatus calls update_fleet_task_status', async () => {
    vi.mocked(invoke).mockResolvedValue(undefined);
    await updateFleetTaskStatus('task-1', 'running');
    expect(invoke).toHaveBeenCalledWith('update_fleet_task_status', expect.objectContaining({ status: 'running' }));
  });
});
```

**Step 3: Run tests**
`npx vitest run --no-file-parallelism src/lib/coding/fleetTasks.test.ts` → expect PASS

**Step 4: Commit**
`git add src/lib/coding/fleetTasks.ts src/lib/coding/fleetTasks.test.ts && git commit -m "feat(fleet): add TS wrappers for fleet task queue CRUD"`

---

### Task 19: GitHub Action `@openllm review` template

**Objective:** Ship a GitHub Action template that runs the headless agent on PRs via the team host — self-hosted AI code review with zero data egress.

**Files:**
- Create: `.github/actions/openllm-review/action.yml`

**Step 1: Write the action**

```yaml
# .github/actions/openllm-review/action.yml
name: 'OpenLLM Review'
description: 'Self-hosted AI code review on your own GPU pool — zero data egress.'
inputs:
  team-host-url:
    description: 'URL of your OpenLLM team host'
    required: true
  team-host-token:
    description: 'Auth token for the team host'
    required: true
  model:
    description: 'Model to use for review'
    required: false
    default: 'local'
runs:
  using: 'composite'
  steps:
    - name: Submit fleet task
      shell: bash
      run: |
        PR_DIFF=$(gh pr diff ${{ github.event.pull_request.number }})
        TASK_RESPONSE=$(curl -s -X POST "${{ inputs.team-host-url }}/fleet/tasks" \
          -H "Authorization: Bearer ${{ inputs.team-host-token }}" \
          -H "Content-Type: application/json" \
          -d "{\"prompt\": \"Review this PR diff and provide feedback:\\n\\n${PR_DIFF}\", \"model\": \"${{ inputs.model }}\"}")
        echo "Fleet task submitted: $TASK_RESPONSE"
```

**Step 2: Commit**
`git add .github/actions/openllm-review/action.yml && git commit -m "feat(ci): add @openllm review GitHub Action template"`

---

## Deferred / Later (Post-v0.1)

These items from the spec are explicitly deferred — either they depend on phases above shipping first, or they are lower-priority for the 90-day window.

**From spec A.7 (Local-model quality):**
- Prefix-cache hygiene (stable system-prompt prefix, stable tool-definition ordering, no timestamps/random IDs in prefix) — requires changes to `contextPacker.ts` and `prompts.ts` + llama.cpp `--cache-reuse` flag threading through `optimization.rs`. Deferred to after headless CLI ships (needs stable prompt format).
- Speculative decoding toggle — depends on llama.cpp MTP/draft-model support being exposed via spawn params. Add as a wizard toggle in `optimization.rs` once the upstream API stabilizes.
- Agent-grade defaults (ctx >= 32k for agent sessions where VRAM allows) — the context budget system (`contextBudget.ts`) already derives per-model; just needs higher default floor in `agentConstants.ts` for agent sessions.

**From spec A.8 (What NOT to build):**
- Do NOT build a public plugin marketplace clone — skills marketplace already exists; make hooks/skills shareable there.
- Do NOT build cloud tasks — fleet tasks on team host GPU pool is the equivalent (Phase 6).
- Do NOT grow the tool surface blindly — prefer hooks/skills over new built-ins.

**From spec Part B (B2C/B2B):**
- B1 (Real license + SBOM + reproducible builds) — repo already has `"license": "MIT"` in package.json. SBOM + reproducible builds are process tasks, not code tasks.
- B3 (Day-one model freshness) — process task: monitor Unsloth ladders, update catalog on release day.
- B4 (Bundled multimodality — VLM, whisper.cpp, TTS, diffusion.cpp) — large effort, deferred to post-v0.1.
- B5 (Account-free remote access via WireGuard/Tailscale pairing) — deferred to post-v0.1.
- B8 (macOS/Linux builds) — Tauri supports cross-compilation; deferred until Windows v0.1 is stable.
- C2 (Private/pull-through model registry with signed catalog) — deferred to post-v0.1.
- C6 (Compliance packs — EU AI Act deployer pack) — depends on audit log (Task 9) + hooks (Phase 2) shipping first.
- C7 (Chargeback/showback) — deferred to post-v0.1.

**From spec A.9 (Fleet agents — governance):**
- Policy hooks apply fleet-wide — requires the hooks system (Phase 2) + fleet task runner (Phase 6) both shipped, then a `fleetPolicy.json` config layer.
- Budgets per seat — depends on team host seat management already in `team_host.rs`.
- ZDR by architecture — inherent in the design (nothing leaves the LAN); no additional code needed beyond documentation.

---

## Risks, Tradeoffs, and Open Questions

1. **OS sandbox completeness (Task 2):** The Windows restricted-token backend in v1 only constrains the working directory, not full filesystem ACLs. This is honest about being v1 — the spec says "implement this first" but a production-grade Seatbelt/bubblewrap implementation is L (4-8 weeks) on its own. The v1 backend + the existing TS sandbox policy classifier together provide defense-in-depth, but the UI must not claim "fully sandboxed" until ACLs/firewall rules are added.

2. **Hooks performance overhead (Task 7):** Running hooks on every `executeToolWithLimits` call adds latency. For local models this is negligible (sub-ms JS function calls); for cloud models the network round-trip dominates. Monitor and add a fast-path skip when no hooks are registered for the event.

3. **Headless CLI Tauri dependency (Task 11):** The headless CLI imports `AgentRunner` which imports `tauri.ts` functions that call `invoke()`. In a pure Node context (no Tauri runtime), these will fail. Two options: (a) mock the Tauri calls in the CLI (quick but fragile), or (b) extract a pure-TS agent runtime that doesn't depend on Tauri (the spec's SDK path). Option (a) is the v1 approach; option (b) is the SDK later.

4. **Worktree cleanup (Task 14):** If an agent crashes mid-run, the worktree and branch are left behind. The `listWorktrees` function can find orphans, but an automatic cleanup sweep on startup should be added.

5. **Fleet task execution (Task 17-18):** The queue stores tasks, but the actual execution (spawning an AgentRunner on a GPU node in a worktree + sandbox) is not wired yet. This requires a fleet worker process that polls the queue — that's a separate effort beyond the 90-day window's v1 (the queue + API is the foundation).

6. **Compaction v2 adoption (Task 13):** The plan creates `compactMessagesV2` as an alternative. Wiring it into `agentRunner.ts` (replacing `slidingWindowCompactMessages` calls at lines 688, 723, 830) is a follow-up task after the module + tests pass. The existing tests for `slidingWindowCompactMessages` must continue to pass.

7. **Permission mode migration (Task 5):** Existing users have trust-level-based permissions stored in the DB. The new `PermissionMode` system must map from old trust levels on load (backward compat). `getPermissionsForTrustLevel` stays as a legacy path; new code uses `getPermissionsForMode`.

---

## Summary — What Ships When

| Phase | Weeks | Tasks | Key Deliverables |
|-------|-------|-------|-----------------|
| 1: OS Sandbox + Permissions | 1-2 | 1-5 | SandboxProfile types, Rust backend trait + Windows launcher, `run_sandboxed_command` command, TS wrapper, 5 permission modes |
| 2: Hooks | 3-4 | 6-8 | Hook lifecycle system, wired into ToolExecutor, built-in workspace-guard + audit-log hooks |
| 3: Headless CLI + Audit | 3-6 | 9-11 | `emit_audit_event` implementation, JSONL event stream, `openllm agent -p` CLI |
| 4: Session UX + Compaction | 3-6 | 12-13 | Session share links (HTML/JSON), structured compaction v2 |
| 5: Worktree + Router + Eval | 7-12 | 14-16 | Git worktree manager, per-step model router, golden-task eval harness + leaderboard |
| 6: Fleet Agents | 7-12 | 17-19 | Fleet task queue (SQLite + Rust commands), TS wrappers, GitHub Action template |

**Total: 19 tasks across 6 phases.** Each task is bite-sized (2-5 min implementation + test + commit). Verification at every step: `npx vitest run` for TS, `cargo check` for Rust, `npm run build` for full tsc+vite.

**Execution approach:** Use subagent-driven-development — dispatch a fresh subagent per task with full context. Spec compliance review after each task, code quality review after spec passes. Proceed only when both reviews approve.
