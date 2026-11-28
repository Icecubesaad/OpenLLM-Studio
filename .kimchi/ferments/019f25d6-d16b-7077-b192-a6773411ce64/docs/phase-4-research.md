# Phase 4 Research: Autonomous Planning Patterns for Coding Agents
> Date: 2026-07-03  
> Scope: ReAct, Plan-and-Execute, Reflection, hierarchical planning, plan repair, verification-driven replanning, and plan/build/auto mode UX for a TypeScript + React + Tauri coding agent.
## 1. ReAct, Plan-and-Execute, and Reflection trade-offs
**ReAct** interleaves reasoning traces with tool actions (Yao et al., 2022). It works well for short, tool-heavy tasks. On multi-file coding tasks it is myopic and can drift because it never commits to a global plan.
**Plan-and-Execute** separates planning from execution (Wang et al., 2023; LangChain). The LLM first emits a structured plan, then an executor carries out each step. This reduces drift on long tasks and makes the agent’s intent inspectable. The trade-off is higher initial latency and the need for plan repair when assumptions fail.
**Reflection / Reflexion** adds a self-evaluation step after an attempt (Shinn et al., 2023). The agent compares the result against the goal, writes a critique, and stores the critique in memory. On the next attempt, that memory guides better plans. Reflection is most useful when verification is cheap and retries are expected.
Practical coding agents should combine these: ReAct for quick, low-risk micro-tasks; Plan-and-Execute for multi-step features; Reflection for test-failure-driven improvement.
## 2. Hierarchical task planning and plan repair
Hierarchical planning decomposes a user request into nested subtasks. A root planner emits milestones; sub-planners expand each into concrete edits and tool calls. This mirrors HTN/Tree-of-Thoughts planning and keeps context focused.
Plan repair is triggered when a step fails or its precondition is not met. A lightweight repair strategy is:
1. Mark the failed step and record the error.
2. Re-plan from the failed step forward, reusing completed steps where possible.
3. If the plan becomes invalid more than a set number of times, escalate to the user.
State should be explicit: a plan tree with status fields (`pending`, `running`, `done`, `failed`) lets the UI show progress and lets the repair logic operate deterministically.
## 3. Verification-driven replanning
For coding agents, verification is the cheapest source of ground truth. After every editing pass, run:
- Type check (`tsc --noEmit`)
- Linter / formatter
- Unit / integration tests for touched modules
- Static analysis or build step
If verification fails, the agent should treat the failure as an observation and replan. The loop is:
```
plan → execute edits → verify → (success → done | failure → reflect → replan)
```
This is the core of Reflexion adapted to software engineering. It requires a deterministic verification harness in Tauri (e.g., invoking `npm`, `cargo`, or `pnpm` via shell commands) and clear failure serialization back to the LLM.
## 4. Plan / Build / Auto mode UX
Anthropic’s guidance on effective agents distinguishes *workflows* (predetermined code paths) from *agents* (LLM-directed loops) and recommends choosing the simplest pattern that can solve the task (Anthropic, “Building Effective Agents”, 2024). That maps naturally to three UX modes:
- **Plan mode** — Agent emits a plan and pauses for user approval before any file change. Best for risky refactors.
- **Build mode** — Agent executes a pre-approved plan step-by-step. It only stops on verification failures or explicit user interrupts.
- **Auto mode** — Agent runs a ReAct-style loop, planning and acting continuously. Best for exploratory tasks.
Mode should be a top-level setting in the React UI, passed into the Tauri command that runs the agent. The same underlying state machine can support all three by changing only the approval gate.
## 5. Lightweight planner implementation recommendations
Given the current single-turn tool loop, the lowest-friction evolution is a small planner layer in TypeScript:
1. **Plan schema** — Define a JSON plan format: `{ goal, steps: [{ id, tool, args, depends_on, verify }] }`. Use Zod/JSON Schema for structured output.
2. **State machine** — Use a minimal state machine in Tauri or React: `idle`, `planning`, `executing`, `verifying`, `repairing`, `done`, `awaiting_user`.
3. **Executor** — Feed the existing tool loop one plan step at a time and append completed steps to a compact trace.
4. **Verifier harness** — Shell out to project tooling and surface concise failure summaries.
5. **Local-LLM friendly planner** — Use few-shot examples, keep the schema small, allow partial plans, and fall back to a single ReAct turn on parse failure.
6. **Streaming UI** — Stream plan events to React so users can watch, pause, or switch modes.
## Sources
- Anthropic, “Building Effective Agents”, Dec 2024 — https://www.anthropic.com/engineering/building-effective-agents (workflow vs. agent distinction; prefer simple patterns).
- Yao et al., “ReAct: Synergizing Reasoning and Acting in Language Models”, arXiv:2210.03629, 2022 — https://arxiv.org/abs/2210.03629 (interleaved reasoning and tool use).
- Wang et al., “Plan-and-Solve Prompting: Improving Zero-Shot Chain-of-Thought Reasoning by Large Language Models”, arXiv:2305.04091, 2023 — https://arxiv.org/abs/2305.04091 (plan-then-execute motivation).
- Shinn et al., “Reflexion: Self-Reflective Agents with Verbal Reinforcement Learning”, arXiv:2303.11366, 2023 — https://arxiv.org/abs/2303.11366 (reflection and memory of failures).
- LangGraph, “Reflection” tutorial — https://langchain-ai.github.io/langgraph/tutorials/reflection/reflection/ (reflection loop implementation).