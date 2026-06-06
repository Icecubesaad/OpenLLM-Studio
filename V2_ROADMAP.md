# OpenLLM Studio — V2 Roadmap

> Features and improvements deferred from v1 launch. Prioritized by user impact.

---

## ✅ Shipped in v2.0.0 (2026-06-07)

- [x] **MCP marketplace + agent integration** (NOT in this roadmap originally — the
      headline v2.0 feature). 20 curated servers, install from the marketplace with
      pre-filled forms, per-server start/stop, live tool discovery, and the agent
      can call MCP tools via `mcp_<server>__<tool>`.
- [x] **Full-page MCP management** (replaces the main editor when open, not a
      side-panel). Two tabs: Installed + Discover.
- [x] **macOS ad-hoc signing** with entitlements, opt-in notarization workflow,
      and `MAC_INSTALL.md` for Gatekeeper workarounds.
- [x] **31 new unit tests** for the MCP marketplace, form helpers, and
      shell-style tokenizer.
- [x] **A11y polish** — `aria-label` on every icon-only button, `aria-pressed`
      on toggle buttons, `role="alert"` on form errors, status indicators
      with `role="img"`.
- [x] **Perf** — `useMemo` for `statusByName`, `toolsByServer`, `requiredEnvKeys`.

## 📝 Deferred to v3.0

The remaining v2.0 wishlist items below are now in the v3.0 backlog. See
`MONETIZATION_V3.md` for the Pro tier plan that wraps the team / hosted /
marketplace features around the core IDE.

## 🏗️ Priority 1 — Core UX (v1.1)

### Message Management
- [ ] **Edit messages** — Click to edit any user message, re-run from that point
- [ ] **Delete messages** — Remove individual messages from conversation history
- [ ] **Regenerate responses** — Re-run the last assistant response with a click
- [ ] **Conversation branching** — Fork from any message to explore alternative paths
- Backend already supports edit/delete (`db.rs` has `update_message`, `delete_message`)

### Chat Search & Discovery
- [ ] **Full-text search** across all conversations
- [ ] **Filter by date/model** in conversation sidebar
- [ ] **Pin conversations** to top of list
- Backend: Add `LIKE` query to `get_conversations` or use SQLite FTS5

### Conversation Export
- [ ] Export as Markdown
- [ ] Export as JSON (for re-import)
- [ ] Share conversation as a read-only link (requires cloud service)

### Token & Cost Tracking
- [ ] Display token count per message (prompt + completion)
- [ ] Running cost estimate for cloud models (OpenRouter, Claude, OpenAI)
- [ ] Per-conversation cost summary
- [ ] Model speed metrics (tokens/second)

---

## 🔒 Priority 2 — Security & Privacy (v1.2)

### Secure API Key Storage
- [ ] Migrate from `localStorage` to Tauri's OS-native secure keychain
  - macOS: Keychain Access
  - Windows: Windows Credential Manager
  - Linux: libsecret / GNOME Keyring
- [ ] Add encrypted at-rest storage option for conversation data

### Air-Gapped Mode (Real Implementation)
- [ ] Toggle that blocks ALL outbound network requests
- [ ] Disable update checks, OpenRouter/Claude/OpenAI, HuggingFace
- [ ] Visual indicator in title bar when air-gapped
- [ ] Audit log of all network requests made

### Sandbox Execution
- [ ] Run agent-generated commands in a sandboxed environment
- [ ] File system isolation for untrusted workspaces
- [ ] Permission prompts before accessing sensitive directories

### Compliance
- [ ] GDPR data export (all user data as JSON)
- [ ] Audit logging for enterprise deployments
- [ ] HIPAA-compatible mode (disable cloud features, encrypt local data)

---

## ⚡ Priority 3 — Performance (v1.3)

### Intelligent Context Summarization
- [ ] When conversation exceeds token limit, summarize older messages instead of truncating
- [ ] Use a small local model to generate conversation summaries
- [ ] Preserve key decisions and code snippets in summaries

### Streaming Reliability
- [ ] Auto-reconnect on interrupted streams
- [ ] Resume generation from interruption point
- [ ] Retry with exponential backoff on network failures
- [ ] Integrate existing `ErrorRecovery` class (`src/lib/errorRecovery.ts`)

### Database Optimization
- [ ] Integrate `ChatManager` class (`src/lib/chatManager.ts`) for optimistic updates in Chat page
- [ ] Add database migrations system for schema versioning
- [ ] Automatic DB backups before schema changes
- [ ] WAL mode for better concurrent read/write performance

### Performance Dashboard
- [ ] Real-time GPU utilization graph
- [ ] Memory usage monitoring
- [ ] Inference speed tracking (tokens/sec per model)
- [ ] Model comparison benchmarks

---

## 🎨 Priority 4 — Polish (v2.0)

### Coding Agent Enhancements
- [ ] Multi-file diff view (side-by-side comparison)
- [ ] Undo/redo for accepted edits
- [ ] Agent memory across sessions (persistent project context)
- [ ] Custom system prompts per workspace
- [ ] `.openllm` project config file support

### Model Management
- [ ] Model comparison view (benchmark different models on same prompt)
- [ ] Custom model aliases / nicknames
- [ ] Model groups / collections
- [ ] Auto-download recommended model on first launch

### UI/UX
- [ ] Keyboard shortcuts panel (Cmd+K command palette)
- [ ] Theme customization (light mode, custom colors)
- [ ] Font size / family preferences
- [ ] Resizable panels with persistence
- [ ] Notification center for background tasks

### Multi-Device & Collaboration
- [ ] Cloud sync for conversations (opt-in)
- [ ] Share conversation snapshots as links
- [ ] Team workspaces with shared model configs
- [ ] Import/export conversation archives

---

## 🧹 Tech Debt (Ongoing)

### Code Cleanup
- [ ] Remove placeholder Rust modules (audit_logger, compliance, gdpr_reporter, hipaa_reporter, sandbox, self_check, team_config, telemetry, test_generator, model_router, memory_optimizer, personalization, backend_router)
- [ ] Remove unused `errorRecovery.ts` and `chatManager.ts` (or integrate them)
- [ ] Fix all TypeScript `implicit any` errors across the codebase
- [ ] Add proper TypeScript strict mode

### Testing
- [ ] Unit tests for `ToolExecutor` and `toolCallParser`
- [ ] Integration tests for the agentic loop
- [ ] E2E tests for critical flows (model download, chat, coding agent)
- [ ] Visual regression tests for UI components

### Architecture
- [ ] Extract agent chat panel state into a dedicated Zustand store
- [ ] Separate streaming state management from session management
- [ ] Proper error boundaries around each major panel
- [ ] Lazy-load coding window components for faster initial render

---

## 📊 Metrics to Track Post-Launch

| Metric | Target |
|---|---|
| App startup time | < 2s |
| Time to first token (local) | < 3s |
| Time to first token (cloud) | < 1s |
| Chat message round-trip | < 100ms perceived |
| Agent task completion rate | > 80% |
| Crash-free session rate | > 99% |
