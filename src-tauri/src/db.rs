use crate::error::AppError;
use crate::models::{Conversation, Message};
use rusqlite::{Connection, OpenFlags, Result as SqliteResult};
use std::path::{Path, PathBuf};
use std::time::Duration;
use uuid::Uuid;

pub const DATABASE_FILE_NAME: &str = "openllm_studio.db";
pub const LATEST_SCHEMA_VERSION: i32 = 25;

/// Build the one database path owned by the native runtime.
pub fn canonical_database_path(app_data_dir: impl AsRef<Path>) -> PathBuf {
    app_data_dir.as_ref().join(DATABASE_FILE_NAME)
}

/// Validate the database file itself before any native opener follows it.
/// SQLite will happily open a symlink or directory, which could redirect the
/// app away from its native database.
pub fn validate_regular_database_path(path: impl AsRef<Path>) -> Result<(), String> {
    let path = path.as_ref();
    let metadata = match std::fs::symlink_metadata(path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(error) => {
            return Err(format!(
                "Failed to inspect database path {}: {error}",
                path.display()
            ));
        }
    };

    if metadata.file_type().is_symlink() {
        return Err(format!(
            "The database path cannot be a symlink: {}",
            path.display()
        ));
    }
    if !metadata.is_file() {
        return Err(format!(
            "The database path must be a regular file: {}",
            path.display()
        ));
    }
    Ok(())
}

/// Reject a path supplied by the webview unless it is the native database.
///
/// The exact path comparison is intentional: accepting a normalized or
/// canonicalized equivalent would allow a symlink to redirect SQLite outside
/// the app-data directory.
pub fn validate_canonical_database_path(
    requested_path: impl AsRef<Path>,
    canonical_path: impl AsRef<Path>,
) -> Result<(), String> {
    let requested_path = requested_path.as_ref();
    let canonical_path = canonical_path.as_ref();

    if requested_path != canonical_path {
        return Err(format!(
            "Database path must be the canonical app-data database ({})",
            canonical_path.display()
        ));
    }

    if canonical_path.file_name().and_then(|name| name.to_str()) != Some(DATABASE_FILE_NAME) {
        return Err("Canonical database path has an invalid file name".to_string());
    }

    validate_regular_database_path(requested_path)
        .map_err(|error| error.replace("The database path", "The canonical database path"))
}

/// Open a database for native callers and apply the settings every runtime
/// connection needs. This helper accepts fixture paths; IPC callers should use
/// `open_canonical_connection` instead.
/// Canonical agent tables DDL shared by the cached per-command path and the
/// unconditional startup path.
pub fn create_agent_tables_ddl(conn: &Connection) -> Result<(), String> {
    // Match migration 014: FK + role CHECK so the startup safety net never
    // diverges from the canonical plugin migration schema.
    conn.execute(
        "CREATE TABLE IF NOT EXISTS agent_sessions (
            id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            model_name TEXT NOT NULL,
            workspace_root TEXT NOT NULL,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        )",
        [],
    )
    .map_err(|e| format!("Create agent_sessions error: {}", e))?;
    for (column, definition) in [
        ("title", "TEXT NOT NULL DEFAULT ''"),
        ("model_name", "TEXT NOT NULL DEFAULT ''"),
        ("workspace_root", "TEXT NOT NULL DEFAULT ''"),
        ("created_at", "TEXT NOT NULL DEFAULT ''"),
        ("updated_at", "TEXT NOT NULL DEFAULT ''"),
    ] {
        crate::commands::ensure_table_column(conn, "agent_sessions", column, definition)?;
    }
    conn.execute(
        "CREATE TABLE IF NOT EXISTS agent_messages (
            id TEXT PRIMARY KEY,
            session_id TEXT NOT NULL,
            role TEXT NOT NULL CHECK(role IN ('user', 'assistant', 'tool')),
            content TEXT NOT NULL,
            tool_calls_json TEXT,
            created_at TEXT NOT NULL,
            FOREIGN KEY (session_id) REFERENCES agent_sessions(id) ON DELETE CASCADE
        )",
        [],
    )
    .map_err(|e| format!("Create agent_messages error: {}", e))?;
    for (column, definition) in [
        ("session_id", "TEXT NOT NULL DEFAULT ''"),
        ("role", "TEXT NOT NULL DEFAULT 'assistant'"),
        ("content", "TEXT NOT NULL DEFAULT ''"),
        ("tool_calls_json", "TEXT"),
        ("created_at", "TEXT NOT NULL DEFAULT ''"),
    ] {
        crate::commands::ensure_table_column(conn, "agent_messages", column, definition)?;
    }
    // Attachments: add the column if it wasn't present (idempotent; safe if
    // the forward migration hasn't run yet on an existing DB).
    crate::commands::ensure_table_column(conn, "agent_messages", "attachment_name", "TEXT")?;
    conn.execute(
        "CREATE TABLE IF NOT EXISTS projects (
            workspace_root TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            last_opened_at TEXT NOT NULL
        )",
        [],
    )
    .map_err(|e| format!("Create projects error: {}", e))?;
    for (column, definition) in [
        ("workspace_root", "TEXT NOT NULL DEFAULT ''"),
        ("name", "TEXT NOT NULL DEFAULT ''"),
        ("last_opened_at", "TEXT NOT NULL DEFAULT ''"),
    ] {
        crate::commands::ensure_table_column(conn, "projects", column, definition)?;
    }

    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_agent_messages_session_id ON agent_messages(session_id)",
        [],
    )
    .map_err(|e| format!("Create agent_messages index error: {}", e))?;
    Ok(())
}

