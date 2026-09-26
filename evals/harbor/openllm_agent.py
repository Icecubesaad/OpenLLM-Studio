"""OpenLLM Studio agent — Harbor adapter.

A faithful port of our eval-harness agent loop (bash tool, transient-error
retries, frequency-based repetition guard, honest completion) onto Harbor's
BaseAgent interface, so the same stack that passes our 13-scenario gauntlet
can take a real Terminal-Bench 2.0 score.

Usage (from the repo root, on a machine with Docker):
  export OPENROUTER_API_KEY=sk-...
  harbor run --dataset terminal-bench@2.0 \
    --agent evals/harbor/openllm_agent.py:OpenLLMAgent \
    --model deepseek/deepseek-v4-flash-0731 \
    --ae OPENROUTER_API_KEY=$OPENROUTER_API_KEY \
    --n-concurrent 4
"""

from __future__ import annotations

import asyncio
import json
import os
import re
from typing import Any

import httpx

from harbor.agents.base import BaseAgent
from harbor.environments.base import BaseEnvironment
from harbor.models.agent.context import AgentContext


OPENROUTER_URL = "https://openrouter.ai/api/v1/chat/completions"

# The cheap FP8 pool the 13-scenario gauntlet was certified on. Only applied
# to deepseek-v4-flash models so other --model values route normally.
FP8_POOL = ["baidu/fp8", "deepinfra/fp8", "gmicloud/fp8"]

SYSTEM_PROMPT = """You are a terminal-based agent completing a task in a Linux container.
Each turn you may run ONE bash command by replying with a JSON object:
  {"cmd": "ls -la && cat main.py"}
Read the tool's output, then act again. Typical flow:
  1) explore (ls/cat), 2) inspect relevant files, 3) make edits
  (cat > file <<'EOF' ... EOF, or python - to rewrite files), 4) run/verify,
  5) finish.
Rules:
- Work directly and efficiently; do not repeat identical commands.
- NEVER mark the task complete until any available test/verify command passes.
- When the task is fully done AND verified, reply with exactly:
  FINAL: <one-sentence summary>
- If you cannot finish, reply STOP: <reason>."""


