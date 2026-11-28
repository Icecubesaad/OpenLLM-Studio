//! E6 — auto-discovery of existing local inference endpoints and cloud
//! credential *presence*.
//!
//! Hard rules: the only sockets opened are loopback TCP connect probes against
//! three known ports. No DNS resolution, no HTTP requests, no traffic outside
//! localhost, and no credential values are ever read or returned — only
//! booleans saying whether a known environment variable is set. Targets are
//! validated as literal loopback IPs before any socket is opened (the local
//! analogue of the egress allowlist check).

use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use std::net::{IpAddr, SocketAddr, TcpStream};
use std::sync::OnceLock;
use std::time::Duration;

/// Startup-injected hooks (same pattern as the other product modules) so this
/// source file can be `#[path]`-included by standalone integration tests.
pub type DiscoveryAuthorizer = fn(&Connection, &str, &str) -> Result<(), String>;
pub type DiscoveryClaimResolver = fn(&Connection) -> String;
pub type DiscoveryReceiptLogger =
    fn(&Connection, &str, Option<&str>, Option<&str>, &str) -> Result<(), String>;

static AUTHORIZER: OnceLock<DiscoveryAuthorizer> = OnceLock::new();
static CLAIM_RESOLVER: OnceLock<DiscoveryClaimResolver> = OnceLock::new();
static RECEIPT_LOGGER: OnceLock<DiscoveryReceiptLogger> = OnceLock::new();

pub fn set_authorizer(authorizer: DiscoveryAuthorizer) {
    let _ = AUTHORIZER.set(authorizer);
}
pub fn set_claim_resolver(resolver: DiscoveryClaimResolver) {
    let _ = CLAIM_RESOLVER.set(resolver);
}
pub fn set_receipt_logger(logger: DiscoveryReceiptLogger) {
    let _ = RECEIPT_LOGGER.set(logger);
}

fn effective_actor(conn: &Connection) -> String {
    match CLAIM_RESOLVER.get() {
        Some(resolve) => resolve(conn),
        None => String::new(),
    }
}

fn authorize(conn: &Connection, actor: &str, permission: &str) -> Result<(), String> {
    match AUTHORIZER.get() {
        Some(check) => check(conn, actor, permission),
        None => {
            #[cfg(test)]
            {
                Ok(())
            }
            #[cfg(not(test))]
            {
                Err("Discovery authorization is unavailable; refusing (fail closed)".to_string())
            }
        }
    }
}

fn emit_receipt(
    conn: &Connection,
    event_type: &str,
    actor: Option<&str>,
    details: &str,
) {
    if let Some(logger) = RECEIPT_LOGGER.get() {
        if let Err(error) = logger(conn, event_type, actor, None, details) {
            tracing::warn!(event_type, %error, "failed to write discovery receipt");
        }
    }
}

/// How long a single localhost connect probe may take.
pub const PROBE_TIMEOUT: Duration = Duration::from_millis(250);

/// `(kind, display name, port)` for the three supported local runtimes.
pub const KNOWN_ENDPOINTS: [(&str, &str, u16); 3] = [
    ("ollama", "Ollama", 11434),
    ("vllm", "vLLM / SGLang", 8000),
    ("llamacpp", "llama.cpp", 12434),
];

const AWS_CREDENTIAL_ENV: &[&str] = &[
    "AWS_ACCESS_KEY_ID",
    "AWS_PROFILE",
    "AWS_REGION",
    "AWS_DEFAULT_REGION",
    "AWS_SHARED_CREDENTIALS_FILE",
];
const AZURE_CREDENTIAL_ENV: &[&str] = &[
    "AZURE_CLIENT_ID",
    "AZURE_TENANT_ID",
    "AZURE_CLIENT_SECRET",
    "AZURE_OPENAI_API_KEY",
    "AZURE_OPENAI_ENDPOINT",
];
const VERTEX_CREDENTIAL_ENV: &[&str] = &[
    "GOOGLE_APPLICATION_CREDENTIALS",
    "VERTEXAI_PROJECT",
    "GOOGLE_CLOUD_PROJECT",
    "GCLOUD_PROJECT",
];

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct DiscoveryItem {
    /// `ollama`, `vllm`, `llamacpp`, or `cloud_credentials`.
    pub kind: String,
    pub name: String,
    /// Empty for credential-presence rows: they expose no external endpoint.
    pub base_url: String,
    /// For runtimes: the loopback port answered. For credentials: at least one
    /// known environment variable is set.
    pub reachable: bool,
    /// Always a hint, never a secret value.
    pub auth_hint: String,
}

/// Validate a scan target before opening a socket. Only literal loopback IP
/// addresses are accepted — hostnames would require DNS, and non-loopback IPs
/// would be egress. This is the discovery-specific allowlist gate.
pub fn validate_scan_target(target: &str) -> Result<SocketAddr, String> {
    let target = target.trim();
    let target = target.strip_prefix("tcp://").unwrap_or(target);
    // rsplit_once keeps IPv6 addresses (which contain ':') intact.
    let (host, port_str) = target
        .rsplit_once(':')
        .ok_or_else(|| "Scan target must be host:port".to_string())?;
    let port: u16 = port_str
        .parse()
        .map_err(|_| "Scan target port must be numeric".to_string())?;
    let host = host
        .strip_prefix('[')
        .and_then(|h| h.strip_suffix(']'))
        .unwrap_or(host);
    let ip: IpAddr = host
        .parse()
        .map_err(|_| "Scan target must be a literal IP address".to_string())?;
    if !ip.is_loopback() {
        return Err("Discovery is restricted to loopback targets".to_string());
    }
    Ok(SocketAddr::new(ip, port))
}

