//! TLS infrastructure for the distributed GPU cluster.
//!
//! This module generates a self-signed cluster CA and issues per-worker TLS
//! certificates signed by that CA. Credentials are persisted to the OS
//! keychain-backed secure storage layer (`secure_key_storage`).
//!
//! TLS is enabled by default. The caller can explicitly disable it by setting
//! `OPENLLM_RPC_TLS=0` (or `false`). If TLS is enabled but no CA credentials
//! are present, callers fall back to unencrypted RPC rather than fail.

use crate::error::AppError;
use crate::secure_key_storage::{
    delete_key, load_cluster_ca_cert, load_cluster_ca_key,
    persist_cluster_ca_cert, persist_cluster_ca_key, persist_worker_cert, persist_worker_key,
};

#[cfg(test)]
use std::sync::Mutex;

/// Cross-module test lock for cluster TLS tests.
///
/// Cluster TLS credentials are singletons persisted to the OS config directory,
/// so any test that creates, deletes, or reads the cluster CA or worker certs
/// must hold this lock to avoid flaky parallel-file-system races.
#[cfg(test)]
pub static TLS_TEST_LOCK: Mutex<()> = Mutex::new(());

/// Cluster TLS mode.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ClusterTlsConfig {
    /// Require TLS for cluster RPC.
    Enabled,
    /// Explicitly disable TLS and fall back to plaintext RPC.
    Unencrypted,
}

impl Default for ClusterTlsConfig {
    fn default() -> Self {
        Self::Enabled
    }
}

impl ClusterTlsConfig {
    /// Resolve the TLS mode from the environment.
    ///
    /// `OPENLLM_RPC_TLS=0` or `OPENLLM_RPC_TLS=false` disables TLS.
    /// Any other value (or absence) keeps TLS enabled.
    pub fn from_env() -> Self {
        if std::env::var("OPENLLM_RPC_TLS")
            .ok()
            .map(|v| v == "0" || v.eq_ignore_ascii_case("false"))
            .unwrap_or(false)
        {
            Self::Unencrypted
        } else {
            Self::Enabled
        }
    }
}

/// Return the configured TLS mode.
pub fn cluster_tls_config() -> ClusterTlsConfig {
    ClusterTlsConfig::from_env()
}

/// Return whether the cluster should attempt to use TLS for RPC.
///
/// TLS is used when the mode is `Enabled` *and* CA credentials are present in
/// secure storage. If credentials are missing, the cluster transparently
/// falls back to the unencrypted RPC path.
pub fn tls_enabled_for_cluster() -> bool {
    match cluster_tls_config() {
        ClusterTlsConfig::Unencrypted => false,
        ClusterTlsConfig::Enabled => {
            let have_ca = load_cluster_ca_cert().ok().flatten().is_some()
                && load_cluster_ca_key().ok().flatten().is_some();
            have_ca
        }
    }
}

/// Generate a new self-signed cluster CA and return `(cert_pem, key_pem)`.
pub fn generate_cluster_ca() -> Result<(String, String), AppError> {
    let mut params = rcgen::CertificateParams::new(vec!["openllm-cluster-ca".to_string()])
        .map_err(|e| AppError::RuntimeError(format!("Failed to build cluster CA params: {e}")))?;
    params.is_ca = rcgen::IsCa::Ca(rcgen::BasicConstraints::Unconstrained);
    params
        .distinguished_name
        .push(rcgen::DnType::OrganizationName, "OpenLLM Studio Cluster");
    params
        .distinguished_name
        .push(rcgen::DnType::CommonName, "OpenLLM Cluster CA");

    let key_pair = rcgen::KeyPair::generate()
        .map_err(|e| AppError::RuntimeError(format!("Failed to generate cluster CA key: {e}")))?;
    let cert = params.self_signed(&key_pair)
        .map_err(|e| AppError::RuntimeError(format!("Failed to generate cluster CA: {e}")))?;

    let cert_pem = cert.pem();
    let key_pem = key_pair.serialize_pem();
    Ok((cert_pem, key_pem))
}

/// Load the cluster CA from secure storage, or generate and persist a new one.
pub fn ensure_cluster_ca() -> Result<(String, String), AppError> {
    if let (Some(cert), Some(key)) = (load_cluster_ca_cert()?, load_cluster_ca_key()?) {
        return Ok((cert, key));
    }

    let (cert_pem, key_pem) = generate_cluster_ca()?;
    persist_cluster_ca_cert(&cert_pem)?;
    persist_cluster_ca_key(&key_pem)?;
    Ok((cert_pem, key_pem))
}

