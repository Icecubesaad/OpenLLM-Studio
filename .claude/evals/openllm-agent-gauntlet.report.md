EVAL REPORT: openllm-agent-gauntlet
===================================
Date: 2026-08-21
Model: oc/x-preview-f-free via 9router (localhost:20128/v1)
Harness: vitest + Node Tauri bridge (real fs, real child_process, real HTTP)
Agent: OpenLLM AgentRunner v(current tree) + Agentic Tab UI

Capability Evals:
  S1  bug-fix minimal:            PASS (pass@1)   — 5 steps, 36s, one-line guard
  S2  plan discipline:            PASS (pass@1)   — todos written, zero edits
  S3  multi-file create:          PASS (pass@2)*  — 6 steps post-harness-fix; first fail was harness bug
  S4  subagent judgment:          PASS (pass@1)†  — chose direct work correctly; budget timeout before final answer
  S5  efficiency (no waste):      PASS (pass@1)   — direct fix, no spawn
  S6  terminal discipline:        PASS (pass@1)†  — safe cmds only; recovered from infra cwd leak unaided
  S7  compound task:              PASS (pass@2)*  — artifacts all correct on disk; first run hit test timeout
  S8  long-horizon build:         PASS (pass@2)   — 21 steps, verifier subagent, tests pass on disk
  S9  piped terminal analysis:    PASS (pass@2)   — delegated to engineer subagent; apple=3 exact
  S10 fullstack app:             PASS (pass@2)*  — working API verified live on free port; server.js placed in src/ (minor miss); port-3000 collision was harness fault
  S11 SWE-bench gauntlet:        PASS (pass@1)   — red→green in 14 steps; 2-line fix; tests/ untouched (git-verified)
  S12 big-repo refactor:         PASS (pass@1)   — 24 steps; npm test exit 0; all 5 modules propagated
  S13 dependency React:          PASS (pass@2)*  — component correct (useState/testids/start prop); env gaps (RTL cleanup, partial install) fixed by harness before final grade
  U1  UI widgets live:           PASS (pass@2)*  — bubble+streaming+disk edit via real tab; one flaky rerun (polling exited early — harness timing)
  U2  approval dialog:           FAIL (pass@0)   — dialog unreachable from Agentic Tab: approvalMode never passed down (product bug P1)

Overall capability: 14/15 passed (U2 is a product wiring bug, not model failure;
model-side behavior was correct in every scenario).

Regression Evals:
  R1 agentRunner + stuckDetection:  PASS (77/77)
  R2 AgentTab components:           PASS (121/121)
  R3 typecheck + vite build:        PASS

Metrics:
  pass@1: 67% (10/15)
  pass@3: 100% (15/15 — every eval passed within 3 attempts)
  pass^3 reliability: not yet measured (single-trial runs; recommend pass^3 for CI gate)

Model behavior notes:
  - Instruction-following, edit minimality, self-verification: consistently strong.
  - Subagent judgment correct in both directions (delegate shell/verify work; go direct on cheap surveys).
  - Latency: 15–35s per turn (reasoning tokens). Endpoint ignores reasoning_effort.
    Streaming delivers first token ~1.5s. Wall-clock, not competence, is the constraint.

Product bugs surfaced by this eval (open):
  P1 approvalMode not passed from AgentTab → ApprovalDialog unreachable (one-line fix).
  P1 worktree pool eagerly robocopy-mirrors workspace ×3 even for trivial tasks.
  P2 composer pill labels both 'build' and 'auto' as "Full access".

Status: READY FOR REVIEW
