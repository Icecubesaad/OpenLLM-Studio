# Database Consolidation + Frontend DB Inspector Plan

> **For Hermes:** Use subagent-driven-development skill to implement this plan task-by-task.

**Goal:** Eliminate the dual-migration landmine in the SQLite layer and give the user a live "Database" inspector in the agentic tab that shows what is actually persisted (so they see the data before/after it is stored) instead of silently swallowing DB errors.

**Architecture:** Keep `tauri-plugin-sql` (versions 1–22 in `lib.rs`) as the canonical forward-migration runner. Convert the scattered raw `rusqlite` schema probes in hot paths into ONE idempotent `ensure_all_schema(conn)` safety net called once at startup. Then add a discriminated `InspectorView` variant `'database'` that reads `list_agent_sessions` / `get_agent_messages` via existing TS wrappers and renders the rows, with DB errors surfaced (not swallowed) via a small error state + console.error.

**Tech Stack:** Tauri 2 + rusqlite (SQLite, WAL), React 18 + TypeScript, Vitest, `AgentInspector` discriminated union `InspectorView`.

---

## Current context / assumptions (verified this session)

- DB file: `openllm_studio.db` in `app_data_dir`. WAL + 5s busy_timeout set in `lib.rs:249-252`.
- TWO migration mechanisms touch the same file:
  1. `tauri-plugin-sql` migrations 1–22 registered in `lib.rs:83-220`.
  2. Raw `rusqlite` ensures: `ensure_optimization_settings_schema` (`commands.rs:137`), `ensure_agent_tables` (`coding_commands.rs:870`), `ensure_license_tables` (`license_manager`), plus scattered `if !table_exists { execute_batch(001_initial_schema) }` probes in `get_conversations` (`commands.rs:454-458`) and similar.
- All statements are `CREATE TABLE IF NOT EXISTS` / idempotent, so it works today but is a maintenance landmine (two sources of truth; a future non-idempotent migration would diverge).
- Frontend swallows DB errors: `AgentChatPanel.tsx:1864` `catch { /* ignore DB write errors — state is the source of truth */ }`.
- Existing TS wrappers already exist: `listAgentSessions(workspaceRoot)` (`tauri.ts:158`) and `getAgentMessages(sessionId)` (`tauri.ts:162`). No `getAgentMessages`-by-session wrapper gap.
- `InspectorView` is a discriminated union: `{ type: 'review' }`, `{ type: 'plan' }`, `{ type: 'sources' }`, `{ type: 'skills' }`, `{ type: 'rules' }`, `{ type: 'memory' }`, `{ type: 'command'; selectedCommandId? }`, `{ type: 'git' }`. Confirmed by `AgentInspector.test.tsx` using `{ type: 'sources' }`.

---

## Proposed approach

1. **Backend (low-risk refactor):** Introduce `fn ensure_all_schema(conn: &Connection)` in `coding_commands.rs` that calls `ensure_agent_tables`, `ensure_optimization_settings_schema`, `ensure_license_tables`. Call it once in `lib.rs` setup (already partially done at `lib.rs:253-254`). Remove the per-call `SELECT EXISTS(...) + execute_batch(001_initial_schema)` probes in `commands.rs::get_conversations` and any duplicate, relying on the single startup ensure. Keep `tauri-plugin-sql` migrations as the forward runner (no change to those 22 entries). This removes the divergence risk without rewriting migrations.
2. **Frontend — DB Inspector view:** Add `| { type: 'database' }` to `InspectorView`. Add a `DatabasePanel` sub-component that loads sessions via `listAgentSessions(workspaceRoot)` and, when a session is selected, its messages via `getAgentMessages(sessionId)`. Render a two-pane list (sessions | messages). Add a Refresh button to re-read the DB (so the user can confirm what was stored). Surface errors.
3. **Frontend — stop swallowing DB errors:** Change `dbSaveMessage` catch to log + forward via a new optional `onDbError` prop, and show a tiny inline error badge in `DatabasePanel` when persists fail.

---

## Step-by-step plan

### Task 1: Add central `ensure_all_schema` orchestrator (Rust)

**Objective:** One idempotent schema-safety-net function instead of scattered probes.

**Files:**
- Modify: `src-tauri/src/coding_commands.rs:905` (near `open_db_connection`)

**Step 1: Add the function** after `open_db_connection` (line 911):

```rust
/// Idempotent schema safety net. Called once at startup after the
/// tauri-plugin-sql forward migrations. All statements are CREATE TABLE IF
/// NOT EXISTS, so this is safe to run repeatedly and never diverges from the
/// canonical plugin migrations.
pub(crate) fn ensure_all_schema(conn: &Connection) -> Result<(), String> {
    ensure_agent_tables(conn)?;
    ensure_optimization_settings_schema(conn)?;
    let _ = crate::license_manager::ensure_license_tables(conn);
    Ok(())
}
```

