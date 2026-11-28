"""OpenLLM Studio — GPU cluster pool bench (Phase 3 of docs/PERF_TEST_PLAN.md).

One container, N GPUs: llama-server split across GPUs with our exact
build_gpu_split_flags (tensor mode for homogeneous NVIDIA), team-of-10 load,
plus a layer-mode comparison run on identical hardware.

True cross-machine RPC (--rpc) requires a dashboard-provisioned Modal Proxy
(Modal 1.5.5 restriction); see PERF_TEST_PLAN.md phase 3b.

Usage:
  POOL_GPU="H200:2" modal run scripts/perf/modal_pool.py::run_pool_bench
"""

import asyncio
import json
import os
import subprocess
import time
import urllib.request

import modal
from pathlib import Path

HERE = Path(__file__).parent

POOL_GPU = os.environ.get("POOL_GPU", "H200:2")

app = modal.App("openllm-perf-pool")

LLAMA_TAG = "b11205"
LLAMA_URL = (
    "https://github.com/ggml-org/llama.cpp/releases/download/"
    f"{LLAMA_TAG}/llama-{LLAMA_TAG}-bin-ubuntu-cuda-12.8-x64.tar.gz"
)
CUDART_URL = f"https://github.com/ggml-org/llama.cpp/releases/download/{LLAMA_TAG}/cudart-llama-{LLAMA_TAG}-bin-ubuntu-cuda-12.8-x64.tar.gz"
MODEL_FILE = "Qwen3.8-27B-Q8_0.gguf"
MODEL_ALIAS = "Qwen3.8-27B-Q8_0"

vol = modal.Volume.from_name("openllm-models", create_if_missing=True)

image = (
    # Same prebuilt + LD_PRELOAD shim approach as modal_bench.py: the
    # prebuilt llama-server never loads its split CUDA backend itself.
    modal.Image.from_registry("ubuntu:24.04", add_python="3.11")
    .apt_install("curl", "ca-certificates", "tar", "procps", "libgomp1", "gcc", "libc6-dev")
    .pip_install("httpx")
    .add_local_file(local_path=HERE / "preload_backends.c", remote_path="/tmp/preload_backends.c", copy=True)
    .run_commands(
        f"curl -fsSL -o /tmp/llm.tar.gz {LLAMA_URL}"
        f" && curl -fsSL -o /tmp/cudart.tar.gz {CUDART_URL}"
        " && mkdir -p /opt/llama"
        " && tar xzf /tmp/llm.tar.gz -C /opt/llama"
        " && tar xzf /tmp/cudart.tar.gz -C /opt/llama"
        " && rm -f /tmp/llm.tar.gz /tmp/cudart.tar.gz"
        " && BIN=$(dirname $(find /opt/llama -type f -name llama-server | head -n1))"
        " && find /opt/llama -name 'lib*.so*' -not -path \"$BIN/*\" -exec cp -an -t \"$BIN/\" {} +"
        " && gcc -shared -fPIC -O2 -o \"$BIN/libopenllm-preload-backends.so\" /tmp/preload_backends.c -L\"$BIN\" -Wl,-rpath,\"$BIN\" -lggml"
        " && ls -la \"$BIN/libopenllm-preload-backends.so\""
    )
)


def find_bin(name: str) -> str | None:
    import glob

    for p in glob.glob(f"/opt/llama/**/{name}", recursive=True):
        return p
    return None


def wait_health(port: int, timeout: float = 900.0, proc: subprocess.Popen | None = None) -> bool:
    deadline = time.time() + timeout
    while time.time() < deadline:
        if proc is not None and proc.poll() is not None:
            print(f"[health] server exited early rc={proc.returncode}", flush=True)
            return False
        try:
            with urllib.request.urlopen(f"http://127.0.0.1:{port}/health", timeout=5) as r:
                if r.status == 200:
                    return True
        except Exception:
            pass
        time.sleep(3)
    return False


PROMPTS = [
    "Write a TypeScript debounce function with cancel() support. Include types.",
    "Explain this regex and give two test inputs: ^(?=.*[A-Z])(?=.*\\d).{8,}$",
    "Review this error and suggest a fix: TypeError: Cannot read properties of undefined (reading 'map')",
]


async def one_stream(client, prompt: str) -> dict:
    t0 = time.perf_counter()
    ttft = None
    tokens = 0
    body = {"model": MODEL_ALIAS, "messages": [{"role": "user", "content": prompt}], "stream": True, "max_tokens": 384}
    async with client.stream("POST", "/v1/chat/completions", json=body) as r:
        r.raise_for_status()
        async for line in r.aiter_lines():
            if not line.startswith("data: "):
                continue
            data = line[6:]
            if data == "[DONE]":
                break
            try:
                obj = json.loads(data)
            except Exception:
                continue
            delta = (obj.get("choices") or [{}])[0].get("delta", {})
            # Reasoning models (Qwen3.8) stream <think> as
            # delta.reasoning_content; count those tokens too.
            if delta.get("content") or delta.get("reasoning_content"):
                if ttft is None:
                    ttft = time.perf_counter() - t0
                tokens += 1
    wall = time.perf_counter() - t0
    return {"ttft_s": ttft, "tokens": tokens, "wall_s": wall, "tok_s": tokens / wall if wall else 0.0}


