# OpenLLM Studio — Master Audit: Speed, Efficiency, Correctness & Product Strategy
Date: 2026-07-24 · Status: FINAL
Combines: Speed & Efficiency Audit + Product Strategy Spec (2026-07-21) + Subagent Code Audit
Sources: llama.cpp b10098 source, Anthropic docs, opencode source, Aider leaderboard, arxiv papers, Codex AGENTS.md, Claude Code hooks docs, Qwen3-Coder GitHub, deep code audit of agentRunner.ts/toolExecutor.ts/local_runtime.rs/optimization.rs/tools.ts/contextPacker.ts/agentConstants.ts/subagents.ts/agents.ts

═══════════════════════════════════════════════════
PART 0 — MEASURED BASELINE (your agent today)
═══════════════════════════════════════════════════

PER-STEP TOKEN OVERHEAD (measured from source):
  System prompt (SYSTEM_PROMPT):     1,481 tokens  (agentConstants.ts:26-97)
  Tool schemas (44 tools):           9,840 tokens  (tools.ts, measured per-tool)
  Working memory pack (typical):       ~150 tokens  (contextPacker.ts)
  ─────────────────────────────────────────────────
  TOTAL FIXED OVERHEAD/STEP:        ~11,471 tokens

  At 20k context: 57% of budget is FIXED OVERHEAD
  Compaction triggers at step ~10
  39 unused tool schemas/step = 7,800 wasted tokens
  Working memory strip+repush = 11,471 tokens re-prefilled/step
  15-step run: ~172,000 tokens re-prefilled unnecessarily

SUBAGENT OVERHEAD (measured from subagents.ts):
  Each subagent rebuilds tool schemas from CODING_TOOLS (line 362-380)
  Subagent system prompt + parent context seed: ~500-1500 tokens
  Subagent compaction: lossy (loses plan state, verification, todos)
  All subagents serialize on llama-server (-np 1 default)
  No verification gate in subagents (auto-approve all tools, line 559)

═══════════════════════════════════════════════════
PART 1 — SPEED: 9 GAPS (ranked by token savings)
═══════════════════════════════════════════════════

GAP 1: 44 TOOL SCHEMAS EVERY STEP → saves 7,800 tokens/step
  CODE: tools.ts getToolsForModel()
  FIX: Progressive tool disclosure by phase:
    EXPLORE (steps 1-3): 14 tools ≈ 3,200 tokens
    EDIT (steps 4+): 21 tools ≈ 5,400 tokens
    VERIFY: 27 tools ≈ 6,800 tokens
    ON-DEMAND: git_*, checkpoint, memory_*, web*, task, subagent tools
  IMPACT: Pushes compaction from step 10 to step 15+

GAP 2: WORKING MEMORY DESTROYS PREFIX CACHE → saves 11,471 tokens re-prefill/step
  CODE: agentRunner.ts:762-768 (strip+repush every step)
  CODEX RULE: "No history rewrite. Avoid frequent changes that cause cache misses."
  FIX: Frozen prefix. System prompt set ONCE. Working memory update-in-place at END.
    No timestamps/random IDs in prefix. Append-only history.

GAP 3: --cache-reuse 256 NOT IN SPAWN ARGS → enables 30-60% TTFT reduction
  VERIFIED: llama.cpp arg.cpp, env LLAMA_ARG_CACHE_REUSE, default 0 (disabled)
  CODE: local_runtime.rs does NOT pass --cache-reuse
  FIX: args.push("--cache-reuse", "256")

