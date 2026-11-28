use crate::error::AppError;
use chrono::Utc;
use ed25519_dalek::{Signature, Signer, SigningKey, Verifier, VerifyingKey};
use rand::rngs::OsRng;
use rand::RngCore;
use rusqlite::{Connection, Row};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs;
use std::fs::OpenOptions;
use std::io::Write;
use std::path::PathBuf;
use std::str::FromStr;

/// Sentinel stored as `prev_hash` for the first receipt in a chain.
///
/// Public so the legacy-merge path in `lib.rs` can normalise NULL integrity
/// hashes to the same value the insertion path uses for its predecessor link.
pub const GENESIS_HASH: &str = "0000000000000000000000000000000000000000000000000000000000000000";

/// Field separator for the canonical chained-hash preimage. `\x1f` cannot
/// occur in the JSON/CSV values we store, so fields cannot be shifted between
/// positions to produce the same hash.
const FIELD_SEP: u8 = 0x1f;

/// Name of the Ed25519 device key file that signs action receipts.
const SIGNING_KEY_FILE: &str = "receipt-signing.key";

/// Test/CI override for the directory holding the signing key.
const SIGNING_KEY_DIR_VAR: &str = "OPENLLM_RECEIPT_KEY_DIR";

/// Global kill switch. The only supported way to turn auditing off.
const DISABLE_AUDIT_VAR: &str = "OPENLLM_DISABLE_AUDIT";

/// Output format for an audit export.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AuditExportFormat {
    Json,
    Csv,
}

/// Severity level for an audit event.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AuditSeverity {
    Info,
    Warning,
    Critical,
}

impl AuditSeverity {
    pub fn as_str(&self) -> &'static str {
        match self {
            AuditSeverity::Info => "info",
            AuditSeverity::Warning => "warning",
            AuditSeverity::Critical => "critical",
        }
    }
}

impl std::fmt::Display for AuditSeverity {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.as_str())
    }
}

impl std::str::FromStr for AuditSeverity {
    type Err = AppError;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        match s.to_lowercase().as_str() {
            "info" => Ok(AuditSeverity::Info),
            "warning" => Ok(AuditSeverity::Warning),
            "critical" => Ok(AuditSeverity::Critical),
            _ => Err(AppError::ParseError(format!(
                "Invalid audit severity: {}",
                s
            ))),
        }
    }
}

/// A single audit event / action receipt.
///
/// The original nine fields are unchanged for backwards compatibility. The
/// receipt fields are additive: legacy rows read from an older database simply
/// have `None` for all of them.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AuditEvent {
    pub id: i64,
    pub event_type: String,
    pub severity: AuditSeverity,
    pub user_id: Option<String>,
    pub session_id: Option<String>,
    pub conversation_id: Option<String>,
    pub details: String,
    pub ip_address: Option<String>,
    pub timestamp: String,
    pub integrity_hash: Option<String>,
    #[serde(default)]
    pub prev_hash: Option<String>,
    #[serde(default)]
    pub receipt_sig: Option<String>,
    #[serde(default)]
    pub chain_index: Option<i64>,
    #[serde(default)]
    pub correlation_id: Option<String>,
    #[serde(default)]
    pub actor_id: Option<String>,
    #[serde(default)]
    pub tool_name: Option<String>,
    #[serde(default)]
    pub decision: Option<String>,
}

impl AuditEvent {
    /// The original nine-field hash used by pre-PROVE databases.
    ///
    /// Kept so legacy rows continue to verify after the schema upgrade.
    pub fn compute_legacy_hash(&self) -> String {
        let mut hasher = Sha256::new();
        hasher.update(self.event_type.as_bytes());
        hasher.update(self.severity.as_str().as_bytes());
        hasher.update(self.user_id.as_deref().unwrap_or("").as_bytes());
        hasher.update(self.session_id.as_deref().unwrap_or("").as_bytes());
        hasher.update(self.conversation_id.as_deref().unwrap_or("").as_bytes());
        hasher.update(self.details.as_bytes());
        hasher.update(self.ip_address.as_deref().unwrap_or("").as_bytes());
        hasher.update(self.timestamp.as_bytes());
        hex::encode(hasher.finalize())
    }

    /// SHA-256 over the canonical concatenation of all receipt fields,
    /// including `prev_hash` and `chain_index`.
    pub fn compute_integrity_hash(&self) -> String {
        let fields = [
            self.event_type.as_str(),
            self.severity.as_str(),
            self.user_id.as_deref().unwrap_or(""),
            self.session_id.as_deref().unwrap_or(""),
            self.conversation_id.as_deref().unwrap_or(""),
            self.details.as_str(),
            self.ip_address.as_deref().unwrap_or(""),
            self.timestamp.as_str(),
            self.actor_id.as_deref().unwrap_or(""),
            self.correlation_id.as_deref().unwrap_or(""),
            self.tool_name.as_deref().unwrap_or(""),
            self.decision.as_deref().unwrap_or(""),
            self.prev_hash.as_deref().unwrap_or(GENESIS_HASH),
            &self.chain_index.unwrap_or(0).to_string(),
        ];
        let mut hasher = Sha256::new();
        for (i, field) in fields.iter().enumerate() {
            if i > 0 {
                hasher.update([FIELD_SEP]);
            }
            hasher.update(field.as_bytes());
        }
        hex::encode(hasher.finalize())
    }
}

/// Verify that an audit event's stored integrity hash matches its content.
///
/// Legacy rows carry the old nine-field hash, newer rows carry the chained
/// hash. Both are accepted so upgrading an existing database never invalidates
/// its history.
pub fn verify_integrity(event: &AuditEvent) -> bool {
    event
        .integrity_hash
        .as_ref()
        .map(|stored| {
            stored == &event.compute_integrity_hash() || stored == &event.compute_legacy_hash()
        })
        .unwrap_or(false)
}

/// Result of verifying the whole tamper-evident receipt chain.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChainVerification {
    /// Number of rows inspected.
    pub checked: usize,
    /// `true` only when every row passed its hash / link / signature check.
    pub valid: bool,
    /// Chain indexes (or row ids for legacy rows) of failing records.
    pub failed_indexes: Vec<i64>,
    /// SHA-256 over all integrity hashes in chain order.
    pub root_hash: String,
    /// `true` only when every signed receipt's Ed25519 signature verifies.
    pub signature_valid: bool,
}

/// Filter parameters for querying audit events.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct AuditFilter {
    pub event_type: Option<String>,
    pub severity: Option<AuditSeverity>,
    pub user_id: Option<String>,
    pub session_id: Option<String>,
    pub conversation_id: Option<String>,
    pub from_timestamp: Option<String>,
    pub to_timestamp: Option<String>,
    pub limit: Option<u32>,
    pub offset: Option<u32>,
}