pub fn open_native_connection(path: impl AsRef<Path>) -> rusqlite::Result<Connection> {
    let path = path.as_ref();
    validate_regular_database_path(path)
        .map_err(|_| rusqlite::Error::InvalidPath(path.to_path_buf()))?;
    let conn = Connection::open(path)?;
    conn.busy_timeout(Duration::from_secs(5))?;
    conn.execute_batch("PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;")?;
    Ok(conn)
}

/// Open a database read-only without allowing SQLite to follow a symlink.
/// Callers use this for validation and snapshots before replacing a database.
pub fn open_read_only_connection(path: impl AsRef<Path>) -> rusqlite::Result<Connection> {
    let path = path.as_ref();
    validate_regular_database_path(path)
        .map_err(|_| rusqlite::Error::InvalidPath(path.to_path_buf()))?;
    let conn = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    conn.busy_timeout(Duration::from_secs(5))?;
    conn.execute_batch("PRAGMA foreign_keys = ON;")?;
    Ok(conn)
}

/// Open the canonical database after validating the caller-provided path.
pub fn open_canonical_connection(
    requested_path: impl AsRef<Path>,
    canonical_path: impl AsRef<Path>,
) -> Result<Connection, String> {
    let canonical_path = canonical_path.as_ref();
    validate_canonical_database_path(requested_path, canonical_path)?;
    open_native_connection(canonical_path).map_err(|e| format!("DB error: {e}"))
}

