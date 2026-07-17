# Phase 6 Research Note: Eval Harness + Quality Flywheel

**Date:** 2026-07-03  
**Horizon:** July 2026  
**Scope:** End-to-end evaluation harness (gap 4), regression suites, golden snapshots, and continuous quality flywheel.

## 1. Why Eval Harnesses Matter

By mid-2026, frontier agents are benchmarked continuously rather than manually. A production eval harness lets teams:

- Catch regressions before shipping.
- Compare model/provider versions objectively.
- Validate new tools (memory, model routing, MCP, planning) in realistic tasks.
- Build a feedback loop between failures and prompt/tool improvements.

## 2. Standard Benchmarks

The canonical benchmarks are:

- **SWE-bench** — real GitHub issues turned into unit-testable coding tasks.
- **SWE-bench Verified/Lite** — filtered subsets for faster iteration.
- **HumanEval / MBPP** — function-level code generation.
- **AgentBench / WebArena** — multi-step agent tasks.
- **Internal task suites** — project-specific regression tasks.

For OpenLLM, a lightweight internal harness is the right starting point: it does not require cloning SWE-bench infrastructure but follows the same task/expectation/score pattern.

## 3. Eval Task Anatomy

A task definition contains:

```ts
interface EvalTask {
  id: string;
  description: string;
  initialRepoState?: string; // git ref or fixture dir
  prompt: string;
  expectations: Expectation[];
  maxTurns: number;
  hidden?: boolean;
}

type Expectation =
  | { type: 'file_contains'; path: string; content: string }
  | { type: 'test_passes'; command: string }
  | { type: 'typescript_no_errors' }
  | { type: 'tool_called'; tool: string }
  | { type: 'output_contains'; text: string };
```

The harness runs each task inside a temporary workspace, invokes the agent loop, and checks expectations.

## 4. Quality Flywheel Components

1. **Golden snapshots** — committed expected outputs for tool schemas, prompts, and key tool calls.
2. **Regression suite** — previously failing tasks that must now pass.
3. **Cost/latency dashboard** — aggregated telemetry from the model router.
4. **Drift detection** — compare current outputs to snapshots; fail CI on unexpected changes.
5. **Periodic replay** — re-run the harness nightly against main.

## 5. Minimal Eval Harness for OpenLLM

```
evals/
├── tasks/
│   ├── add-greeting.test.ts
│   ├── fix-typo.test.ts
│   ├── refactor-function.test.ts
│   ├── add-memory-preference.test.ts
│   └── route-on-failure.test.ts
├── harness.ts
└── README.md
```

`harness.ts` provides:
- `runEvalTask(task)` — sets up workspace, runs agent, checks expectations.
- `runEvalSuite(tasks)` — runs all tasks and prints a report.
- Snapshot helpers for prompts/tool schemas.

Because the full agent loop requires a model API, the harness uses a mock LLM driver for deterministic unit tests and a real-model mode for integration tests.

## 6. Regression Suite

A regression suite is simply a set of eval tasks that encode known past failures:

- Sandbox blocking a dangerous command.
- Atomic rollback on failed batch_patch.
- Memory recall across sessions.
- Model router fallback on provider failure.

Each regression task must now pass.

## 7. Golden Snapshots

Golden snapshots protect against silent prompt/tool schema drift:

- Snapshot `getToolDefinitionsForPrompt()` output.
- Snapshot plan mode tool allowlist.
- Snapshot hierarchical plan JSON shape.
- Snapshot MCP marketplace schema for bundled entries.

Run `tsx scripts/update-snapshots.ts --update` to refresh them after deliberate changes.

## 8. Recommended Metrics

- Pass rate (% of tasks passing all expectations).
- Average turns per task.
- Cost per task (from model router telemetry).
- Latency per task.
- Regression count (tasks that passed before but fail now).

## 9. Implementation Gotchas

- Tests must be isolated: use a temp directory per task and clean up after.
- Deterministic mock driver is essential for CI without API keys.
- Snapshot diffs should be human-readable (text, not binary).
- Real-model evals should be optional and run on schedule, not every commit.

## 10. References

- SWE-bench: https://www.swebench.com/
- SWE-bench Verified: https://www.anthropic.com/research/swe-bench-verified
- AgentBench: https://agentbench.com/
- OpenAI evals framework: https://github.com/openai/evals
- Aider benchmark leaderboard: https://aider.chat/docs/leaderboards/