/// Create the audit_events table and indexes if they do not already exist,
/// then add any missing receipt columns.
///
/// This is idempotent and can be called on every connection. The canonical
/// schema is also declared in migrations/013_audit_events.sql (and extended by
/// 040_audit_receipts.sql); keeping equivalent DDL here lets the audit module
/// upgrade its table on demand when used outside the migration path.
pub fn ensure_table(conn: &Connection) -> Result<(), AppError> {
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
            timestamp TEXT NOT NULL,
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

        CREATE INDEX IF NOT EXISTS idx_audit_event_type ON audit_events(event_type);
        CREATE INDEX IF NOT EXISTS idx_audit_severity ON audit_events(severity);
        CREATE INDEX IF NOT EXISTS idx_audit_user ON audit_events(user_id);
        CREATE INDEX IF NOT EXISTS idx_audit_session ON audit_events(session_id);
        CREATE INDEX IF NOT EXISTS idx_audit_conversation ON audit_events(conversation_id);
        CREATE INDEX IF NOT EXISTS idx_audit_timestamp ON audit_events(timestamp);
        ",
    )?;

    // SQLite has no `ALTER TABLE ... ADD COLUMN IF NOT EXISTS`, so inspect the
    // live schema before adding each receipt column. This makes the upgrade
    // safe to run repeatedly and against partially upgraded databases.
    let mut stmt = conn.prepare("PRAGMA table_info(audit_events)")?;
    let present: Vec<String> = stmt
        .query_map([], |row| row.get::<_, String>(1))?
        .collect::<Result<Vec<_>, _>>()?;
    drop(stmt);

    let additions: [(&str, &str); 8] = [
        ("prev_hash", "TEXT"),
        ("receipt_sig", "TEXT"),
        ("chain_index", "INTEGER"),
        ("correlation_id", "TEXT"),
        ("actor_id", "TEXT"),
        ("tool_name", "TEXT"),
        ("decision", "TEXT"),
        // Keep direct-open paths (evidence.rs, it_admin.rs) on the same schema
        // as db.rs and migration 040. Default 1 makes every existing row
        // "immutable" without an O(n) backfill.
        ("immutable", "INTEGER NOT NULL DEFAULT 1"),
    ];
    for (name, kind) in additions {
        if !present.iter().any(|c| c == name) {
            conn.execute(
                &format!("ALTER TABLE audit_events ADD COLUMN {name} {kind}"),
                [],
            )?;
        }
    }

    // Indexes on the new columns must be created only after the columns exist
    // (a legacy table does not have them yet). The UNIQUE chain index mirrors
    // migration 040: it is the database-level guarantee that no two receipts
    // share a chain index. Older builds could produce duplicates from the
    // MAX(chain_index)+1 race, so clear all but the oldest row before the first
    // installation of the index. This runs only once (index existence check)
    // to avoid an O(n) UPDATE on every audit insert.
    let unique_chain_index_exists: bool = conn.query_row(
        "SELECT EXISTS(
             SELECT 1 FROM sqlite_master
              WHERE type = 'index' AND name = 'uq_audit_chain_index'
         )",
        [],
        |row| row.get(0),
    )?;
    if !unique_chain_index_exists {
        conn.execute_batch(
            "UPDATE audit_events
                SET chain_index = NULL
              WHERE chain_index IS NOT NULL
                AND id NOT IN (
                    SELECT MIN(id) FROM audit_events
                     WHERE chain_index IS NOT NULL GROUP BY chain_index
                );
             CREATE UNIQUE INDEX IF NOT EXISTS uq_audit_chain_index
                 ON audit_events(chain_index) WHERE chain_index IS NOT NULL;",
        )?;
    }
    conn.execute_batch(
        "CREATE INDEX IF NOT EXISTS idx_audit_chain_index ON audit_events(chain_index);
         CREATE INDEX IF NOT EXISTS idx_audit_correlation ON audit_events(correlation_id);",
    )?;
    Ok(())
}

/// Column list used by every query so receipt fields are always hydrated.
const AUDIT_SELECT_COLUMNS: &str = "id, event_type, severity, user_id, session_id, conversation_id, details, ip_address, timestamp, integrity_hash, prev_hash, receipt_sig, chain_index, correlation_id, actor_id, tool_name, decision";

fn map_audit_event(row: &Row) -> Result<AuditEvent, rusqlite::Error> {
    let severity_str: String = row.get(2)?;
    let severity = AuditSeverity::from_str(&severity_str).map_err(|e| {
        rusqlite::Error::FromSqlConversionFailure(
            2,
            rusqlite::types::Type::Text,
            Box::new(e),
        )
    })?;

    Ok(AuditEvent {
        id: row.get(0)?,
        event_type: row.get(1)?,
        severity,
        user_id: row.get(3)?,
        session_id: row.get(4)?,
        conversation_id: row.get(5)?,
        details: row.get(6)?,
        ip_address: row.get(7)?,
        timestamp: row.get(8)?,
        integrity_hash: row.get(9)?,
        prev_hash: row.get(10)?,
        receipt_sig: row.get(11)?,
        chain_index: row.get(12)?,
        correlation_id: row.get(13)?,
        actor_id: row.get(14)?,
        tool_name: row.get(15)?,
        decision: row.get(16)?,
    })
}

/// Query audit events with optional filters.
///
/// Results are returned ordered by timestamp descending (newest first),
/// then by id descending for stable ordering.
pub fn query_audit_events(
    conn: &Connection,
    filter: Option<AuditFilter>,
) -> Result<Vec<AuditEvent>, AppError> {
    ensure_table(conn)?;

    let mut clauses: Vec<&'static str> = Vec::new();
    let mut params: Vec<rusqlite::types::Value> = Vec::new();

    if let Some(f) = &filter {
        if let Some(event_type) = &f.event_type {
            clauses.push("event_type = ?");
            params.push(event_type.clone().into());
        }
        if let Some(severity) = &f.severity {
            clauses.push("severity = ?");
            params.push(severity.to_string().into());
        }
        if let Some(user_id) = &f.user_id {
            clauses.push("user_id = ?");
            params.push(user_id.clone().into());
        }
        if let Some(session_id) = &f.session_id {
            clauses.push("session_id = ?");
            params.push(session_id.clone().into());
        }
        if let Some(conversation_id) = &f.conversation_id {
            clauses.push("conversation_id = ?");
            params.push(conversation_id.clone().into());
        }
        if let Some(from_timestamp) = &f.from_timestamp {
            clauses.push("timestamp >= ?");
            params.push(from_timestamp.clone().into());
        }
        if let Some(to_timestamp) = &f.to_timestamp {
            clauses.push("timestamp <= ?");
            params.push(to_timestamp.clone().into());
        }
    }

    let where_clause = if clauses.is_empty() {
        String::new()
    } else {
        format!("WHERE {}", clauses.join(" AND "))
    };

    let limit = filter.as_ref().and_then(|f| f.limit).unwrap_or(1000);
    let offset = filter.as_ref().and_then(|f| f.offset).unwrap_or(0);

    let sql = format!(
        "SELECT {AUDIT_SELECT_COLUMNS}
         FROM audit_events
         {}
         ORDER BY timestamp DESC, id DESC
         LIMIT ? OFFSET ?",
        where_clause
    );

    let mut stmt = conn.prepare(&sql)?;

    let mut query_params: Vec<&dyn rusqlite::ToSql> =
        params.iter().map(|p| p as &dyn rusqlite::ToSql).collect();
    query_params.push(&limit);
    query_params.push(&offset);

    let events = stmt
        .query_map(query_params.as_slice(), map_audit_event)?
        .collect::<Result<Vec<_>, _>>()?;

    Ok(events)
}

/// Path of the Ed25519 device key used to sign action receipts.
fn signing_key_path() -> Result<PathBuf, AppError> {
    if let Ok(dir) = std::env::var(SIGNING_KEY_DIR_VAR) {
        if !dir.trim().is_empty() {
            return Ok(PathBuf::from(dir).join(SIGNING_KEY_FILE));
        }
    }
    let base = dirs::data_local_dir()
        .or_else(|| dirs::data_dir())
        .ok_or_else(|| {
            AppError::RuntimeError("Could not determine application data directory".to_string())
        })?;
    Ok(base.join("openllm-studio").join(SIGNING_KEY_FILE))
}

fn read_seed(path: &std::path::Path) -> Result<[u8; 32], AppError> {
    let meta = fs::symlink_metadata(path).map_err(|e| {
        AppError::RuntimeError(format!("Cannot inspect receipt signing key: {e}"))
    })?;
    if meta.file_type().is_symlink() {
        return Err(AppError::RuntimeError(
            "Receipt signing key is a symlink; refusing to load it".to_string(),
        ));
    }
    let bytes = fs::read(path).map_err(|e| {
        AppError::RuntimeError(format!("Cannot read receipt signing key: {e}"))
    })?;
    if bytes.len() != 32 {
        return Err(AppError::RuntimeError(format!(
            "Receipt signing key must be 32 bytes, found {}",
            bytes.len()
        )));
    }
    let mut seed = [0u8; 32];
    seed.copy_from_slice(&bytes);
    Ok(seed)
}