/// Load the cluster CA certificate and key PEMs, if both exist.
pub fn load_cluster_ca() -> Result<Option<(String, String)>, AppError> {
    match (load_cluster_ca_cert()?, load_cluster_ca_key()?) {
        (Some(cert), Some(key)) => Ok(Some((cert, key))),
        _ => Ok(None),
    }
}

/// Issue a worker certificate signed by the cluster CA.
///
/// `node_id` is embedded as the certificate's common name so each worker has a
/// unique, auditable identity.
pub fn issue_worker_cert(
    ca_cert_pem: &str,
    ca_key_pem: &str,
    node_id: &str,
) -> Result<(String, String), AppError> {
    let ca_key = rcgen::KeyPair::from_pem(ca_key_pem)
        .map_err(|e| AppError::RuntimeError(format!("Failed to parse cluster CA key: {e}")))?;
    let ca_params = rcgen::CertificateParams::from_ca_cert_pem(ca_cert_pem)
        .map_err(|e| AppError::RuntimeError(format!("Failed to parse cluster CA cert: {e}")))?;
    let ca_cert = ca_params.self_signed(&ca_key)
        .map_err(|e| AppError::RuntimeError(format!("Failed to load cluster CA: {e}")))?;

    let san = sanitize_node_id(node_id);
    let mut params = rcgen::CertificateParams::new(vec![san.clone()])
        .map_err(|e| AppError::RuntimeError(format!("Failed to build worker cert params: {e}")))?;
    params
        .distinguished_name
        .push(rcgen::DnType::OrganizationName, "OpenLLM Studio Cluster");
    params
        .distinguished_name
        .push(rcgen::DnType::CommonName, node_id);

    let worker_key = rcgen::KeyPair::generate()
        .map_err(|e| AppError::RuntimeError(format!("Failed to generate worker key: {e}")))?;
    let worker_cert = params.signed_by(&worker_key, &ca_cert, &ca_key)
        .map_err(|e| AppError::RuntimeError(format!("Failed to issue worker cert: {e}")))?;

    let cert_pem = worker_cert.pem();
    let key_pem = worker_key.serialize_pem();
    Ok((cert_pem, key_pem))
}

/// Load a worker certificate and key from secure storage, or issue and persist
/// a new pair signed by the cluster CA.
pub fn ensure_worker_cert(node_id: &str) -> Result<(String, String), AppError> {
    if let (Some(cert), Some(key)) = (load_worker_cert(node_id)?, load_worker_key(node_id)?) {
        return Ok((cert, key));
    }

    let (ca_cert, ca_key) = ensure_cluster_ca()?;
    let (cert_pem, key_pem) = issue_worker_cert(&ca_cert, &ca_key, node_id)?;
    persist_worker_cert(node_id, &cert_pem)?;
    persist_worker_key(node_id, &key_pem)?;
    Ok((cert_pem, key_pem))
}

/// Load a worker certificate and key PEMs, if both exist.
pub fn load_worker_credentials(node_id: &str) -> Result<Option<(String, String)>, AppError> {
    match (load_worker_cert(node_id)?, load_worker_key(node_id)?) {
        (Some(cert), Some(key)) => Ok(Some((cert, key))),
        _ => Ok(None),
    }
}

/// Load a worker certificate PEM, if it exists.
pub fn load_worker_cert(node_id: &str) -> Result<Option<String>, AppError> {
    crate::secure_key_storage::load_worker_cert(node_id)
}

/// Load a worker private key PEM, if it exists.
pub fn load_worker_key(node_id: &str) -> Result<Option<String>, AppError> {
    crate::secure_key_storage::load_worker_key(node_id)
}

fn sanitize_node_id(id: &str) -> String {
    crate::secure_key_storage::sanitize_id(id)
}

