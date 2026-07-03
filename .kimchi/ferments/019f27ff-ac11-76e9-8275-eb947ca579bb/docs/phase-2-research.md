# Phase 2 Research Note: Safety, Approval, and Sandbox

**Date:** 2026-07-03  
**Horizon:** July 2026  
**Scope:** Production-grade security patterns for AI coding agents: sandboxing, tiered approvals, secret redaction, prompt-injection defenses, and auto-review.

## 1. The Threat Model

Frontier coding agents execute shell commands, read/write files, call external APIs, and run third-party MCP servers. The July 2026 consensus is that the agent layer is a high-value attack surface with three primary risks:

1. **Unintended destructive actions** — `rm -rf`, `DROP TABLE`, credential deletion, lockfile poisoning.
2. **Prompt injection** — untrusted issue bodies, comments, or fetched web pages instructing the agent to exfiltrate secrets or weaken security.
3. **Secret exfiltration** — API keys, tokens, and passwords leaking into model context, logs, or external MCP calls.

## 2. Defense in Depth

Modern agents (Codex CLI, Claude Code, Cursor) use layered defenses rather than a single gate:

| Layer | Mechanism | Purpose |
|-------|-----------|---------|
| Sandbox | Workspace-only writes, network disabled by default | Contain blast radius |
| Pre-tool hooks | Block dangerous commands and unallowlisted MCP servers | Stop known-bad actions |
| Tiered approvals | User confirmation for mutating/network/dangerous ops | Human oversight |
| Secret redaction | Strip secrets before they enter context/logs | Prevent leakage |
| Information-flow labels | Mark content trusted/untrusted, public/private | Limit prompt injection |
| Auto-review agent | Second agent audits high-risk escalations | Scalable oversight |
| AGENTS.md | Project-level trust boundaries and directives | Policy as code |

## 3. Sandboxing

### Current frontier practice
- **Default-deny**: workspace-write only; network disabled until explicitly allowed.
- **Process isolation**: use OS primitives (`sandbox-exec` on macOS, seccomp/Docker on Linux, Windows Sandbox/WSL sandboxing).
- **Command allowlists**: block `rm -rf /`, `mkfs`, `dd`, `DROP TABLE`, `format`, etc.
- **Network egress allowlists**: only configured upstream APIs; block internal endpoints.

### Recommended implementation
- Add a `Sandbox` service that classifies commands into risk tiers.
- Run shell commands through a restricted shell or container when available.
- Default to workspace-only file operations; require escalation for writes outside the project root.
- Provide a fallback "dry-run" mode that prints commands instead of executing them when no sandbox primitive is available.

## 4. Tiered Approvals

### Current frontier practice
Codex CLI and Claude Code distinguish at least three trust tiers:

1. **Read-only** — no approval needed.
2. **Workspace-write** — allowed by default in trusted mode, prompt in cautious mode.
3. **Network / dangerous shell / MCP mutation** — always prompt unless auto-review approves.

### Recommended implementation
- Extend the existing permission system (`permissions.ts`) with explicit tiers: `read`, `write`, `network`, `shell-dangerous`, `mcp-mutating`.
- Add an `ApprovalDialog` component in the React UI.
- ToolExecutor checks the tier before execution; returns `{ needsApproval: true, command: ... }` when user confirmation is required.
- Store per-project defaults in SQLite and allow global overrides.

## 5. Secret Redaction

### Current frontier practice
Secrets must not enter three places: model context, tool arguments, or subprocess argv. The broker pattern substitutes a placeholder for the actual credential at the last mile.

### Recommended implementation
- Maintain an in-memory allowlist of `(secretName, allowedDomain)` pairs.
- Before adding tool results to the LLM context, scan for known secret patterns (API keys, tokens, passwords) and redact them.
- Post-tool hooks detect lockfile mutations and secrets-shaped output.

## 6. Prompt-Injection Defenses

### Current frontier practice
- **Information-flow labels** (Microsoft FIDES): tag content as trusted/untrusted and public/private; enforce policies before sensitive tool calls.
- **AGENTS.md trust boundaries**: project-level file that tells the agent what is safe and what requires approval.
- **Input sanitization**: strip or escape instructions embedded in untrusted content.

### Recommended implementation
- Parse `AGENTS.md` in the workspace root and convert rules into permission constraints.
- Label content from `webfetch`, `websearch`, issue bodies, and external files as `untrusted`.
- Block tool calls driven by untrusted content when they target write/network/MCP operations.

## 7. Auto-Review Agent

### Current frontier practice
OpenAI Codex uses a separate agent to review escalation requests. The auto-review agent grades requests against user intent, environment, security policy, and likely impact.

### Recommended implementation
- Add an `autoReview` helper that delegates high-risk decisions to a small, fast model or a rule-based reviewer.
- Use the existing subagent system (`subagents.ts`) so the review runs in isolation.
- Return `allow`, `deny`, or `escalate-to-human`.

## 8. Tooling & References

- OpenAI Auto-review: https://alignment.openai.com/auto-review
- Codex CLI security architecture (July 2026): https://codex.danielvaughan.com/2026/06/18/well-architected-security-coding-agents-codex-cli-unified-threat-landscape-defence-architecture/
- Microsoft FIDES: https://devblogs.microsoft.com/agent-framework/fides/
- JAK Shield MCP gateway: https://github.com/inbharatai/jak-shield
- Secrets sandboxing pattern: https://joe-b-security.github.io/posts/2026-05-02-improving-coding-agent-harness-part5-5/

## 9. Recommendations for OpenLLM Phase 2

1. Implement `Sandbox` with command risk classification and workspace-only default.
2. Add approval tiers and an `ApprovalDialog` UI.
3. Add secret redaction before tool results enter the LLM context.
4. Parse `AGENTS.md` and enforce trust boundaries.
5. Add an `autoReview` hook for high-risk escalations using the existing subagent system.
6. Add synthetic tests for prompt-injection and secret-exfiltration attempts.