fn make_private(path: &std::path::Path) -> Result<(), AppError> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mut perms = fs::metadata(path)
            .map_err(|e| AppError::RuntimeError(format!("Cannot stat signing key: {e}")))?
            .permissions();
        perms.set_mode(0o600);
        fs::set_permissions(path, perms)
            .map_err(|e| AppError::RuntimeError(format!("Cannot chmod signing key: {e}")))?;
    }
    #[cfg(not(unix))]
    let _ = path;
    Ok(())
}

/// Load the device-wide Ed25519 signing key, creating it on first use.
///
/// The raw 32-byte seed lives in the OS application-data directory with
/// user-only permissions on Unix. Symlinked key files are rejected.
pub fn load_or_create_signing_key() -> Result<SigningKey, AppError> {
    let path = signing_key_path()?;
    if path.exists() || fs::symlink_metadata(&path).is_ok() {
        return Ok(SigningKey::from_bytes(&read_seed(&path)?));
    }

    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| {
            AppError::RuntimeError(format!("Cannot create receipt key directory: {e}"))
        })?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mut perms = fs::metadata(parent)
                .map_err(|e| AppError::RuntimeError(format!("Cannot stat key directory: {e}")))?
                .permissions();
            perms.set_mode(0o700);
            let _ = fs::set_permissions(parent, perms);
        }
    }

    let mut seed = [0u8; 32];
    OsRng.fill_bytes(&mut seed);
    match OpenOptions::new().write(true).create_new(true).open(&path) {
        Ok(mut file) => {
            make_private(&path)?;
            file.write_all(&seed).map_err(|e| {
                AppError::RuntimeError(format!("Cannot write receipt signing key: {e}"))
            })?;
            file.sync_all().ok();
        }
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
            // Another process created it first; use the persisted key.
            return Ok(SigningKey::from_bytes(&read_seed(&path)?));
        }
        Err(e) => {
            return Err(AppError::RuntimeError(format!(
                "Cannot create receipt signing key: {e}"
            )))
        }
    }
    Ok(SigningKey::from_bytes(&seed))
}

/// Hex-encoded Ed25519 public key for the local device signing key.
pub fn receipt_public_key_hex() -> Result<String, AppError> {
    Ok(hex::encode(
        load_or_create_signing_key()?.verifying_key().to_bytes(),
    ))
}

/// Sign a hex-encoded SHA-256 receipt hash, returning a base64 signature.
pub fn sign_hash(key: &SigningKey, hash_hex: &str) -> Result<String, AppError> {
    let bytes = hex::decode(hash_hex)
        .map_err(|e| AppError::ParseError(format!("Invalid receipt hash: {e}")))?;
    Ok(base64::encode(key.sign(&bytes).to_bytes()))
}

/// Verify a base64 Ed25519 signature against a hex-encoded hash using the
/// local device public key.
pub fn verify_signature(hash_hex: &str, signature_b64: &str) -> Result<bool, AppError> {
    let public_key = receipt_public_key_hex()?;
    verify_signature_with_public_key(&public_key, hash_hex, signature_b64)
}

/// Verify a signature with an explicitly supplied hex public key. Used for
/// exported ledgers and passports, which carry their signing key with them.
pub fn verify_signature_with_public_key(
    public_key_hex: &str,
    hash_hex: &str,
    signature_b64: &str,
) -> Result<bool, AppError> {
    let pub_bytes = hex::decode(public_key_hex)
        .map_err(|e| AppError::ParseError(format!("Invalid public key: {e}")))?;
    if pub_bytes.len() != 32 {
        return Ok(false);
    }
    let mut pub_arr = [0u8; 32];
    pub_arr.copy_from_slice(&pub_bytes);
    let Ok(verifying_key) = VerifyingKey::from_bytes(&pub_arr) else {
        return Ok(false);
    };

    let sig_bytes = base64::decode(signature_b64).unwrap_or_default();
    let Ok(signature) = Signature::from_slice(&sig_bytes) else {
        return Ok(false);
    };
    let hash_bytes = hex::decode(hash_hex)
        .map_err(|e| AppError::ParseError(format!("Invalid receipt hash: {e}")))?;
    Ok(verifying_key.verify(&hash_bytes, &signature).is_ok())
}

/// RAII guard for an `BEGIN IMMEDIATE` transaction on a shared `&Connection`.
///
/// `Connection::transaction_with_behavior` needs `&mut Connection` and a plain
/// `BEGIN` is deferred (two writers can read the same `MAX(chain_index)`).
/// Taking the RESERVED lock up front serialises the read + INSERT below.
struct ImmediateTransaction<'a> {
    conn: &'a Connection,
    active: bool,
}

impl<'a> ImmediateTransaction<'a> {
    fn begin(conn: &'a Connection) -> Result<Self, AppError> {
        conn.execute_batch("BEGIN IMMEDIATE").map_err(|e| {
            AppError::DatabaseError(format!("Cannot begin audit transaction: {e}"))
        })?;
        Ok(Self { conn, active: true })
    }

    fn commit(mut self) -> Result<(), AppError> {
        self.conn.execute_batch("COMMIT").map_err(|e| {
            AppError::DatabaseError(format!("Cannot commit audit transaction: {e}"))
        })?;
        self.active = false;
        Ok(())
    }
}

impl Drop for ImmediateTransaction<'_> {
    fn drop(&mut self) {
        if self.active {
            let _ = self.conn.execute_batch("ROLLBACK");
        }
    }
}

/// Insert a fully described signed receipt and return the persisted record.
fn insert_event_full(
    conn: &Connection,
    event_type: &str,
    severity: AuditSeverity,
    user_id: Option<&str>,
    session_id: Option<&str>,
    conversation_id: Option<&str>,
    details: &str,
    ip_address: Option<&str>,
    correlation_id: Option<&str>,
    tool_name: Option<&str>,
    decision: Option<&str>,
) -> Result<AuditEvent, AppError> {
    ensure_table(conn)?;

    // Hold the write lock across BOTH the sequence read and the INSERT. Without
    // this, two concurrent loggers can derive the same chain_index and break
    // the 1..N chain invariant (migration 040 enforces it with a UNIQUE index).
    let tx = ImmediateTransaction::begin(conn)?;
    let (chain_index, prev_hash): (i64, String) = tx.conn.query_row(
        "SELECT COALESCE(MAX(chain_index), 0) + 1,
                COALESCE((SELECT integrity_hash FROM audit_events ORDER BY id DESC LIMIT 1), ?1)
         FROM audit_events",
        [GENESIS_HASH],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )?;

    let timestamp = Utc::now().to_rfc3339();
    let mut event = AuditEvent {
        id: 0,
        event_type: event_type.to_string(),
        severity,
        user_id: user_id.map(String::from),
        session_id: session_id.map(String::from),
        conversation_id: conversation_id.map(String::from),
        details: details.to_string(),
        ip_address: ip_address.map(String::from),
        timestamp,
        integrity_hash: None,
        prev_hash: Some(prev_hash),
        receipt_sig: None,
        chain_index: Some(chain_index),
        correlation_id: correlation_id.map(String::from),
        actor_id: user_id.map(String::from),
        tool_name: tool_name.map(String::from),
        decision: decision.map(String::from),
    };
    event.integrity_hash = Some(event.compute_integrity_hash());
    let key = load_or_create_signing_key()?;
    event.receipt_sig = Some(sign_hash(&key, event.integrity_hash.as_ref().unwrap())?);

    tx.conn.execute(
        "INSERT INTO audit_events
         (event_type, severity, user_id, session_id, conversation_id, details, ip_address, timestamp,
          integrity_hash, prev_hash, receipt_sig, chain_index, correlation_id, actor_id, tool_name, decision)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16)",
        rusqlite::params![
            event.event_type,
            event.severity.to_string(),
            event.user_id,
            event.session_id,
            event.conversation_id,
            event.details,
            event.ip_address,
            event.timestamp,
            event.integrity_hash,
            event.prev_hash,
            event.receipt_sig,
            event.chain_index,
            event.correlation_id,
            event.actor_id,
            event.tool_name,
            event.decision,
        ],
    )?;

    event.id = tx.conn.last_insert_rowid();
    tx.commit()?;
    Ok(event)
}

