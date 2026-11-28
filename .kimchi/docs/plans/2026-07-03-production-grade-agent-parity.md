# Production-Grade Agent Parity Plan

**Date:** 2026-07-03  
**Research horizon:** July 2026  
**Goal:** Close the remaining capability, reliability, and safety gaps between OpenLLM Studio and frontier agents (Claude Code, Codex CLI, Cursor, Aider).

## Executive Summary

Phase B built the *scaffolding* for parity. This plan defines the work needed to make that scaffolding *production-grade*: deep code understanding via AST/code graphs, a hybrid vector+graph codebase index, atomic multi-file edits, real safety/approval/sandbox layers, hierarchical planning with verification-first loops, MCP integration smoke-testing, long-term memory, model routing, and a continuous evaluation flywheel. The plan is research-backed using July 2026 sources.

## 1. Deep Code Understanding

### Current frontier practice
Frontier agents do not rely on keyword search. They parse the repository into an Abstract Syntax Tree (AST) and build typed code graphs (symbols, call graphs, imports, inheritance). Tree-sitter is the de-facto standard for language-agnostic parsing; SCIP (Sourcegraph) is the most mature semantic protocol for cross-repo symbol intelligence [1][2][3].

Key capabilities:
- Go-to-definition and find-references across files.
- Call-graph traversal to answer "what breaks if I change X?"
- Type hierarchies and interface implementations.
- Dependency blast-radius analysis.

### Recommended implementation
- Add a `CodeGraph` service backed by Tree-sitter and/or SCIP.
- Expose tools: `find_symbol`, `get_callers`, `get_callees`, `get_implementations`, `blast_radius`.
- Integrate with the existing LSP server if available; otherwise use Tree-sitter for local parsing.
- Cache graph snapshots and incrementally update on file changes.

### Verification
- Run `get_callers` on a known function and confirm all call sites are returned.
- Run `blast_radius` on a core utility and verify the returned file set matches manual inspection.
- TypeScript build passes after additions.

---

## 2. Production-Grade Codebase Index

### Current frontier practice
A production index combines dense vector search, sparse BM25, graph traversal, and reranking. Reciprocal Rank Fusion (RRF) of BM25 and dense vectors is common; git trajectory signals (churn, authorship, bug-fix rates) and cross-encoder rerankers further improve ranking [4][5][6].

Key patterns:
- Hybrid retrieval: dense embeddings + BM25 + graph edges.
- Reranking: cross-encoder or learned reranker on the top-k candidates.
- Incremental indexing on save.
- Git-aware metadata for "hotspot" and ownership ranking.

### Recommended implementation
- Replace the current keyword/BM25 fallback with a `HybridIndex`.
- Add an optional embedding provider (BYOK: OpenAI, Cohere, Voyage, Ollama).
- Add a cross-encoder reranker stage (local or BYOK).
- Persist the index in SQLite/Qdrant/pgvector and update incrementally.
- Add trajectory reranking signals from git history.

### Verification
- Index the repo and run natural-language queries; top-5 results must include the expected file.
- Reranker must improve NDCG@5 over BM25-only baseline on a small labeled set.
- Index update after a file save returns updated results in <1 s.

---

## 3. MCP Ecosystem Depth & Testing

### Current frontier practice
MCP servers need a testing pyramid: unit tests on handlers, in-process integration tests, CLI smoke tests, and schema snapshots in CI. The MCP Inspector is the canonical interactive and CLI validation tool [7][8][9]. Production servers also require conformance testing for protocol versions, parallel execution, and lifecycle handling.

Key patterns:
- In-memory transport tests (sub-second).
- CLI smoke test with `npx @modelcontextprotocol/inspector --cli`.
- Schema snapshot tests to catch silent breaking changes.
- Health/tool-discovery tests.

### Recommended implementation
- Add MCP server install/start smoke tests for every marketplace entry.
- Add integration tests for the MCP manager using an in-memory transport.
- Add CI checks that run MCP Inspector CLI against bundled servers.
- Add tool schema snapshots and assert no drift.

### Verification
- `npm run test:mcp` passes.
- Inspector CLI smoke test for `playwright-mcp`, `fetch-mcp`, and `github-mcp` lists tools successfully.
- Schema snapshot diff is empty on every PR.

---

## 4. Evaluation & Benchmarks