**Step 2: Confirm `ensure_agent_tables` / `ensure_optimization_settings_schema` already exist and are idempotent** (read `coding_commands.rs:870` and `commands.rs:137`). No change needed there.

**Step 3: Commit**

```bash
git add src-tauri/src/coding_commands.rs
git commit -m "db: add ensure_all_schema orchestrator"
```

---

### Task 2: Call the orchestrator once at startup, drop hot-path probes

**Objective:** Schema is guaranteed at startup; remove redundant per-call probes.

**Files:**
- Modify: `src-tauri/src/lib.rs:249-255` (setup block)
- Modify: `src-tauri/src/commands.rs:444-458` (`get_conversations`)

**Step 1: Replace the WAL/ensure block in `lib.rs` with WAL + busy_timeout + orchestrator:**

```rust
// Enable WAL mode for better concurrency and crash resilience
if let Ok(conn) = rusqlite::Connection::open(&db_path) {
    let _ = conn.pragma_update(None, "journal_mode", "WAL");
    let _ = conn.busy_timeout(std::time::Duration::from_millis(5000));
    let _ = crate::coding_commands::ensure_all_schema(&conn);
}
```

**Step 2: In `get_conversations` (`commands.rs:444-458`), remove the `if !table_exists` probe — rely on startup ensure. Replace:**

```rust
    let conn = Connection::open(&db_path)
        .map_err(|e| format!("Failed to open database: {}", e))?;

    // Schema is guaranteed by ensure_all_schema() at startup.
    db::get_conversations(&conn)
        .map_err(|e| e.to_string())
```

(delete lines 447-458: the `table_exists` query + `if !table_exists` block)

**Step 3: Grep for other `execute_batch(include_str!("../migrations/001_initial_schema` probes in hot paths and remove them the same way** (e.g. `commands.rs:516`, `temp_remote_commands.rs` — the latter is a temp file, skip if not compiled).

**Step 4: Commit**

```bash
git add src-tauri/src/lib.rs src-tauri/src/commands.rs
git commit -m "db: call ensure_all_schema at startup, drop per-call probes"
```

---

### Task 3: Rust test for schema coverage

**Objective:** Prove `ensure_all_schema` creates every expected table.

**Files:**
- Test: `src-tauri/src/db.rs` (add to `#[cfg(test)]` module, near line 587)

**Step 1: Add test**

```rust
#[test]
fn test_ensure_all_schema_creates_tables() -> Result<(), AppError> {
    let mut conn = setup_test_db()?;
    // setup_test_db already runs 001; assert agent tables exist after ensure_all_schema
    crate::coding_commands::ensure_all_schema(&conn).map_err(|e| AppError::DatabaseError(e))?;
    let count: i64 = conn.query_row(
        "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name IN ('agent_sessions','agent_messages','optimization_settings')",
        [],
        |row| row.get(0),
    ).map_err(|e| AppError::DatabaseError(e.to_string()))?;
    assert_eq!(count, 3);
    Ok(())
}
```

**Step 2: Run**

Run: `cd src-tauri && cargo test test_ensure_all_schema_creates_tables`
Expected: PASS

**Step 3: Commit**

```bash
git add src-tauri/src/db.rs
git commit -m "test: assert ensure_all_schema creates agent + settings tables"
```

---

### Task 4: Extend `InspectorView` with `'database'`

**Objective:** Add the new inspector tab type.

**Files:**
- Modify: `src/components/AgentTab/AgentInspector.tsx` (the `InspectorView` union — defined near the `case 'git'` switch at line 48)

**Step 1: Add `'database'` to the union.** Locate the union type (search `InspectorView =` / `type InspectorView`). Add variant:

```typescript
| { type: 'database' }
```

**Step 2: Add the tab button.** Find the inspector tab-row mapping (where `case 'git'`/`case 'sources'` labels live, ~lines 48-68) and add a `'database'` entry with label "Database" and an icon (reuse `SourcesIcon` or a db glyph). Add a `DatabaseIcon` import if needed.

**Step 3: Render the panel.** Near the `{view.type === 'sources' && (` block (~line 332) add:

```tsx
{view.type === 'database' && (
  <DatabasePanel
    workspaceRoot={workspaceRoot}
    activeSessionId={activeSessionId}
  />
)}
```

**Step 4: Commit**

```bash
git add src/components/AgentTab/AgentInspector.tsx
git commit -m "ui: add 'database' inspector view type + tab"
```

---

### Task 5: Build `DatabasePanel` component

**Objective:** Live read of persisted agent sessions/messages so the user sees DB data before/after storage.