/// Insert a new audit event and return the persisted record with integrity hash.
pub fn insert_audit_event(
    conn: &Connection,
    event_type: &str,
    severity: AuditSeverity,
    user_id: Option<&str>,
    session_id: Option<&str>,
    conversation_id: Option<&str>,
    details: &str,
    ip_address: Option<&str>,
) -> Result<AuditEvent, AppError> {
    insert_event_full(
        conn,
        event_type,
        severity,
        user_id,
        session_id,
        conversation_id,
        details,
        ip_address,
        None,
        None,
        None,
    )
}

/// Receipt-oriented helper carrying the full actor / correlation / decision
/// context. Backwards compatible wrapper around the same signed ledger.
pub fn log_receipt(
    conn: &Connection,
    event_type: &str,
    severity: AuditSeverity,
    actor_id: Option<&str>,
    session_id: Option<&str>,
    conversation_id: Option<&str>,
    correlation_id: Option<&str>,
    tool_name: Option<&str>,
    decision: Option<&str>,
    details: &str,
) -> Result<AuditEvent, AppError> {
    insert_event_full(
        conn,
        event_type,
        severity,
        actor_id,
        session_id,
        conversation_id,
        details,
        None,
        correlation_id,
        tool_name,
        decision,
    )
}

/// Whether an event is security-relevant. Security events are never gated.
fn is_security_event(event_type: &str) -> bool {
    let t = event_type.to_ascii_lowercase();
    [
        "security",
        "auth",
        "login",
        "logout",
        "permission",
        "policy",
        "credential",
        "secret",
        "tamper",
        "tool_call",
        "access_denied",
    ]
    .iter()
    .any(|k| t.contains(k))
}

/// Whether the global audit kill switch is set. Public so the Compliance
/// Passport can report the real audit posture instead of assuming it is on.
pub fn audit_disabled() -> bool {
    std::env::var(DISABLE_AUDIT_VAR)
        .map(|v| v == "1")
        .unwrap_or(false)
}

/// Auditing is enabled on every tier. The only supported escape hatch is the
/// `OPENLLM_DISABLE_AUDIT=1` environment variable; security events bypass it.
fn should_log_audit(conn: &Connection, event_type: &str) -> bool {
    let _ = conn;
    !audit_disabled() || is_security_event(event_type)
}

/// Lightweight helper that constructs and inserts an audit event.
///
/// Errors are logged via `eprintln!` (which is redirected to the app log file
/// in release builds) and are never propagated, so a failure here cannot crash
/// a user-facing operation.
pub fn log_audit_event(
    conn: &Connection,
    event_type: &str,
    severity: AuditSeverity,
    user_id: Option<&str>,
    session_id: Option<&str>,
    conversation_id: Option<&str>,
    details: &str,
) {
    if !should_log_audit(conn, event_type) {
        return;
    }
    if let Err(e) = insert_audit_event(
        conn,
        event_type,
        severity,
        user_id,
        session_id,
        conversation_id,
        details,
        None,
    ) {
        eprintln!("[AUDIT] Failed to log audit event '{}': {}", event_type, e);
    }
}

/// Verify every receipt in the ledger: legacy rows via their original hash,
/// new rows via the chained hash, the prev-hash link and the Ed25519 signature.
pub fn verify_chain(conn: &Connection) -> Result<ChainVerification, AppError> {
    ensure_table(conn)?;
    let mut stmt = conn.prepare(&format!(
        "SELECT {AUDIT_SELECT_COLUMNS} FROM audit_events
         ORDER BY id"
    ))?;
    let events = stmt
        .query_map([], map_audit_event)?
        .collect::<Result<Vec<_>, _>>()?;

    let public_key = receipt_public_key_hex()?;
    let mut failed_indexes = Vec::new();
    let mut signature_valid = true;
    let mut previous_hash: Option<String> = None;
    let mut hash_preimage: Vec<String> = Vec::with_capacity(events.len());

    // `insert_event_full` derives `prev_hash` from the most recently inserted
    // row by id, so the link check follows insertion order here as well. The
    // *sequence* check below is the part that must run in chain_index order.
    for event in &events {
        let stored = event.integrity_hash.clone().unwrap_or_default();
        hash_preimage.push(stored.clone());
        let index = event.chain_index.unwrap_or(event.id);
        let mut ok = true;

        if event.chain_index.is_some() {
            // New rows must use the chained hash, not the legacy fallback.
            ok &= stored == event.compute_integrity_hash();

            // A NULL/empty integrity hash (pre-PROVE rows, or rows normalised
            // during legacy adoption) is stored as GENESIS_HASH by the insert
            // path. Never compare against the empty string here or the first
            // receipt after such a row would fail its link check.
            let expected_prev = previous_hash
                .as_deref()
                .filter(|hash| !hash.is_empty())
                .unwrap_or(GENESIS_HASH);
            ok &= event.prev_hash.as_deref() == Some(expected_prev);

            match (&event.receipt_sig, event.integrity_hash.as_deref()) {
                (Some(sig), Some(hash)) => {
                    match verify_signature_with_public_key(&public_key, hash, sig) {
                        Ok(true) => {}
                        _ => {
                            ok = false;
                            signature_valid = false;
                        }
                    }
                }
                _ => {
                    ok = false;
                    signature_valid = false;
                }
            }
        } else {
            // Legacy rows carry no chain_index and are excluded from the
            // chained sequence. They are verified on a best-effort basis:
            //   * empty or GENESIS_HASH means "no hash to verify" (skipped);
            //   * otherwise accept the original nine-field hash, the chained
            //     hash, or a chained hash for any candidate index (merged
            //     PROVE rows keep their hash while their index was cleared).
            if !stored.is_empty() && stored != GENESIS_HASH {
                let mut legacy_ok = stored == event.compute_legacy_hash()
                    || stored == event.compute_integrity_hash();
                if !legacy_ok {
                    let mut probe = event.clone();
                    for candidate in 0..=(events.len() as i64 + 1) {
                        probe.chain_index = Some(candidate);
                        if stored == probe.compute_integrity_hash() {
                            legacy_ok = true;
                            break;
                        }
                    }
                }
                ok &= legacy_ok;
            }
        }

        if !ok {
            failed_indexes.push(index);
        }
        previous_hash = Some(stored);
    }

    // Sequence integrity: receipt indexes must be exactly 1..N with no gaps,
    // duplicates or out-of-order values. A missing/deleted receipt breaks the
    // chain even when every surviving row hashes correctly. Legacy rows carry
    // a NULL chain_index and are excluded from this ordered sequence.
    let mut indexes: Vec<i64> = events.iter().filter_map(|event| event.chain_index).collect();
    indexes.sort_unstable();
    for (position, index) in indexes.iter().copied().enumerate() {
        if index != position as i64 + 1 && !failed_indexes.contains(&index) {
            failed_indexes.push(index);
        }
    }

    let root_hash = sha256_hex(hash_preimage.join("\x1f").as_bytes());
    Ok(ChainVerification {
        checked: events.len(),
        valid: failed_indexes.is_empty(),
        failed_indexes,
        root_hash,
        signature_valid,
    })
}

