# OpenLLM Studio

**Version 2.0.0** — A privacy-first, local-first AI desktop application that combines local LLM management, a chat interface, an autonomous coding agent, and an IDE-like coding environment into a single, beautiful native app.

---

## Table of Contents

- [What Is OpenLLM Studio?](#what-is-openllm-studio)
- [Tech Stack](#tech-stack)
- [Architecture Overview](#architecture-overview)
- [Frontend Architecture](#frontend-architecture)
- [Rust Backend Architecture](#rust-backend-architecture)
- [Key Features](#key-features)
- [Database Schema](#database-schema)
- [Security & Privacy](#security--privacy)
- [Cross-Platform Support](#cross-platform-support)
- [How It All Fits Together](#how-it-all-fits-together)

---

## What Is OpenLLM Studio?

OpenLLM Studio is a **native desktop application** (built with Tauri v2) that brings AI language models to your local machine. Unlike cloud-based AI tools like ChatGPT or Claude, OpenLLM Studio runs **everything on your own computer** — models, inference, file operations, and agent execution all happen locally with no data leaving your machine.

It serves four main use cases:

1. **Local LLM Runtime** — Downloads and runs GGUF format models (from HuggingFace) using an embedded `llama.cpp` server. Auto-detects your GPU (NVIDIA, AMD, Apple Metal, Intel) and downloads the optimal pre-built binary for your hardware.

2. **Multi-Provider Chat** — A full-featured chat interface supporting local models AND cloud providers (OpenRouter, OpenAI, Claude API) in a single unified experience with conversation management, streaming responses, and document attachments.

3. **Autonomous Coding Agent** — An AI-powered software engineering assistant that can read, write, edit, and search code across your entire project, execute shell commands, run tests, delegate sub-tasks to specialized sub-agents, and orchestrate multi-file changes — all through an agentic chat interface with 20+ tool capabilities.

4. **IDE-Like Coding Environment** — A lightweight but powerful code editor built on Monaco (the engine behind VS Code) with a file explorer, multi-tab editing, an integrated terminal (xterm.js), visual diff viewer, global search, LSP code intelligence (go-to-definition, references, hover), and MCP (Model Context Protocol) tool integration.

---

## Tech Stack

| Layer | Technology |
|-------|-----------|
| **Frontend** | React 18, TypeScript 5, Tailwind CSS 3 |
| **Desktop Shell** | Tauri v2 (Rust-based native shell via WebView2 on Windows, WKWebView on macOS, WebKitGTK on Linux) |
| **Backend** | Rust 2021 edition, Tokio async runtime |
| **Database** | SQLite (via `rusqlite` + `tauri-plugin-sql`) |
| **Bundler** | Vite 7 (frontend), Tauri (desktop bundle) |
| **State** | Zustand (lightweight React state store) |
| **Editor** | Monaco Editor (`@monaco-editor/react`) |
| **Terminal** | xterm.js (frontend) + portable-pty (Rust backend) |
| **AI Runtime** | llama.cpp (embedded, auto-downloaded per hardware) |
| **HTTP Client** | reqwest (Rust streaming HTTP) |
| **Document Parsing** | lopdf (PDF), quick-xml + zip (DOCX) |
| **Testing** | Vitest (unit), WebdriverIO (E2E), cargo test (Rust) |
| **CI/CD** | GitHub Actions (Windows, macOS x86_64 + aarch64, Linux builds) |

---

## Architecture Overview

```
┌─────────────────────────────────────────────────────────────────┐
│                    Tauri Desktop Shell (Rust)                    │
│  ┌───────────────────────────────────────────────────────────┐  │
│  │              WebView (Frontend)                          │  │
│  │  ┌─────────┐ ┌───────────┐ ┌───────────┐ ┌──────────┐  │  │
│  │  │ Chat    │ │ Coding    │ │ Model     │ │ Settings │  │  │
│  │  │ Page    │ │ Page      │ │ Library   │ │ Page     │  │  │
│  │  └────┬────┘ └─────┬─────┘ └─────┬─────┘ └────┬─────┘  │  │
│  │       │             │             │             │         │  │
│  │  ┌────┴─────────────┴─────────────┴─────────────┴────┐  │  │
│  │  │              Zustand Store (appStore)              │  │  │
│  │  └────────────────────────┬──────────────────────────┘  │  │
│  │                           │                              │  │
│  │              ┌────────────┴────────────┐                 │  │
│  │              │  Tauri IPC (invoke)     │                 │  │
│  │              └────────────┬────────────┘                 │  │
│  └───────────────────────────┼──────────────────────────────┘  │
│                              │                                  │
│  ┌───────────────────────────┼──────────────────────────────┐  │
│  │          Rust Backend     │                              │  │
│  │  ┌────────────────────────┴────────────────────────┐    │  │
│  │  │             Commands Layer (40+ IPC)             │    │  │
│  │  │  Chat │ Models │ Coding │ Terminal │ MCP │ LSP  │    │  │
│  │  └────────┬───────┬───────┬──────────┬──────┬──────┘    │  │
│  │           │       │       │          │      │            │  │
│  │  ┌────────┴───┐ ┌─┴──────┴──┐ ┌─────┴──────┴──┐        │  │
│  │  │ Database   │ │ Runtime   │ │ Services      │        │  │
│  │  │ (SQLite)   │ │ Manager   │ │ (MCP, LSP,    │        │  │
│  │  │            │ │ (llama    │ │  Terminal,    │        │  │
│  │  │            │ │  server)  │ │  File Watch)  │        │  │
│  │  └────────────┘ └───────────┘ └────────────────┘        │  │
│  └──────────────────────────────────────────────────────────┘  │
└─────────────────────────────────────────────────────────────────┘
```

The application follows a **two-process architecture**:

- **Frontend (WebView)**: React SPA rendering the UI, managing local state via Zustand, and communicating with the backend exclusively through Tauri's IPC `invoke` mechanism.
- **Backend (Rust)**: Native Rust binary that owns all I/O — database, filesystem, subprocess management (llama.cpp, terminals, MCP servers, LSP servers), hardware detection, and network requests.

There is **no HTTP server** between frontend and backend — communication happens through Tauri's JSON-RPC style IPC bridge, which is significantly faster and more secure than a local web server.

---

## Frontend Architecture

### Pages (React Router)

The app has 5 main pages managed through React Router:

| Page | Route | Purpose |
|------|-------|---------|
| **LandingPage** | `/` | App loading/setup screen with hardware scanning and initialization progress |
| **ChatPage** | `/chat` | Multi-conversation chat interface with local and cloud models |
| **ModelLibraryPage** | `/models` | Browse, search, download, and manage GGUF models |
| **CodingPage** | `/coding` | Full IDE workspace with agent, editor, terminal, file explorer |
| **SettingsPage** | `/settings` | Hardware info, optimizer, runtime config, API keys, preferences |

### Component Structure

```
src/
├── components/
│   ├── CodingWindow/         (18 sub-components)
│   │   ├── CodeEditor.tsx        — Monaco editor with custom theme
│   │   ├── FileExplorer.tsx      — Tree-based file navigation
│   │   ├── TerminalPanel.tsx     — xterm.js integrated terminal
│   │   ├── AgentChatPanel.tsx    — Coding agent chat interface
│   │   ├── DiffViewer.tsx        — Visual diff display
│   │   ├── SearchPanel.tsx       — Global search across workspace
│   │   ├── ConfigPanel.tsx       — Agent configuration settings
│   │   ├── McpPanel.tsx          — MCP server management UI
│   │   └── ...
│   ├── ChatInterface.tsx     — Core chat UI component
│   ├── ConversationList.tsx  — Sidebar conversation list
│   ├── MessageList.tsx       — Streaming message display
│   ├── ModelLibrary.tsx      — Model management UI
│   ├── ModelWizard.tsx       — Step-by-step model selector
│   ├── HardwareInfo.tsx      — Hardware detection display
│   └── ...
├── hooks/                    (16 custom React hooks)
│   ├── useOllamaHealth.ts       — Polls runtime health status
│   ├── useBinaryManager.ts     — Manages llama.cpp binary downloads
│   ├── useCloudModels.ts       — Fetches available cloud provider models
│   ├── useConversations.ts     — CRUD for chat conversations
│   ├── useMessages.ts          — CRUD for chat messages
│   ├── useHardwareInfo.ts      — GPU/RAM/CPU detection
│   ├── useHfSearch.ts          — HuggingFace model search
│   ├── useHfModelFiles.ts      — List model files from HuggingFace
│   ├── useHfDownload.ts        — Download models with progress
│   ├── useModels.ts            — Installed model management
│   ├── useOptimizationSettings.ts — Inference parameter management
│   └── ...
├── store/
│   └── appStore.ts           — Single Zustand store for all global state
├── lib/
│   ├── coding/               — Coding agent system (18 files)
│   │   ├── agents.ts             — Agent persona definitions
│   │   ├── tools.ts              — Tool definitions (20+ tools)
│   │   ├── toolExecutor.ts       — Routes tool calls to Rust backend
│   │   ├── subagents.ts          — Sub-agent delegation system
│   │   ├── toolCallParser.ts     — Parses LLM tool call output
│   │   ├── mcpMarketplace.ts     — MCP marketplace data
│   │   └── smithery.ts           — Smithery MCP integration
│   ├── types.ts              — TypeScript type definitions
│   └── utils.ts              — Utility functions
└── data/
    └── mcpMarketplace.json   — 20+ MCP server definitions
```

### State Management (Zustand)

A single Zustand store (`appStore.ts`) manages all global state:

```
appStore {
  // Connection
  ollamaConnected, ollamaVersion

  // Models
  models[], loadedModel, modelLoading

  // Conversations
  conversations[], conversationsLoading
  currentConversationId, messages[]
  streamingMessage

  // Hardware
  hardwareInfo, hardwareDetected

  // Optimization
  optimizationSettings

  // HuggingFace
  hfToken, hfTokenValid
  hfDownloads[]

  // API Keys
  openrouterKey, claudeKey, openaiKey

  // Editor Preferences
  fontSize, fontFamily, tabSize, wordWrap, minimap

  // UI
  toasts[], releaseInfo
  workspaceRoot
}
```

### Coding Agent System (`src/lib/coding/`)

The coding agent is the most sophisticated part of the frontend:

**Agent Personas** (defined in `agents.ts`):

| Agent | Tools Available | Purpose |
|-------|----------------|---------|
| `build` | All tools | Full autonomous coding — read, write, edit, search, execute, delegate |
| `plan` | Read-only (read_file, glob, grep, search_code, lsp, webfetch, websearch) | Research and planning only, no destructive actions |
| `general` | File ops + search | General file and code operations |
| `explore` | Search + webfetch + websearch | Codebase exploration and research |
| `compaction` | (Hidden) | Compresses conversation history to stay within context window |
| `title` | (Hidden) | Auto-generates conversation titles |

**Tool System** (20+ tools in `tools.ts`):

| Category | Tools |
|----------|-------|
| **File I/O** | `read_file`, `write_file`, `edit_file`, `apply_patch`, `batch_patch`, `create_directory`, `delete_path`, `rename_path` |
| **Search** | `glob`, `grep`, `search_code` |
| **Execution** | `run_command`, `run_tests`, `start_process`, `read_process_output`, `kill_process`, `list_processes` |
| **Code Intelligence** | `lsp` (go-to-definition, references, hover, symbols) |
| **Web** | `webfetch`, `websearch` |
| **Agent Management** | `todowrite`, `task` (delegate to sub-agent), `attempt_completion` |
| **Interaction** | `ask_user_question` |

**Sub-Agent System** (`subagents.ts`): The primary agent can spawn specialized sub-agents for complex multi-step tasks. Sub-agents are isolated, have their own context, and report back results to the primary agent.

---

## Rust Backend Architecture

### Entry Point & Setup

The Rust backend starts in `main.rs`, which calls `openllm_studio_lib::run()` from `lib.rs`. The `setup()` function initializes:

```
setup():
  1. Create app data directory (platform-specific)
  2. Initialize file logging (release mode only)
  3. Run SQLite migrations (versions 1-10)
  4. Enable SQLite WAL mode for performance
  5. Create RuntimeManager (llama.cpp subprocess lifecycle)
  6. Apply saved optimization settings
  7. Create DownloadManager (HuggingFace model downloads)
  8. Create TerminalManager (PTY subprocess management)
  9. Create ProcessManager (background process tracking)
  10. Create FileWatcherManager (workspace file change notifications)
  11. Create McpManager (MCP server lifecycle management)
  12. Create LspManager (Language Server Protocol management)
  13. Set up system tray menu
  14. Register 40+ Tauri IPC commands
```

### Key Backend Modules

| Module | File | Purpose |
|--------|------|---------|
| **local_runtime** | `local_runtime.rs` | Manages the embedded `llama.cpp` server process. Handles health checks, model loading (via Modelfile creation), streaming chat completions, OpenAI-compatible API calls. Supports graceful hot-swapping (kills old runtime, starts new one). Bridges to cloud providers (OpenRouter, Claude, OpenAI) with streaming support. |
| **commands** | `commands.rs` | 40+ Tauri IPC commands — the central bridge between frontend and backend. All database operations, API calls, hardware detection, and file operations are exposed here. |
| **coding_commands** | `coding_commands.rs` | File system operations for the coding agent (read, write, edit, list, search), agent session management, diff application, git integration. Includes path traversal protection. |
| **mcp/** | `mcp/mod.rs`, `mcp/mcp_manager.rs`, etc. | Model Context Protocol integration. Manages MCP server lifecycle (start/stop), JSON-RPC communication over stdio/SSE, tool listing and invocation. Supports 20+ MCP servers. |
| **lsp/** | `lsp/mod.rs`, `lsp/lsp_manager.rs`, etc. | Language Server Protocol integration. Manages LSP server lifecycle, supports go-to-definition, find references, hover, document/workspace symbols, and language auto-detection. |
| **hardware** | `hardware.rs` | Cross-platform GPU detection: NVIDIA via `nvidia-smi`, AMD via `rocm-smi`, Apple Metal via `sysctl`, Intel via Vulkan. Also detects RAM, CPU cores, and disk space. |
| **huggingface** | `huggingface.rs` | HuggingFace API client: search models, list files, download GGUF files with resume support, validate tokens. |
| **models** | `models.rs` | All shared data type definitions: Model, Conversation, Message, ChatMessage, ToolCallResult, InferenceMetrics, HardwareInfo, OptimizationSettings, ChatOptions, and many more. |
| **document_parser** | `document_parser.rs` | Local document parsing: PDF (via `lopdf` with fallback extraction), DOCX (`zip` + `quick-xml`), and plain text files. |
| **db** | `db.rs` | SQLite database operations: CRUD for conversations, messages, optimization settings, hardware info, agent sessions. |
| **optimization** | `optimization.rs` | Computes optimal inference parameters (context size, GPU layers, batch size, threads, flash attention, speculative decoding, prompt caching) based on detected hardware specs. |
| **terminal** | `terminal.rs` | PTY (pseudo-terminal) management using `portable-pty`. Supports multiple concurrent terminals, background process tracking, and full shell integration. |
| **file_watcher** | `file_watcher.rs` | Workspace file change monitoring using the `notify` crate. Enables instant workspace sync for the file explorer and code intelligence. |
| **search_commands** | `search_commands.rs` | Glob and grep search across the workspace using `globset` and `ignore` crates, respecting `.gitignore`. |
| **web_commands** | `web_commands.rs` | Web fetch and search capabilities exposed to the coding agent. |
| **error** | `error.rs` | Centralized error types with serialization for IPC transport. |
| **permissions** | `permissions.rs` | Permission management for tool execution (ask-user, approved, denied). |
| **sandbox** | `sandbox.ts` (TS) | Command **risk policy** (classify/block/approve) — not OS-level isolation. |
| **metrics** | `metrics.rs` | Performance metrics collection and reporting. |
| **loop_detector** | `loop_detector.rs` | Detects and prevents agent infinite loops. |
| **memory_optimizer** | `memory_optimizer.rs` | Memory optimization strategies for running large models alongside the coding agent. |
| **test_generator** | `test_generator.rs` | AI-powered test generation capabilities. |
| **quantization** | `quantization.rs` | Model quantization support (GGUF format conversion). |
| **model_recommender** | `model_recommender.rs` | AI-powered model recommendations based on hardware and use case. |
| **model_router** | `model_router.rs` | Routes requests to the appropriate model (local vs cloud). |
| **personalization** | `personalization.rs` | User preference learning and personalization. |
| **compliance** | `compliance.rs`, `gdpr_reporter.rs`, `hipaa_reporter.rs` | Compliance framework with GDPR and HIPAA report generation. |
| **audit_logger** | `audit_logger.rs` | Comprehensive audit logging for all agent actions. |
| **app_logging** | `app_logging.rs` | Application-level logging infrastructure. |
| **self_check** | `self_check.rs` | Self-diagnostic checks for system health. |
| **telemetry** | `telemetry.rs` | Optional telemetry (opt-in, privacy-preserving). |
| **team_config** | `team_config.rs` | Team-based configuration management. |
| **backend_router** | `backend_router.rs` | Backend API routing for extensibility. |

---

## Key Features

### 1. Local LLM Runtime

- **Embedded llama.cpp**: Downloads the right pre-built `llama.cpp` binary for your hardware (CUDA, Vulkan, Metal, or CPU-only) automatically.
- **Model Loading**: Loads GGUF models via Modelfile creation, supporting context length, GPU layers, and all llama.cpp parameters.
- **Health Monitoring**: Continuously polls the runtime health, auto-restarts on failure.
- **Graceful Hot-Swap**: Switching models kills the old process and starts a new one cleanly.
- **Inference Metrics**: Tracks tokens/second, memory usage, and other performance stats.

### 2. Model Management

- **Curated Library**: Pre-selected, high-quality GGUF models (Llama, Mistral, Qwen, DeepSeek, Phi, and more).
- **HuggingFace Browser**: Full search and filter interface for 100,000+ GGUF models on HuggingFace.
- **Download Manager**: Concurrent downloads with progress tracking, pause/resume, and cancellation.
- **Model Wizard**: Step-by-step model selector that recommends models based on your hardware and use case.
- **Model Deletion**: Browse and remove installed models.

### 3. Multi-Provider Chat

- **Local Models**: Chat with any loaded local GGUF model with streaming responses.
- **Cloud Models**: Support for OpenRouter (hundreds of models), OpenAI (GPT-4o, GPT-4, o1, o3), and Claude (Sonnet, Haiku, Opus).
- **Conversation Management**: Create, rename, delete conversations. Messages stored in SQLite.
- **Streaming**: Real-time token-by-token streaming for all providers.
- **Document Attachments**: Attach PDF, DOCX, or TXT files to conversations — parsed locally, content sent as context.
- **Stop Generation**: Cancel in-progress responses at any time.

### 4. Autonomous Coding Agent

- **Agent-Based Architecture**: Specialized agent personas for different tasks (build, plan, general, explore).
- **20+ Tools**: File operations, code search, terminal execution, LSP integration, web access, sub-agent delegation.
- **Sub-Agent Delegation**: Primary agent can spawn specialized sub-agents for complex multi-step tasks.
- **Tool Call Parsing**: Agent output is parsed for structured tool calls, executed against the Rust backend.
- **MCP Tool Integration**: Any running MCP server's tools are exposed to the agent automatically.
- **Git Integration**: Automatic checkpoints before agent operations, with undo capability.
- **Loop Detection**: Prevents infinite loops in agent reasoning.
- **Token Management**: Automatic conversation compaction when approaching context limits.

### 5. Coding IDE

- **Monaco Editor**: Full VS Code-grade code editor with syntax highlighting, IntelliSense, multi-cursor, and a custom warm-dark theme.
- **File Explorer**: Tree-based file navigation with create, rename, delete, and drag-and-drop.
- **Multi-Tab Editing**: Open multiple files simultaneously with tab management.
- **Integrated Terminal**: Full xterm.js terminal connected to a PTY on the Rust backend. Supports multiple concurrent terminal sessions.
- **Diff Viewer**: Side-by-side visual diff for reviewing agent changes.
- **Global Search**: Full-text search across the workspace with glob and grep capabilities.
- **Config Panel**: Agent configuration (model selection, tool permissions, workspace path).
- **MCP Panel**: Start/stop MCP servers and view their status and exposed tools.
- **LSP Support**: Go-to-definition, find references, hover information, document symbols, workspace symbols.

### 6. MCP Marketplace

- **20+ Pre-Configured Servers**: GitHub, GitLab, Filesystem, PostgreSQL, Brave Search, Fetch, Puppeteer, Playwright, Memory, SQLite, Redis, Slack, Notion, Linear, Jira, Figma, Axiom, Sentry, Cloudflare, Docker.
- **One-Click Start**: Start any MCP server from the UI with auto-configuration.
- **Smithery Integration**: Browse and install additional MCP servers from the Smithery registry.
- **Tool Exposure**: All MCP server tools are automatically exposed to the coding agent.
- **Lifecycle Management**: Start, stop, and monitor MCP server status.

### 7. Hardware Optimization

- **Automatic Detection**: Detects GPU type/vendor/VRAM, system RAM, CPU cores/threads, and available disk space.
- **Smart Binary Selection**: Automatically downloads the correct llama.cpp build (CUDA 12, CUDA 11, Vulkan, Metal, CPU-only, or Intel SYCL) based on detected hardware.
- **Optimal Settings**: Computes optimal context size, GPU layers, batch size, thread count, flash attention, speculative decoding, and prompt caching based on your hardware.
- **Manual Tuning**: All optimization parameters are adjustable in Settings.

### 8. Privacy & Security

- **100% Local**: All inference, file operations, and agent execution happen on your machine.
- **Path Traversal Protection**: All file operations validate paths are within the workspace root.
- **Permission System**: Tool execution requires user approval (configurable: ask, approve, or deny).
- **Command Risk Policy**: Dangerous/network shell commands are classified and require approval (policy layer — not OS sandbox isolation).
- **Compliance Framework**: GDPR and HIPAA compliance reporting.
- **Audit Logging**: Comprehensive audit trail of all agent actions.
- **No Telemetry**: Telemetry is opt-in only, privacy-preserving.

---

## Database Schema (SQLite)

The database uses 10 migration versions with the following tables:

| Table | Key Columns | Purpose |
|-------|-------------|---------|
| `conversations` | `id`, `title`, `model_id`, `provider`, `created_at`, `updated_at` | Chat conversation metadata |
| `messages` | `id`, `conversation_id`, `role`, `content`, `timestamp`, `message_metadata`, `attachment_name` | Individual chat messages |
| `agent_sessions` | `id`, `title`, `workspace`, `model`, `created_at`, `updated_at` | Coding agent session metadata |
| `agent_messages` | `id`, `session_id`, `role`, `content`, `timestamp` | Agent conversation messages |
| `optimization_settings` | `id`, `num_ctx`, `num_gpu`, `num_batch`, `num_thread`, `flash_attention`, `speculative_decoding`, `prompt_caching`, `selected_gpu_name`, `gpu_mode` | Inference optimization parameters |
| `hardware_info` | `id`, `gpu_name`, `gpu_vram`, `ram`, `cpu_cores`, `cpu_threads`, `os`, `is_shared_memory` | Detected hardware specifications |
| `licenses` | `id`, `key`, `type`, `status`, `activated_at` | License management |

---

## Security & Privacy

OpenLLM Studio was designed with privacy as a **core requirement**, not an afterthought:

- **No Account Required**: The app works fully offline with no registration.
- **Local-First Architecture**: All model inference, file operations, and agent execution happen on the local machine. Nothing is sent to external servers except explicit API calls to HuggingFace (model downloads) and cloud providers (when configured).
- **Cloud Providers Are Optional**: OpenRouter, OpenAI, and Claude are optional add-ons. You can use the app entirely offline with local models.
- **Path Validation**: All file system operations in the coding agent validate that paths are within the designated workspace root, preventing accidental access to system files.
- **Permission Gating**: Tool execution requires explicit user approval by default, configurable to auto-approve or deny.
- **Audit Trail**: Every agent action is logged with timestamps, making it easy to review and undo changes.

---

## Cross-Platform Support

| Platform | Support | Notes |
|----------|---------|-------|
| **Windows** | ✅ Full | x86_64. Uses WebView2 (bundled with Windows 11, auto-install on Windows 10). |
| **macOS** | ✅ Full | Apple Silicon (M1/M2/M3/M4) + Intel x86_64. Uses WKWebView. Metal GPU acceleration. |
| **Linux** | ✅ Full | x86_64. Requires WebKitGTK. Supports CUDA and Vulkan. |
| **Pre-built binaries** | Every release | Built via GitHub Actions for all 3 platforms + both macOS architectures. |

---

## How It All Fits Together

```mermaid
flowchart TD
    subgraph "User Interface (WebView)"
        LP[LandingPage]
        CP[ChatPage]
        MLP[ModelLibraryPage]
        COP[CodingPage]
        SP[SettingsPage]
    end

    subgraph "State & Logic (Frontend)"
        ZS[Zustand Store]
        H[React Hooks]
        CA[Coding Agent System]
    end

    subgraph "IPC Bridge"
        IPC[Tauri invoke]
    end

    subgraph "Rust Backend"
        CMD[Commands Layer]
        DB[(SQLite)]
        RM[Runtime Manager]
        TM[Terminal Manager]
        MM[MCP Manager]
        LM[LSP Manager]
        HW[Hardware Detector]
        HF[HuggingFace Client]
        FM[File Watcher]
    end

    subgraph "External"
        LLAMA[llama.cpp Server]
        HUGGING[HuggingFace API]
        CLOUD[OpenRouter / OpenAI / Claude]
        MCP[MCP Servers]
        LSP[LSP Servers]
    end

    LP --> ZS
    CP --> ZS
    MLP --> ZS
    COP --> ZS
    SP --> ZS

    ZS --> H
    CA --> H
    COP --> CA

    H --> IPC
    CA --> IPC

    IPC --> CMD

    CMD --> DB
    CMD --> RM
    CMD --> TM
    CMD --> MM
    CMD --> LM
    CMD --> HW
    CMD --> HF
    CMD --> FM

    RM --> LLAMA
    HF --> HUGGING
    RM --> CLOUD
    MM --> MCP
    LM --> LSP

    LLAMA -->|Streaming Responses| RM
    HUGGING -->|Model Files| HF
    CLOUD -->|API Responses| RM
```

The flow of a typical user interaction:

1. **Startup**: User launches the app → LandingPage shows setup progress → Rust backend detects hardware, creates data directories, runs migrations, and initializes all managers.
2. **Model Download**: User browses models on ModelLibraryPage → Frontend calls `search_hf_models` IPC → Rust backend queries HuggingFace API → User clicks download → `download_hf_model` IPC triggers queued HTTP download to local storage.
3. **Chat**: User loads a model and opens ChatPage → `send_chat_message` IPC streams tokens from llama.cpp (or cloud API) back to frontend → Zustand store updates message array reactively → Messages persisted to SQLite.
4. **Coding Session**: User opens CodingPage, sets workspace → Frontend initializes file explorer, terminal, editor → User asks coding agent to implement a feature → Agent system constructs tools prompt → LLM responds with tool calls → `toolExecutor.ts` routes to appropriate Rust backend commands → Results stream back to agent for further reasoning → Agent creates git checkpoint, edits files, runs tests, presents diff.

---

## VS Code Extension (`openllm-studio-connect/`)

In addition to the standalone desktop app, the repository includes a VS Code extension that bridges VS Code with the OpenLLM Studio runtime:

- Select and switch between local models from VS Code's command palette
- Integrates with Continue.dev for AI-assisted coding within VS Code
- Communicates with the OpenLLM Studio backend via local HTTP

---

## Development & Building

```bash
# Install frontend dependencies
npm install

# Run in development mode (Vite dev server + Tauri window)
npm run tauri dev

# Build for production
npm run tauri build

# Run frontend tests
npm run test

# Run Rust tests
cd src-tauri && cargo test

# Run E2E tests
npm run e2e
```

The Vite dev server runs on port 1420 with HMR enabled. Tauri loads the dev server URL in development and the built files in production.

---

## Summary

OpenLLM Studio is a **privacy-first, local-first AI desktop application** that brings together:

- A **local LLM runtime** (embedded llama.cpp)
- A **model manager** (HuggingFace integration)
- A **multi-provider chat** (local + cloud models)
- An **autonomous coding agent** (tool-using AI with sub-agent delegation)
- A **full coding IDE** (Monaco editor, terminal, file explorer, diff viewer, LSP)
- An **MCP marketplace** (20+ one-click tool integrations)

All wrapped in a beautiful, native desktop application built with **React + TypeScript + Tauri v2 + Rust**, designed from the ground up to keep your data on your machine.
