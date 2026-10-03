# Changelog

All notable changes to OpenLLM Studio will be documented in this file.

## [Unreleased]

### Changed

- **Redesign (Slate & Sodium)** — new slate palette with a single sodium-amber accent across the whole app; Bricolage Grotesque, IBM Plex Sans and IBM Plex Mono are bundled (the old build loaded Google Fonts, which the app's CSP blocked and which broke offline use). New open-ring brand mark replaces the old logo and loading GIF.
- **Agent tab** — new header, ~800px conversation column, quiet inspector panel, live "engine strip" (model, quantization, tokens/s, context fill), clearer approvals with keyboard shortcuts (Ctrl/Cmd+Enter allow once, Esc deny), and first-run empty states. Border beam on the composer and a thinking orb while the agent runs.
- **Settings** — one consistent settings kit, plain-language copy, hardware-aware Performance tab, clear save feedback.
- **Team & licensing** — accurate plan/seat/expiry display, explicit states for activation, invalid or expired keys and gated features, working audit/compliance exports where the backend supports them.
- **Start screen, onboarding, chat, model library** — machine readout with a single next action, validated provider-key setup, copyable code blocks, fit-for-your-hardware hints, pause/resume/cancel downloads.
- **Website** — new static marketing site in `site/` (`npm run site:build`).

### Fixed

- Secret redaction now catches real Anthropic (`sk-ant-api03-…`), OpenAI project, OpenRouter, Hugging Face, Google and fine-grained GitHub keys, and no longer redacts `label:identifier` text such as exception names; URL credentials are redacted in place.
- AGENTS.md trust boundaries written with `*`, `+` or numbered bullets were silently ignored.
- Chat: the page remounted on navigation, a sent message could vanish while the reply was pending, and streaming replies leaked into other conversations.
- Claude model listing failed in the webview without the browser-access header.
- Browser dev mode (`npm run dev`) crashed on modules that call Tauri directly; an IPC shim now routes them to the mocks.
- `SECURITY.md` pointed at a placeholder address; package metadata declared MIT while `LICENSE` is the Business Source License.

## [2.0.0] - 2026-06-07

### Added

- **🧩 MCP (Model Context Protocol) Marketplace** — full-page MCP management with
  20 curated servers (GitHub, GitLab, Filesystem, Playwright, Puppeteer, Postgres,
  SQLite, Brave Search, Fetch, Memory, Sequential Thinking, Time, Google Maps,
  Slack, Google Drive, Context7, Linear, Notion, Sentry, Figma). Two tabs:
  **Installed** and **Discover**.
- **One-click install** from the marketplace. The form opens pre-filled with
  command, args, and any required env vars. Path-based servers (Filesystem,
  SQLite) now prompt for the actual path in a dedicated "Path arguments" field
  — placeholder values are no longer passed through to the live server.
- **Per-server start/stop controls** plus "Start all" and "Refresh" buttons.
  Live status indicators (running / stopped / error), running tool counts,
  and per-tool chips for discovered MCP tools.
- **Agent ↔ MCP integration** — running MCP tools are exposed to the coding
  agent as `mcp_<server>__<tool>` with their own JSON schemas. MCP tools are
  added to the agent's tool list, and a compact "MCP Tools" section appears
  in the system prompt. The agent can call them just like built-in tools.
- **New Tauri command** `mcp_start_server(name)` for per-server startup.
- **Ctrl+Shift+M** keyboard shortcut to open the MCP page. Listed in the
  Ctrl+/ shortcuts modal.
- **31 new unit tests** for the MCP marketplace, form helpers, and shell-style
  tokenizer (covering prefill, env schema, buildMcpConfigEntry, configEntryToFormValues,
  tokenizeShell, and filter/sort logic).
- **macOS ad-hoc distribution** — `entitlements.plist`, workflow re-sign step,
  opt-in notarization (only runs if `APPLE_ID` / `APPLE_PASSWORD` /
  `APPLE_TEAM_ID` secrets are set), and `MAC_INSTALL.md` documenting Gatekeeper
  workarounds (right-click → Open, `xattr -d com.apple.quarantine`).
- **`MONETIZATION_V3.md`** at the repo root — captured competitive research,
  Pro tier spec, free/Pro feature boundary, launch checklist, and metrics
  for the v3.0 monetization work. v2.0 ships as MIT, free.

### Changed

- **`McpServerForm` is now a real overlay** with a `z-50` backdrop and a
  capture-phase window keydown listener for Esc. The previous in-place
  form shared `flex-1` with the server list and let the parent Esc
  handler close the entire MCP page.
- **`tokenizeShell`** added for parsing args. Respects `"…"`, `'…'`, and
  backslash escapes.
- **`mcpMarketplace.ts` types tightened** — `transport` is now exactly
  `'stdio' | 'sse'` (was `string` with `http` listed as an option, which
  was never wired up).
- **`onConfigChanged` prop refactor** — the installed-names refresh is now
  driven by a real callback, not by string-matching toast messages with a
  dead-code 500 ms timer.
- **Marketplace `Installed` badge** now correctly checks `entry.id`
  (was `entry.name` — a stale name field that was never populated for
  the badge logic).
- **Dark theme + orange `#C15F3C` accent**, `click-scale` interactions,
  `rounded-[10px]`, 12px mono fonts throughout MCP UI.

### Fixed

- **Bug 11 — marketplace install failed silently for path-based servers.**
  Filesystem and SQLite entries had hardcoded `/path/to/...` placeholders
  in `args` that got passed through to the live server. The server would
  start, the npx would download the package, then fail because the path
  didn't exist. Replaced with a dedicated `pathArgs` field, surfaced as
  a separate form input that the user must fill in. Added tests to lock
  the behavior down.
- **Bug 1 — `Installed` badge on marketplace cards** was checking
  `entry.name` (never populated) instead of `entry.id`. Now shows for
  every card the user has already configured.
- **Bug 6 — form Esc handler was a bubble-phase window listener** that
  the parent CodingWindow handler would also fire on, closing the entire
  MCP page. Replaced with a capture-phase listener on the form that
  uses `stopImmediatePropagation`.
- **Bug 9 — prefill useEffect could trample an in-progress edit form** if
  the user clicked an Install card while editing another server. Now
  guarded with `form.kind === 'closed'`.
- **A11y — icon-only buttons** in the MCP page (refresh, start all, add,
  close, edit, start, stop) now have `aria-label`. The status dot has
  `role="img"` with `aria-label`. Transport toggle, category filter, and
  search input all properly labeled.
- **A11y — form error** now has `role="alert"` so screen readers announce
  it on appearance.
- **Perf — `statusByName` and `toolsByServer` lookups** in
  `McpInstalledTab` now wrapped in `useMemo` so they don't recompute
  on every keystroke. Same for `requiredEnvKeys` in `McpServerForm`.

### Technical

- All versions consistent at `0.2.0` (was already this; no change).
- Tauri `signingIdentity: "-"` (ad-hoc), `entitlements: "entitlements.plist"`,
  `exceptionDomain: "localhost"`.
- `npm run build` (tsc + vite) clean. `vitest run` for the new MCP suite:
  31/31 pass. Pre-existing test failures (E2E needing a running app, plus
  7 unrelated unit tests) are unchanged.

### Deferred to v3.0

See `MONETIZATION_V3.md` for the full plan. Highlights: Pro tier ($20/seat/mo),
team workspace, BYOK vault, audit log, webhooks, hosted MCP proxy (the moat),
SSO/RBAC for enterprise.

## [1.0.0] - 2026-04-11

### Added
- 🎨 Modern dark-themed UI with smooth animations and transitions
- 📚 Model Library with three tabs: My Library, Browse, and HuggingFace
- 💬 Multi-conversation chat interface with real-time streaming
- 🧙 AI-powered Model Wizard with hardware detection and recommendations
- ⚡ Smart download system with automatic retry (up to 3 attempts)
- 🔄 Download resume capability for interrupted downloads
- 📊 Real-time download progress with gradient progress bars
- 🖥️ Hardware detection (GPU, RAM, CPU cores, VRAM)
- 🎯 Model recommendations powered by Claude 3.5 Sonnet via OpenRouter
- 🔧 Optimization settings for model performance tuning
- 🔐 License management system for Pro features
- 📈 Performance dashboard for monitoring system resources
- 🌐 HuggingFace integration for model search and download
- 💾 SQLite database for conversation and settings persistence
- 🎨 Custom title bar for native desktop feel
- 🔔 Toast notifications for user feedback
- ♿ Accessibility-compliant UI components

### Features

#### Model Management
- Browse curated models optimized for local execution
- View all downloaded models in My Library
- One-click model deletion
- Quick navigation to chat from model cards
- Model size and modification date display
- Real-time download status indicators

#### Chat Interface
- Create multiple conversation sessions
- Switch between different AI models
- Real-time token streaming
- Conversation history persistence
- Message markdown rendering with syntax highlighting
- Code block support with copy functionality

#### Model Wizard
- Step 1: Automatic hardware detection
- Step 2: Use case selection (Coding, Chat, Agents)
- Step 3: AI-powered model recommendations (5 suggestions)
- Step 4: Quantization selection with memory fit warnings
- Step 5: One-click download and deploy

#### Download System
- Automatic retry on network failures (exponential backoff: 2s, 4s, 8s)
- Smart error detection (timeout, TLS handshake, connection errors)
- Resume capability (Ollama handles partial downloads)
- Real-time progress tracking with percentage
- Error messages with helpful troubleshooting tips
- Retry status display in UI

#### Settings
- Optimization settings (context length, batch size, threads, GPU layers)
- HuggingFace token management
- License activation and management
- Hardware information display
- Performance monitoring
- Telemetry controls

### Technical Details
- **Frontend**: React 18 + TypeScript + Tailwind CSS
- **Backend**: Rust + Tauri 2
- **Database**: SQLite with migrations
- **AI Integration**: Ollama API
- **Model Recommendations**: OpenRouter API (Claude 3.5 Sonnet)
- **State Management**: Zustand
- **Markdown Rendering**: react-markdown with syntax highlighting

### Performance
- Reduced logging for production (only errors logged)
- Optimized progress event emission (every 500 updates)
- Efficient stream processing for downloads
- Lazy loading for heavy components
- Debounced search inputs

### Security
- Environment variable support for API keys
- Secure token storage
- Input validation on all forms
- SQL injection prevention with parameterized queries
- XSS protection with React's built-in escaping

### Known Issues
- Large model downloads may timeout on slow connections (automatic retry handles this)
- First-time hardware detection may take a few seconds
- Some HuggingFace models may require authentication

### Requirements
- Node.js 20.19+ or 22.12+
- Rust (latest stable)
- Ollama installed and running
- 4GB+ RAM recommended
- GPU optional but recommended for larger models

### Installation
See README.md for detailed installation instructions.

---

## Future Releases

### Planned Features
- RAG (Retrieval Augmented Generation) support
- Multi-model conversations
- Voice input/output
- Model comparison tool
- Export conversations
- Custom model creation
- Plugin system
- Light theme
- Multi-language support