class OpenLLMAgent(BaseAgent):
    MAX_TURNS = 60
    MAX_FREQ_REPEATS = 4
    REQUEST_TIMEOUT = 150

    @classmethod
    def name(cls) -> str:
        return "openllm"

    @classmethod
    def version(cls) -> str | None:
        return "1.0.0"

    async def setup(self, environment: BaseEnvironment) -> None:
        return None

    # -- model call: FP8 pool + retry discipline --------------------------------
    async def _chat(self, messages: list[dict[str, Any]]) -> dict[str, Any]:
        key = os.environ.get("OPENROUTER_API_KEY", "")
        model = self.model_name or "deepseek/deepseek-v4-flash-0731"
        body: dict[str, Any] = {"model": model, "messages": messages, "max_tokens": 16384}
        if "deepseek-v4-flash" in model:
            body["provider"] = {"only": FP8_POOL, "allow_fallbacks": False}

        last_err: Exception | None = None
        for attempt in range(4):
            if attempt:
                await asyncio.sleep(min(30, 2**attempt))
            try:
                async with httpx.AsyncClient(timeout=self.REQUEST_TIMEOUT) as client:
                    res = await client.post(
                        OPENROUTER_URL,
                        headers={"Authorization": f"Bearer {key}"},
                        json=body,
                    )
                if res.status_code in (408, 429) or res.status_code >= 500:
                    last_err = RuntimeError(f"openrouter {res.status_code}")
                    continue
                res.raise_for_status()
                data = res.json()
                msg = data["choices"][0]["message"]
                content = msg.get("content") or msg.get("reasoning_content") or msg.get("reasoning") or ""
                if not content.strip() and not msg.get("tool_calls") and attempt < 3:
                    last_err = RuntimeError("empty completion")
                    continue
                usage = data.get("usage") or {}
                return {
                    "content": content,
                    "cost": usage.get("cost") or 0.0,
                    "prompt_tokens": usage.get("prompt_tokens") or 0,
                    "completion_tokens": usage.get("completion_tokens") or 0,
                }
            except (httpx.HTTPError, KeyError, IndexError, json.JSONDecodeError) as err:
                last_err = err
        raise RuntimeError(f"model call failed after retries: {last_err}")

    # -- loop guard: port of isToolLoop's frequency detector --------------------
    @staticmethod
    def _repetition_target(cmd: str) -> str | None:
        for pattern in (
            r"^cat\s+(?:-n\s+)?(\S+)",
            r"^ls\s+(?:-la\s+)?(\S*)",
            r"^grep\s+\S+\s+(\S+)",
        ):
            m = re.match(pattern, cmd.strip())
            if m:
                return f"{cmd.split()[0]}:{m.group(1) or '.'}"
        return None

    def _is_repetitive(self, history: list[str], cmd: str) -> bool:
        target = self._repetition_target(cmd)
        if not target:
            return False
        window = history[-8:]
        return sum(1 for h in window if self._repetition_target(h) == target) >= self.MAX_FREQ_REPEATS

    async def run(self, instruction: str, environment: BaseEnvironment, context: AgentContext) -> None:
        messages: list[dict[str, Any]] = [
            {"role": "system", "content": SYSTEM_PROMPT},
            {"role": "user", "content": instruction},
        ]
        cmd_history: list[str] = []
        total_cost = 0.0
        prompt_tokens = 0
        completion_tokens = 0
        completed = False
        final_note = "max turns exhausted"

        for _turn in range(self.MAX_TURNS):
            try:
                reply = await self._chat(messages)
            except RuntimeError as err:
                final_note = f"model transport failed: {err}"
                break
            total_cost += reply["cost"]
            prompt_tokens += reply["prompt_tokens"]
            completion_tokens += reply["completion_tokens"]
            content = reply["content"].strip()

            if content.startswith("FINAL:"):
                completed = True
                final_note = content[len("FINAL:"):].strip()[:200]
                break
            if content.startswith("STOP:"):
                final_note = content[len("STOP:"):].strip()[:200]
                break

            m = re.search(
                r'\{[^{}]*"cmd"\s*:\s*(?:"((?:[^"\\]|\\.)*)"|\'((?:[^\'\\]|\\.)*)\')',
                content,
                re.DOTALL,
            )
            if not m:
                messages.append({"role": "assistant", "content": content[:2000]})
                messages.append({
                    "role": "user",
                    "content": 'Reply with JSON {"cmd": "..."} to act, or FINAL: when done.',
                })
                continue

            cmd = m.group(1) or m.group(2) or ""
            if self._is_repetitive(cmd_history, cmd):
                messages.append({"role": "assistant", "content": content[:2000]})
                messages.append({
                    "role": "user",
                    "content": "[SYSTEM] You have repeated this command. Use what you already learned; take a DIFFERENT action.",
                })
                continue
            cmd_history.append(cmd)

            try:
                result = await environment.exec(cmd, timeout_sec=600)
                output = (result.stdout or "") + (("\n[stderr] " + result.stderr) if result.stderr else "")
            except Exception as err:  # noqa: BLE001 - surface, never crash the loop
                output = f"[command error] {err}"
            if len(output) > 20_000:
                output = output[:20_000] + "\n[truncated]"
            messages.append({"role": "assistant", "content": content[:4000]})
            messages.append({"role": "user", "content": f"[exit] {output or '(no output)'}"})

        context.n_input_tokens = prompt_tokens
        context.n_output_tokens = completion_tokens
        context.cost_usd = total_cost
        context.metadata = {
            "completed": completed,
            "final_note": final_note,
            "turns": len(cmd_history),
        }