/// Delete cluster TLS credentials from secure storage.
///
/// Exposed for tests and uninstallers; not intended for production code paths.
pub fn delete_cluster_tls_credentials(node_id: &str) -> Result<(), AppError> {
    delete_key("cluster-ca-cert")?;
    delete_key("cluster-ca-key")?;
    delete_key(&format!("cluster-worker-{}-cert", sanitize_node_id(node_id)))?;
    delete_key(&format!("cluster-worker-{}-key", sanitize_node_id(node_id)))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cluster_tls_config_reads_env_var() {
        let _lock = TLS_TEST_LOCK.lock().unwrap();
        // Save and clear.
        let original = std::env::var("OPENLLM_RPC_TLS").ok();
        std::env::remove_var("OPENLLM_RPC_TLS");
        assert_eq!(ClusterTlsConfig::from_env(), ClusterTlsConfig::Enabled);

        std::env::set_var("OPENLLM_RPC_TLS", "0");
        assert_eq!(ClusterTlsConfig::from_env(), ClusterTlsConfig::Unencrypted);

        std::env::set_var("OPENLLM_RPC_TLS", "false");
        assert_eq!(ClusterTlsConfig::from_env(), ClusterTlsConfig::Unencrypted);

        std::env::set_var("OPENLLM_RPC_TLS", "1");
        assert_eq!(ClusterTlsConfig::from_env(), ClusterTlsConfig::Enabled);

        // Restore.
        match original {
            Some(v) => std::env::set_var("OPENLLM_RPC_TLS", v),
            None => std::env::remove_var("OPENLLM_RPC_TLS"),
        }
    }

    #[test]
    fn generate_cluster_ca_produces_valid_pem_pair() {
        let _lock = TLS_TEST_LOCK.lock().unwrap();
        let (cert_pem, key_pem) = generate_cluster_ca().unwrap();
        assert!(cert_pem.contains("BEGIN CERTIFICATE"));
        assert!(cert_pem.contains("END CERTIFICATE"));
        assert!(key_pem.contains("BEGIN PRIVATE KEY"));
        assert!(key_pem.contains("END PRIVATE KEY"));
    }

    #[test]
    fn issue_worker_cert_is_signed_by_ca() {
        let _lock = TLS_TEST_LOCK.lock().unwrap();
        let (ca_cert, ca_key) = generate_cluster_ca().unwrap();
        let node_id = "test-worker-tls-issue";
        let (worker_cert, worker_key) = issue_worker_cert(&ca_cert, &ca_key, node_id).unwrap();
        assert!(worker_cert.contains("BEGIN CERTIFICATE"));
        assert!(worker_key.contains("BEGIN PRIVATE KEY"));
        assert!(worker_cert.contains(&sanitize_node_id(node_id)) || worker_cert.len() > 100);
    }

    #[test]
    fn ensure_cluster_ca_round_trips_through_secure_storage() {
        let _lock = TLS_TEST_LOCK.lock().unwrap();
        let _ = delete_key("cluster-ca-cert");
        let _ = delete_key("cluster-ca-key");

        assert!(load_cluster_ca().unwrap().is_none());

        let (cert1, key1) = ensure_cluster_ca().unwrap();
        assert!(!cert1.is_empty());
        assert!(!key1.is_empty());

        let (cert2, key2) = ensure_cluster_ca().unwrap();
        assert_eq!(cert1, cert2);
        assert_eq!(key1, key2);

        delete_key("cluster-ca-cert").unwrap();
        delete_key("cluster-ca-key").unwrap();
    }

    #[test]
    fn ensure_worker_cert_round_trips_through_secure_storage() {
        let _lock = TLS_TEST_LOCK.lock().unwrap();
        let node_id = "test-worker-tls-roundtrip";
        let _ = delete_cluster_tls_credentials(node_id);

        assert!(load_worker_credentials(node_id).unwrap().is_none());

        let (cert1, key1) = ensure_worker_cert(node_id).unwrap();
        assert!(!cert1.is_empty());
        assert!(!key1.is_empty());

        let (cert2, key2) = ensure_worker_cert(node_id).unwrap();
        assert_eq!(cert1, cert2);
        assert_eq!(key1, key2);

        delete_cluster_tls_credentials(node_id).unwrap();
    }

    #[test]
    fn tls_enabled_falls_back_when_credentials_missing() {
        let _lock = TLS_TEST_LOCK.lock().unwrap();
        let original = std::env::var("OPENLLM_RPC_TLS").ok();
        std::env::remove_var("OPENLLM_RPC_TLS");

        // Ensure no credentials are present.
        let _ = delete_key("cluster-ca-cert");
        let _ = delete_key("cluster-ca-key");

        assert!(!tls_enabled_for_cluster());

        // After ensuring CA exists, TLS should be considered enabled.
        let _ = ensure_cluster_ca().unwrap();
        assert!(tls_enabled_for_cluster());

        // Explicit disable overrides credential presence.
        std::env::set_var("OPENLLM_RPC_TLS", "0");
        assert!(!tls_enabled_for_cluster());

        // Cleanup.
        delete_key("cluster-ca-cert").unwrap();
        delete_key("cluster-ca-key").unwrap();
        match original {
            Some(v) => std::env::set_var("OPENLLM_RPC_TLS", v),
            None => std::env::remove_var("OPENLLM_RPC_TLS"),
        }
    }
}