/// Run the complete native schema set. The individual historical migration
/// files contain non-idempotent ALTER TABLE statements, so the existing
/// schema repair helpers are used to provide the same final schema safely for
/// fresh, partially upgraded, and already migrated databases.
pub fn ensure_complete_schema(conn: &Connection) -> Result<(), String> {
    conn.execute_batch("PRAGMA foreign_keys = ON;")
        .map_err(|e| format!("Failed to enable database foreign keys: {e}"))?;
    crate::commands::ensure_chat_schema(conn)?;
    crate::commands::ensure_hardware_info_schema(conn)?;
    crate::coding_commands::ensure_agent_tables_unconditional(conn)?;
    crate::commands::ensure_optimization_settings_schema(conn)?;
    crate::commands::ensure_external_model_paths_schema(conn)?;
    // Repair pre-existing license tables before the license helper creates
    // indexes over their columns. A crashed migration can leave a table
    // present but only partially shaped.
    ensure_existing_table_columns(
        conn,
        "licenses",
        &[
            ("key_hash", "TEXT NOT NULL DEFAULT ''"),
            ("license_type", "TEXT NOT NULL DEFAULT 'subscription'"),
            ("expiration_date", "INTEGER"),
            ("created_at", "INTEGER NOT NULL DEFAULT 0"),
            ("validated_at", "INTEGER NOT NULL DEFAULT 0"),
        ],
    )?;
    ensure_existing_table_columns(
        conn,
        "licenses_v2",
        &[
            ("key_hash", "TEXT NOT NULL DEFAULT ''"),
            ("tier", "TEXT NOT NULL DEFAULT 'free'"),
            ("email", "TEXT"),
            ("license_type", "TEXT NOT NULL DEFAULT 'subscription'"),
            ("activated_at", "INTEGER NOT NULL DEFAULT 0"),
            ("expires_at", "INTEGER"),
            ("offline_until", "INTEGER"),
            ("seat_limit", "INTEGER DEFAULT 1"),
            ("metadata", "TEXT"),
        ],
    )?;
    ensure_existing_table_columns(
        conn,
        "usage_counts",
        &[
            ("feature", "TEXT NOT NULL DEFAULT ''"),
            ("period_start", "INTEGER NOT NULL DEFAULT 0"),
            ("count", "INTEGER NOT NULL DEFAULT 0"),
        ],
    )?;
    crate::license_manager::ensure_license_tables(conn)?;
    // The helper above creates missing tables. Run the same repair once more
    // so both fresh and partially-existing schemas have the full column set.
    ensure_existing_table_columns(
        conn,
        "licenses",
        &[
            ("key_hash", "TEXT NOT NULL DEFAULT ''"),
            ("license_type", "TEXT NOT NULL DEFAULT 'subscription'"),
            ("expiration_date", "INTEGER"),
            ("created_at", "INTEGER NOT NULL DEFAULT 0"),
            ("validated_at", "INTEGER NOT NULL DEFAULT 0"),
        ],
    )?;
    ensure_existing_table_columns(
        conn,
        "licenses_v2",
        &[
            ("key_hash", "TEXT NOT NULL DEFAULT ''"),
            ("tier", "TEXT NOT NULL DEFAULT 'free'"),
            ("email", "TEXT"),
            ("license_type", "TEXT NOT NULL DEFAULT 'subscription'"),
            ("activated_at", "INTEGER NOT NULL DEFAULT 0"),
            ("expires_at", "INTEGER"),
            ("offline_until", "INTEGER"),
            ("seat_limit", "INTEGER DEFAULT 1"),
            ("metadata", "TEXT"),
        ],
    )?;
    ensure_existing_table_columns(
        conn,
        "usage_counts",
        &[
            ("feature", "TEXT NOT NULL DEFAULT ''"),
            ("period_start", "INTEGER NOT NULL DEFAULT 0"),
            ("count", "INTEGER NOT NULL DEFAULT 0"),
        ],
    )?;
    crate::team_host::ensure_team_schema(conn)?;

    // Full PROVE receipt schema (migrations 013 + 040) so a fresh database is
    // audit-ready on first boot: `audit_logger` selects and inserts all 17
    // canonical columns on every read/write. The extra `immutable` column is
    // retained for legacy readers that still expect it.
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS audit_events (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            event_type TEXT NOT NULL,
            severity TEXT NOT NULL DEFAULT 'info',
            user_id TEXT,
            session_id TEXT,
            conversation_id TEXT,
            details TEXT NOT NULL,
            ip_address TEXT,
            timestamp TEXT NOT NULL DEFAULT '',
            integrity_hash TEXT,
            prev_hash TEXT,
            receipt_sig TEXT,
            chain_index INTEGER,
            correlation_id TEXT,
            actor_id TEXT,
            tool_name TEXT,
            decision TEXT,
            immutable INTEGER NOT NULL DEFAULT 1
        );

        CREATE TABLE IF NOT EXISTS usage_metrics (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id TEXT,
            session_id TEXT,
            event_type TEXT NOT NULL,
            model_name TEXT,
            provider TEXT,
            prompt_tokens INTEGER NOT NULL DEFAULT 0,
            completion_tokens INTEGER NOT NULL DEFAULT 0,
            total_tokens INTEGER NOT NULL DEFAULT 0,
            duration_ms INTEGER,
            cost_cents REAL DEFAULT 0,
            created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS user_profile (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL DEFAULT '',
            email TEXT NOT NULL DEFAULT '',
            avatar_url TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );",
    )
    .map_err(|e| format!("Failed to ensure canonical schema: {e}"))?;

    for (table, columns) in [
        (
            // Match migrations 013 + 040 exactly so a partial/legacy table is
            // repaired to the full canonical schema. See feature_migrations.rs.
            "audit_events",
            vec![
                ("event_type", "TEXT NOT NULL DEFAULT ''"),
                ("severity", "TEXT NOT NULL DEFAULT 'info'"),
                ("user_id", "TEXT"),
                ("session_id", "TEXT"),
                ("conversation_id", "TEXT"),
                ("details", "TEXT NOT NULL DEFAULT ''"),
                ("ip_address", "TEXT"),
                ("timestamp", "TEXT NOT NULL DEFAULT ''"),
                ("integrity_hash", "TEXT"),
                ("prev_hash", "TEXT"),
                ("receipt_sig", "TEXT"),
                ("chain_index", "INTEGER"),
                ("correlation_id", "TEXT"),
                ("actor_id", "TEXT"),
                ("tool_name", "TEXT"),
                ("decision", "TEXT"),
                ("immutable", "INTEGER NOT NULL DEFAULT 1"),
            ],
        ),
        (
            "usage_metrics",
            vec![
                ("user_id", "TEXT"),
                ("session_id", "TEXT"),
                ("event_type", "TEXT NOT NULL DEFAULT ''"),
                ("model_name", "TEXT"),
                ("provider", "TEXT"),
                ("prompt_tokens", "INTEGER NOT NULL DEFAULT 0"),
                ("completion_tokens", "INTEGER NOT NULL DEFAULT 0"),
                ("total_tokens", "INTEGER NOT NULL DEFAULT 0"),
                ("duration_ms", "INTEGER"),
                ("cost_cents", "REAL DEFAULT 0"),
                ("created_at", "TEXT NOT NULL DEFAULT ''"),
            ],
        ),
        (
            "user_profile",
            vec![
                ("name", "TEXT NOT NULL DEFAULT ''"),
                ("email", "TEXT NOT NULL DEFAULT ''"),
                ("avatar_url", "TEXT"),
                ("created_at", "TEXT NOT NULL DEFAULT ''"),
                ("updated_at", "TEXT NOT NULL DEFAULT ''"),
            ],
        ),
    ] {
        ensure_existing_table_columns(conn, table, &columns)?;
    }

    conn.execute_batch(
        "CREATE INDEX IF NOT EXISTS idx_audit_event_type ON audit_events(event_type);
         CREATE INDEX IF NOT EXISTS idx_audit_severity ON audit_events(severity);
         CREATE INDEX IF NOT EXISTS idx_audit_timestamp ON audit_events(timestamp);
         CREATE INDEX IF NOT EXISTS idx_audit_user ON audit_events(user_id);
         CREATE INDEX IF NOT EXISTS idx_audit_session ON audit_events(session_id);
         CREATE INDEX IF NOT EXISTS idx_audit_conversation ON audit_events(conversation_id);
         CREATE INDEX IF NOT EXISTS idx_audit_chain_index ON audit_events(chain_index);
         CREATE INDEX IF NOT EXISTS idx_audit_correlation ON audit_events(correlation_id);
         CREATE INDEX IF NOT EXISTS idx_usage_user ON usage_metrics(user_id);
         CREATE INDEX IF NOT EXISTS idx_usage_model ON usage_metrics(model_name);
         CREATE INDEX IF NOT EXISTS idx_usage_created ON usage_metrics(created_at);
         CREATE INDEX IF NOT EXISTS idx_usage_event ON usage_metrics(event_type);",
    )
    .map_err(|e| format!("Failed to ensure canonical indexes: {e}"))?;

    conn.pragma_update(None, "user_version", LATEST_SCHEMA_VERSION)
        .map_err(|e| format!("Failed to update schema version: {e}"))?;
    Ok(())
}

pub fn initialize_database(path: &Path) -> Result<Connection, String> {
    validate_regular_database_path(path)?;
    let conn = open_native_connection(path).map_err(|e| format!("DB error: {e}"))?;
    ensure_complete_schema(&conn)?;
    Ok(conn)
}

