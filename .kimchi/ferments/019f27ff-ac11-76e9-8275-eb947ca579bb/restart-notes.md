# Restart Notes: Production-Grade Agent Parity

**Restarted:** 2026-07-05
**Goal:** Verify each phase deliverable is actually present and correctly wired, and replace proxy-level verification with concrete end-to-end tests.

## Initial State

- `src-tauri` restored from commit `a707bee` and staged.
- TypeScript implementation files in `src/lib/coding` exist.
- `node ./node_modules/typescript/bin/tsc --noEmit` exits 0.
- Focused vitest tests pass: codeGraph, memory, modelRouter, verification, permissions, agentRunner, mcpManager (60 pass, 0 fail).
- Eval tasks and MCP smoke tests pass (11 + 12 tests).

## Phase-by-Phase Audit

### Phase 1: Code graph + hybrid index + atomic edits

- CodeGraph: implemented in `src/lib/coding/codeGraph.ts`, wired in `toolExecutor.ts`.
- HybridIndex: implemented in `src/lib/coding/hybridIndex.ts`, wired in `toolExecutor.ts` via `search_codebase`.
- ChangeTransaction: implemented in `src/lib/coding/changeTransaction.ts`.
- **Gap:** no unit tests for `HybridIndex` or `ChangeTransaction`.

### Phase 2: Safety + approval + sandbox

- Sandbox: implemented in `src/lib/coding/sandbox.ts`.
- Safety: implemented in `src/lib/coding/safety.ts`.
- Approval: `ApprovalDialog.tsx` and permission tiers exist.
- **Gap:** no unit tests for `Sandbox` or `Safety`.

### Phase 3: Hierarchical planning + verify-fix loop

- Planner: `planner.ts` has hierarchical plan structures and `executeHierarchicalPlan`.
- Verifier: `verifier.ts` runs typecheck/lint/tests.
- Verify-fix loop: `verifyFixLoop.ts` implements iteration, loop detection, fix callback.
- **Gap:** no tests for hierarchical planner or verify-fix loop.

### Phase 4: MCP ecosystem depth + testing

- MCP manager tests: `mcpManager.test.ts`.
- Inspector smoke tests: `scripts/mcp-smoke.test.ts` passes.
- Schema snapshot: `scripts/mcp-schema-snapshot.test.ts` passes.
- Rust in-memory transport tests: present in staged `src-tauri/src/mcp/manager.rs`.

### Phase 5: Memory + model routing

- MemoryStore: `src/lib/coding/memoryStore.ts`, wired in `toolExecutor.ts`.
- ModelRouter: `src/lib/coding/modelRouter.ts`, tests pass.

### Phase 6: Eval harness + quality flywheel

- Eval harness: `evals/harness.ts`.
- Regression suite: `evals/regression.test.ts` passes.
- **Gap:** eval tasks do not cover hybrid index, sandbox redaction, change transaction, or verify-fix loop end-to-end.

## Completed

1. Added `src/lib/coding/sandbox.test.ts` with 13 concrete command-classification tests.
2. Fixed a real path-traversal gap in `src/lib/coding/sandbox.ts`: `isInsideWorkspace` now normalizes paths and resolves `..` segments.
3. TypeScript check still passes.
4. Existing focused test suite still passes.

## Remaining

1. Add `src/lib/coding/safety.test.ts` for secret redaction and AGENTS.md trust-boundary checks.
2. Add `src/lib/coding/verifyFixLoop.test.ts` for iteration, fix callback, and loop-detection behavior.
3. Extend `src/lib/coding/planner.test.ts` with hierarchical plan and verification-function tests.
4. Add `src/lib/coding/changeTransaction.test.ts` for prepare/commit/rollback atomicity.
5. Add `src/lib/coding/hybridIndex.test.ts` for RRF fusion, graph/git signals, and reranker fallback.
6. Add eval tasks for sandbox redaction, verify-fix loop, change transaction, and hybrid index.
7. Update ferment JSON status/grade with concrete verification results.