### Current frontier practice
Production agent teams run SWE-bench, SWE-bench Pro, SWE Atlas, HumanEval, and custom task suites. SWE-Bench Pro captures long-horizon enterprise tasks; SWE Atlas covers Q&A, test writing, and refactoring beyond bug-fixing [10][11][12].

Key patterns:
- Automated harness that sends a repo+issue to the agent, collects the patch, and runs tests in Docker.
- Pass@1 metric over a curated subset.
- Regression suite of previously solved tasks.
- LLM-as-a-judge with human spot-checks for code quality.

### Recommended implementation
- Add an `evals/` directory with a harness for SWE-bench Lite and a custom OpenLLM task set.
- Add a GitHub Actions workflow that runs the eval harness on PRs.
- Track Pass@1, cost, and wall-clock time per task.
- Add golden-file/snapshot tests for tool schemas and prompt templates.

### Verification
- Eval harness runs end-to-end on at least 5 sample tasks.
- CI workflow passes and posts a summary comment.
- Regression suite prevents re-introducing known failures.

---

## 5. Hierarchical Planning & Verification-First Loops

### Current frontier practice
Effective agents decompose tasks into sub-tasks with explicit acceptance criteria (verification functions). VER-IMAP and verification-first planning show that planner-generated VFs improve robustness, especially when smaller models act as verifiers [13][14].

Key patterns:
- Hierarchical plans with dependency graphs.
- Each sub-task has programmatic or LLM-based verification functions.
- Replan on verification failure, not just on tool errors.
- Bounded repair loops with max iterations.

### Recommended implementation
- Extend `planner.ts` to emit hierarchical plans with dependencies and VFs.
- Add a `Verifier` service that runs tests, lint, typecheck, or custom assertions.
- Implement a closed loop: plan → execute → verify → fix/replan → ship.
- Add explicit convergence criteria (e.g., max retries, no-op detection).

### Verification
- Planner emits a dependency graph for a multi-step task.
- A task that introduces a deliberate bug is detected by the verifier and triggers a fix/replan cycle.
- Unit tests cover happy path, failure detection, and replanning.

---

## 6. Safety, Approval & Sandbox

### Current frontier practice
Frontier agents use layered defenses: sandboxed workspace writes by default, auto-review by a separate agent for boundary-crossing actions, secret redaction, prompt-injection controls, and AGENTS.md trust boundaries [15][16][17].

Key patterns:
- Default sandbox mode: workspace-write only, network off.
- Pre-tool-use hooks block dangerous commands and unallowlisted MCP connections.
- Post-tool-use hooks redact secrets and detect lockfile mutations.
- Auto-review agent for escalation requests.
- Prompt-injection labeling (trusted/untrusted) and information-flow policies.

### Recommended implementation
- Implement a sandbox layer using `sandbox-exec`/seccomp/Docker for shell commands.
- Add tiered approval UI: read, workspace-write, network, shell-dangerous, MCP-mutating.
- Add secret redaction before tool args enter logs or prompts.
- Add an `AGENTS.md` parser that enforces trust boundaries and anti-injection directives.
- Add an auto-review agent for high-risk escalations.

### Verification
- A synthetic prompt-injection test is blocked.
- A synthetic secret in a file is redacted before reaching the LLM context.
- Dangerous shell commands (`rm -rf /`, `DROP TABLE`) trigger approval or block.

---

## 7. Atomic Multi-File Editing

### Current frontier practice
Agents apply multi-file changes transactionally: prepare all outputs, validate preconditions, commit atomically, and roll back on failure. Mandu and aicore use begin/commit/rollback transactions; Atomic and Writ use CRDT/patch-theory for multi-agent convergence [18][19][20].

Key patterns:
- Two-phase apply: prepare staged temp outputs, then commit or rollback.
- Precondition checks that source files have not changed mid-apply.
- Content-addressed snapshots for rollback and attribution.

### Recommended implementation
- Replace per-file writes with a `ChangeTransaction` class.
- Stage all edits in temp files, run validation (tsc/tests), then commit atomically.
- Extend `checkpoint.ts` to support multi-file restore and per-session attribution.
- Add conflict detection when files change between read and write.

### Verification
- A multi-file change where step 3 fails leaves zero files modified.
- A concurrent file modification is detected and aborts the transaction.
- Rollback restores the exact pre-edit state.

---

## 8. Long-Term Memory & Personalization