fn ensure_existing_table_columns(
    conn: &Connection,
    table: &str,
    columns: &[(&str, &str)],
) -> Result<(), String> {
    let exists: bool = conn
        .query_row(
            "SELECT EXISTS(
                SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?1
            )",
            [table],
            |row| row.get(0),
        )
        .map_err(|e| format!("Failed to inspect {table} schema: {e}"))?;
    if !exists {
        return Ok(());
    }

    for (column, definition) in columns {
        crate::commands::ensure_table_column(conn, table, column, definition)?;
    }
    Ok(())
}

/// Get all conversations sorted by updated_at DESC
///
/// Returns conversations in reverse chronological order (most recently updated first).
/// This function queries the conversations table and maps each row to a Conversation struct.
///
/// # Arguments
/// * `conn` - SQLite database connection
///
/// # Returns
/// * `Result<Vec<Conversation>, AppError>` - List of conversations or database error
pub fn get_conversations(conn: &Connection) -> Result<Vec<Conversation>, AppError> {
    let mut stmt = conn.prepare(
        "SELECT id, model_name, title, created_at, updated_at 
         FROM conversations 
         ORDER BY updated_at DESC",
    )?;

    let conversations = stmt
        .query_map([], |row| {
            Ok(Conversation {
                id: row.get(0)?,
                model_name: row.get(1)?,
                title: row.get(2)?,
                created_at: row.get(3)?,
                updated_at: row.get(4)?,
            })
        })?
        .collect::<SqliteResult<Vec<Conversation>>>()?;

    Ok(conversations)
}

/// Create a new conversation with UUID generation
///
/// Generates a new UUID for the conversation ID and inserts the conversation
/// into the database with the current timestamp for both created_at and updated_at.
///
/// # Arguments
/// * `conn` - SQLite database connection
/// * `model_name` - Name of the Ollama model (e.g., "llama3.2:1b")
/// * `title` - User-visible conversation title
///
/// # Returns
/// * `Result<Conversation, AppError>` - Created conversation or database error
pub fn create_conversation(
    conn: &Connection,
    model_name: &str,
    title: &str,
) -> Result<Conversation, AppError> {
    let id = Uuid::new_v4().to_string();
    let now = chrono::Utc::now().to_rfc3339();

    conn.execute(
        "INSERT INTO conversations (id, model_name, title, created_at, updated_at) 
         VALUES (?1, ?2, ?3, ?4, ?5)",
        rusqlite::params![&id, model_name, title, &now, &now],
    )?;

    Ok(Conversation {
        id,
        model_name: model_name.to_string(),
        title: title.to_string(),
        created_at: now.clone(),
        updated_at: now,
    })
}

pub fn update_conversation(
    conn: &Connection,
    conversation_id: &str,
    model_name: &str,
    title: &str,
) -> Result<Conversation, AppError> {
    let now = chrono::Utc::now().to_rfc3339();

    conn.execute(
        "UPDATE conversations
         SET model_name = ?1, title = ?2, updated_at = ?3
         WHERE id = ?4",
        rusqlite::params![model_name, title, &now, conversation_id],
    )?;

    let mut stmt = conn.prepare(
        "SELECT id, model_name, title, created_at, updated_at
         FROM conversations
         WHERE id = ?1",
    )?;

    let conversation = stmt.query_row([conversation_id], |row| {
        Ok(Conversation {
            id: row.get(0)?,
            model_name: row.get(1)?,
            title: row.get(2)?,
            created_at: row.get(3)?,
            updated_at: row.get(4)?,
        })
    })?;

    Ok(conversation)
}

pub fn delete_conversation(conn: &Connection, conversation_id: &str) -> Result<(), AppError> {
    // Keep explicit child cleanup in the same transaction as the parent
    // delete. This repairs databases created before FK enforcement and makes
    // the two statements atomic even when the schema has no FK.
    let tx = conn.unchecked_transaction()?;
    tx.execute(
        "DELETE FROM messages WHERE conversation_id = ?1",
        rusqlite::params![conversation_id],
    )?;
    tx.execute(
        "DELETE FROM conversations WHERE id = ?1",
        rusqlite::params![conversation_id],
    )?;
    tx.commit()?;
    Ok(())
}

/// Get all messages for a conversation sorted by created_at ASC
///
/// Returns messages in chronological order (oldest first).
/// This function queries the messages table filtered by conversation_id.
///
/// # Arguments
/// * `conn` - SQLite database connection
/// * `conversation_id` - UUID of the conversation
///
/// # Returns
/// * `Result<Vec<Message>, AppError>` - List of messages or database error
pub fn get_messages(conn: &Connection, conversation_id: &str) -> Result<Vec<Message>, AppError> {
    let mut stmt = conn.prepare(
        "SELECT id, conversation_id, role, content, created_at, attachment_name
         FROM messages
         WHERE conversation_id = ?1
         ORDER BY created_at ASC",
    )?;

    let messages = stmt
        .query_map([conversation_id], |row| {
            Ok(Message {
                id: row.get(0)?,
                conversation_id: row.get(1)?,
                role: row.get(2)?,
                content: row.get(3)?,
                created_at: row.get(4)?,
                attachment_name: row.get(5)?,
            })
        })?
        .collect::<SqliteResult<Vec<Message>>>()?;

    Ok(messages)
}