/// Export the complete signed ledger as JSON or CSV. The export carries the
/// chain root hash, the device public key and a signature over the root hash.
pub fn export_chain(conn: &Connection, format: AuditExportFormat) -> Result<String, AppError> {
    ensure_table(conn)?;
    let mut stmt = conn.prepare(&format!(
        "SELECT {AUDIT_SELECT_COLUMNS} FROM audit_events
         ORDER BY id"
    ))?;
    let events = stmt
        .query_map([], map_audit_event)?
        .collect::<Result<Vec<_>, _>>()?;

    let verification = verify_chain(conn)?;
    let public_key = receipt_public_key_hex()?;
    let signature = sign_hash(&load_or_create_signing_key()?, &verification.root_hash)?;

    match format {
        AuditExportFormat::Json => {
            let mut payload = serde_json::json!({
                "events": events,
                "root_hash": verification.root_hash,
                "signature": signature,
                "public_key": public_key,
                "signature_valid": verification.signature_valid,
                "chain_valid": verification.valid,
                "checked": verification.checked,
            });
            let canonical = serde_json::to_string(&payload)?;
            let export_integrity = sha256_hex(canonical.as_bytes());
            if let Some(obj) = payload.as_object_mut() {
                obj.insert(
                    "export_integrity".to_string(),
                    serde_json::Value::String(export_integrity),
                );
            }
            Ok(serde_json::to_string(&payload)?)
        }
        AuditExportFormat::Csv => {
            let mut lines = vec![
                "id,timestamp,event_type,severity,user_id,session_id,conversation_id,actor_id,correlation_id,tool_name,decision,details,ip_address,chain_index,prev_hash,integrity_hash,receipt_sig".to_string(),
            ];
            for e in &events {
                let fields = [
                    e.id.to_string(),
                    csv_escape(&e.timestamp),
                    csv_escape(&e.event_type),
                    csv_escape(e.severity.as_str()),
                    csv_escape(e.user_id.as_deref().unwrap_or("")),
                    csv_escape(e.session_id.as_deref().unwrap_or("")),
                    csv_escape(e.conversation_id.as_deref().unwrap_or("")),
                    csv_escape(e.actor_id.as_deref().unwrap_or("")),
                    csv_escape(e.correlation_id.as_deref().unwrap_or("")),
                    csv_escape(e.tool_name.as_deref().unwrap_or("")),
                    csv_escape(e.decision.as_deref().unwrap_or("")),
                    csv_escape(&e.details),
                    csv_escape(e.ip_address.as_deref().unwrap_or("")),
                    e.chain_index.map(|n| n.to_string()).unwrap_or_default(),
                    csv_escape(e.prev_hash.as_deref().unwrap_or("")),
                    csv_escape(e.integrity_hash.as_deref().unwrap_or("")),
                    csv_escape(e.receipt_sig.as_deref().unwrap_or("")),
                ];
                lines.push(fields.join(","));
            }
            let body = lines.join("\n");
            let export_integrity = sha256_hex(body.as_bytes());
            Ok(format!(
                "{body}\nroot_hash,{root}\nchain_signature,{sig}\npublic_key,{pubkey}\nexport_integrity,{hash}\n",
                root = verification.root_hash,
                sig = signature,
                pubkey = public_key,
                hash = export_integrity,
            ))
        }
    }
}

/// Convenience helper that opens the database at `db_path`, logs the event,
/// and silently closes the connection. Useful for call sites that do not
/// already hold a `Connection`.
pub fn log_audit_event_at_path(
    db_path: &std::path::Path,
    event_type: &str,
    severity: AuditSeverity,
    user_id: Option<&str>,
    session_id: Option<&str>,
    conversation_id: Option<&str>,
    details: &str,
) {
    let Ok(conn) = Connection::open(db_path) else {
        return;
    };
    log_audit_event(
        &conn,
        event_type,
        severity,
        user_id,
        session_id,
        conversation_id,
        details,
    );
}

/// Compute a SHA-256 hex hash over the provided bytes.
fn sha256_hex(data: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(data);
    hex::encode(hasher.finalize())
}

/// Escape a field value for RFC 4180-compatible CSV output.
///
/// Fields containing commas, quotes, or newlines are wrapped in double quotes,
/// and embedded quotes are doubled.
fn csv_escape(value: &str) -> String {
    if value.contains(',') || value.contains('"') || value.contains('\n') || value.contains('\r') {
        format!("\"{}\"", value.replace('"', "\"\""))
    } else {
        value.to_string()
    }
}

fn format_csv_row(event: &AuditEvent) -> String {
    let fields = [
        event.id.to_string(),
        csv_escape(&event.timestamp),
        csv_escape(&event.event_type),
        csv_escape(event.severity.as_str()),
        csv_escape(event.user_id.as_deref().unwrap_or("")),
        csv_escape(event.session_id.as_deref().unwrap_or("")),
        csv_escape(event.conversation_id.as_deref().unwrap_or("")),
        csv_escape(&event.details),
        csv_escape(event.ip_address.as_deref().unwrap_or("")),
        csv_escape(event.integrity_hash.as_deref().unwrap_or("")),
    ];
    fields.join(",")
}

