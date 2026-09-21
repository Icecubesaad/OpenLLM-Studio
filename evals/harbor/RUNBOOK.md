# Terminal-Bench 2.0 — OpenLLM agent score run

Docker cannot run inside the Modal sandbox (`unshare: operation not
permitted` during image layer registration), so the certified run happens on
a Docker-capable machine. Everything else is already built.

## One-time setup (any machine with Docker Desktop)

```bash
uv tool install harbor                 # Harbor CLI + python env
git clone --depth 1 https://github.com/laude-institute/terminal-bench-2 /tmp/tb2
```

## Run (from this repo's root)

```bash
export OPENROUTER_API_KEY=sk-...        # the same key; FP8 pool is pinned in the adapter
harbor run --path /tmp/tb2 \
  --agent /abs/path/to/repo/evals/harbor/openllm_agent.py:OpenLLMAgent \
  --model deepseek/deepseek-v4-flash-0731 \
  --ae OPENROUTER_API_KEY=$OPENROUTER_API_KEY \
  --n-concurrent 4 \
  -o /tmp/hb-run
harbor view /tmp/hb-run                 # score: pass_at_k + per-task rewards
```

Tips:
- Full 89 tasks, k=1. For a first score, add `--n-attempts 3` later.
- Subset first (cheap): point `--path` at a single task dir, or copy a subset
  of task dirs into a folder.
- If the FP8 pool is unavailable for some tasks, unset the pool by running
  with `--model deepseek/deepseek-v4-flash-0731` and editing `FP8_POOL` in the
  adapter (it is only pinned for deepseek-v4-flash models).

## Cost (measured on the FP8 pool)

- Blended rate: ~$0.055 / M tokens (measured live: 89 tokens → $0.0000047)
- Your previous 13-scenario sweep: **$0.10** (≈1.8 M tokens)
- Terminal-Bench 2.0, 89 tasks, ~0.3–1.0 M tokens/task for a flash model:
  - k=1: **≈ $1.5–5** (expect ~$3)
  - k=3 (frontier-standard reporting): **≈ $5–15**

## What counts as "in the race"

Terminal-Bench 2.0 is the public leaderboard the frontier labs report on.
Frontier agents score in the 40–60% band. Any score above ~20% with a
flash-tier model on the FP8 pool is a strong "local-first" result.