/// Save a message with UUID generation and update conversation timestamp
///
/// This function performs two operations in a transaction:
/// 1. Inserts a new message with a generated UUID
/// 2. Updates the conversation's updated_at timestamp
///
/// If either operation fails, the transaction is rolled back.
///
/// # Arguments
/// * `conn` - SQLite database connection
/// * `conversation_id` - UUID of the conversation
/// * `role` - Message role ("user" or "assistant")
/// * `content` - Message content (supports Unicode and special characters)
///
/// # Returns
/// * `Result<Message, AppError>` - Created message or database error
pub fn save_message(
    conn: &mut Connection,
    conversation_id: &str,
    role: &str,
    content: &str,
    attachment_name: Option<&str>,
) -> Result<Message, AppError> {
    // Start transaction with immediate locking to prevent race conditions
    let tx = conn.transaction()?;

    let id = Uuid::new_v4().to_string();
    let now = chrono::Utc::now().to_rfc3339();

    // Insert message
    tx.execute(
        "INSERT INTO messages (id, conversation_id, role, content, created_at, attachment_name)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        rusqlite::params![&id, conversation_id, role, content, &now, attachment_name],
    )?;

    // Update conversation updated_at timestamp
    tx.execute(
        "UPDATE conversations SET updated_at = ?1 WHERE id = ?2",
        rusqlite::params![&now, conversation_id],
    )?;

    // Commit transaction
    tx.commit()?;

    Ok(Message {
        id,
        conversation_id: conversation_id.to_string(),
        role: role.to_string(),
        content: content.to_string(),
        created_at: now,
        attachment_name: attachment_name.map(String::from),
    })
}

/// Update a message's content
///
/// Updates an existing message's content. Used for editing messages.
///
/// # Arguments
/// * `conn` - SQLite database connection
/// * `message_id` - UUID of the message to update
/// * `content` - New message content
///
/// # Returns
/// * `Result<Message, AppError>` - Updated message or database error
pub fn update_message(
    conn: &Connection,
    message_id: &str,
    content: &str,
) -> Result<Message, AppError> {
    let tx = conn.unchecked_transaction()?;

    // Update the message content
    tx.execute(
        "UPDATE messages SET content = ?1 WHERE id = ?2",
        rusqlite::params![content, message_id],
    )?;

    // Get the updated message (drop stmt before commit)
    let message = {
        let mut stmt = tx.prepare(
            "SELECT id, conversation_id, role, content, created_at, attachment_name
             FROM messages
             WHERE id = ?1",
        )?;

        stmt.query_row([message_id], |row| {
            Ok(Message {
                id: row.get(0)?,
                conversation_id: row.get(1)?,
                role: row.get(2)?,
                content: row.get(3)?,
                created_at: row.get(4)?,
                attachment_name: row.get(5).ok(),
            })
        })?
    };

    // Update conversation timestamp
    let now = chrono::Utc::now().to_rfc3339();
    tx.execute(
        "UPDATE conversations SET updated_at = ?1 WHERE id = ?2",
        rusqlite::params![&now, &message.conversation_id],
    )?;

    tx.commit()?;

    Ok(message)
}

/// Update a message's metadata JSON column
///
/// Stores arbitrary JSON metadata (token counts, timing, etc.) on a message.
///
/// # Arguments
/// * `conn` - SQLite database connection
/// * `message_id` - UUID of the message to update
/// * `metadata` - JSON string to store
///
/// # Returns
/// * `Result<(), AppError>` - Success or database error
pub fn update_message_metadata(
    conn: &Connection,
    message_id: &str,
    metadata: &str,
) -> Result<(), AppError> {
    conn.execute(
        "UPDATE messages SET metadata = ?1 WHERE id = ?2",
        rusqlite::params![metadata, message_id],
    )?;
    Ok(())
}

/// Delete a message
///
/// Deletes a message from the database and updates the conversation timestamp.
///
/// # Arguments
/// * `conn` - SQLite database connection
/// * `message_id` - UUID of the message to delete
///
/// # Returns
/// * `Result<(), AppError>` - Success or database error
pub fn delete_message(conn: &Connection, message_id: &str) -> Result<(), AppError> {
    let tx = conn.unchecked_transaction()?;

    // Get conversation_id before deleting (in its own scope)
    let conversation_id: String = {
        let mut stmt = tx.prepare("SELECT conversation_id FROM messages WHERE id = ?1")?;
        stmt.query_row([message_id], |row| row.get(0))?
    };

    // Delete the message
    tx.execute(
        "DELETE FROM messages WHERE id = ?1",
        rusqlite::params![message_id],
    )?;

    // Update conversation timestamp
    let now = chrono::Utc::now().to_rfc3339();
    tx.execute(
        "UPDATE conversations SET updated_at = ?1 WHERE id = ?2",
        rusqlite::params![&now, &conversation_id],
    )?;

    tx.commit()?;

    Ok(())
}

/// Save a message with a specific ID (for optimistic updates)
///
/// This function allows saving a message with a pre-generated ID,
/// useful for optimistic UI updates where the frontend generates
/// the ID before the backend confirms the save.
///
/// # Arguments
/// * `conn` - SQLite database connection
/// * `id` - Pre-generated UUID for the message
/// * `conversation_id` - UUID of the conversation
/// * `role` - Message role ("user" or "assistant")
/// * `content` - Message content
///
/// # Returns
/// * `Result<Message, AppError>` - Created message or database error
pub fn save_message_with_id(
    conn: &mut Connection,
    id: &str,
    conversation_id: &str,
    role: &str,
    content: &str,
    attachment_name: Option<&str>,
) -> Result<Message, AppError> {
    let tx = conn.transaction()?;

    let now = chrono::Utc::now().to_rfc3339();

    // Insert message with provided ID
    tx.execute(
        "INSERT INTO messages (id, conversation_id, role, content, created_at, attachment_name)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        rusqlite::params![id, conversation_id, role, content, &now, attachment_name],
    )?;

    // Update conversation updated_at timestamp
    tx.execute(
        "UPDATE conversations SET updated_at = ?1 WHERE id = ?2",
        rusqlite::params![&now, conversation_id],
    )?;

    tx.commit()?;

    Ok(Message {
        id: id.to_string(),
        conversation_id: conversation_id.to_string(),
        role: role.to_string(),
        content: content.to_string(),
        created_at: now,
        attachment_name: attachment_name.map(String::from),
    })
}

