import type { IconName } from "../components/icons";

/** Derived from src-tauri/src/llama_binaries.rs (BinaryVariant, recommend_binary, download URLs and expected sizes). */
export interface Runtime {
  gpu: string;
  build: string;
  platforms: string;
  size: string;
  icon: IconName;
  note?: string;
}

export const RUNTIMES: Runtime[] = [
  { gpu: "NVIDIA", build: "CUDA 12.4 or 13.1", platforms: "Windows, Linux", size: "about 200 MB", icon: "cpu", note: "CUDA 12.4 is the default recommendation." },
  { gpu: "AMD", build: "Vulkan", platforms: "Windows, Linux", size: "about 180 MB", icon: "cpu" },
  { gpu: "Intel GPU", build: "SYCL", platforms: "Windows", size: "about 220 MB", icon: "cpu", note: "On Linux, Intel machines use the CPU build." },
  { gpu: "Apple silicon", build: "Metal", platforms: "macOS", size: "about 150 MB", icon: "laptop", note: "Intel Macs use the CPU build." },
  { gpu: "No supported GPU", build: "CPU", platforms: "Windows, macOS, Linux", size: "about 120 MB", icon: "monitor" },
];