GAP 4: SPECULATIVE DECODING USES REMOVED API → 0 speedup today, should be 10-30%+
  VERIFIED: llama.cpp docs/speculative.md, b10098
  Old --draft system GONE. New: --spec-type [ngram-mod|ngram-cache|ngram-simple|
    ngram-map-k|ngram-map-k4v|draft-simple|draft-eagle3|draft-dflash|draft-mtp]
  --spec-default enables ngram-mod (recommended)
  YOUR CODE: local_runtime.rs:104-110 DRAFT_ALLOWLIST = DEAD API
  FIX: Default ngram-mod (free, ~16MB, shared pool, works on ALL models)
    + EAGLE-3 for Qwen3 (AngelSlim/Qwen3-a3B_eagle3)
    + MTP for MTP-capable models (with --spec-draft-type-k q4_0 -v q4_0)
  KEY FLAGS: --spec-draft-n-max 64, --spec-draft-p-split 0.10

GAP 5: 180ms STAGGER → saves 180ms × N sequential tools
  CODE: agentRunner.ts:1364,1378
  FIX: Delete both lines. 5 minutes.

GAP 6: SERIAL WRITES → 3x slower multi-file edits
  CODE: agentRunner.ts:1063-1379
  FIX: Partition by path. Disjoint paths → parallel (cap 6). Same path → serial.

GAP 7: KV CACHE DEFAULTS TO f16 → should be q8_0 (2x context capacity)
  VERIFIED: arg.cpp -ctk/-ctv, allowed: f32,f16,bf16,q8_0,q4_0,q4_1,iq4_nl,q5_0,q5_1
  CODE: optimization.rs cache_type_k/v: "auto" → f16
  FIX: Default q8_0 for agent workloads

GAP 8: NO PER-REQUEST json_schema → ~5-10% parse failures
  VERIFIED: llama.cpp server README, json_schema field in /completion + /v1/chat/completions
  Backend: json-schema-to-grammar.cpp (built-in). Optional: LLAMA_LLGUIDANCE (guidance-ai)
  NOT xgrammar (mlc-ai, separate library, NOT in llama.cpp)
  CODE: grammarAlwaysOn = false (agentRunner.ts:647), grammar abandoned (local_runtime.rs:426)
  FIX: Per-request response_format json_schema for models without native tool_calls

GAP 9: NO VERIFICATION HARD GATE → can ship broken code
  CODE: agentRunner.ts:1132 (attempt_completion handler)
  FIX: REJECT attempt_completion if runVerificationGate fails. Max 3 cycles → rollback.

═══════════════════════════════════════════════════
PART 2 — SUBAGENT AUDIT (from subagents.ts + agents.ts code)
═══════════════════════════════════════════════════

SUBAGENT ARCHITECTURE (what you have):
  6 agent definitions: build, plan, general, explore, compaction, title
  MAX_SUBAGENT_DEPTH = 5 (matches Claude Code)
  MAX_SUBAGENTS_PER_SESSION = 200
  MAX_PARALLEL_SUBAGENTS = 3
  Per-session model mutex (subagents.ts:38-79)
  Background subagents with polling (check_subagent/list_subagents)
  Live activity registry with EventTarget pub/sub (UI progress)
  Parent context inheritance (files read, searches, plan state, pending edits)
  Loop detection (exact repeat, oscillation, consecutive errors)
  LLM-based compaction (compaction agent) + heuristic fallback
  Sliding-window compaction (turnWindow=10, toolWindow=3)
  AgentDefinition supports: isolation:'worktree', model override, effort level,
    background flag, color, disallowedTools

SUBAGENT GAPS:

SG-1: ALL SUBAGENTS SERIALIZE ON INFERENCE (biggest subagent speed issue)
  CODE: subagents.ts:490 callWithMutex + local_runtime.rs -np 1
  runBatchSubagents gives each subagent a derived session ID (line 764)
    so they don't block each other's MUTEX. But they all hit the same
    llama-server with -np 1. So they serialize at the INFERENCE level.
  FIX: When spawning batch subagents, set -np to match concurrent count.
    llama-server -np 3 --cont-batching -sps 0.10
    Each subagent's requests route to the same slot (cache reuse per subagent).
  IMPACT: 3 parallel subagents: ~3x wall-clock speedup on batch_task.