### Current frontier practice
Agents remember user preferences, project conventions, and cross-session context using knowledge graphs, vector stores, and structured memory extraction. AgentKG, Membread, and agent-memory combine SQLite, LanceDB, graph traversal, and LLM-based extraction [21][22][23].

Key patterns:
- Per-repo conversation graph + global user profile.
- LLM-powered extraction of facts, preferences, and decisions with confidence scores.
- Hybrid retrieval: semantic seeding + graph expansion.
- Contradiction resolution and decay/forgetting policies.

### Recommended implementation
- Add a `MemoryStore` with per-repo graph and global profile.
- Expose tools: `memory_recall`, `memory_store`, `memory_forget`.
- Auto-extract user preferences from commands ("always use X", "I prefer Y").
- Use the memory graph to seed context in new sessions.

### Verification
- A stored preference is recalled in a new session.
- Contradicting preferences are flagged for resolution.
- Memory query returns relevant context in <200 ms.

---

## 9. Model Routing & Cost Optimization

### Current frontier practice
Production systems route requests across providers based on capability, cost, latency, and quality. agent-router and llm-router use qualification → scoring → fallback chains with circuit breakers and telemetry [24][25][26].

Key patterns:
- Capability-aware routing (code, reasoning, vision, long-context).
- Optimization profiles: quality, cost, latency, balanced.
- Fallback chains with cross-provider diversity and circuit breakers.
- Real-time cost and latency telemetry.

### Recommended implementation
- Add a `ModelRouter` with provider registry and routing strategies.
- Support Anthropic, OpenAI, Google, Groq, Fireworks, Ollama, and local models.
- Add cost-tracking per request/session and budget enforcement.
- Expose routing telemetry in the UI.

### Verification
- A coding task routes to a strong code model; a summarization task routes to a cheaper model.
- Provider failure triggers fallback within one retry.
- Cost telemetry matches actual API billing within 5%.

---

## 10. Test-Driven Autonomous Loops

### Current frontier practice
The best autonomous agents run a test-verify-fix loop with deterministic predicates. Prax, PILOT, and Evolve Loop enforce phases like Calibrate → Build → Audit → Ship, and only commit when checks pass [27][28][29].

Key patterns:
- Verification-first: run tests/lint/typecheck after every edit.
- Self-correction: analyze failures and edit until checks pass or max iterations reached.
- Quality gates prevent commits unless all checks are green.
- Failure classification and durable lesson extraction.

### Recommended implementation
- Wire the existing `testRunner.ts` into a `VerifyFixLoop`.
- After each tool batch, run tsc + lint + tests and feed failures back to the agent.
- Add iteration caps, loop detection, and convergence hints.
- Add a `/pilot`-style command palette for loops like `/fix-tests`, `/refactor`, `/docs`.

### Verification
- A deliberately broken test is detected, fixed, and the suite passes within the iteration cap.
- A non-converging loop is detected and escalated to the user.
- TypeScript build passes and unit tests cover loop logic.

---

## Roadmap

| Phase | Focus | Key Deliverables | Verification |
|-------|-------|------------------|--------------|
| 1 | Code graph + index | Tree-sitter graph, hybrid index, reranker, atomic edit transaction | Graph queries pass; index NDCG@5 improves; transaction rollback works |
| 2 | Safety + sandbox | Sandboxed shell, approval UI, secret redaction, AGENTS.md enforcement | Injection/secret tests blocked; dangerous commands gated |
| 3 | Planning + autonomy | Hierarchical planner, verification functions, verify-fix loop | Planner emits dependency graph; bug detected and fixed |
| 4 | MCP + integrations | Smoke tests, schema snapshots, browser/docs/CI servers exercised | Inspector CLI passes; MCP manager tests pass |
| 5 | Memory + routing | Memory graph, model router, cost telemetry | Memory recall works; routing fallback works |
| 6 | Eval + quality flywheel | SWE-bench harness, regression suite, failure telemetry | Eval harness runs; regression suite prevents known failures |

## Constraints & Risks

- **Cargo/Rust toolchain is unavailable** in this environment; Rust changes must be validated by inspection and TypeScript integration checks.
- **Heavy dependencies** (e.g., Docker, Tree-sitter native modules) require justification and should be gated behind feature flags where possible.
- **Test suite has 59 pre-existing failures**; fix the test harness or isolate new tests before relying on `npm run test` as a green gate.
- **Security work** should be reviewed by a security-minded reviewer before shipping; do not rely solely on automated tests.