/// True only for loopback hosts. Kept public for UI diagnostics / tests.
pub fn is_loopback_target(target: &str) -> bool {
    validate_scan_target(target).is_ok()
}

/// Check whether any variable in `names` is *set*. Values are never captured,
/// logged or returned.
pub fn credential_presence(names: &[&str]) -> bool {
    names.iter().any(|name| {
        std::env::var(name)
            .map(|value| !value.trim().is_empty())
            .unwrap_or(false)
    })
}

/// Run the local discovery sweep. Pure (no DB, no global state) so it is safe
/// to call from tests and from the Tauri command wrapper.
pub fn scan_local_endpoints() -> Vec<DiscoveryItem> {
    let mut results = Vec::with_capacity(KNOWN_ENDPOINTS.len() + 3);
    for (kind, name, port) in KNOWN_ENDPOINTS {
        let target = format!("127.0.0.1:{port}");
        let reachable = validate_scan_target(&target)
            .map(|addr| TcpStream::connect_timeout(&addr, PROBE_TIMEOUT).is_ok())
            .unwrap_or(false);
        results.push(DiscoveryItem {
            kind: kind.to_string(),
            name: name.to_string(),
            base_url: format!("http://127.0.0.1:{port}"),
            reachable,
            auth_hint: if reachable {
                "local endpoint; no credential stored".to_string()
            } else {
                "not reachable on loopback".to_string()
            },
        });
    }

    for (name, vars, hint) in [
        ("AWS credentials", AWS_CREDENTIAL_ENV, "aws credentials configured (values never read)"),
        ("Azure credentials", AZURE_CREDENTIAL_ENV, "azure credentials configured (values never read)"),
        ("Vertex credentials", VERTEX_CREDENTIAL_ENV, "vertex credentials configured (values never read)"),
    ] {
        let present = credential_presence(vars);
        results.push(DiscoveryItem {
            kind: "cloud_credentials".to_string(),
            name: name.to_string(),
            base_url: String::new(),
            reachable: present,
            auth_hint: if present {
                hint.to_string()
            } else {
                "not configured".to_string()
            },
        });
    }
    results
}

/// Tauri command form. RBAC-gated with `audit:read`; the emitted receipt records
/// only kinds and reachability booleans, never URLs beyond the loopback base
/// URLs and never credential values.
#[tauri::command(rename_all = "snake_case")]
pub fn discovery_scan(
    db_path: tauri::State<'_, std::path::PathBuf>,
) -> Result<Vec<DiscoveryItem>, String> {
    let conn = Connection::open(db_path.as_path()).map_err(|e| format!("DB error: {e}"))?;
    let actor = effective_actor(&conn);
    authorize(&conn, &actor, "discovery:read")?;

    let results = scan_local_endpoints();
    let details = results
        .iter()
        .map(|item| format!("{}:{}", item.kind, item.reachable))
        .collect::<Vec<_>>()
        .join(",");
    emit_receipt(
        &conn,
        "discovery.scan",
        if actor.is_empty() { None } else { Some(&actor) },
        &details,
    );
    Ok(results)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn known_ports_are_the_documented_three() {
        let ports: Vec<u16> = KNOWN_ENDPOINTS.iter().map(|(_, _, port)| *port).collect();
        assert_eq!(ports, vec![11434, 8000, 12434]);
    }

    #[test]
    fn discovery_restricts_targets_to_loopback_literals() {
        assert_eq!(
            validate_scan_target("127.0.0.1:11434").unwrap().port(),
            11434
        );
        assert!(validate_scan_target("tcp://127.0.0.1:8000").is_ok());
        assert!(validate_scan_target("[::1]:11434").is_ok());
        assert!(validate_scan_target("8.8.8.8:53").is_err());
        assert!(validate_scan_target("localhost:11434").is_err());
        assert!(validate_scan_target("127.0.0.1").is_err());
        assert!(is_loopback_target("127.0.0.2:8000"));
    }

    #[test]
    fn scan_returns_all_known_endpoints_and_credential_rows() {
        let results = scan_local_endpoints();
        assert_eq!(results.len(), KNOWN_ENDPOINTS.len() + 3);
        for (kind, name, port) in KNOWN_ENDPOINTS {
            let item = results.iter().find(|item| item.kind == kind).unwrap();
            assert_eq!(item.name, name);
            assert_eq!(item.base_url, format!("http://127.0.0.1:{port}"));
            assert!(item.auth_hint.len() < 200);
        }
        let credentials: Vec<_> = results
            .iter()
            .filter(|item| item.kind == "cloud_credentials")
            .collect();
        assert_eq!(credentials.len(), 3);
        assert!(credentials.iter().all(|item| item.base_url.is_empty()));
        // The returned strings are hints, never raw environment values.
        assert!(credentials.iter().all(|item| !item.auth_hint.contains('=')));
    }

    #[test]
    fn credential_presence_only_reports_booleans() {
        // A variable that is almost certainly unset must report false; a seeded
        // one must report true. No value is ever returned from this helper.
        const SEED: &str = "OPENLLM_DISCOVERY_TEST_CREDENTIAL";
        std::env::remove_var(SEED);
        assert!(!credential_presence(&[SEED]));
        std::env::set_var(SEED, "super-secret-value");
        assert!(credential_presence(&[SEED]));
        std::env::remove_var(SEED);
        assert!(!credential_presence(&[SEED]));
    }
}
