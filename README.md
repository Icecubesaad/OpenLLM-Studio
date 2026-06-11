<p align="center">
  <img src="https://raw.githubusercontent.com/Icecubesaad/OpenLLM-Studio/main/public/logo.png" width="120" alt="OpenLLM Studio Logo" />
</p>

<h1 align="center">OpenLLM Studio</h1>

<p align="center">
  <strong>Run local LLMs without the hassle</strong>
</p>

<p align="center">
  <a href="https://github.com/Icecubesaad/OpenLLM-Studio/stargazers">
    <img src="https://img.shields.io/github/stars/Icecubesaad/OpenLLM-Studio?color=yellow&style=flat" alt="Stars">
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
  <a href="#contributing">Contribute</a>
</p>

---

A beautiful, modern desktop application for managing and interacting with local AI models. Features an **autonomous coding agent** that can write, edit, and manage code across your entire project. Run AI entirely on your machine — no data leaves your computer.

```
┌─────────────────────────────────────┐
│  INSTALLER SIZE         ████████ 5MB│
│  GPU ACCELERATION       ████████ YES │
│  PRIVACY                ████████ 100%│
│  OFFLINE                ████████ YES │
│  AUTONOMOUS AGENT       ████████ YES │
└─────────────────────────────────────┘
```

- **Tiny installer** — 5MB download, binaries fetched on-demand
- **GPU acceleration** — Auto-detect and download CUDA/Vulkan/Metal binaries
- **100% private** — Everything runs locally, no data leaves your machine
- **Autonomous coding agent** — Completes entire tasks, not just suggestions
- **HuggingFace integration** — Search and download GGUF models directly
- **AI-powered recommendations** — Get model suggestions based on your hardware
- **Project selector** — Startup screen with recent projects and quick folder open
- **Custom code editor** — Warm orange/amber Monaco theme, italic font, configurable
- **MCP Marketplace** — 20+ one-click MCP server integrations
- **Document parsing** — Attach PDF, DOCX, or text files to agent conversations

## Features

### 🚀 Startup Screen
- App opens immediately to a project selection screen with the coding-window aesthetic
- Recent projects list with one-click reopen
- Open Folder button for new projects
- Quick links to Chat and Model Library

### 🎨 Modern UI
- Clean, dark-themed interface with warm orange accent (`#C15F3C`)
- Custom Monaco editor theme (orange/amber palette, no blue/white, italic code)
- Smooth animations and transitions
- Slate-gray (`#1a1a18`) backgrounds matching the coding window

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

### 💻 Coding Screen
- **Autonomous AI Agent**: Completes entire coding tasks, not just suggestions
- **Integrated IDE**: File explorer, multi-tab editor, and terminal
- **Visual Diff Viewer**: Review changes before accepting
- **Multi-File Operations**: Agent works across your entire project
- **Command Execution**: Run npm, git, and other commands with approval
- **Session Management**: Multiple chat sessions for different tasks
- **Keyboard Shortcuts**: Efficient workflow with hotkeys
- **Cross-Platform**: Works on Windows, macOS, and Linux
- **Config Panel**: Editor preferences (font size/family, word wrap, minimap) + TypeScript compiler flags (write to tsconfig.json)
- **Drag-and-Drop**: Move files and folders between directories in the file explorer
- **Create Under Selected Directory**: New files/folders are placed in the currently selected directory

### ⚙️ Config Panel
- Access via the **sliders icon** in the coding window activity bar
- **Editor preferences**: font size, font family, tab size, word wrap, minimap, line numbers
- **TypeScript compiler flags**: JSX mode (`react-jsx`, `preserve`, `react`), strict mode toggle, target, module, moduleResolution
- Changes write directly to `tsconfig.json`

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

| Platform | Download | Size |
|----------|----------|------|
| Windows | `OpenLLM-Studio_x64-setup.exe` | ~5 MB |
| macOS (Apple Silicon) | Coming Soon | - |
| macOS (Intel) | Coming Soon | - |
| Linux | Coming Soon | - |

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

## Coding Screen

The Coding Screen is an integrated development environment with an autonomous AI agent that can complete entire coding tasks.

### Key Features

- **Autonomous Agent**: Describe what you want to build, and the agent will create it
- **File Operations**: Read, write, edit, delete, and rename files
- **Code Search**: Find patterns across your codebase
- **Terminal Integration**: Execute commands with approval
- **Diff Viewer**: Review all changes before accepting
- **Session Persistence**: Multiple chat sessions for different tasks
- **Config Panel**: Adjust editor settings (font, tab size, word wrap) and TypeScript compiler flags
- **Drag-and-Drop**: Move files and folders between directories
- **Smart Create**: New files/folders are created under the currently selected directory
- **Keyboard Shortcuts**: `Ctrl+S` to save, `Ctrl+\`` for terminal, `Ctrl+/` for help

### How It Works

1. **Open a Project**: Select a folder to work in
2. **Describe Your Task**: "Create a React component for a user profile card"
3. **Review Changes**: See proposed changes in a visual diff viewer
4. **Accept or Reject**: Apply changes you like, reject ones you don't
5. **Iterate**: Continue refining until the task is complete

### Example Tasks

- "Create a REST API with Express and add error handling"
- "Refactor this function to use async/await"
- "Add TypeScript types to all components"
- "Fix the bug in the authentication logic"
- "Write tests for the user service"

See [CODING_SCREEN_GUIDE.md](CODING_SCREEN_GUIDE.md) for detailed documentation.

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
│   ├── pages/              # Page components (LandingPage, CodingPage, etc.)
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

MIT License - see [LICENSE](LICENSE) for details.

---

## Acknowledgments

- [llama.cpp](https://github.com/ggml-org/llama.cpp) - High-performance LLM inference
- [Tauri](https://tauri.app) - Desktop application framework
- [React](https://react.dev) - UI framework
- [Tailwind CSS](https://tailwindcss.com) - Styling
- [HuggingFace](https://huggingface.co) - Model hosting