SG-2: NO VERIFICATION GATE IN SUBAGENTS
  CODE: subagents.ts:559-569 "subagents auto-approve all tools"
  A subagent can write broken code and report "done" via attempt_completion.
  The parent agent gets the summary but NOT the verification result.
  FIX: Run runVerificationGate before subagent reports completion.
    If fails → inject error, force fix (max 2 cycles), then report failure.
  IMPACT: Prevents subagents from shipping broken code to the parent.

SG-3: SUBAGENT COMPACTION LOSES CRITICAL STATE
  CODE: subagents.ts:847-904 compactMessages
  Preserves: first user msg + last 2 tool turns + system messages
  LOSES: plan state, verification results, todo state, decisions made
  The compaction agent prompt says "preserve ALL important details" but
  the heuristic fallback (buildCompactionSummary) only extracts file ops
  and 2-sentence decisions.
  FIX: Structured compaction that explicitly preserves:
    - Current plan/todos
    - Files touched and their state
    - Verification results (pass/fail)
    - Open errors
    - Decisions made
  IMPACT: Prevents subagents from re-doing work after compaction.

SG-4: SUBAGENT TOOL SCHEMAS REBUILT FROM SCRATCH
  CODE: subagents.ts:362-380
  Each subagent filters CODING_TOOLS and rebuilds schema objects.
  Not a speed issue (happens once per subagent) but wastes tokens:
  - general agent: 15 tools ≈ 3,750 tokens
  - explore agent: 9 tools ≈ 2,250 tokens
  These are sent every step of the subagent's loop.
  FIX: Same progressive disclosure as GAP 1, applied per-agent-type.
    Explore agents: read-only tools only (already done via allowedTools).
    General agents: add write tools only after first read step.

SG-5: WORKTREE ISOLATION DECLARED BUT NOT IMPLEMENTED
  CODE: agents.ts:24 isolation?: 'worktree'
  The field exists but no code creates/manages git worktrees.
  All subagents share the same workspace → write conflicts possible.
  FIX: Implement worktree isolation for parallel write subagents:
    git worktree add .openllm/worktrees/<id> -b subagent/<id>
    Subagent runs in worktree. On completion, merge back.
  EFFORT: M (2-3 weeks). Priority: after SG-1 and SG-2.

SG-6: PARENT CONTEXT SEED INFLATES SYSTEM PROMPT
  CODE: subagents.ts:345-347
  Parent context (files read, searches, plan state, pending edits) is
  APPENDED to the system prompt. This makes the system prompt grow
  with parent context, which:
  - Increases prefill for every subagent step
  - Breaks prefix cache if parent context changes between subagent spawns
  FIX: Inject parent context as a separate user message (not system prompt).
    System prompt stays frozen. Parent context is the first user message.
  IMPACT: Better cache reuse across subagent steps.

SG-7: NO MODEL ROUTER FOR SUBAGENTS
  CODE: subagents.ts:332 effectiveModel = modelOverride ?? agentDef.model ?? modelName
  All subagents use the same model as the parent (unless overridden).
  Explore subagents (read-only) don't need a 30B model. A 3-7B model
  is sufficient for "find the function definition" tasks.
  FIX: Default explore subagents to a small model (Qwen3-4B or similar).
    Default general subagents to the parent model.
    Expose as "Subagent Model" in settings.
  IMPACT: 40-60% latency reduction on explore-heavy subagent tasks.

SG-8: SUBAGENT SESSION CAP TOO HIGH
  CODE: agents.ts:132 MAX_SUBAGENTS_PER_SESSION = 200
  Claude Code defaults to much lower. 200 subagents can exhaust context,
  memory, and inference slots.
  FIX: Default to 10-20. Make configurable.

═══════════════════════════════════════════════════
PART 3 — PRODUCT STRATEGY (from 2026-07-21 spec)
═══════════════════════════════════════════════════