/// Add a directory path to the external_model_paths table.
pub fn add_external_model_path(
    conn: &Connection,
    path: &str,
    label: Option<&str>,
) -> Result<crate::models::ExternalModelPath, AppError> {
    let now = chrono::Utc::now().to_rfc3339();
    conn.execute(
        "INSERT INTO external_model_paths (path, label, created_at) VALUES (?1, ?2, ?3)",
        rusqlite::params![path, label, &now],
    )?;
    let id = conn.last_insert_rowid();
    Ok(crate::models::ExternalModelPath {
        id,
        path: path.to_string(),
        label: label.map(String::from),
        created_at: now,
        model_count: 0,
    })
}

/// Remove an external_model_paths row by id.
pub fn remove_external_model_path(conn: &Connection, id: i64) -> Result<(), AppError> {
    let rows = conn.execute(
        "DELETE FROM external_model_paths WHERE id = ?1",
        rusqlite::params![id],
    )?;
    if rows == 0 {
        return Err(AppError::RuntimeError(format!(
            "External model path with id {} not found",
            id
        )));
    }
    Ok(())
}

/// Get all registered external model paths.
pub fn get_external_model_paths(
    conn: &Connection,
) -> Result<Vec<crate::models::ExternalModelPath>, AppError> {
    let mut stmt = conn.prepare(
        "SELECT id, path, label, created_at FROM external_model_paths ORDER BY created_at DESC",
    )?;
    let rows = stmt.query_map([], |row| {
        Ok(crate::models::ExternalModelPath {
            id: row.get(0)?,
            path: row.get(1)?,
            label: row.get(2)?,
            created_at: row.get(3)?,
            model_count: 0,
        })
    })?;
    let mut paths = Vec::new();
    for row in rows {
        paths.push(row?);
    }
    Ok(paths)
}

#[cfg(test)]
mod tests {
    use super::*;



    fn setup_test_db() -> Result<Connection, AppError> {
        let conn = Connection::open_in_memory()
            .map_err(|e| AppError::DatabaseError(format!("Failed to open test db: {}", e)))?;

        // Create schema
        conn.execute(
            "CREATE TABLE conversations (
                id TEXT PRIMARY KEY,
                model_name TEXT NOT NULL,
                title TEXT NOT NULL,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            )",
            [],
        )
        .map_err(|e| {
            AppError::DatabaseError(format!("Failed to create conversations table: {}", e))
        })?;

