<p align="center">
  <img src="https://raw.githubusercontent.com/Icecubesaad/OpenLLM-Studio/main/public/logo.png" width="120" alt="OpenLLM Studio Logo" />
</p>

<h1 align="center">OpenLLM Studio</h1>

<p align="center">
  <strong>A local workshop for open-source models: run them, chat with them, and hand them real coding work.</strong>
</p>

<p align="center">
  <a href="https://github.com/Icecubesaad/OpenLLM-Studio/stargazers">
    <img src="https://img.shields.io/github/stars/Icecubesaad/OpenLLM-Studio?color=f7a41d&style=flat" alt="Stars">
  </a>
  <a href="https://github.com/Icecubesaad/OpenLLM-Studio/commits/main">
    <img src="https://img.shields.io/github/last-commit/Icecubesaad/OpenLLM-Studio/main" alt="Last Commit">
  </a>
  <a href="LICENSE">
    <img src="https://img.shields.io/github/license/Icecubesaad/OpenLLM-Studio" alt="License">
  </a>
  <a href="https://github.com/Icecubesaad/OpenLLM-Studio/releases">
    <img src="https://img.shields.io/github/v/release/Icecubesaad/OpenLLM-Studio?include_prereleases&style=flat" alt="Release">
  </a>
</p>

<p align="center">
  <a href="#features">Features</a> •
  <a href="#installation">Install</a> •
  <a href="#building-from-source">Build</a> •
  <a href="#runtime-binaries">Binaries</a> •
  <a href="#the-agent">The agent</a> •
  <a href="#website">Website</a> •
  <a href="#contributing">Contribute</a>
</p>

---

OpenLLM Studio is a desktop app for people who run open-source models on their own hardware. It detects your GPU, installs the right llama.cpp runtime, manages your GGUF library, and includes an **agent tab** that plans, edits files, runs commands and verifies its own work — with every change reviewable and every risky action approved by you. Nothing leaves your machine unless you connect a cloud provider.

- **Small installer** — about 5 MB; runtime binaries download on demand for your GPU (CUDA, Vulkan, SYCL, Metal or CPU)
- **Private by default** — models, projects and chat history stay local; provider keys are stored in an encrypted vault
- **Agent tab** — plan, tool calls, approvals, diffs and test runs in one conversation; sessions, checkpoints and rewind
- **Model library** — search and download GGUF models from Hugging Face, with hardware-fit guidance
- **MCP and skills** — one-click MCP servers and reusable agent skills
- **Documents** — attach PDF, DOCX or text files as context; parsed locally
- **Teams** — licence activation, seats, audit log and compliance export for organisations

## Features

### 🚀 Start screen
- Opens to your projects: recent folders with one-click reopen, plus Open folder
- A readout of your machine (GPU, memory, runtime) with the next step to take
- Quick links to Chat and the Model library

### 🎨 Interface
- Dark slate interface with a single sodium-amber accent
- Bundled fonts (Bricolage Grotesque, IBM Plex Sans and Mono) — no font CDN calls
- Keyboard-first, visible focus, reduced-motion aware

### 📚 Model Management
- **My Library**: View and manage your downloaded models
- **Browse**: Discover curated AI models optimized for local execution
- **HuggingFace Integration**: Search and download GGUF models from HuggingFace
- **Model Wizard**: AI-powered recommendations based on your hardware

### 💬 Chat Interface
- Multi-conversation support
- Real-time streaming responses
- Model switching on the fly
- Conversation history
- **Attach documents**: Upload PDF, DOCX, or text files as context (via paperclip button)

### 🤖 Agent tab
- **Autonomous agent**: completes whole tasks — reads, edits, searches and runs commands across your project
- **Plan and act**: review the plan before it touches files
- **Approvals**: file writes and shell commands ask first; choose once, per command prefix, or per session
- **Diffs**: every change is shown as a reviewable diff
- **Sessions**: multiple tasks per project, checkpoints and rewind
- **Subagents, skills and MCP**: delegate sub-tasks, add reusable skills, connect MCP servers
- **Works with local and cloud models**: llama.cpp locally, or OpenRouter, OpenAI and Claude with your own key

