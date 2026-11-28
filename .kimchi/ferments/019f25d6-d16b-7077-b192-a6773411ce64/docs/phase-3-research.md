# Codebase Index and Test Runner — Phase 3 Research Note

**Date:** 2026-07-03  
**Scope:** Add local semantic codebase indexing and robust test-runner integration to OpenLLM Studio (Tauri v2 + React + TypeScript frontend, Rust backend).  
**Current state:** The Rust backend already watches workspaces (`file_watcher.rs`), performs glob/grep search, and runs an auto-detected test command (`search_commands.rs`). There is no vector/semantic index yet.

> **Methodology note:** This note combines the local implementation context with current desktop-agent patterns. Live web-search tools were unavailable, so external API details were confirmed by directly fetching the Ollama API docs and `sqlite-vec` README over HTTPS; remaining doc links should be re-verified during implementation.

---

## 1. Local/edge embedding providers

A desktop coding agent should embed code locally by default and only use cloud embeddings via explicit BYOK.

- **Ollama (default):** `POST /api/embed` supports batched `input`, optional `dimensions`, and `truncate` (fetched 2026-07-03). Good models are `nomic-embed-text`, `mxbai-embed-large`, and `all-minilm`. This fits OpenLLM Studio’s existing Ollama/local runtime integration.
- **BYOK cloud options:** OpenAI `text-embedding-3-small`, Voyage `voyage-code-3`, Cohere, and Hugging Face inference endpoints. Keep keys in the Rust layer and make them opt-in.

**Recommendation:** Use Ollama as the default provider and add a small `EmbeddingProvider` enum (Ollama, OpenAI, Voyage, None). Cache API keys using the existing secure-settings pattern; never expose keys to the Vite renderer.

Source: Ollama API docs — `/api/embed` endpoint (https://raw.githubusercontent.com/ollama/ollama/main/docs/api.md).

---

## 2. Chunking strategies for code

Search quality depends on chunk boundaries more than on the embedding model.

- **Function/method-level (tree-sitter):** Best for most source files; aligns chunks with semantic units. Store the declaration plus body, plus file path, line range, and language.
- **Sliding window:** 512-token chunks with ~128-token overlap; use as fallback for unsupported languages and files >50 KB.
- **File-level / metadata chunks:** Index READMEs and config files whole; also index file paths and import/export statements separately for quick “find file” queries.

**Recommendation:** Implement a two-tier chunker: AST-driven tree-sitter chunking for supported languages, sliding-window fallback otherwise. Avoid splitting inside string literals or comments when possible.

---

## 3. Keyword/BM25 fallback

The agent must work when Ollama is offline or a model is still downloading.

- **SQLite FTS5** provides tokenized keyword/BM25 search over file paths and chunk text. `rusqlite` is already in `src-tauri/Cargo.toml`.
- **`sqlite-vec`** stores dense vectors in a `vec0` virtual table and supports float/int8/binary vectors. It runs as a SQLite extension and has Rust bindings (fetched README, 2026-07-03).

**Recommendation:** Keep one `chunks` table (`file_path`, `chunk_text`, `line_start`, `line_end`, `language`, `mtime`) plus an FTS5 index and a `vec0` table. Run hybrid ranking (`R = 0.6·cosine + 0.4·bm25`, normalized) when vectors exist; otherwise fall back to BM25 only.

Sources: `sqlite-vec` README (https://raw.githubusercontent.com/asg017/sqlite-vec/main/README.md); local `src-tauri/Cargo.toml`.

---

## 4. Test framework detection

`detect_test_command` in `search_commands.rs` already checks `package.json`, `Cargo.toml`, `pytest.ini`, `go.mod`, and `tsconfig.json`. Extend it with config-aware rules:

- Node.js: prefer `vitest.config.*` → `npx vitest run --reporter=verbose`; then `jest.config.*` → `npx jest --silent`; then `package.json` `test` script.
- Rust: `cargo test --quiet --message-format=short`.
- Python: `pytest -q`.
- Go: `go test ./...`.
- TypeScript type-check: `npx tsc --noEmit` when only `tsconfig.json` exists.

**Recommendation:** Read the framework config file, cache the detected framework per workspace, and re-detect when `package.json` or a test config changes.

Source: local `src-tauri/src/search_commands.rs` (`detect_test_command`, lines 131–167).

---

## 5. Running tests and parsing results

The existing `run_tests` command spawns a shell and returns raw stdout/stderr. Make the output agent-friendly:

- **Structured reporting:** Parse JSON/TAP/JUnit output when available (Vitest/Jest `--reporter=json`, `cargo test --message-format=json`, `pytest --json-report`). Return a normalized `TestRunResult` with `passed`, `failed`, `skipped`, `duration_ms`, and a `failures[]` array of `{file, line, name, message}`.
- **Streaming:** Emit `test-output-chunk` events while running so the UI can show live logs.
- **Timeouts & cancellation:** Keep a 60–300 s timeout and add a `cancel_test_run` command that sends `SIGTERM`/`SIGKILL`.
- **Sandbox/trust:** Execute only inside the validated workspace root and gate test execution with the existing `permissions.rs` workspace-trust prompt.

Source: local `src-tauri/src/search_commands.rs` (`run_tests`, lines 169–258); `src-tauri/src/permissions.rs`.

---

## 6. Concrete recommendation for OpenLLM Studio

Add a new `workspace_index` Rust module exposing these Tauri commands:

1. `index_workspace(root, provider)` — walk files with the existing `ignore`-based walker, chunk source, batch embeddings, and write to FTS5 + `sqlite-vec`.
2. `search_code(query, root, limit)` — embed the query, run vector + BM25 retrieval, merge scores, and return ranked chunks with file/line metadata.
3. `detect_tests(root)` — improved framework detection.
4. `run_tests(root, timeout_secs, filter)` — structured test execution.
5. `cancel_test_run(run_id)` and `subscribe_test_output(run_id)` — streaming/cancellation.

Store the index in the app data directory as `workspace_index_{hash}.db`, and refresh incrementally on `workspace-changed` events from `file_watcher.rs`.

Source: local `src-tauri/src/file_watcher.rs` (debounced `workspace-changed` events, lines 1–75).

---

## 7. Suggested implementation order

| Priority | Task | Primary files |
|---|---|---|
| P0 | `workspace_index` module + SQLite FTS5/`sqlite-vec` schema | `src-tauri/src/workspace_index.rs`, `Cargo.toml` |
| P0 | Tree-sitter chunker + sliding-window fallback | `src-tauri/src/chunker.rs` |
| P1 | Ollama/BYOK embedding provider abstraction | `src-tauri/src/embeddings.rs` |
| P1 | `index_workspace`, `search_code`, `detect_tests`, `run_tests` commands | `src-tauri/src/commands.rs`, `search_commands.rs` |
| P2 | Incremental re-index on file-watcher events | `file_watcher.rs`, `workspace_index.rs` |
| P2 | UI: index status, semantic search panel, test result viewer | `src/components/` |

---

## 8. Open questions for Phase 4

- Should the index be per-workspace or one global table keyed by `workspace_id`?
- Which tree-sitter parsers should ship by default to keep binary size reasonable?
- Should test execution be gated until the workspace is explicitly trusted?