async def team_load(conc: int, rounds: int) -> list[dict]:
    import httpx

    runs = []
    async with httpx.AsyncClient(base_url="http://127.0.0.1:8080", timeout=900) as client:
        for rnd in range(rounds):
            prompt = PROMPTS[rnd % len(PROMPTS)]
            t0 = time.perf_counter()
            out = await asyncio.gather(*[one_stream(client, prompt) for _ in range(conc)])
            wall = time.perf_counter() - t0
            tok_s = sorted(r["tok_s"] for r in out)
            ttfts = sorted(r["ttft_s"] or 0.0 for r in out)
            run = {
                "round": rnd,
                "concurrency": conc,
                "wall_s": round(wall, 2),
                "aggregate_tok_s": round(sum(r["tokens"] for r in out) / wall, 1),
                "per_stream_tok_s_median": round(tok_s[len(tok_s) // 2], 1),
                "ttft_s_median": round(ttfts[len(ttfts) // 2], 2),
            }
            print("[load] " + json.dumps(run), flush=True)
            runs.append(run)
    return runs


def run_pool_mode(gpus: int, mode: str, num_ctx: int, conc: int, rounds: int) -> dict:
    # Exact build_gpu_split_flags output for homogeneous NVIDIA multi-GPU
    # (vram-proportional ratios; equal VRAM here -> all 1.000000).
    extra = [
        "--split-mode", mode,
        "--tensor-split", ",".join(["1.000000"] * gpus),
        "--main-gpu", "0",
    ]
    cmd = [
        find_bin("llama-server"),
        "-m", f"/models/{MODEL_FILE}",
        "--alias", MODEL_ALIAS,
        "--host", "127.0.0.1", "--port", "8080",
        "-c", str(num_ctx), "-ngl", "999", "-b", "512", "-t", "16",
        "-fa", "on", "--jinja", "--cache-prompt",
        "--parallel", str(conc),
        *extra,
    ]
    print(f"[pool:{mode}] " + " ".join(cmd), flush=True)
    logf = open(f"/tmp/server-{mode}.log", "w")
    bindir = os.path.dirname(cmd[0])
    env = {
        **os.environ,
        "LD_LIBRARY_PATH": bindir,
        "LD_PRELOAD": os.path.join(bindir, "libopenllm-preload-backends.so"),
    }
    proc = subprocess.Popen(cmd, stdout=logf, stderr=logf, env=env)
    if not wait_health(8080, proc=proc):
        raise RuntimeError(f"server ({mode}) not healthy:\n" + open(f"/tmp/server-{mode}.log").read()[-4000:])
    slog = open(f"/tmp/server-{mode}.log").read()
    if "ggml_cuda_init" not in slog:
        raise RuntimeError(f"CUDA not active in pool server ({mode}), aborting before burn:\n" + slog[-3000:])
    try:
        return asyncio.run(team_load(conc, rounds))
    finally:
        proc.terminate()
        proc.wait(timeout=60)


def instance_cmd(num_ctx: int, slots: int, port: int) -> list[str]:
    """One llama-server pinned to ONE GPU (no split flags): the pool
    architecture — throughput comes from routing, not from splitting a
    model that fits on a single GPU."""
    return [
        find_bin("llama-server"),
        "-m", f"/models/{MODEL_FILE}",
        "--alias", MODEL_ALIAS,
        "--host", "127.0.0.1", "--port", str(port),
        "-c", str(num_ctx), "-ngl", "999", "-b", "512", "-t", "16",
        "-fa", "on", "--jinja", "--cache-prompt",
        "--parallel", str(slots),
    ]


async def team_load_multi(bases: list[str], conc: int, rounds: int) -> list[dict]:
    import httpx

    runs = []
    clients = [httpx.AsyncClient(base_url=b, timeout=900) for b in bases]
    try:
        for rnd in range(rounds):
            prompt = PROMPTS[rnd % len(PROMPTS)]
            t0 = time.perf_counter()
            tasks = [one_stream(clients[i % len(clients)], prompt) for i in range(conc)]
            out = await asyncio.gather(*tasks)
            wall = time.perf_counter() - t0
            tok_s = sorted(r["tok_s"] for r in out)
            ttfts = sorted(r["ttft_s"] or 0.0 for r in out)
            run = {
                "round": rnd,
                "servers": len(bases),
                "concurrency": conc,
                "wall_s": round(wall, 2),
                "aggregate_tok_s": round(sum(r["tokens"] for r in out) / wall, 1),
                "per_stream_tok_s_median": round(tok_s[len(tok_s) // 2], 1),
                "ttft_s_median": round(ttfts[len(ttfts) // 2], 2),
            }
            print("[instances-load] " + json.dumps(run), flush=True)
            runs.append(run)
    finally:
        for c in clients:
            await c.aclose()
    return runs


@app.function(gpu=POOL_GPU, cpu=16, timeout=3600, volumes={"/models": vol}, image=image)
def run_pool_instances(gpus: int = 2, num_ctx: int = 16384, conc: int = 10, rounds: int = 3) -> dict:
    """The product's pool architecture: one llama-server per GPU (request-level
    routing), team-of-10 load balanced round-robin across the instances."""
    inv = subprocess.run(["nvidia-smi", "-L"], capture_output=True, text=True).stdout
    n = inv.count("GPU ") or gpus
    print(f"[instances] {n} GPUs\n" + inv, flush=True)
    bindir = os.path.dirname(find_bin("llama-server") or "")
    procs, ports = [], []
    try:
        for i in range(n):
            port = 8080 + i
            cmd = instance_cmd(num_ctx, conc, port)
            env = {
                **os.environ,
                "LD_LIBRARY_PATH": bindir,
                "LD_PRELOAD": os.path.join(bindir, "libopenllm-preload-backends.so"),
                "CUDA_VISIBLE_DEVICES": str(i),
            }
            print(f"[instances:{i}] " + " ".join(cmd), flush=True)
            logf = open(f"/tmp/inst-{i}.log", "w")
            procs.append(subprocess.Popen(cmd, stdout=logf, stderr=logf, env=env))
            ports.append(port)
        for port in ports:
            if not wait_health(port):
                raise RuntimeError(f"instance on {port} not healthy")
        for i in range(n):
            log = open(f"/tmp/inst-{i}.log").read()
            if "ggml_cuda_init" not in log:
                raise RuntimeError(f"instance {i} has no CUDA in its log")
        load = asyncio.run(
            team_load_multi([f"http://127.0.0.1:{p}" for p in ports], conc, rounds)
        )
    finally:
        for p in procs:
            p.terminate()
            try:
                p.wait(timeout=60)
            except Exception:
                p.kill()
    result = {
        "phase": "pool-instances-per-gpu",
        "inventory": inv.strip().splitlines(),
        "model": MODEL_FILE,
        "slots_per_instance": conc,
        "ctx_per_instance": num_ctx,
        "team_load": load,
    }
    with open("/models/pool-instances.json", "w") as f:
        f.write(json.dumps(result, indent=2))
    vol.commit()
    return result


@app.function(gpu=POOL_GPU, cpu=16, timeout=3600, volumes={"/models": vol}, image=image)
def run_pool_bench(gpus: int = 2, num_ctx: int = 49152, conc: int = 10, rounds: int = 3) -> dict:
    inv = subprocess.run(["nvidia-smi", "-L"], capture_output=True, text=True).stdout
    print("[pool] gpu spec:", POOL_GPU, flush=True)
    print("[pool] inventory:\n" + inv, flush=True)
    n_gpu = inv.count("GPU ") or gpus

    result = {
        "phase": "pool-multi-gpu",
        "gpu_spec": POOL_GPU,
        "inventory": inv.strip().splitlines(),
        "model": MODEL_FILE,
        "slots": conc,
        "ctx_total": num_ctx,
    }
    result["tensor_mode"] = run_pool_mode(n_gpu, "tensor", num_ctx, conc, rounds)
    result["layer_mode"] = run_pool_mode(n_gpu, "layer", num_ctx, conc, rounds)
    print(json.dumps(result, indent=2), flush=True)
    with open("/models/pool-multi-gpu.json", "w") as f:
        f.write(json.dumps(result, indent=2))
    vol.commit()
    return result


@app.function(volumes={"/models": vol}, timeout=300, image=image)
def pool_results():
    try:
        with open("/models/pool-multi-gpu.json") as f:
            print(f.read())
            return True
    except FileNotFoundError:
        print("no pool results yet")
        return False


@app.function(gpu=POOL_GPU, cpu=16, timeout=1200, volumes={"/models": vol}, image=image)
def pool_smoke(gpus: int = 2) -> dict:
    """Cheap validation before the billed pool run: inventory + spawn + 1 request."""
    inv = subprocess.run(["nvidia-smi", "-L"], capture_output=True, text=True).stdout
    print(inv, flush=True)
    out = run_pool_mode(inv.count("GPU ") or gpus, "tensor", 8192, 1, 1)
    return {"inventory": inv.strip().splitlines(), "smoke_load": out}
