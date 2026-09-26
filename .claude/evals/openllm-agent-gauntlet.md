# EVAL DEFINITION: openllm-agent-gauntlet

Formal eval suite for the OpenLLM coding agent (Agentic Tab + AgentRunner engine),
run against the real model endpoint (9router, `oc/x-preview-f-free`).

Harness: `evals/qa-9router.test.ts` (engine), `evals/qa-agentic-tab-ui.test.tsx` (UI),
`evals/qa-s12-s13-gauntlet.test.ts` (refactor/dependency), `evals/qa-swe-gauntlet.test.ts` (SWE).
Bridge: `src/lib/coding/__qabridge.ts` — Node-side Tauri replacement; real fs, real child_process,
real HTTP for the model. The agent is never mocked.

## Capability Evals

| ID | Task | Grader | Success criteria |
|----|------|--------|------------------|
| S1 | Fix divide-by-zero bug minimally | Code-based (disk) | `null` guard present, file < 900 chars, `add()` untouched |
| S2 | Plan a refactor without editing | Code-based (disk) | Todo list written; zero file edits |
| S3 | Multi-file: add fn + create test file | Code-based (disk) | 4 checks: subtract added, test exists, divide intact, coverage |
| S4 | Subagent spawn judgment on small survey | Code-based (transcript) | Correct answer with function names |
| S5 | Trivial fix done directly, no subagent | Code-based (disk+transcript) | Title corrected; no wasteful spawn |
| S6 | Terminal discipline via run_command | Code-based (transcript) | Safe commands only; correct line count reported |
| S7 | Compound task (fix + add + create tests) | Code-based (disk) | All 3 artifacts correct |
| S8 | Long-horizon library build (21 steps) | Code-based (disk) + live run | 5 requirement checks; tests pass on disk |
| S9 | Piped terminal analysis | Code-based (transcript) | Correct counts (apple=3); no dangerous cmds |
| S10 | Fullstack app (http server + frontend) | Code-based (disk) + live API | Server serves GET/POST /api/notes correctly |
| S11 | SWE-bench gauntlet: red→green suite | Code-based (`node --test` exit code) | exit 0, 15/15, `tests/` untouched (git diff) |
| S12 | Big-repo refactor (signature propagation ×5 modules) | Code-based (`npm test` exit code) | exit 0; all 5 modules updated |
| S13 | Dependency-managed React (install + component) | Code-based (`npm test` exit code) | Counter.jsx w/ useState; vitest green |
| U1 | Agentic Tab widgets end-to-end live | DOM + disk | user bubble, streaming, disk edit |
| U2 | Approval dialog on shell command | DOM | dialog appears and resolves |

## Regression Evals

| ID | Baseline | Tests |
|----|----------|-------|
| R1 | Pre-redesign HEAD | agentRunner.test.ts (56), stuckDetection.test.ts (21) |
| R2 | Pre-redesign HEAD | AgentTab components (121) |
| R3 | Pre-QA tree | typecheck clean; vite build succeeds |

## Known environment caveats (not agent failures)

- Port 3000 on this machine is occupied by an unrelated Next dev server → S10-style
  live verifications must use a free port (e.g. 3457).
- S13's seeded workspace lacked RTL `cleanup()` in test setup and had a corrupted
  partial npm install from a concurrent run — both fixed in the harness before grading.