/// Export audit events matching `filter` as an immutable JSON or CSV payload.
///
/// The function queries the database at `db_path`, serializes the matching
/// events, and appends an `export_integrity` SHA-256 hash so the export can be
/// verified later. Each event retains its own `integrity_hash` field.
///
/// # JSON format
/// A JSON object with an `events` array and a top-level `export_integrity`
/// hash computed over the canonical JSON string of the object before the hash
/// field is added.
///
/// # CSV format
/// A header row followed by one row per event, terminated by a trailer row
/// `export_integrity,<sha256>` where the hash is computed over the entire CSV
/// body (header + rows) before the trailer line is appended.
pub fn export_audit_events(
    db_path: &str,
    filter: AuditFilter,
    format: AuditExportFormat,
) -> Result<String, AppError> {
    let conn = Connection::open(db_path)?;
    let events = query_audit_events(&conn, Some(filter))?;

    match format {
        AuditExportFormat::Json => {
            let mut payload = serde_json::json!({ "events": events });
            let canonical = serde_json::to_string(&payload)?;
            let export_integrity = sha256_hex(canonical.as_bytes());
            if let Some(obj) = payload.as_object_mut() {
                obj.insert(
                    "export_integrity".to_string(),
                    serde_json::Value::String(export_integrity),
                );
            }
            Ok(serde_json::to_string(&payload)?)
        }
        AuditExportFormat::Csv => {
            let mut lines: Vec<String> = vec![
                "id,timestamp,event_type,severity,user_id,session_id,conversation_id,details,ip_address,integrity_hash".to_string(),
            ];
            for event in &events {
                lines.push(format_csv_row(event));
            }
            let body = lines.join("\n");
            let export_integrity = sha256_hex(body.as_bytes());
            Ok(format!("{}\nexport_integrity,{}\n", body, export_integrity))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::thread::sleep;
    use std::time::Duration;

    fn in_memory_conn() -> Connection {
        Connection::open_in_memory().expect("in-memory db")
    }

    #[test]
    fn test_ensure_table_creates_schema() {
        let conn = in_memory_conn();
        ensure_table(&conn).unwrap();

        let count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'audit_events'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(count, 1);
    }

    #[test]
    fn test_insert_and_query() {
        let conn = in_memory_conn();
        ensure_table(&conn).unwrap();

        let event = insert_audit_event(
            &conn,
            "agent_message",
            AuditSeverity::Info,
            Some("user@example.com"),
            Some("session-1"),
            Some("conv-1"),
            "{\"message\":\"hello\"}",
            Some("127.0.0.1"),
        )
        .unwrap();

        assert_eq!(event.event_type, "agent_message");
        assert_eq!(event.severity, AuditSeverity::Info);
        assert!(event.integrity_hash.is_some());
        assert!(event.id > 0);

        let results = query_audit_events(&conn, None).unwrap();
        assert_eq!(results.len(), 1);
        assert_eq!(results[0].id, event.id);
        assert_eq!(results[0].integrity_hash, event.integrity_hash);
    }

    #[test]
    fn test_query_returns_events_newest_first() {
        let conn = in_memory_conn();
        ensure_table(&conn).unwrap();

        insert_audit_event(&conn, "agent_message", AuditSeverity::Info, None, None, None, "first", None).unwrap();
        insert_audit_event(&conn, "agent_message", AuditSeverity::Info, None, None, None, "second", None).unwrap();
        insert_audit_event(&conn, "agent_message", AuditSeverity::Info, None, None, None, "third", None).unwrap();

        let results = query_audit_events(&conn, None).unwrap();
        assert_eq!(results.len(), 3);
        assert_eq!(results[0].details, "third");
        assert_eq!(results[1].details, "second");
        assert_eq!(results[2].details, "first");
    }

    #[test]
    fn test_filter_by_event_type() {
        let conn = in_memory_conn();
        ensure_table(&conn).unwrap();

        insert_audit_event(&conn, "agent_message", AuditSeverity::Info, None, None, None, "{}", None).unwrap();
        insert_audit_event(&conn, "tool_call", AuditSeverity::Info, None, None, None, "{}", None).unwrap();

        let filter = AuditFilter {
            event_type: Some("tool_call".to_string()),
            severity: None,
            user_id: None,
            session_id: None,
            conversation_id: None,
            from_timestamp: None,
            to_timestamp: None,
            limit: None,
            offset: None,
        };
        let results = query_audit_events(&conn, Some(filter)).unwrap();
        assert_eq!(results.len(), 1);
        assert_eq!(results[0].event_type, "tool_call");
    }

    #[test]
    fn test_filter_by_severity() {
        let conn = in_memory_conn();
        ensure_table(&conn).unwrap();

        insert_audit_event(&conn, "agent_message", AuditSeverity::Info, None, None, None, "{}", None).unwrap();
        insert_audit_event(&conn, "agent_message", AuditSeverity::Warning, None, None, None, "{}", None).unwrap();

        let filter = AuditFilter {
            event_type: None,
            severity: Some(AuditSeverity::Warning),
            user_id: None,
            session_id: None,
            conversation_id: None,
            from_timestamp: None,
            to_timestamp: None,
            limit: None,
            offset: None,
        };
        let results = query_audit_events(&conn, Some(filter)).unwrap();
        assert_eq!(results.len(), 1);
        assert_eq!(results[0].severity, AuditSeverity::Warning);
    }

    #[test]
    fn test_filter_by_user_id() {
        let conn = in_memory_conn();
        ensure_table(&conn).unwrap();

        insert_audit_event(
            &conn,
            "agent_message",
            AuditSeverity::Info,
            Some("user-a"),
            None,
            None,
            "{}",
            None,
        )
        .unwrap();
        insert_audit_event(
            &conn,
            "agent_message",
            AuditSeverity::Info,
            Some("user-b"),
            None,
            None,
            "{}",
            None,
        )
        .unwrap();

        let filter = AuditFilter {
            event_type: None,
            severity: None,
            user_id: Some("user-a".to_string()),
            session_id: None,
            conversation_id: None,
            from_timestamp: None,
            to_timestamp: None,
            limit: None,
            offset: None,
        };
        let results = query_audit_events(&conn, Some(filter)).unwrap();
        assert_eq!(results.len(), 1);
        assert_eq!(results[0].user_id.as_deref(), Some("user-a"));
    }

    #[test]
    fn test_filter_by_timestamp_range() {
        let conn = in_memory_conn();
        ensure_table(&conn).unwrap();

        let first = insert_audit_event(&conn, "agent_message", AuditSeverity::Info, None, None, None, "first", None).unwrap();
        sleep(Duration::from_millis(20));
        let second = insert_audit_event(&conn, "agent_message", AuditSeverity::Info, None, None, None, "second", None).unwrap();

        let to_filter = AuditFilter {
            event_type: None,
            severity: None,
            user_id: None,
            session_id: None,
            conversation_id: None,
            from_timestamp: None,
            to_timestamp: Some(first.timestamp.clone()),
            limit: None,
            offset: None,
        };
        let results = query_audit_events(&conn, Some(to_filter)).unwrap();
        assert_eq!(results.len(), 1);
        assert_eq!(results[0].id, first.id);

        let from_filter = AuditFilter {
            event_type: None,
            severity: None,
            user_id: None,
            session_id: None,
            conversation_id: None,
            from_timestamp: Some(second.timestamp.clone()),
            to_timestamp: None,
            limit: None,
            offset: None,
        };
        let results = query_audit_events(&conn, Some(from_filter)).unwrap();
        assert_eq!(results.len(), 1);
        assert_eq!(results[0].id, second.id);
    }

    #[test]
    fn test_pagination_limit_offset() {
        let conn = in_memory_conn();
        ensure_table(&conn).unwrap();

        for i in 0..5 {
            insert_audit_event(
                &conn,
                "agent_message",
                AuditSeverity::Info,
                None,
                None,
                None,
                &format!("event-{}", i),
                None,
            )
            .unwrap();
        }

        let page = |offset| AuditFilter {
            event_type: None,
            severity: None,
            user_id: None,
            session_id: None,
            conversation_id: None,
            from_timestamp: None,
            to_timestamp: None,
            limit: Some(2),
            offset: Some(offset),
        };

        let results = query_audit_events(&conn, Some(page(0))).unwrap();
        assert_eq!(results.len(), 2);
        assert_eq!(results[0].details, "event-4");
        assert_eq!(results[1].details, "event-3");

        let results = query_audit_events(&conn, Some(page(2))).unwrap();
        assert_eq!(results.len(), 2);
        assert_eq!(results[0].details, "event-2");
        assert_eq!(results[1].details, "event-1");

        let results = query_audit_events(&conn, Some(page(4))).unwrap();
        assert_eq!(results.len(), 1);
        assert_eq!(results[0].details, "event-0");
    }

    #[test]
    fn test_integrity_verification() {
        let conn = in_memory_conn();
        ensure_table(&conn).unwrap();

        let event = insert_audit_event(
            &conn,
            "agent_message",
            AuditSeverity::Info,
            Some("user@example.com"),
            Some("session-1"),
            Some("conv-1"),
            "{\"message\":\"hello\"}",
            Some("127.0.0.1"),
        )
        .unwrap();

        assert!(verify_integrity(&event));

        let mut tampered = event.clone();
        tampered.details = "{\"message\":\"tampered\"}".to_string();
        assert!(!verify_integrity(&tampered));

        let loaded = query_audit_events(&conn, None).unwrap();
        assert_eq!(loaded.len(), 1);
        assert!(verify_integrity(&loaded[0]));
    }

    #[test]
    fn test_severity_from_str() {
        assert_eq!(
            AuditSeverity::from_str("warning").unwrap(),
            AuditSeverity::Warning
        );
        assert!(AuditSeverity::from_str("unknown").is_err());
    }

    #[test]
    fn test_integrity_hash_changes_with_content() {
        let mut event = AuditEvent {
            id: 1,
            event_type: "agent_message".to_string(),
            severity: AuditSeverity::Info,
            user_id: None,
            session_id: None,
            conversation_id: None,
            details: "{\"a\":1}".to_string(),
            ip_address: None,
            timestamp: "2024-01-01T00:00:00Z".to_string(),
            integrity_hash: None,
            prev_hash: None,
            receipt_sig: None,
            chain_index: None,
            correlation_id: None,
            actor_id: None,
            tool_name: None,
            decision: None,
        };

        let hash1 = event.compute_integrity_hash();
        event.details = "{\"a\":2}".to_string();
        let hash2 = event.compute_integrity_hash();

        assert_ne!(hash1, hash2);
    }

    fn temp_db_path() -> (String, tempfile::NamedTempFile) {
        let file = tempfile::NamedTempFile::new().expect("temp file");
        let path = file.path().to_string_lossy().to_string();
        (path, file)
    }

    fn seed_events(db_path: &str) {
        let conn = Connection::open(db_path).expect("open temp db");
        insert_audit_event(
            &conn,
            "agent_message",
            AuditSeverity::Info,
            Some("user@example.com"),
            Some("session-1"),
            Some("conv-1"),
            "{\"message\":\"hello\"}",
            Some("127.0.0.1"),
        )
        .unwrap();
        insert_audit_event(
            &conn,
            "tool_call",
            AuditSeverity::Warning,
            Some("user@example.com"),
            None,
            Some("conv-1"),
            "{\"tool\":\"read_file\"}",
            Some("192.168.1.1"),
        )
        .unwrap();
    }

    #[test]
    fn test_export_audit_events_json() {
        let (db_path, _file) = temp_db_path();
        seed_events(&db_path);

        let filter = AuditFilter {
            event_type: None,
            severity: None,
            user_id: None,
            session_id: None,
            conversation_id: None,
            from_timestamp: None,
            to_timestamp: None,
            limit: None,
            offset: None,
        };
        let output = export_audit_events(&db_path, filter, AuditExportFormat::Json).unwrap();

        assert!(output.contains("\"events\""));
        assert!(output.contains("\"export_integrity\""));

        let parsed: serde_json::Value = serde_json::from_str(&output).unwrap();
        let events = parsed.get("events").unwrap().as_array().unwrap();
        assert_eq!(events.len(), 2);

        let export_hash = parsed
            .get("export_integrity")
            .unwrap()
            .as_str()
            .unwrap();
        assert_eq!(export_hash.len(), 64);
        assert!(events[0].get("integrity_hash").unwrap().as_str().is_some());
    }

    #[test]
    fn test_export_audit_events_csv() {
        let (db_path, _file) = temp_db_path();
        seed_events(&db_path);

        let filter = AuditFilter {
            event_type: None,
            severity: None,
            user_id: None,
            session_id: None,
            conversation_id: None,
            from_timestamp: None,
            to_timestamp: None,
            limit: None,
            offset: None,
        };
        let output = export_audit_events(&db_path, filter, AuditExportFormat::Csv).unwrap();

        let header = "id,timestamp,event_type,severity,user_id,session_id,conversation_id,details,ip_address,integrity_hash";
        assert!(output.starts_with(header));
        assert!(output.contains("agent_message"));
        assert!(output.contains("tool_call"));
        assert!(output.contains("127.0.0.1"));
        assert!(output.contains("192.168.1.1"));
        assert!(output.contains("\nexport_integrity,"));

        let lines: Vec<&str> = output.trim_end().split('\n').collect();
        let trailer = lines.last().unwrap();
        assert!(trailer.starts_with("export_integrity,"));
        let hash = trailer.strip_prefix("export_integrity,").unwrap();
        assert_eq!(hash.len(), 64);
    }

    #[test]
    fn test_export_audit_events_deterministic() {
        let (db_path, _file) = temp_db_path();
        seed_events(&db_path);

        let filter = AuditFilter {
            event_type: None,
            severity: None,
            user_id: None,
            session_id: None,
            conversation_id: None,
            from_timestamp: None,
            to_timestamp: None,
            limit: None,
            offset: None,
        };
        let json1 = export_audit_events(&db_path, filter.clone(), AuditExportFormat::Json).unwrap();
        let json2 = export_audit_events(&db_path, filter.clone(), AuditExportFormat::Json).unwrap();
        assert_eq!(json1, json2);

        let csv1 = export_audit_events(&db_path, filter.clone(), AuditExportFormat::Csv).unwrap();
        let csv2 = export_audit_events(&db_path, filter, AuditExportFormat::Csv).unwrap();
        assert_eq!(csv1, csv2);
    }

    // ── PROVE pillar: tamper-evident receipt ledger ────────────────────

    #[test]
    fn test_schema_upgrade_is_additive_and_idempotent() {
        let conn = in_memory_conn();
        // Simulate a pre-PROVE database with the original 10-column schema.
        conn.execute_batch(
            "CREATE TABLE audit_events (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                event_type TEXT NOT NULL,
                severity TEXT NOT NULL DEFAULT 'info',
                user_id TEXT,
                session_id TEXT,
                conversation_id TEXT,
                details TEXT NOT NULL,
                ip_address TEXT,
                timestamp TEXT NOT NULL,
                integrity_hash TEXT
            );",
        )
        .unwrap();

        ensure_table(&conn).unwrap();
        ensure_table(&conn).unwrap(); // idempotent

        let cols = audit_columns(&conn);
        for name in [
            "prev_hash",
            "receipt_sig",
            "chain_index",
            "correlation_id",
            "actor_id",
            "tool_name",
            "decision",
        ] {
            assert!(cols.iter().any(|c| c == name), "missing column {name}");
        }
        // Original columns must be untouched.
        for name in [
            "id",
            "event_type",
            "severity",
            "user_id",
            "session_id",
            "conversation_id",
            "details",
            "ip_address",
            "timestamp",
            "integrity_hash",
        ] {
            assert!(cols.iter().any(|c| c == name), "lost original column {name}");
        }
    }

    fn audit_columns(conn: &Connection) -> Vec<String> {
        let mut stmt = conn.prepare("PRAGMA table_info(audit_events)").unwrap();
        stmt.query_map([], |row| row.get::<_, String>(1))
            .unwrap()
            .map(|r| r.unwrap())
            .collect()
    }

    #[test]
    fn test_hash_chain_detects_mutation() {
        let conn = in_memory_conn();
        ensure_table(&conn).unwrap();
        for i in 0..3 {
            insert_audit_event(
                &conn,
                "agent_message",
                AuditSeverity::Info,
                None,
                None,
                None,
                &format!("event-{i}"),
                None,
            )
            .unwrap();
        }

        let verification = verify_chain(&conn).unwrap();
        assert!(verification.valid, "{:?}", verification.failed_indexes);
        assert_eq!(verification.checked, 3);
        assert_eq!(verification.root_hash.len(), 64);

        conn.execute(
            "UPDATE audit_events SET details = 'tampered' WHERE details = 'event-1'",
            [],
        )
        .unwrap();
        let verification = verify_chain(&conn).unwrap();
        assert!(!verification.valid);
        assert!(!verification.failed_indexes.is_empty());
    }

    #[test]
    fn test_hash_chain_detects_broken_link() {
        let conn = in_memory_conn();
        ensure_table(&conn).unwrap();
        insert_audit_event(&conn, "a", AuditSeverity::Info, None, None, None, "1", None).unwrap();
        insert_audit_event(&conn, "b", AuditSeverity::Info, None, None, None, "2", None).unwrap();

        conn.execute(
            "UPDATE audit_events SET prev_hash = ?1 WHERE id = (SELECT MAX(id) FROM audit_events)",
            [&"00".repeat(32)],
        )
        .unwrap();
        let verification = verify_chain(&conn).unwrap();
        assert!(!verification.valid);
    }

    #[test]
    fn test_signature_verifies_and_rejects_tampering() {
        let conn = in_memory_conn();
        ensure_table(&conn).unwrap();
        let event = insert_audit_event(
            &conn,
            "tool_call",
            AuditSeverity::Warning,
            None,
            None,
            None,
            "{\"tool\":\"read_file\"}",
            None,
        )
        .unwrap();
        let hash = event.integrity_hash.clone().unwrap();

        let sig: String = conn
            .query_row(
                "SELECT receipt_sig FROM audit_events WHERE id = ?1",
                rusqlite::params![event.id],
                |row| row.get(0),
            )
            .unwrap();
        assert!(!sig.is_empty());
        assert!(verify_signature(&hash, &sig).unwrap());

        let mut bad_sig = sig.clone();
        bad_sig.replace_range(0..1, if &bad_sig[0..1] == "A" { "B" } else { "A" });
        assert!(!verify_signature(&hash, &bad_sig).unwrap());
        assert!(!verify_signature(&"00".repeat(32), &sig).unwrap());
    }

    #[test]
    fn test_legacy_rows_verify_via_legacy_hash() {
        let conn = in_memory_conn();
        ensure_table(&conn).unwrap();
        let legacy = AuditEvent {
            id: 0,
            event_type: "legacy_event".to_string(),
            severity: AuditSeverity::Info,
            user_id: Some("u".to_string()),
            session_id: None,
            conversation_id: None,
            details: "old data".to_string(),
            ip_address: None,
            timestamp: "2024-01-01T00:00:00Z".to_string(),
            integrity_hash: None,
            prev_hash: None,
            receipt_sig: None,
            chain_index: None,
            correlation_id: None,
            actor_id: None,
            tool_name: None,
            decision: None,
        };
        let legacy_hash = legacy.compute_legacy_hash();
        conn.execute(
            "INSERT INTO audit_events
             (event_type, severity, user_id, session_id, conversation_id, details, ip_address, timestamp, integrity_hash)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            rusqlite::params![
                legacy.event_type,
                legacy.severity.to_string(),
                legacy.user_id,
                legacy.session_id,
                legacy.conversation_id,
                legacy.details,
                legacy.ip_address,
                legacy.timestamp,
                legacy_hash,
            ],
        )
        .unwrap();

        let verification = verify_chain(&conn).unwrap();
        assert!(verification.valid);
        assert_eq!(verification.checked, 1);
        assert!(verification.signature_valid);
        assert_eq!(verification.root_hash.len(), 64);

        conn.execute("UPDATE audit_events SET details = 'edited'", [])
            .unwrap();
        assert!(!verify_chain(&conn).unwrap().valid);
    }

    static ENV_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

    #[test]
    fn test_disabled_audit_env_honored() {
        let _guard = ENV_LOCK.lock().unwrap();
        std::env::set_var("OPENLLM_DISABLE_AUDIT", "1");
        let conn = in_memory_conn();
        ensure_table(&conn).unwrap();
        log_audit_event(&conn, "agent_message", AuditSeverity::Info, None, None, None, "no");
        std::env::remove_var("OPENLLM_DISABLE_AUDIT");

        let count: i64 = conn
            .query_row("SELECT COUNT(*) FROM audit_events", [], |r| r.get(0))
            .unwrap();
        assert_eq!(count, 0, "audit event written while audit was disabled");
    }

    #[test]
    fn test_security_events_bypass_disable_switch() {
        let _guard = ENV_LOCK.lock().unwrap();
        std::env::set_var("OPENLLM_DISABLE_AUDIT", "1");
        let conn = in_memory_conn();
        ensure_table(&conn).unwrap();
        log_audit_event(&conn, "security_violation", AuditSeverity::Critical, None, None, None, "yes");
        std::env::remove_var("OPENLLM_DISABLE_AUDIT");

        let count: i64 = conn
            .query_row("SELECT COUNT(*) FROM audit_events", [], |r| r.get(0))
            .unwrap();
        assert_eq!(count, 1, "security events must always be recorded");
    }

    #[test]
    fn test_log_receipt_populates_full_receipt_fields() {
        let conn = in_memory_conn();
        ensure_table(&conn).unwrap();
        let event = log_receipt(
            &conn,
            "policy_decision",
            AuditSeverity::Warning,
            Some("actor-1"),
            Some("session-1"),
            Some("conv-1"),
            Some("corr-1"),
            Some("shell"),
            Some("deny"),
            "{\"reason\":\"blocked\"}",
        )
        .unwrap();

        assert_eq!(event.user_id.as_deref(), Some("actor-1"));
        assert_eq!(event.actor_id.as_deref(), Some("actor-1"));
        assert_eq!(event.correlation_id.as_deref(), Some("corr-1"));
        assert_eq!(event.tool_name.as_deref(), Some("shell"));
        assert_eq!(event.decision.as_deref(), Some("deny"));
        assert_eq!(event.chain_index, Some(1));
        assert!(verify_chain(&conn).unwrap().valid);
    }

    #[test]
    fn test_export_chain_includes_root_hash_and_signature() {
        let conn = in_memory_conn();
        ensure_table(&conn).unwrap();
        insert_audit_event(&conn, "a", AuditSeverity::Info, None, None, None, "1", None).unwrap();

        let json = export_chain(&conn, AuditExportFormat::Json).unwrap();
        let parsed: serde_json::Value = serde_json::from_str(&json).unwrap();
        assert_eq!(parsed["root_hash"].as_str().unwrap().len(), 64);
        assert!(!parsed["signature"].as_str().unwrap().is_empty());
        assert_eq!(parsed["events"].as_array().unwrap().len(), 1);

        let csv = export_chain(&conn, AuditExportFormat::Csv).unwrap();
        assert!(csv.contains("root_hash,"));
        assert!(csv.contains("chain_signature,"));
    }

    /// A legacy row with no integrity hash must not break the link check of the
    /// first real receipt after it: both sides must resolve to GENESIS_HASH.
    #[test]
    fn test_verify_chain_accepts_null_hash_legacy_row_before_receipt() {
        let conn = in_memory_conn();
        ensure_table(&conn).unwrap();
        conn.execute(
            "INSERT INTO audit_events (event_type, severity, details, timestamp)
             VALUES ('legacy', 'info', 'old data', '2024-01-01T00:00:00Z')",
            [],
        )
        .unwrap();

        let receipt = insert_audit_event(
            &conn,
            "new_receipt",
            AuditSeverity::Info,
            None,
            None,
            None,
            "fresh",
            None,
        )
        .unwrap();
        assert_eq!(receipt.prev_hash.as_deref(), Some(GENESIS_HASH));

        let verification = verify_chain(&conn).unwrap();
        assert!(verification.valid, "{verification:?}");
        assert_eq!(verification.checked, 2);
    }

    /// Direct-open paths get the same canonical schema: `immutable` column and
    /// the UNIQUE chain index (with duplicate indexes cleared first).
    #[test]
    fn test_ensure_table_installs_unique_chain_index_and_immutable() {
        let conn = in_memory_conn();
        conn.execute_batch(
            "CREATE TABLE audit_events (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                event_type TEXT NOT NULL,
                severity TEXT NOT NULL DEFAULT 'info',
                user_id TEXT,
                session_id TEXT,
                conversation_id TEXT,
                details TEXT NOT NULL,
                ip_address TEXT,
                timestamp TEXT NOT NULL,
                integrity_hash TEXT,
                chain_index INTEGER
             );
             INSERT INTO audit_events (event_type, details, timestamp, chain_index)
                VALUES ('a', '1', 't', 1), ('a', '2', 't', 1), ('a', '3', 't', 2);",
        )
        .unwrap();

        ensure_table(&conn).unwrap();
        ensure_table(&conn).unwrap(); // idempotent: no repeated UPDATE

        let cols = audit_columns(&conn);
        assert!(cols.iter().any(|c| c == "immutable"));
        let indexes: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master
                  WHERE type = 'index' AND name = 'uq_audit_chain_index'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(indexes, 1);
        let nulled: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM audit_events WHERE chain_index IS NULL",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(nulled, 1, "duplicate chain index must be cleared");
    }
}
