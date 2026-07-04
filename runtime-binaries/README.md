# llama.cpp Runtime Binaries

This folder holds the llama.cpp binaries used by OpenLLM Studio for local inference.

## Layout

Each subfolder targets one OS + GPU-backend combination:

- `win-cuda` — Windows NVIDIA CUDA
- `win-vulkan` — Windows cross-vendor Vulkan (AMD/Intel/NVIDIA)
- `win-hip` — Windows AMD ROCm/HIP
- `macos-metal` — macOS Apple Metal
- `macos-vulkan` — macOS Vulkan fallback
- `linux-cuda` — Linux NVIDIA CUDA
- `linux-vulkan` — Linux cross-vendor Vulkan
- `linux-rocm` — Linux AMD ROCm/HIP
- `linux-sycl` — Linux Intel SYCL
- `linux-openvino` — Linux Intel OpenVINO

## Expected contents

Every folder should contain the extracted `llama-server`, `llama-cli`, and `rpc-server` binaries for that platform, plus any required runtime libraries.

## How binaries get here

During build/packaging, download the matching archive from the official llama.cpp release pinned in the manifest files, extract it into the corresponding folder, and ship the folder with the app installer. At runtime the app selects the correct folder based on the detected OS and GPU backend.

## Pinned version

Release `b9551` (or newer as configured in each `manifest.json`).