**Files:**
- Create: `src/components/AgentTab/DatabasePanel.tsx`

**Step 1: Write the component**

```tsx
import { useEffect, useState, useCallback } from 'react';
import { listAgentSessions, getAgentMessages } from '../../lib/coding/tauri';
import type { AgentSession, AgentMessageRow } from '../../lib/coding/types';

export function DatabasePanel({ workspaceRoot, activeSessionId }: { workspaceRoot: string; activeSessionId?: string | null }) {
  const [sessions, setSessions] = useState<AgentSession[]>([]);
  const [messages, setMessages] = useState<AgentMessageRow[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(activeSessionId ?? null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const s = await listAgentSessions(workspaceRoot);
      setSessions(s);
      const id = selectedId ?? s[0]?.id ?? null;
      setSelectedId(id);
      if (id) setMessages(await getAgentMessages(id));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [workspaceRoot, selectedId]);

  useEffect(() => { void refresh(); }, [refresh]);

  if (error) return (
    <div className="p-3 text-[12px] text-red-400">
      DB read failed: {error}
      <button onClick={refresh} className="ml-2 underline">Retry</button>
    </div>
  );

  return (
    <div className="h-full flex flex-col">
      <div className="flex items-center justify-between px-3 py-2 border-b border-[rgba(250,249,245,0.06)]">
        <span className="text-[12px] text-[#a09d96]">{sessions.length} sessions stored</span>
        <button onClick={refresh} disabled={loading}
          className="px-2 py-1 rounded-md bg-[rgba(250,249,245,0.06)] text-[11px] text-[#faf9f5] hover:bg-[rgba(250,249,245,0.10)]">
          {loading ? 'Refreshing…' : 'Refresh'}
        </button>
      </div>
      <div className="flex flex-1 min-h-0">
        <ul className="w-1/2 overflow-y-auto border-r border-[rgba(250,249,245,0.06)]">
          {sessions.map((s) => (
            <li key={s.id}>
              <button onClick={() => { setSelectedId(s.id); void getAgentMessages(s.id).then(setMessages); }}
                className={`w-full text-left px-3 py-2 text-[12px] ${selectedId === s.id ? 'bg-[rgba(250,249,245,0.08)]' : ''}`}>
                {s.title}
              </button>
            </li>
          ))}
        </ul>
        <div className="w-1/2 overflow-y-auto p-2 space-y-2">
          {messages.map((m) => (
            <div key={m.id} className="text-[11px]">
              <span className="text-[#6c6a64]">{m.role}</span>
              <p className="text-[#cfccc5] whitespace-pre-wrap">{m.content.slice(0, 400)}</p>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
```

**Step 2: Confirm `AgentSession` and `AgentMessageRow` types exist in `lib/coding/types.ts`** (they back `listAgentSessions`/`getAgentMessages`). If `AgentSession` is missing, add it matching the Rust `agent_sessions` columns (id, title, model_name, workspace_root, created_at, updated_at).

**Step 3: Commit**

```bash
git add src/components/AgentTab/DatabasePanel.tsx
git commit -m "ui: add DatabasePanel live DB inspector"
```

---

### Task 6: Stop swallowing DB errors in `dbSaveMessage`

**Objective:** Surface persistence failures instead of ignoring them.

**Files:**
- Modify: `src/components/CodingWindow/AgentChatPanel.tsx:1850-1865` (`dbSaveMessage`)
- Modify: `src/components/AgentTab/AgentTab.tsx` (pass `onDbError` down to `AgentChatPanel` → `AgentInspector`/toast)

**Step 1: Change the catch block:**

```typescript
  const dbSaveMessage = useCallback(async (sessionId: string, msg: AgentMessage) => {
    if (isControlled) return;
    try {
      const hasStructured =
        msg.toolCalls || msg.toolResults || msg.pendingEdits || msg.editSummary;
      const toolCallsJson = hasStructured
        ? JSON.stringify({
            toolCalls: msg.toolCalls,
            toolResults: msg.toolResults,
            pendingEdits: msg.pendingEdits,
            editSummary: msg.editSummary,
          })
        : undefined;
      await saveAgentMessage(sessionId, msg.role, msg.content, toolCallsJson);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      console.error('[AgentChatPanel] dbSaveMessage failed:', message);
      onDbError?.(message);
    }
  }, [isControlled, onDbError]);
```

**Step 2: Add `onDbError?: (message: string) => void;` to `AgentChatPanelProps`** (near `contextFiles` added earlier).

**Step 3: Wire in `AgentTab.tsx`** — add a `handleDbError` that sets a small error toast/state, and pass `onDbError={handleDbError}` to `<AgentChatPanel ... />`. Optional: also feed the message into `DatabasePanel` error state for visibility.

**Step 4: Commit**