## Success Criteria

1. `node ./node_modules/typescript/bin/tsc --noEmit` exits 0.
2. Code-graph tools return correct symbol relationships for the repo.
3. Hybrid index outperforms BM25-only on a labeled query set.
4. MCP marketplace entries pass Inspector CLI smoke tests.
5. Eval harness runs at least 5 sample tasks end-to-end.
6. Sandbox blocks a synthetic prompt-injection and secret-exfiltration attempt.
7. Atomic edit transaction rolls back cleanly on failure.
8. Model router falls back on provider failure.
9. Verify-fix loop fixes a deliberately broken test.
10. No new pre-existing test failures are introduced.

## References

1. [AI Coding Assistants for Large Codebases: Architecture, Evaluation, and Best Practices (2026)](https://blog.kilo.ai/p/ai-coding-assistants-for-large-codebases)
2. [Structural Context Using AST Parsing — Bitloops](https://bitloops.com/resources/context-engineering/structural-context-using-ast-parsing)
3. [Codebase Intelligence: How AI Agents Navigate Large Repositories — Zylos Research](https://zylos.ai/research/2026-04-19-codebase-intelligence-repository-understanding-ai-agents/)
4. [Persistent Codebase Memory for Coding Agents — Cognee](https://www.cognee.ai/blog/guides/ai-coding-agent-persistent-codebase-memory)
5. [TeaWrecks-MCP: semantic codebase analysis with git trajectory reranking](https://github.com/naborka/TeaWrecks-MCP)
6. [Vortex: Codebase Intelligence & GraphRAG engine](https://github.com/sakshamkamra33/vortex-codebase-intelligence)
7. [MCP Server Testing: The Complete Guide with MCP Inspector in 2026](https://qaskills.sh/blog/mcp-server-testing-guide-2026)
8. [MCP Server Testing Frameworks — Codex Knowledge Base](https://codex.danielvaughan.com/2026/05/30/mcp-server-testing-frameworks-unit-integration-conformance-validation/)
9. [MCP Server Testing and Debugging Guide — hidekazu-konishi.com](https://hidekazu-konishi.com/entry/mcp_server_testing_and_debugging_guide.html)
10. [SWE-Bench Pro — Scale Labs](https://labs.scale.com/papers/swe_bench_pro)
11. [SWE Atlas — Scale Labs](https://labs.scale.com/papers/sweatlas)
12. [SWE-bench on GitHub](https://github.com/Frame17/SWE-bench)
13. [Verification-Aware Planning for Multi-Agent Systems (VER-IMAP)](https://doi.org/10.18653/v1/2026.eacl-long.353)
14. [Guardian Angels: Verification-First LLM Planning — OpenReview](https://openreview.net/forum?id=RXaA2n1BUJ)
15. [Auto-review of agent actions — OpenAI](https://alignment.openai.com/auto-review)
16. [Well-Architected Security for Coding Agents — Codex Knowledge Base](https://codex.danielvaughan.com/2026/06/18/well-architected-security-coding-agents-codex-cli-unified-threat-landscape-defence-architecture/)
17. [FIDES — Microsoft Agent Framework](https://devblogs.microsoft.com/agent-framework/fides/)
18. [Mandu Transactions](https://mandujs.com/docs/architect/transaction)
19. [aicore atomic patch issue #378](https://github.com/keaz/aicore/issues/378)
20. [Atomic: patch theory for AI agents](http://github.com/atomicdotdev/atomic)
21. [AgentKG — persistent knowledge graph memory](https://github.com/Flux-Frontiers/agent_kg)
22. [Membread — bi-temporal knowledge graph memory](https://github.com/G-SaiVishwas/membread)
23. [agent-memory — long-term memory layer](https://github.com/reaatech/agent-memory)
24. [agent-router — LLM routing with fallback chains](https://github.com/mizcausevic-dev/agent-router)
25. [LLM router architecture best practices 2026 — Redis](https://redis.io/blog/llm-router-architecture-best-practices/)
26. [llm-router — cost/latency/judgment-based router](https://github.com/reaatech/llm-router)
27. [Prax Agent — test-verify-fix loops](https://github.com/Bootstrappable/prax-agent)
28. [PILOT — Claude Code plugin for autonomous loops](https://github.com/crisner1978/pilot)
29. [Evolve Loop — autonomous improvement cycles](https://github.com/mickeyyaya/evolve-loop)