### 📄 Document Parsing
- Attach files to agent conversations via the **paperclip button** in chat input
- Supported formats: PDF, DOCX, TXT, Markdown, CSV, JSON, XML, YAML, TOML
- Fully local parsing (no API calls) — PDF via `lopdf`, DOCX via `quick-xml`+`zip`
- Text content is injected as agent context

### 🧩 MCP Marketplace (v2.0)
- **20 curated MCP servers** ready to install — GitHub, GitLab, Filesystem,
  Playwright, Puppeteer, Postgres, SQLite, Brave Search, Fetch, Memory,
  Sequential Thinking, Time, Google Maps, Slack, Google Drive, Context7,
  Linear, Notion, Sentry, Figma.
- **One-click install** — the form opens pre-filled with command, args, and
  any required env vars.
- **Per-server start/stop** with live status, error display, and tool list
- **Agent integration** — running MCP tools are exposed as
  `mcp_<server>__<tool>` callable by the agent
- **Background startup** — servers start after the window opens (no startup delay)
- **Smithery integration** — browse and install from [smithery.ai](https://smithery.ai)
- Open with **Ctrl+Shift+M**

### ⚡ Smart Downloads
- Automatic retry on network failures (up to 3 attempts)
- Resume capability for interrupted downloads
- Real-time progress tracking
- Intelligent error handling

### 🔧 Advanced Features
- Hardware detection (GPU, RAM, CPU)
- On-demand binary downloads for GPU acceleration
- Optimization settings
- License management (Pro features)
- Performance dashboard

---

## Installation

### Download Pre-built Binaries

Download the latest release for your platform:

| Platform | Installer |
|----------|-----------|
| Windows (x64) | `.msi` / `.exe` setup |
| macOS (Apple Silicon, Intel) | `.dmg` |
| Linux (x64) | `.deb` / `.AppImage` |

Installers are published on the [Releases](https://github.com/Icecubesaad/OpenLLM-Studio/releases) page. Each ships with a `.sig` signature that the in-app updater verifies.

### First Run Experience

On first launch, the app will:
1. **Detect your hardware** — GPU, RAM, CPU
2. **Recommend the best runtime** — CPU, CUDA, Vulkan, or Metal
3. **Download optimized binaries** — Only what you need (~100-200 MB)

This keeps the installer tiny while ensuring you get GPU acceleration when available.

---

## Building from Source

### Prerequisites

- **Node.js** 20.19+ or 22.12+
- **Rust** (latest stable)
- **System dependencies** (see below)

### System Dependencies

#### Windows
```bash
# Install Microsoft Visual Studio C++ Build Tools
# Download from: https://visualstudio.microsoft.com/visual-cpp-build-tools/
```

#### macOS
```bash
xcode-select --install
```

#### Linux (Ubuntu/Debian)
```bash
sudo apt update
sudo apt install -y libwebkit2gtk-4.1-dev libappindicator3-dev librsvg2-dev patchelf libgtk-3-dev libayatana-appindicator3-dev
```

### Build Steps

1. Clone the repository:
```bash
git clone https://github.com/Icecubesaad/OpenLLM-Studio.git
cd OpenLLM-Studio
```

2. Install dependencies:
```bash
npm install
```

3. Run in development mode:
```bash
npm run tauri dev
```

4. Build for production:
```bash
npm run tauri build
```

The built application will be in `src-tauri/target/release/bundle/`.

---

## Runtime Binaries

OpenLLM Studio uses [llama.cpp](https://github.com/ggml-org/llama.cpp/releases) binaries for local inference. These are downloaded on-demand based on your hardware.

### Available Variants

| Variant | Platform | Description |
|---------|----------|-------------|
| CPU | All | Pure CPU inference |
| CUDA 12.4 | Windows, Linux | NVIDIA GPUs |
| CUDA 13.1 | Windows, Linux | NVIDIA GPUs (newer) |
| Vulkan | Windows, Linux | AMD/Intel GPUs |
| Metal | macOS | Apple Silicon |

### Manual Download

If you prefer to manually download binaries, get them from the official [llama.cpp releases](https://github.com/ggml-org/llama.cpp/releases) page.

### Binary Storage

- **Windows**: `%APPDATA%\com.openllm.studio\llama-binaries\`
- **macOS**: `~/Library/Application Support/com.openllm.studio/llama-binaries/`
- **Linux**: `~/.config/com.openllm.studio/llama-binaries/`

---

## The agent

The agent tab hands a task to a model and keeps you in control of what it does.

### How it works

1. **Open a project**: choose a folder to work in
2. **Describe the task**: "Add input validation to the signup form and write tests"
3. **Review the plan**: the agent lists what it intends to do
4. **Approve actions**: file edits and commands are shown before they run
5. **Check the result**: diffs, test output and a summary of what changed

### Example tasks

- "Create a REST API with Express and add error handling"
- "Refactor this function to use async/await"
- "Fix the bug in the authentication logic"
- "Write tests for the user service"

---

## Website

The marketing site lives in `site/` (Vite + React, static output).

```bash
npm run site:dev     # http://localhost:1430
npm run site:build   # outputs site/dist, deployable to any static host
```

---

## Configuration

### HuggingFace Token

For accessing private models or increased rate limits:
1. Go to Settings
2. Navigate to HuggingFace section
3. Enter your HF token

---

## Architecture

- **Frontend**: React + TypeScript + Tailwind CSS (code-split via lazy imports)
- **Backend**: Rust + Tauri v2
- **Database**: SQLite (via tauri-plugin-sql + rusqlite)
- **AI Runtime**: llama.cpp (on-demand download)
- **Model Recommendations**: OpenRouter API
- **Document Parsing**: lopdf (PDF), quick-xml + zip (DOCX)
- **MCP Protocol**: JSON-RPC over stdio/SSE transport

---

## Project Structure

```
OpenLLM-Studio/
├── src/                    # React frontend
│   ├── components/         # UI components
│   ├── hooks/              # Custom React hooks
│   ├── pages/              # Page components (LandingPage, CodingPage, SettingsPage, etc.)
│   ├── lib/                # Utilities, types, and Tauri bindings
│   ├── store/              # Zustand state management
│   └── test/               # Test suite
├── src-tauri/              # Rust backend
│   ├── src/                # Rust source code
│   │   ├── mcp/            # MCP server integration
│   │   ├── lsp/            # Language server protocol
│   │   ├── document_parser.rs  # PDF/DOCX/TXT parsing
│   │   └── coding_commands.rs  # File ops, search, agent chat
│   ├── migrations/         # Database migrations
│   └── icons/              # App icons
├── .github/workflows/      # CI/CD pipelines
└── public/                 # Static assets
```

---

## Development

### Frontend Development
```bash
npm run dev
```

### Backend Development
```bash
cd src-tauri
cargo check
cargo test
```

### Type Checking
```bash
npm run build
```

---

## Troubleshooting

### GPU Not Detected

1. Ensure you have the latest GPU drivers installed
2. For NVIDIA: Install [CUDA Toolkit](https://developer.nvidia.com/cuda-downloads)
3. For AMD: Install latest drivers from [AMD Support](https://www.amd.com/en/support)
4. Check Settings → General → Hardware Info

### Binary Download Fails

1. Check your internet connection
2. Try a different variant (Settings → General → Runtime Engine)
3. Use CPU variant as fallback
4. Check firewall/proxy settings

### Build Errors

1. Ensure Node.js version is 20.19+ or 22.12+
2. Clear node_modules: `rm -rf node_modules && npm install`
3. Clear Rust build cache: `cd src-tauri && cargo clean`
4. Install system dependencies (see above)

---

## Contributing

Contributions are welcome! Please feel free to submit a Pull Request.

1. Fork the repository
2. Create your feature branch (`git checkout -b feature/amazing-feature`)
3. Commit your changes (`git commit -m 'Add amazing feature'`)
4. Push to the branch (`git push origin feature/amazing-feature`)
5. Open a Pull Request

---

## License

Business Source License 1.1 with an additional use grant: personal, non-commercial and evaluation use is free; commercial use needs a commercial licence. See [LICENSE](LICENSE) for the full terms.

---

## Acknowledgments

- [llama.cpp](https://github.com/ggml-org/llama.cpp) - High-performance LLM inference
- [Tauri](https://tauri.app) - Desktop application framework
- [React](https://react.dev) - UI framework
- [Tailwind CSS](https://tailwindcss.com) - Styling
- [HuggingFace](https://huggingface.co) - Model hosting