        conn.execute(
            "CREATE TABLE messages (
                id TEXT PRIMARY KEY,
                conversation_id TEXT NOT NULL,
                role TEXT NOT NULL CHECK(role IN ('user', 'assistant')),
                content TEXT NOT NULL,
                created_at TEXT NOT NULL,
                attachment_name TEXT,
                FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
            )",
            [],
        )
        .map_err(|e| AppError::DatabaseError(format!("Failed to create messages table: {}", e)))?;

        Ok(conn)
    }

    #[test]
    fn test_ensure_all_schema_creates_tables() -> Result<(), AppError> {
        let mut conn = setup_test_db()?;
        // Agent + settings tables are created by the orchestrator.
        crate::coding_commands::ensure_all_schema(&conn).map_err(|e| AppError::DatabaseError(e))?;
        let count: i64 = conn.query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name IN ('agent_sessions','agent_messages','optimization_settings')",
            [],
            |row| row.get(0),
        ).map_err(|e| AppError::DatabaseError(e.to_string()))?;
        assert_eq!(count, 3);
        Ok(())
    }

    #[test]
    fn complete_schema_is_idempotent_after_manual_wipe() -> Result<(), String> {
        let conn = Connection::open_in_memory().map_err(|e| e.to_string())?;

        ensure_complete_schema(&conn)?;
        ensure_complete_schema(&conn)?;
        conn.execute("DROP TABLE optimization_settings", [])
            .map_err(|e| e.to_string())?;
        ensure_complete_schema(&conn)?;

        let default_row: (i64, String) = conn
            .query_row(
                "SELECT num_ctx, cache_type_k FROM optimization_settings WHERE id = 1",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .map_err(|e| e.to_string())?;
        assert_eq!(default_row, (8192, "auto".to_string()));
        Ok(())
    }

    #[test]
    fn test_create_conversation() -> Result<(), AppError> {
        let mut conn = setup_test_db()?;

        let conversation = create_conversation(&conn, "llama3.2:1b", "Test Conversation")?;

        assert!(!conversation.id.is_empty());
        assert_eq!(conversation.model_name, "llama3.2:1b");
        assert_eq!(conversation.title, "Test Conversation");
        assert!(!conversation.created_at.is_empty());
        assert!(!conversation.updated_at.is_empty());
        Ok(())
    }

    #[test]
    fn test_get_conversations() -> Result<(), AppError> {
        let conn = setup_test_db()?;

        // Create multiple conversations
        create_conversation(&conn, "llama3.2:1b", "First")?;
        std::thread::sleep(std::time::Duration::from_millis(10));
        create_conversation(&conn, "gemma2:2b", "Second")?;

        let conversations = get_conversations(&conn)?;

        assert_eq!(conversations.len(), 2);
        // Most recent should be first
        assert_eq!(conversations[0].title, "Second");
        assert_eq!(conversations[1].title, "First");
        Ok(())
    }

    #[test]
    fn test_save_message() -> Result<(), AppError> {
        let mut conn = setup_test_db()?;

        let conversation = create_conversation(&conn, "llama3.2:1b", "Test")?;
        let message = save_message(&mut conn, &conversation.id, "user", "Hello!", None)?;

        assert!(!message.id.is_empty());
        assert_eq!(message.conversation_id, conversation.id);
        assert_eq!(message.role, "user");
        assert_eq!(message.content, "Hello!");
        assert!(!message.created_at.is_empty());
        Ok(())
    }

    #[test]
    fn test_get_messages() -> Result<(), AppError> {
        let mut conn = setup_test_db()?;

        let conversation = create_conversation(&conn, "llama3.2:1b", "Test")?;
        save_message(&mut conn, &conversation.id, "user", "First message", None)?;
        std::thread::sleep(std::time::Duration::from_millis(10));
        save_message(
            &mut conn,
            &conversation.id,
            "assistant",
            "Second message",
            None,
        )?;

        let messages = get_messages(&conn, &conversation.id)?;

        assert_eq!(messages.len(), 2);
        // Chronological order
        assert_eq!(messages[0].content, "First message");
        assert_eq!(messages[1].content, "Second message");
        Ok(())
    }

    #[test]
    fn test_save_message_updates_conversation_timestamp() -> Result<(), AppError> {
        let mut conn = setup_test_db()?;

        let conversation = create_conversation(&conn, "llama3.2:1b", "Test")?;
        let original_updated_at = conversation.updated_at.clone();

        std::thread::sleep(std::time::Duration::from_millis(10));
        save_message(&mut conn, &conversation.id, "user", "Hello!", None)?;

        let conversations = get_conversations(&conn)?;
        assert_eq!(conversations.len(), 1);
        assert_ne!(conversations[0].updated_at, original_updated_at);
        Ok(())
    }

    #[test]
    fn test_message_unicode_content() -> Result<(), AppError> {
        let mut conn = setup_test_db()?;

        let conversation = create_conversation(&conn, "llama3.2:1b", "Test")?;
        let content = "Hello 👋 世界 🌍";
        let message = save_message(&mut conn, &conversation.id, "user", content, None)?;

        assert_eq!(message.content, content);

        let messages = get_messages(&conn, &conversation.id)?;
        assert_eq!(messages[0].content, content);
        Ok(())
    }

    #[test]
    fn test_message_special_characters() -> Result<(), AppError> {
        let mut conn = setup_test_db()?;

        let conversation = create_conversation(&conn, "llama3.2:1b", "Test")?;
        let content = "Test \"quotes\" and 'apostrophes' and \\backslashes\\ and \nnewlines";
        let message = save_message(&mut conn, &conversation.id, "user", content, None)?;

        assert_eq!(message.content, content);

        let messages = get_messages(&conn, &conversation.id)?;
        assert_eq!(messages[0].content, content);
        Ok(())
    }

    #[test]
    fn test_transaction_rollback_on_invalid_conversation_id() -> Result<(), AppError> {
        let mut conn = setup_test_db()?;

        // Enable foreign key constraints
        conn.execute("PRAGMA foreign_keys = ON", []).map_err(|e| {
            AppError::DatabaseError(format!("Failed to enable foreign keys: {}", e))
        })?;

        let result = save_message(&mut conn, "non-existent-id", "user", "Hello!", None);

        // Should fail due to foreign key constraint
        assert!(result.is_err());

        // Verify no message was inserted
        let mut stmt = conn.prepare("SELECT COUNT(*) FROM messages").map_err(|e| {
            AppError::DatabaseError(format!("Failed to prepare count query: {}", e))
        })?;
        let count: i64 = stmt
            .query_row([], |row| row.get(0))
            .map_err(|e| AppError::DatabaseError(format!("Failed to query count: {}", e)))?;
        assert_eq!(count, 0);
        Ok(())
    }

    #[test]
    fn test_invalid_role_constraint() -> Result<(), AppError> {
        let conn = setup_test_db()?;

        let conversation = create_conversation(&conn, "llama3.2:1b", "Test")?;

        // Try to insert message with invalid role
        let result = conn.execute(
            "INSERT INTO messages (id, conversation_id, role, content, created_at) 
             VALUES (?1, ?2, ?3, ?4, ?5)",
            rusqlite::params![
                Uuid::new_v4().to_string(),
                &conversation.id,
                "invalid_role",
                "Test content",
                chrono::Utc::now().to_rfc3339()
            ],
        );

        // Should fail due to CHECK constraint
        assert!(result.is_err());
        Ok(())
    }

    #[test]
    fn chat_schema_repairs_orphans_and_delete_is_transactional() -> Result<(), AppError> {
        let mut conn = setup_test_db()?;
        // This build enables foreign keys by default, so simulate the legacy
        // (pre-FK) state explicitly: the orphan must be insertable, then the
        // schema repair must remove it.
        conn.execute_batch("PRAGMA foreign_keys = OFF;")?;
        conn.execute(
            "INSERT INTO messages (id, conversation_id, role, content, created_at)
             VALUES ('orphan', 'missing-conversation', 'user', 'orphan', '1')",
            [],
        )?;
        conn.execute_batch("PRAGMA foreign_keys = ON;")?;

        crate::commands::ensure_chat_schema(&conn).map_err(AppError::DatabaseError)?;
        let orphan_count: i64 = conn.query_row(
            "SELECT COUNT(*) FROM messages WHERE id = 'orphan'",
            [],
            |row| row.get(0),
        )?;
        assert_eq!(orphan_count, 0);

        let conversation = create_conversation(&conn, "test-model", "Test")?;
        save_message(&mut conn, &conversation.id, "user", "message", None)?;
        delete_conversation(&conn, &conversation.id)?;
        let child_count: i64 = conn.query_row(
            "SELECT COUNT(*) FROM messages WHERE conversation_id = ?1",
            [&conversation.id],
            |row| row.get(0),
        )?;
        assert_eq!(child_count, 0);
        Ok(())
    }
}

