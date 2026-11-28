"""OpenLLM Studio — Modal performance bench (Phases 1-2 of docs/PERF_TEST_PLAN.md).

Phase 1: single H200, Qwen3.8-27B Q8_0 — llama-bench + team-of-10 concurrent load.
Phase 2: same server exposed via @modal.web_server for the TS agent harness.

Usage:
  modal run scripts/perf/modal_bench.py::download_model
  modal run scripts/perf/modal_bench.py::run_bench
  modal serve scripts/perf/modal_bench.py::llama_serve
"""

import asyncio
import glob
import json
import os
import subprocess
import time
import urllib.request

import modal
from pathlib import Path

HERE = Path(__file__).parent

app = modal.App("openllm-perf-bench")

LLAMA_TAG = "b11205"
LLAMA_URL = (
    "https://github.com/ggml-org/llama.cpp/releases/download/"
    f"{LLAMA_TAG}/llama-{LLAMA_TAG}-bin-ubuntu-cuda-12.8-x64.tar.gz"
)
CUDART_URL = f"https://github.com/ggml-org/llama.cpp/releases/download/{LLAMA_TAG}/cudart-llama-{LLAMA_TAG}-bin-ubuntu-cuda-12.8-x64.tar.gz"

MODEL_REPO = "unsloth/Qwen3.8-27B-GGUF"
MODEL_FILE = "Qwen3.8-27B-Q8_0.gguf"
MODEL_BYTES = 29047086048
MODEL_URL = f"https://huggingface.co/{MODEL_REPO}/resolve/main/{MODEL_FILE}"
MODEL_ALIAS = "Qwen3.8-27B-Q8_0"

vol = modal.Volume.from_name("openllm-models", create_if_missing=True)

