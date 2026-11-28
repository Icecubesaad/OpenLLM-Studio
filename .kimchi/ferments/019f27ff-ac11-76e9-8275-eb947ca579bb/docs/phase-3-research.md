# Phase 3 Research Note: Hierarchical Planning + Verify-Fix Loops

**Date:** 2026-07-03  
**Horizon:** July 2026  
**Scope:** Verification-first planning and test-driven autonomous loops for AI coding agents.

## 1. Why Hierarchical Planning?

Flat plans break down for multi-step tasks because they treat every step as independent. Frontier agents decompose tasks into a tree or DAG where:

- Sub-tasks have explicit dependencies.
- Each sub-task carries a verification function (VF) that defines "done".
- The executor can run independent branches in parallel.
- Failures trigger retries or replanning at the affected subtree.

## 2. Verification-First Planning (VER-IMAP)

The July 2026 VER-IMAP framework formalizes this:

- The planner emits a plan where **every node has acceptance criteria**.
- These criteria are encoded as verification functions (VFs):
  - **Python/programmatic VFs**: deterministic assertions on output type, format, or correctness.
  - **LLM-based VFs**: judge whether model output satisfies the intent.
- Verifiers evaluate only their local node, offloading global reasoning to the planner.
- Smaller models can act as verifiers because the VF is concrete.

### Key takeaways for OpenLLM
- Replace flat step arrays with hierarchical `PlanNode` objects.
- Add `verificationFunctions` to each node.
- After executing a node, run its VFs before marking it complete.
- On VF failure, retry the node once, then replan the remaining subtree.

## 3. Test-Driven Autonomous Loops

PILOT, Prax, and Evolve Loop share a common shape:

1. **Plan** — emit tasks with acceptance criteria.
2. **Execute** — run the next ready task.
3. **Verify** — run tests, lint, typecheck, or custom predicates.
4. **Fix** — if verification fails, diagnose and edit.
5. **Ship** — only commit when all checks pass.
6. **Learn** — extract durable lessons from failures.

The loop must know:
- When it is **done** (all VFs pass).
- When to **stop** (max iterations, no progress, human escalation).
- How to **detect loops** (same error twice, same edit twice).

## 4. Recommended Architecture

```
Plan
├── rootGoal: string
├── nodes: PlanNode[]
│   ├── id, description, dependencies, status
│   ├── verificationFunctions: VF[]
│   └── children: PlanNode[] (for hierarchical decomposition)

Verifier
├── runTests()
├── runLint()
├── runTypecheck()
└── runCustomVF(vf)

VerifyFixLoop
├── executePlan(plan)
├── verifyStep(node)
├── fixStep(node, failure)
├── replan(plan, failures)
└── converge or escalate
```

## 5. Verification Function Types

| Type | Use case | Example |
|------|----------|---------|
| `typecheck` | TypeScript compiles | `tsc --noEmit` passes |
| `test` | Unit/e2e tests pass | `npm test -- filter` passes |
| `lint` | No lint errors | `eslint` clean |
| `file_exists` | Output artifact exists | `src/foo.ts` exists |
| `contains` | Output contains expected text | test file contains `it('works')` |
| `custom` | Arbitrary predicate | function returns true |

## 6. Loop Safety

- **Iteration cap** (e.g., 10) to avoid infinite loops.
- **Progress detection** — abort if the same error repeats or no files change between iterations.
- **Human escalation** — when verification fails after max retries.
- **Atomic rollback** — use ChangeTransaction to undo failed fix attempts.

## 7. Tooling & References

- VER-IMAP: https://doi.org/10.18653/v1/2026.eacl-long.353
- Guardian Angels verification-first planning: https://openreview.net/forum?id=RXaA2n1BUJ
- Prax agent test-verify-fix loop: https://github.com/Bootstrappable/prax-agent
- PILOT Claude Code plugin: https://github.com/crisner1978/pilot
- Evolve Loop autonomous improvement: https://github.com/mickeyyaya/evolve-loop
- Verdent guide on coding-agent loops: https://www.verdent.ai/guides/tutorial/build-coding-agent-loop

## 8. Recommendations for OpenLLM Phase 3

1. Extend `planner.ts` to emit hierarchical `PlanNode` trees with dependencies and VFs.
2. Add `verifier.ts` with `runTests`, `runLint`, `runTypecheck`, and `runCustomVF`.
3. Wire the verify-fix loop into AgentChatPanel build/auto modes.
4. Use ChangeTransaction for atomic rollback between loop iterations.
5. Add convergence guards: iteration cap, repeated-error detection, and human escalation.