P-1: OS-LEVEL SANDBOX (enterprise blocker, effort L)
  Claude Code: Seatbelt (macOS) + bubblewrap (Linux) + domain proxy
  Codex: per-OS confinement + Landlock/seccomp + CODEX_SANDBOX env vars
  YOUR CODE: sandbox.ts is policy-only (no real isolation)
  FIX: sandbox.ts → policy compiler → per-OS backends
    macOS: sandbox-exec profile from permission profile
    Linux: bubblewrap (user-namespace fallback)
    Windows: restricted token + ACLs + firewall rules
  Default: workspace-write. Network off. Approval escalation on violation.

P-2: PERMISSION MODEL UPGRADE (effort S)
  Current: allow/deny/ask, auto-approve default
  FIX: Add modes: plan (read-only), workspace-write (default),
    untrusted (ask everything), never-ask (sandbox only)
  Change default: auto-approve → workspace-write-with-ask
  Add Codex-style granular fs rules (read/write/deny globs)

P-3: HOOKS SYSTEM (effort S, highest leverage)
  Claude Code: PreToolUse/PostToolUse/PostToolBatch/UserPromptSubmit/Stop
  FIX: TS hook API + Rust-enforced built-in hooks
  Unlocks: policy-as-code, MCP governance, eval logging, skills-on-steroids
  PostToolBatch = where verification fires (mirrors Claude Code pattern)

P-4: HEADLESS / SDK / CI (effort M)
  openllm agent -p "task" --json --output-schema --max-steps --resume
  GitHub Action: @openllm review on PRs (runs on company GPU pool)
  JSONL event stream for SDK integration
  Your twist: self-hosted AI code review with zero data egress

P-5: SESSION UX (effort S-M)
  Share links (opencode share pattern)
  Named sessions + resume/fork + session search
  Worktree parallelism (connects to SG-5)

P-6: CONTEXT HONESTY (effort S)
  Visible context meter (used/remaining, per-session)
  Never silently truncate — warn + offer compact
  Agent-grade defaults: ctx ≥ 32k where VRAM allows
  Ollama's #1 complaint is silent truncation. Don't inherit it.

P-7: FLEET BACKGROUND AGENTS (effort L, B2B killer)
  openllm task "migrate tests" --fleet → team host GPU pool
  Triggers: webhook, schedule, chat
  Governance: policy hooks fleet-wide, budgets per seat, ZDR by architecture
  Fuses: inference pool + client + seats + compliance + agent