/// Get optimization settings from database
///
/// Returns the singleton optimization settings row.
/// If no settings exist, returns default values.
///
/// # Arguments
/// * `conn` - SQLite database connection
///
/// # Returns
/// * `Result<OptimizationSettings, AppError>` - Settings or database error
pub fn get_optimization_settings(
    conn: &Connection,
) -> Result<crate::models::OptimizationSettings, AppError> {
    let mut stmt = conn.prepare(
        "SELECT num_ctx, num_gpu, num_batch, num_thread, flash_attention, selected_gpu_name, COALESCE(gpu_mode, 'balanced'), COALESCE(speculative_decoding, 0), COALESCE(prompt_caching, 1), model_download_path, COALESCE(web_search_provider, 'brave'), COALESCE(tavily_api_key, ''), COALESCE(tinyfish_api_key, ''), COALESCE(firecrawl_api_key, ''), COALESCE(cache_type_k, 'auto'), COALESCE(cache_type_v, 'auto'), COALESCE(use_fit, 0), n_cpu_moe, ubatch_size
         FROM optimization_settings 
         WHERE id = 1"
    )?;

    let result = stmt.query_row([], |row| {
        Ok(crate::models::OptimizationSettings {
            num_ctx: row.get(0)?,
            num_gpu: row.get(1)?,
            num_batch: row.get(2)?,
            num_thread: row.get(3)?,
            flash_attention: row.get(4)?,
            recommended_quantization: String::new(), // Will be calculated based on hardware
            selected_gpu_name: row.get(5)?,
            gpu_mode: row.get(6)?,
            speculative_decoding: row.get(7)?,
            prompt_caching: row.get(8)?,
            model_download_path: row.get(9)?,
            web_search_provider: row.get(10)?,
            tavily_api_key: row
                .get(11)
                .map(|s: String| if s.is_empty() { None } else { Some(s) })?,
            tinyfish_api_key: row
                .get(12)
                .map(|s: String| if s.is_empty() { None } else { Some(s) })?,
            firecrawl_api_key: row
                .get(13)
                .map(|s: String| if s.is_empty() { None } else { Some(s) })?,
            cache_type_k: row.get(14)?,
            cache_type_v: row.get(15)?,
            use_fit: row.get(16)?,
            n_cpu_moe: row.get(17)?,
            ubatch_size: row.get(18)?,
        })
    });

    match result {
        Ok(settings) => Ok(settings),
        Err(_) => {
            // Return defaults if no settings exist
            Ok(crate::models::OptimizationSettings {
                num_ctx: 8192,
                num_gpu: -1,
                num_batch: 512,
                num_thread: 8,
                flash_attention: true,
                speculative_decoding: false,
                prompt_caching: true,
                recommended_quantization: String::new(),
                selected_gpu_name: None,
                gpu_mode: "balanced".to_string(),
                model_download_path: None,
                web_search_provider: "brave".to_string(),
                tavily_api_key: None,
                tinyfish_api_key: None,
                firecrawl_api_key: None,
                cache_type_k: "auto".to_string(),
                cache_type_v: "auto".to_string(),
                use_fit: false,
                n_cpu_moe: None,
                ubatch_size: None,
            })
        }
    }
}

/// Save optimization settings to database
///
/// Updates the singleton optimization settings row.
/// Uses UPSERT pattern to insert or update.
///
/// # Arguments
/// * `conn` - SQLite database connection
/// * `settings` - Optimization settings to save
///
/// # Returns
/// * `Result<(), AppError>` - Success or database error
pub fn save_optimization_settings(
    conn: &Connection,
    settings: &crate::models::OptimizationSettings,
) -> Result<(), AppError> {
    let now = chrono::Utc::now().to_rfc3339();

    conn.execute(
        "INSERT OR REPLACE INTO optimization_settings 
         (id, num_ctx, num_gpu, num_batch, num_thread, flash_attention, speculative_decoding, prompt_caching, selected_gpu_name, gpu_mode, model_download_path, web_search_provider, tavily_api_key, tinyfish_api_key, firecrawl_api_key, cache_type_k, cache_type_v, use_fit, n_cpu_moe, ubatch_size, created_at, updated_at) 
         VALUES (1, ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19,
                 COALESCE((SELECT created_at FROM optimization_settings WHERE id = 1), ?20), 
                 ?21)",
        rusqlite::params![
            settings.num_ctx,
            settings.num_gpu,
            settings.num_batch,
            settings.num_thread,
            settings.flash_attention,
            settings.speculative_decoding,
            settings.prompt_caching,
            settings.selected_gpu_name,
            settings.gpu_mode,
            settings.model_download_path,
            settings.web_search_provider,
            settings.tavily_api_key.as_deref().unwrap_or(""),
            settings.tinyfish_api_key.as_deref().unwrap_or(""),
            settings.firecrawl_api_key.as_deref().unwrap_or(""),
            &settings.cache_type_k,
            &settings.cache_type_v,
            settings.use_fit,
            settings.n_cpu_moe,
            settings.ubatch_size,
            &now,
            &now
        ],
    )?;

    Ok(())
}
