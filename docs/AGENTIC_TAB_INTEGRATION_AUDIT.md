# Agentic Tab & Coding Window — Complete Integration Audit & Fix Plan

> **Scope:** Root worktree only (`src/`, `src-tauri/`). The `zcode/` worktree is excluded.
> **Goal:** Ship the agentic tab fully working — database/sessions, plan mode, right sidebar, git diff, agent-edit diff, coding files, and context.
> **Status:** Audit complete. Each issue is pinpointed with exact file:line references.

---

## Table of Contents

1. [Database & Session Loading](#1-database--session-loading)
2. [Plan Mode Integration](#2-plan-mode-integration)
3. [Right Sidebar (Inspector) Connectivity](#3-right-sidebar-inspector-connectivity)
4. [Git Diff](#4-git-diff)
5. [Agent-Edit Diff](#5-agent-edit-diff)
6. [Coding Files / Editor ↔ Agent](#6-coding-files--editor--agent)
7. [Context / Sources](#7-context--sources)
8. [Implementation Phases](#8-implementation-phases)
9. [Master Issue Index](#9-master-issue-index)

---

## 1. Database & Session Loading

### Issue #1 — CRITICAL: `usage_counts` table never created → all session creation & chat silently fail

**This is the root cause of "I can't get the selected project's chats."**

**The failure chain:**

1. App starts → `LicenseManager::load_from_db()` (`src-tauri/src/lib.rs:305`)
2. `load_from_db` queries `licenses_v2` table (`src-tauri/src/license_manager.rs:136`) → **table doesn't exist** → `.ok()` swallows error → returns `None` → falls back to **Free tier** (`license_manager.rs:182-189`)
3. Free tier: `monthly_agent_sessions() = Some(3)` (`license_manager.rs:63`)
4. User opens a project → `upsert_project` succeeds (no license gate) → project appears in sidebar ✅
5. `AgentTab` calls `listAgentSessions()` → returns `[]` (nothing persisted yet)
6. `AgentTab` auto-creates a default session → calls `create_agent_session` (`AgentTab.tsx:172`)
7. `create_agent_session` calls `check_usage(Feature::AgentSessions)` (`coding_commands.rs:851-852`)
8. `check_usage` sees Free tier limit = 3, used = 0 → calls `increment_usage("agent_sessions")` (`license_manager.rs:345`)
9. `increment_usage` runs `INSERT INTO usage_counts ...` (`license_manager.rs:460-465`) → **FAILS: "no such table: usage_counts"**
10. `create_agent_session` returns `Err` → `AgentTab` catches it (`AgentTab.tsx:207-217`) → creates a **non-persisted fallback session** with a temp ID
11. Same failure hits `coding_agent_chat` (`coding_commands.rs:424-425`) → every chat message fails
12. On reload → `listAgentSessions` returns `[]` → **"I can't get the selected project's chats"**

**Why the table is missing:**

The migration list in `src-tauri/src/lib.rs:85-164` registers migrations keyed by **version number**. The `migrations/` directory has duplicate version numbers:

| File in `migrations/` | Registered in `lib.rs`? |
|---|---|
| `006_agent_sessions.sql` | ❌ No — version 6 maps to `006_selected_gpu_name.sql` |
| `008_message_metadata.sql` | ❌ No — version 8 maps to `008_brave_api_key.sql` |
| `011_licenses_v2.sql` | ❌ No — version 11 maps to `011_model_download_path.sql` |
| `012_usage_counts.sql` | ❌ No — version 12 maps to `012_external_model_paths.sql` |
| `013_audit_events.sql` | ❌ No — version 13 maps to `013_web_search_providers.sql` |
| `014_team_tables.sql` | ❌ Not registered at all |
| `015_enterprise_config.sql` | ❌ Not registered at all |
| `016_usage_metrics.sql` | ❌ Not registered at all |
| `017_user_profile.sql` | ❌ Not registered at all |

**Mitigating factor:** `agent_sessions`, `agent_messages`, and `projects` tables ARE created at startup via `ensure_agent_tables()` (`lib.rs:198`), so listing/creating those works — it's only `usage_counts` and `licenses_v2` that are missing.

**Files to fix:**
- `src-tauri/src/lib.rs:85-164` — migration list (missing/colliding migrations)
- `src-tauri/src/license_manager.rs:441-468` — `get_usage_count`/`increment_usage` (table doesn't exist)
- `src-tauri/src/coding_commands.rs:851-852` — `create_agent_session` license gate
- `src-tauri/src/coding_commands.rs:424-425` — `coding_agent_chat` license gate
- `src/components/AgentTab/AgentTab.tsx:207-217, 362-378` — silent fallback sessions

**Fix approach:**
1. **Immediate:** Add `CREATE TABLE IF NOT EXISTS usage_counts (...)` and `CREATE TABLE IF NOT EXISTS licenses_v2 (...)` to the startup DB init in `lib.rs:194-199`, after `ensure_agent_tables(&conn)`.
2. **Defensive:** In `license_manager.rs:increment_usage()`, add `CREATE TABLE IF NOT EXISTS usage_counts (...)` before the INSERT so it self-heals.
3. **Proper:** Renumber all migration files to be unique and register ALL in `lib.rs`.
4. **Consider:** Remove `check_usage` from `coding_agent_chat` — metering individual messages against a 3-session/month limit makes Free tier unusable even after the table exists.