```bash
git add src/components/CodingWindow/AgentChatPanel.tsx src/components/AgentTab/AgentTab.tsx
git commit -m "ui: surface DB persistence errors instead of swallowing"
```

---

### Task 7: Tests for DatabasePanel + inspector wiring

**Objective:** Prove the new view renders and reads DB data.

**Files:**
- Test: `src/components/AgentTab/AgentInspector.test.tsx` (add cases)
- Test (new): `src/components/AgentTab/DatabasePanel.test.tsx`

**Step 1: Mock the TS wrappers in the test:**

```typescript
vi.mock('../../lib/coding/tauri', () => ({
  listAgentSessions: vi.fn().mockResolvedValue([
    { id: 's1', title: 'Session 1', model_name: 'llama3.2', workspace_root: '/p', created_at: '', updated_at: '' },
  ]),
  getAgentMessages: vi.fn().mockResolvedValue([
    { id: 'm1', session_id: 's1', role: 'user', content: 'hello', tool_calls_json: null, created_at: '' },
  ]),
}));
```

**Step 2: Add `AgentInspector.test.tsx` case for `{ type: 'database' }` renders `DatabasePanel` and lists the session title.**

**Step 3: Add `DatabasePanel.test.tsx` asserting: session title shown, message content shown, Refresh button calls `listAgentSessions` again.**

**Step 4: Run**

Run: `npx vitest run src/components/AgentTab`
Expected: all existing + new tests pass (current baseline 73/73)

**Step 5: Commit**

```bash
git add src/components/AgentTab/AgentInspector.test.tsx src/components/AgentTab/DatabasePanel.test.tsx
git commit -m "test: cover DatabasePanel + database inspector view"
```

---

### Task 8: Type-check + production build

**Objective:** Confirm no regressions.

**Step 1: Type-check changed files**

Run: `npx tsc --noEmit -p tsconfig.json 2>&1 | grep -iE "AgentTab|AgentInspector|AgentChatPanel|DatabasePanel|tauri.ts|coding_commands"`
Expected: only the pre-existing `{console.log(...)}` JSX error at `AgentChatPanel.tsx:2882` (unrelated to this plan). All plan-touched files CLEAN.

**Step 2: Frontend build**

Run: `npx vite build > /tmp/build_db.log 2>&1; echo "EXIT:$?"`
Expected: EXIT:0, ~1584 modules transformed.

**Step 3: (Optional) Rust check**

Run: `cd src-tauri && cargo check`
Expected: no errors.

**Step 4: Commit (if any lint fixes needed)**

---

## Files likely to change

- `src-tauri/src/coding_commands.rs` (add `ensure_all_schema`)
- `src-tauri/src/lib.rs` (startup ensure call)
- `src-tauri/src/commands.rs` (remove hot-path probe in `get_conversations`)
- `src-tauri/src/db.rs` (add schema test)
- `src/components/AgentTab/AgentInspector.tsx` (union + tab + render)
- `src/components/AgentTab/DatabasePanel.tsx` (new)
- `src/components/CodingWindow/AgentChatPanel.tsx` (surface DB errors)
- `src/components/AgentTab/AgentTab.tsx` (wire `onDbError`)
- `src/components/AgentTab/AgentInspector.test.tsx` + `DatabasePanel.test.tsx`
- `src/lib/coding/types.ts` (add `AgentSession` if missing)

## Tests / validation

- Rust: `cargo test test_ensure_all_schema_creates_tables` → PASS.
- Frontend: `npx vitest run src/components/AgentTab` → 73+ pass.
- Build: `npx vite build` → EXIT 0.
- Manual: open agentic tab → Database tab → see sessions/messages; send a message → Refresh → confirm it appears; simulate a DB failure → see error surfaced (not silent).

## Risks / tradeoffs / open questions

- **RISK:** `tauri-plugin-sql` migrations (1–22) and raw `ensure_*` overlap on `agent_sessions`/`optimization_settings`. Both are `CREATE TABLE IF NOT EXISTS`, so no conflict — keeping both is the safe minimal change. If you later want a SINGLE source of truth, delete one system entirely (bigger refactor, out of scope here).
- **TRADEOFF:** Keeping the plugin migrations + raw ensures is slightly redundant but avoids rewriting 22 migrations and risking data loss. Acceptable for a shipped app.
- **OPEN:** Should the DB error surface as a toast (intrusive) or just an inline badge in DatabasePanel (chosen here)? Plan uses inline badge to stay non-intrusive.
- **OPEN:** `temp_remote_commands.rs` has duplicate probes — it appears to be a scratch/temp file; confirm it is not part of the compiled crate before editing. Skip if excluded from `Cargo.toml`.
- **YAGNI:** No migration version bumps, no down-migrations, no new tables — only consolidation + observability.