P-8: WHAT NOT TO BUILD
  Don't chase pi's minimalism (you're a product, not a hacker tool)
  Don't build public plugin marketplace (skills marketplace is enough)
  Don't build cloud tasks (build fleet tasks on team host)
  Don't grow tool surface blindly (prefer hooks/skills over new built-ins)

═══════════════════════════════════════════════════
PART 4 — ADDITIONAL SPEED TECHNIQUES
═══════════════════════════════════════════════════

4.1 ANTHROPIC PROMPT CACHING (cloud models)
  cache_control: {"type": "ephemeral"} on system prompt
  Automatic caching: breakpoint moves forward as conversation grows
  Cache reads: 0.1x base price (90% discount)
  YOUR CODE: tauri.ts does not send cache_control

4.2 SLOT SAVE PATH (warm restart)
  --slot-save-path: persists KV to disk, 37ms restore vs full re-encode

4.3 JINJA CHAT TEMPLATES
  --jinja (default enabled in b10098): 50+ templates, correct tool-call format

4.4 OPENCODE COMPACTION (verified from compaction.ts)
  PRUNE_MINIMUM=20k, PRUNE_PROTECT=40k, TOOL_OUTPUT_MAX=2k chars
  PRUNE_PROTECTED_TOOLS=["skill"], DEFAULT_TAIL_TURNS=2
  preserve_recent_tokens = 25% of usable (2k-8k range)

4.5 STAGED COMPACTION (replace sliding window)
  Tier 1: tool result >3k chars → summary + path to disk
  Tier 2: >60% budget → collapse read/search noise
  Tier 3: >80% budget → structured summary (plan, todos, decisions, errors)
  Tier 4: >95% budget → sliding window (last resort)
  CRITICAL: verification state + plan/todos survive ALL tiers

4.6 WORKING MEMORY DELTA
  Send only what changed since last step. Full pack every 10 steps.

4.7 ASYNC VERIFICATION (PostToolBatch pattern)
  After write/edit → return result immediately. tsc races against next model call.
  If fails before next call → inject error. If passes → silent.

4.8 MODEL ROUTER
  Explore steps: small model (3-7B). Edit/plan steps: primary model.
  Detection: last 3 steps all read-only AND no pending edits → switch to small.

═══════════════════════════════════════════════════
PART 5 — ZERO-DEFECT CORRECTNESS
═══════════════════════════════════════════════════

THE HONEST CLAIM:
  You CANNOT get 0% error rate from an LLM.
  You CAN get 0% UNVERIFIED errors reaching the user.
  The model is a SUGGESTION ENGINE. The harness is the GATEKEEPER.

SELF-CORRECTION RESEARCH (verified from arxiv):
  "LLMs Cannot Self-Correct Reasoning Yet" (ICLR 2024): intrinsic self-correction FAILS
  "Reflexion" (91% pass@1 HumanEval): WORKS with EXTERNAL feedback (test results)
  "Self-Refine" (~20% improvement): works on dialog/math, coding needs EXTERNAL verification
  CONCLUSION: Your verify-fix loop is the RIGHT approach.

DEFENSE-IN-DEPTH PIPELINE:
  L1: Per-request json_schema → valid tool calls (GAP 8)
  L2: Argument validation before execution
  L3: Pre-write syntax check (ts.createSourceFile, <10ms)
  L4: Atomic edits (edit #2 fails → ALL rolled back)
  L5: Async verification (tsc races next model call)
  L6: Hard verification gate on attempt_completion (GAP 9)
  L7: Stuck detection → escalation after 2 failed verify cycles
  L8: Auto-rollback → never leave workspace broken on exit
  L9: Subagent verification gate (SG-2)

═══════════════════════════════════════════════════
PART 6 — MODEL LANDSCAPE (verified 2026-07-24)
═══════════════════════════════════════════════════

AIDER LEADERBOARD:
  gpt-5 (high): 88.0% | o3-pro: 84.9% | gemini-2.5-pro: 83.1%
  DeepSeek-V3.2-Exp: 74.2% | Kimi K2: 59.1% | Qwen3 32B: 40.0%

BEST LOCAL AGENTIC MODELS:
  Qwen3-Coder-30B-A3B: "comparable to Claude Sonnet" on agentic coding
  Qwen3-Coder-Next (80B-A3B): hybrid attention MoE, 256k context
  Kimi-K2.7-Code: 766K downloads, strong tool-use
  Devstral-Small-2-24B: Mistral coding model

QUANTIZATION FLOOR: Q4_K_M minimum for reliable tool calls. Q8_0 for accuracy.

EAGLE-3 DRAFTS: AngelSlim/Qwen3-a3B_eagle3 → perfect for Qwen3-Coder-30B-A3B

═══════════════════════════════════════════════════
PART 7 — OPTIMAL LLAMA.CPP SPAWN ARGS
═══════════════════════════════════════════════════

AGENT-MODE (dedicated GPU):
  --cache-reuse 256 --cache-ram 8192 --cache-idle-slots
  -ctk q8_0 -ctv q8_0
  --jinja
  --spec-type ngram-mod --spec-draft-n-max 64
  --slot-save-path <dir>
  -np 1 -sps 0.10 --cont-batching --flash-attn on

FOR EAGLE-3: add -md Qwen3-a3B-eagle3.gguf --spec-type draft-eagle3
FOR MTP: --spec-type draft-mtp --spec-draft-n-max 1 --spec-draft-type-k q4_0 -v q4_0
FOR SUBAGENTS: -np 3 --cont-batching -sps 0.10

═══════════════════════════════════════════════════
PART 8 — IMPLEMENTATION SEQUENCE (12 weeks)
═══════════════════════════════════════════════════

WEEK 1 — Quick wins:
  [5 min]  GAP 5: Remove 180ms stagger
  [1 day]  GAP 3: --cache-reuse 256
  [1 day]  GAP 7: KV cache q8_0 default
  [1 day]  Add --jinja
  [1 day]  GAP 9: Verification hard gate
  [1 day]  SG-2: Subagent verification gate
  [2 days] GAP 1: Progressive tool disclosure
  [2 days] GAP 6: Path-scoped parallel writes

WEEK 2-3 — Cache + decode:
  [3 days] GAP 2: Frozen prefix layout
  [3 days] GAP 4: Rewrite speculative decoding (--spec-type)
  [3 days] GAP 8: Per-request json_schema
  [1 day]  4.1: Anthropic cache_control
  [1 day]  4.2: --slot-save-path
  [1 day]  SG-1: -np for subagent concurrency
  [1 day]  SG-6: Parent context as user message

WEEK 4-5 — Compaction + verify:
  [5 days] 4.5: Staged compaction pipeline
  [3 days] 4.7: Async verification (PostToolBatch)
  [3 days] SG-3: Structured subagent compaction
  [2 days] L3: Pre-write syntax check
  [2 days] L4: Atomic edit transactions

WEEK 6-7 — Product foundation:
  [3 days] P-2: Permission model upgrade
  [5 days] P-3: Hooks system (PreToolUse/PostToolUse/PostToolBatch)
  [3 days] P-6: Context meter + honesty
  [2 days] 4.6: Working memory delta
  [2 days] SG-7: Model router for subagents

WEEK 8-9 — Headless + CI:
  [5 days] P-4: Headless CLI (openllm agent -p --json)
  [3 days] P-4: GitHub Action (@openllm review)
  [3 days] P-5: Session share links + named sessions
  [2 days] SG-8: Subagent cap tuning

WEEK 10-12 — Enterprise + fleet:
  [4 weeks] P-1: OS sandbox (Seatbelt/bubblewrap/restricted token)
  [2 weeks] P-7: Fleet background agents (team host)
  [1 week]  4.8: Model router (main agent)
  [1 week]  Eval harness (golden-task suite)

═══════════════════════════════════════════════════
PART 9 — EXPECTED OUTCOMES
═══════════════════════════════════════════════════

METRIC | TODAY | WK1 | WK3 | WK5 | WK12
Fixed overhead/step | 11,471 | 5,000 | 5,000 | 4,500 | 4,000
Context at step 1 | 57% of 20k | 25% | 25% | 22% | 20%
Compaction trigger | step 10 | 15+ | 20+ | 25+ | 30+
Avg step latency (local) | ~3s | ~2s | ~1.2s | ~0.8s | ~0.7s
15-step run (local) | ~45s | ~30s | ~18s | ~12s | ~10s
15-step run (cloud) | ~25s | ~15s | ~10s | ~8s | ~7s
Parse failures | 5-10% | 5-10% | <1% | <0.5% | <0.5%
Unverified errors | Sometimes | NEVER | NEVER | NEVER | NEVER
Spec decode speedup | 0% | 10-30% | 30-50% | 30-50% | 30-50%
Prefix cache hit | ~0% | ~0% | 80-90% | 90%+ | 90%+
Subagent parallelism | Serial | Serial | 3x | 3x | 3x+worktree
Sandbox | None | None | None | None | Real per-OS
Hooks | None | None | None | None | Full system
Headless/CI | None | None | None | None | CLI+Action

THE CLAIMS:
  "The only coding agent that CANNOT ship unverified code."
  "Fastest local agent: cache-reuse + ngram-mod + parallel writes."
  "57% less context overhead. Works offline. Costs nothing."
  "Self-hosted AI code review with zero data egress." (B2B)
  "On-prem fleet agents on YOUR GPUs." (B2B)
