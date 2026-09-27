"""OpenLLM Studio — H200 cluster validation gauntlet on Modal.

Phases (see .hermes/plans/2026-09-27-h200-cluster-gauntlet.md):
  P0  modal volume create llm-models
      modal run scripts/modal/llama_h200.py::download_model
  A   modal deploy scripts/modal/llama_h200.py          # 1x H200 server
      modal run scripts/modal/llama_h200.py::bench
  B   OLL_GPUS=2 modal deploy scripts/modal/llama_h200.py   # in-container pool

Budget guard: H200 ~= $4.54/hr. Stop with `modal app stop openllm-h200`.
"""

import glob
import os
import urllib.request
import subprocess

import modal

LLAMA_TAG = "b11205"
LLAMA_TARBALL = f"llama-{LLAMA_TAG}-bin-ubuntu-cuda-12.8-x64.tar.gz"
CUDART_TARBALL = f"cudart-{LLAMA_TARBALL}"
RELEASE = f"https://github.com/ggml-org/llama.cpp/releases/download/{LLAMA_TAG}"
# Tarballs extract to /opt/llama-b11205 (binaries + .so at the root of that dir).
LLAMA_DIR = f"/opt/llama-{LLAMA_TAG}"

MODEL_REPO = os.environ.get("OLL_MODEL_REPO", "unsloth/Qwen3.8-27B-GGUF")
MODEL_PATTERN = os.environ.get("OLL_MODEL_PATTERN", "*UD-Q4_K_M*.gguf")
MODEL_DIR = "/models"
GPU_COUNT = int(os.environ.get("OLL_GPUS", "1"))

# Mirrors RuntimeManager spawn flags (src-tauri/src/local_runtime.rs) for
# b11205, where --mlock/--no-mmap were replaced upstream by --load-mode.
SERVE_FLAGS = [
    "-c", "32768",
    "-ngl", "999",
    "--parallel", "10",
    "-fa", "on",
    "-b", "2048", "-ub", "512",
    "--cache-reuse", "256",
    "--cache-type-k", "q8_0", "--cache-type-v", "q8_0",
    "--jinja",
    "--reasoning-format", "auto",
    "--metrics",
]

app = modal.App("openllm-h200")

# Ubuntu 24.04 base: the upstream tarballs are built against its glibc.
image = (
    modal.Image.from_registry("ubuntu:24.04", add_python="3.11")
    # libgomp/libcurl/libnuma/libatomic: the prebuilt ubuntu binaries link them.
    .apt_install("curl", "ca-certificates", "libgomp1", "libcurl4", "libnuma1", "libatomic1")
    .run_commands(
        f"curl -fsSL {RELEASE}/{LLAMA_TARBALL} | tar -xz -C /opt",
        f"curl -fsSL {RELEASE}/{CUDART_TARBALL} | tar -xz -C /opt",
        f"test -x {LLAMA_DIR}/llama-server",
    )
    .pip_install("huggingface_hub[hf_transfer]")
    .env({"HF_HUB_ENABLE_HF_TRANSFER": "1"})
)

volume = modal.Volume.from_name("llm-models", create_if_missing=True)


def find_bin(name: str) -> str:
    exact = f"{LLAMA_DIR}/{name}"
    if os.path.exists(exact):
        return exact
    matches = glob.glob(f"/opt/**/{name}", recursive=True)
    if not matches:
        raise RuntimeError(f"{name} not found in image")
    return matches[0]


def find_model() -> str:
    matches = glob.glob(f"{MODEL_DIR}/**/*.gguf", recursive=True)
    if not matches:
        raise RuntimeError("no GGUF in volume — run download_model first")
    return matches[0]


@app.function(image=image)
def smoke():
    url = "https://icecubesaad--openllm-h200-serve.modal.run"
    for path in ("/health", "/v1/models"):
        try:
            with urllib.request.urlopen(url + path, timeout=60) as r:
                print(f"{path}: {r.status} {r.read(200)!r}")
        except Exception as e:
            print(f"{path}: FAILED {e}")


@app.function(image=image, volumes={MODEL_DIR: volume}, timeout=1800)
def download_model():
    from huggingface_hub import snapshot_download

    # All /opt subdirs hold the .so files next to the binaries.
    os.environ["LD_LIBRARY_PATH"] = ":".join(glob.glob("/opt/*"))
    path = snapshot_download(
        repo_id=MODEL_REPO,
        allow_patterns=[MODEL_PATTERN],
        local_dir=MODEL_DIR,
    )
    volume.commit()
    print(f"cached: {path}")


@app.function(
    image=image,
    gpu=f"H200:{GPU_COUNT}",
    volumes={MODEL_DIR: volume},
    timeout=1800,
    scaledown_window=15 * 60,
)
@modal.concurrent(max_inputs=64)
@modal.web_server(8080, startup_timeout=5 * 60)
def serve():
    os.environ["LD_LIBRARY_PATH"] = ":".join(glob.glob("/opt/*"))
    cmd = [
        find_bin("llama-server"),
        "--host", "0.0.0.0", "--port", "8080",
        "-m", find_model(),
        *SERVE_FLAGS,
    ]
    if GPU_COUNT > 1:
        # Mirrors build_gpu_split_flags: homogeneous pool -> tensor parallelism.
        cmd += [
            "--split-mode", "tensor",
            "--tensor-split", ",".join(["1"] * GPU_COUNT),
        ]
    print("[serve]", " ".join(cmd), flush=True)
    subprocess.run(cmd, check=True)


@app.function(image=image, gpu="H200", volumes={MODEL_DIR: volume}, timeout=1800)
def bench():
    os.environ["LD_LIBRARY_PATH"] = ":".join(glob.glob("/opt/*"))
    cmd = [
        find_bin("llama-bench"),
        "-m", find_model(),
        "-p", "512,2048,8192",
        "-n", "128",
        "-ngl", "999",
        "-fa", "on",
        "-ctk", "q8_0", "-ctv", "q8_0",
        "-r", "2",
    ]
    print("[bench]", " ".join(cmd), flush=True)
    subprocess.run(cmd, check=True)