image = (
    # Prebuilt llama.cpp + the cudart companion + a tiny LD_PRELOAD shim
    # (preload_backends.c) that calls ggml_backend_load_all() at process
    # start. The prebuilt llama-server never loads its split backends itself
    # (the static CPU backend registers first, so llama_backend_init skips
    # the dynamic scan) — the shim closes that gap, same as llama-bench does
    # internally. Source builds fail on cuMem* link (upstream links the CUDA
    # driver PRIVATE), so this is also the shippable product fix.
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

# The TS agent harness (real src/lib/coding stack) needs Node 22 + deps.
# Source-only package (~5MB); deps install once and cache in the image.
HARNESS_PKG = Path("/tmp/harness-pkg")

harness_image = (
    image
    .run_commands(
        # NodeSource's setup script fails in the Modal builder (GPG temp-file
        # errors), so install from the official tarball instead.
        "curl -fsSL https://nodejs.org/dist/v22.14.0/node-v22.14.0-linux-x64.tar.gz -o /tmp/node.tar.gz"
        " && tar -xzf /tmp/node.tar.gz -C /usr/local --strip-components=1"
        " && rm -f /tmp/node.tar.gz"
        " && node --version && npm --version"
    )
    .add_local_dir(local_path=HARNESS_PKG, remote_path="/repo", copy=True)
    .run_commands(
        "cd /repo && npm ci --no-audit --no-fund 2>&1 | tail -n 3"
    )
)


def find_bin(name: str) -> str | None:
    for p in glob.glob(f"/opt/llama/**/{name}", recursive=True):
        return p
    return None


def server_cmd(ctx: int, slots: int, host: str, port: int, extra: list[str] | None = None) -> list[str]:
    """Mirror RuntimeManager::spawn_runtime_process flags (local_runtime.rs):
    ngl full offload, batch 512 (measured flat region), flash-attn on, jinja,
    cache-prompt, parallel slots."""
    cmd = [
        find_bin("llama-server"),
        "-m", f"/models/{MODEL_FILE}",
        "--alias", MODEL_ALIAS,
        "--host", host,
        "--port", str(port),
        "-c", str(ctx),
        "-ngl", "999",
        "-b", "512",
        "-t", "16",
        "-fa", "on",
        "--jinja",
        "--cache-prompt",
        "--parallel", str(slots),
    ]
    if extra:
        cmd += extra
    return cmd


def spawn_server(cmd: list[str]) -> subprocess.Popen:
    # stderr to a file: PIPE would fill the OS buffer and stall the server.
    logf = open("/tmp/server.log", "w")
    bindir = os.path.dirname(cmd[0])
    env = {
        **os.environ,
        "LD_LIBRARY_PATH": bindir,
        # Force the backend scan; see the image comment.
        "LD_PRELOAD": os.path.join(bindir, "libopenllm-preload-backends.so"),
    }
    return subprocess.Popen(cmd, stdout=logf, stderr=logf, env=env)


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


def server_log_tail(n: int = 4000) -> str:
    try:
        with open("/tmp/server.log") as f:
            return f.read()[-n:]
    except Exception:
        return "<no log>"


PROMPTS_SHORT = [
    "Write a TypeScript debounce function with cancel() support. Include types.",
    "Explain this regex and give two test inputs: ^(?=.*[A-Z])(?=.*\\d).{8,}$",
    "Review this error and suggest a fix: TypeError: Cannot read properties of undefined (reading 'map')",
]

LONG_PROMPT = (
    "You are a senior code reviewer. Below is a module from a Tauri desktop app. "
    "List the top 5 correctness risks with file-line references and one-line fixes.\n\n"
    + ("Context: the module manages GPU spawn flags for llama-server, including "
       "tensor-split across heterogeneous GPUs, speculative decoding tiers, and "
       "KV cache quantization. It must remain correct when the user adds or removes "
       "GPUs at runtime and when concurrent sessions request different context sizes. ") * 24
)


async def one_stream(client, prompt: str, max_tokens: int) -> dict:
    t0 = time.perf_counter()
    ttft = None
    tokens = 0
    body = {
        "model": MODEL_ALIAS,
        "messages": [{"role": "user", "content": prompt}],
        "stream": True,
        "max_tokens": max_tokens,
    }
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
            # delta.reasoning_content; count those tokens too or the
            # team-load numbers under-report to zero.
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
            long_round = rnd == rounds - 1
            prompt = LONG_PROMPT if long_round else PROMPTS_SHORT[rnd % len(PROMPTS_SHORT)]
            t0 = time.perf_counter()
            out = await asyncio.gather(*[one_stream(client, prompt, 384) for _ in range(conc)])
            wall = time.perf_counter() - t0
            tok_s = sorted(r["tok_s"] for r in out)
            ttfts = sorted(r["ttft_s"] or 0.0 for r in out)
            run = {
                "round": rnd,
                "kind": "long-prefill" if long_round else "short",
                "concurrency": conc,
                "wall_s": round(wall, 2),
                "aggregate_tok_s": round(sum(r["tokens"] for r in out) / wall, 1),
                "per_stream_tok_s_min": round(tok_s[0], 1),
                "per_stream_tok_s_median": round(tok_s[len(tok_s) // 2], 1),
                "ttft_s_median": round(ttfts[len(ttfts) // 2], 2),
            }
            print("[load] " + json.dumps(run), flush=True)
            runs.append(run)
    return runs


@app.function(volumes={"/models": vol}, cpu=8, memory=2048, timeout=7200, image=image)
def download_model():
    import os

    dest = f"/models/{MODEL_FILE}"
    size = os.path.getsize(dest) if os.path.exists(dest) else 0
    if size == MODEL_BYTES:
        print(f"[dl] already complete: {MODEL_FILE} ({size} bytes)")
        vol.commit()
        return
    # Chunked download with a volume commit per chunk: a killed client or
    # container loses at most one 4 GB chunk, and re-runs resume from the
    # committed size (volume writes are transactional per commit).
    CHUNK = 4 * 1024**3
    while size < MODEL_BYTES:
        end = min(size + CHUNK, MODEL_BYTES) - 1
        part = f"/tmp/part.bin"
        r = subprocess.run(
            ["curl", "-fsSL", "--retry", "8", "--retry-delay", "5",
             "-r", f"{size}-{end}", "-o", part, MODEL_URL],
        )
        if r.returncode != 0 or not os.path.exists(part):
            raise RuntimeError(f"chunk {size}-{end} failed rc={r.returncode}")
        got = os.path.getsize(part)
        if size + got > MODEL_BYTES:
            raise RuntimeError(f"chunk overrun at {size + got}")
        with open(part, "rb") as src, open(dest, "ab") as dst:
            dst.write(src.read())
        os.remove(part)
        vol.commit()
        size += got
        print(f"[dl] {size}/{MODEL_BYTES} ({100 * size // MODEL_BYTES}%)", flush=True)
    print(f"[dl] complete: {MODEL_FILE} ({MODEL_BYTES} bytes)", flush=True)


@app.function(volumes={"/models": vol}, timeout=300, image=image)
def model_status():
    import os

    p = f"/models/{MODEL_FILE}"
    size = os.path.getsize(p) if os.path.exists(p) else 0
    print(json.dumps({"file": MODEL_FILE, "bytes": size, "expected": MODEL_BYTES,
                      "pct": 100 * size // MODEL_BYTES}))
    return size


@app.function(gpu="H200", cpu=16, timeout=3600, volumes={"/models": vol}, image=image)
def run_bench(slots: int = 1, num_ctx: int = 16384, conc: int = 10, rounds: int = 3) -> dict:
    cmd = server_cmd(num_ctx, slots, "127.0.0.1", 8080)
    print("[bench] " + " ".join(cmd), flush=True)
    proc = spawn_server(cmd)
    if not wait_health(8080, proc=proc):
        raise RuntimeError("server not healthy:\n" + server_log_tail())
    # Search the WHOLE log: ggml_cuda_init prints at startup, before the
    # ~1000 per-tensor warnings a 27B model emits, which push it out of any
    # fixed tail window (this false-aborted a healthy CUDA run once).
    try:
        with open("/tmp/server.log") as f:
            full_server_log = f.read()
    except Exception:
        full_server_log = server_log_tail(20000)
    if "ggml_cuda_init" not in full_server_log:
        raise RuntimeError("CUDA not active in server log, aborting before burn:\n" + server_log_tail())

    result = {"phase": "bench-single-h200", "gpu": "H200", "model": MODEL_FILE, "slots": slots, "ctx": num_ctx}

    bench = find_bin("llama-bench")
    if bench:
        # Unambiguous args: no -fa (server default auto handles flash-attn);
        # -ngl 999 keeps the bench fully GPU-offloaded like the server run.
        bench_args = [bench, "-m", f"/models/{MODEL_FILE}", "-p", "512,4096", "-n", "128", "-r", "2", "-ngl", "999"]
        print("[llama-bench] starting: " + " ".join(bench_args), flush=True)
        table = subprocess.run(bench_args, capture_output=True, text=True, timeout=1800)
        print("[llama-bench] rc=" + str(table.returncode) + "\n" + table.stdout, flush=True)
        if table.returncode != 0:
            print("[llama-bench] stderr:\n" + table.stderr[-2000:], flush=True)
        if "CUDA" not in table.stdout:
            raise RuntimeError("llama-bench reported no CUDA backend, aborting before team load:\n" + table.stdout[-2000:])
        result["llama_bench"] = table.stdout
    else:
        print("[bench] llama-bench not shipped in prebuilt tarball; server load numbers only", flush=True)

    result["team_load"] = asyncio.run(team_load(conc, rounds))
    proc.terminate()
    print(json.dumps(result, indent=2), flush=True)
    with open("/models/bench-single-h200.json", "w") as f:
        f.write(json.dumps(result, indent=2))
    vol.commit()
    return result


@app.function(gpu="H200", cpu=8, timeout=300, volumes={"/models": vol}, image=image)
def diag() -> dict:
    """One-shot H200 diagnostic (~$0.15): GPU visibility, CUDA backend and
    cudart loadability, and whether llama-server registers the CUDA backend."""
    def run(cmd, env=None):
        try:
            r = subprocess.run(cmd, capture_output=True, text=True, timeout=90, env=env)
            return (r.stdout + r.stderr)[-2500:]
        except Exception as e:
            return f"<error: {e}>"

    out = {"nvidia_smi": run(["nvidia-smi", "-L"])}
    bin_path = find_bin("llama-server") or ""
    bindir = os.path.dirname(bin_path)
    env = {**os.environ, "LD_LIBRARY_PATH": bindir}
    out["bin_dir"] = bindir
    out["ls_bin"] = run(["ls", bindir])
    out["ldd_libggml_cuda"] = run(["ldd", f"{bindir}/libggml-cuda.so"], env)
    out["server_version"] = run([bin_path, "--version"], env)
    out["bad_model_probe"] = run([bin_path, "-m", "/tmp/nope.gguf", "--port", "8099"], env)
    print(json.dumps(out, indent=2), flush=True)
    return out


@app.function(gpu="H200", cpu=8, timeout=600, volumes={"/models": vol}, image=image)
def driver_check() -> dict:
    """Cheap decisive probe (~$0.2): driver version vs the bundled CUDA 12.8
    runtime, plus a tiny llama-bench run whose backend column says CUDA or CPU."""
    def run(cmd, env=None):
        try:
            r = subprocess.run(cmd, capture_output=True, text=True, timeout=300, env=env)
            return (r.stdout + r.stderr)[-1500:]
        except Exception as e:
            return f"<error: {e}>"

    out = {"nvidia_smi": run(["nvidia-smi"]), "proc_driver": run(["cat", "/proc/driver/nvidia/version"])}
    bindir = os.path.dirname(find_bin("llama-server") or "")
    env = {**os.environ, "LD_LIBRARY_PATH": bindir}
    bench = find_bin("llama-bench") or ""
    out["tiny_bench"] = run(
        [bench, "-m", "/models/Qwen3.8-27B-Q8_0.gguf", "-p", "16", "-n", "8", "-r", "1", "-ngl", "999"],
        env,
    )
    print(json.dumps(out, indent=2), flush=True)
    return out


@app.function(gpu="H200", cpu=8, timeout=900, volumes={"/models": vol}, image=image)
def server_probe() -> dict:
    """Empirical fix probe (~$0.3) for the server's silent CPU fallback:
    preload = LD_PRELOAD the CUDA backend; sysdir = libs in the default dir."""
    def try_spawn(tag, preload, use_ldpath, sysdir_copy):
        if sysdir_copy:
            import shutil
            for p in glob.glob("/opt/llama/llama-b11205/lib*.so*"):
                shutil.copy(p, "/usr/lib/x86_64-linux-gnu/")
        cmd = server_cmd(2048, 2, "127.0.0.1", 8080)
        env = dict(os.environ)
        if use_ldpath:
            env["LD_LIBRARY_PATH"] = "/opt/llama/llama-b11205"
        else:
            env.pop("LD_LIBRARY_PATH", None)
        if preload:
            env["LD_PRELOAD"] = "/opt/llama/llama-b11205/libggml-cuda.so"
        log_path = f"/tmp/probe-{tag}.log"
        logf = open(log_path, "w")
        proc = subprocess.Popen(cmd, stdout=logf, stderr=logf, env=env)
        healthy = wait_health(8080, timeout=240, proc=proc)
        try:
            log = open(log_path).read()
        except Exception:
            log = ""
        res = {
            "tag": tag,
            "healthy": healthy,
            "ggml_cuda_init": "ggml_cuda_init" in log,
            "loaded_cuda_backend": "loaded CUDA backend" in log,
            "log_head": log[:400],
        }
        proc.terminate()
        try:
            proc.wait(timeout=30)
        except Exception:
            proc.kill()
        time.sleep(4)
        return res

    out = {
        "preload": try_spawn("preload", preload=True, use_ldpath=True, sysdir_copy=False),
        "sysdir": try_spawn("sysdir", preload=False, use_ldpath=False, sysdir_copy=True),
    }
    print(json.dumps(out, indent=2), flush=True)
    return out


@app.function(gpu="H200", cpu=16, timeout=3000, volumes={"/models": vol}, image=harness_image)
def run_harness(suite: str = "evals/qa-swe-gauntlet.test.ts") -> dict:
    """Our TS agent harness (the real src/lib/coding stack) driven by
    Qwen3.8-27B Q8_0 on the H200, in-container — no web proxy, one container."""
    # The suite is sequential: 2 wide slots (32k ctx each) instead of 10 thin
    # ones — an agentic turn with tools + fixture reads blew past a 3.2k slot
    # and 500'd the whole run mid-loop.
    # --no-reasoning-preserve: Qwen3.8's template re-renders <think> blocks
    # from echoed history turns; an agentic loop that replays tool rounds hit
    # a deterministic 500 mid-run. Strip reasoning from history re-renders.
    cmd = server_cmd(65536, 2, "127.0.0.1", 8080, extra=["--no-reasoning-preserve"])
    print("[harness-server] " + " ".join(cmd), flush=True)
    proc = spawn_server(cmd)
    if not wait_health(8080, proc=proc):
        proc.terminate()
        raise RuntimeError("server not healthy:\n" + server_log_tail())
    try:
        with open("/tmp/server.log") as f:
            full_log = f.read()
    except Exception:
        full_log = server_log_tail(20000)
    if "ggml_cuda_init" not in full_log:
        proc.terminate()
        raise RuntimeError("CUDA not active — aborting before the suite:\n" + server_log_tail())
    env = {
        **os.environ,
        "RUN_QA_LLM_EVALS": "1",
        "QA_BASE_URL": "http://127.0.0.1:8080/v1",
        "QA_API_KEY": "local-llama",
        "QA_MODEL": MODEL_ALIAS,
        "QA_MAX_TOKENS": "4096",
        "CI": "1",
    }
    print(f"[harness] vitest {suite} on {MODEL_ALIAS} @ H200", flush=True)
    t0 = time.time()
    rc, out = -1, ""
    try:
        r = subprocess.run(
            ["npx", "vitest", "run", suite, "--no-file-parallelism"],
            cwd="/repo", env=env, capture_output=True, text=True, timeout=2400,
        )
        rc, out = r.returncode, (r.stdout or "") + "\n" + (r.stderr or "")
    except subprocess.TimeoutExpired as e:
        out = (e.stdout or "") + "\n[harness] suite timed out after 2400s"
    dur = time.time() - t0
    print(out[-8000:], flush=True)
    proc.terminate()
    srv_tail = server_log_tail(6000)
    print("[harness-server-tail] " + srv_tail[-3000:], flush=True)
    result = {
        "phase": "harness-agent-suite",
        "gpu": "H200",
        "model": MODEL_ALIAS,
        "suite": suite,
        "exit_code": rc,
        "duration_s": round(dur, 1),
        "tail": out[-4000:],
        "server_log_tail": srv_tail[-4000:],
    }
    with open("/models/harness-agent-suite.json", "w") as f:
        f.write(json.dumps(result, indent=2))
    vol.commit()
    return result


@app.function(volumes={"/models": vol}, timeout=300, image=image)
def bench_results():
    try:
        with open("/models/bench-single-h200.json") as f:
            print(f.read())
            return True
    except FileNotFoundError:
        print("no bench results yet")
        return False


@app.function(gpu="H200", cpu=16, timeout=7200, volumes={"/models": vol}, image=image)
@modal.web_server(8080, startup_timeout=900)
def llama_serve():
    """Team mode: 10 slots, ~4.9k ctx each. Point the TS harness at the modal URL."""
    cmd = server_cmd(49152, 10, "0.0.0.0", 8080)
    print("[serve] " + " ".join(cmd), flush=True)
    proc = spawn_server(cmd)
    # Fail fast if the server dies instead of serving an unhealthy endpoint.
    while proc.poll() is None:
        time.sleep(15)
    raise RuntimeError("llama-server exited: " + server_log_tail())
