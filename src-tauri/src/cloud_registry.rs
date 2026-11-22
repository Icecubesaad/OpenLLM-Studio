//! ENTERPRISE — signed S3 / S3-compatible model bundle registry (plan item C5).
//!
//! Bundles are ordinary objects. Authenticity comes from the Notary record
//! uploaded next to each bundle: SHA-256 + Ed25519 over the bundle bytes.
//! Verification re-hashes the downloaded bytes and calls
//! `notary::verify_record_with_key` with a caller-supplied trusted public key
//! (never a key embedded in the downloaded record).
//!
//! Requests are signed with AWS SigV4 using the shared pure helper in
//! `providers`. Credentials come only from the environment / instance role and
//! are never written to logs, command replies or error messages.

use crate::error::AppError;
use crate::notary::{self, NotaryRecord};
use crate::providers::{
    aws_s3_uri_encode, canonical_query_string, resolve_aws_credentials,
    sigv4_sign_with_payload_hash, SigV4Request,
};
use ed25519_dalek::VerifyingKey;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::time::Duration;

/// Bound S3/registry requests so an unreachable endpoint cannot hang the app.
const HTTP_TIMEOUT: Duration = Duration::from_secs(30);
const HTTP_CONNECT_TIMEOUT: Duration = Duration::from_secs(10);

fn http_client() -> Result<Client, AppError> {
    Client::builder()
        .timeout(HTTP_TIMEOUT)
        .connect_timeout(HTTP_CONNECT_TIMEOUT)
        .redirect(crate::egress::egress_checked_redirect_policy())
        .build()
        .map_err(AppError::from)
}

/// Gate an object-store URL against the process-wide egress policy before any
/// socket is opened.
fn egress_gate(target: &str) -> Result<(), AppError> {
    crate::egress::ensure_egress_allowed(target)
}

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

/// Connection settings for the object store. Credentials are intentionally NOT
/// part of this struct: they are resolved from the environment at call time.
#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct CloudRegistryConfig {
    /// Base URL, e.g. `https://s3.us-east-1.amazonaws.com`,
    /// `https://s3.eu-central-1.amazonaws.com` or `http://minio:9000`.
    pub endpoint: String,
    pub bucket: String,
    #[serde(default)]
    pub region: Option<String>,
    #[serde(default)]
    pub prefix: Option<String>,
    /// Use `{endpoint}/{bucket}/{key}` instead of virtual-host style.
    /// Required for MinIO and most S3-compatible stores.
    #[serde(default)]
    pub path_style: bool,
    /// Hex-encoded Ed25519 verifying key trusted to sign bundles.
    /// If omitted, the local device key is used as the trust root.
    #[serde(default)]
    pub trusted_signer_pubkey: Option<String>,
}

impl CloudRegistryConfig {
    fn region(&self) -> String {
        self.region
            .clone()
            .filter(|value| !value.is_empty())
            .or_else(|| std::env::var("AWS_REGION").ok())
            .or_else(|| std::env::var("AWS_DEFAULT_REGION").ok())
            .unwrap_or_else(|| "us-east-1".to_string())
    }

    fn is_aws(&self) -> bool {
        self.endpoint.to_ascii_lowercase().contains("amazonaws.com")
    }

    /// Prefix for logical model names, with stray slashes trimmed.
    fn namespace(&self) -> String {
        self.prefix
            .as_deref()
            .unwrap_or("models")
            .trim_matches('/')
            .to_string()
    }
}

fn validate_component(label: &str, value: &str) -> Result<(), AppError> {
    if value.is_empty()
        || value.contains('/')
        || value.contains('\\')
        || value.contains("..")
        || value.chars().any(char::is_control)
    {
        return Err(AppError::RuntimeError(format!(
            "Invalid {label}: must be a non-empty single path component"
        )));
    }
    Ok(())
}

/// Logical object key for one version of one model bundle.
pub fn bundle_key(
    config: &CloudRegistryConfig,
    name: &str,
    version: &str,
    filename: &str,
) -> Result<String, AppError> {
    validate_component("bundle name", name)?;
    validate_component("version", version)?;
    validate_component("filename", filename)?;
    Ok(format!("{}/{name}/{version}/{filename}", config.namespace()))
}

/// Notary record is stored beside the bundle under this key.
pub fn record_key(
    config: &CloudRegistryConfig,
    name: &str,
    version: &str,
    filename: &str,
) -> Result<String, AppError> {
    Ok(format!(
        "{}.notary.json",
        bundle_key(config, name, version, filename)?
    ))
}

/// Resolve a raw logical key to (full URL, host, canonical URI, canonical query).
fn target(
    config: &CloudRegistryConfig,
    key: &str,
    query: &[(&str, &str)],
) -> Result<(String, String, String, String), AppError> {
    let region = config.region();
    let encoded_key = aws_s3_uri_encode(key);
    let (host, canonical_uri) = if config.path_style || !config.is_aws() {
        let host = config
            .endpoint
            .trim_end_matches('/')
            .trim_start_matches("http://")
            .trim_start_matches("https://")
            .to_string();
        let canonical_uri = format!("/{}/{}", config.bucket, encoded_key);
        (host, canonical_uri)
    } else {
        (
            format!("{}.s3.{}.amazonaws.com", config.bucket, region),
            format!("/{encoded_key}"),
        )
    };
    let scheme = if config.endpoint.trim_start().to_ascii_lowercase().starts_with("http://") {
        "http"
    } else {
        "https"
    };
    let canonical_query = canonical_query_string(query);
    let mut url = format!("{scheme}://{host}{canonical_uri}");
    if !canonical_query.is_empty() {
        url.push('?');
        url.push_str(&canonical_query);
    }
    Ok((url, host, canonical_uri, canonical_query))
}

/// Bucket-root target used by ListObjectsV2.
fn bucket_target(
    config: &CloudRegistryConfig,
    query: &[(&str, &str)],
) -> Result<(String, String, String, String), AppError> {
    let region = config.region();
    let (host, canonical_uri) = if config.path_style || !config.is_aws() {
        let host = config
            .endpoint
            .trim_end_matches('/')
            .trim_start_matches("http://")
            .trim_start_matches("https://")
            .to_string();
        (host, format!("/{}", config.bucket))
    } else {
        (
            format!("{}.s3.{}.amazonaws.com", config.bucket, region),
            "/".to_string(),
        )
    };
    let scheme = if config.endpoint.trim_start().to_ascii_lowercase().starts_with("http://") {
        "http"
    } else {
        "https"
    };
    let canonical_query = canonical_query_string(query);
    let mut url = format!("{scheme}://{host}{canonical_uri}");
    if !canonical_query.is_empty() {
        url.push('?');
        url.push_str(&canonical_query);
    }
    Ok((url, host, canonical_uri, canonical_query))
}

async fn signed_request(
    builder: reqwest::RequestBuilder,
    config: &CloudRegistryConfig,
    host: &str,
    canonical_uri: &str,
    canonical_query: &str,
    method: &str,
    payload_hash: &str,
) -> Result<reqwest::RequestBuilder, AppError> {
    let credentials = resolve_aws_credentials(None, &config.region()).await?;
    let signed = sigv4_sign_with_payload_hash(
        &SigV4Request {
            method,
            host,
            canonical_uri,
            canonical_query,
            headers: &[("x-amz-content-sha256", payload_hash)],
            payload: b"",
            region: &config.region(),
            service: "s3",
            credentials: &credentials,
            timestamp: chrono::Utc::now(),
        },
        Some(payload_hash),
    );
    let mut builder = builder
        .header("authorization", signed.authorization)
        .header("x-amz-date", signed.amz_date)
        .header("x-amz-content-sha256", payload_hash);
    for (name, value) in &signed.headers {
        if name == "host" || name == "x-amz-date" || name == "x-amz-content-sha256" {
            continue;
        }
        builder = builder.header(name.as_str(), value.as_str());
    }
    Ok(builder)
}

fn empty_payload_hash() -> String {
    "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855".to_string()
}

// ---------------------------------------------------------------------------
// Notary verification
// ---------------------------------------------------------------------------

fn verifying_key(config: &CloudRegistryConfig, override_hex: Option<&str>) -> Result<VerifyingKey, AppError> {
    let hex_key = override_hex
        .map(str::to_string)
        .or_else(|| config.trusted_signer_pubkey.clone());
    let bytes = match hex_key {
        Some(value) => hex::decode(value).map_err(|_| {
            AppError::RuntimeError("Trusted notary key must be 64 hex characters".into())
        })?,
        None => notary::device_key()?.verifying_key().to_bytes().to_vec(),
    };
    let array: [u8; 32] = bytes.try_into().map_err(|_| {
        AppError::RuntimeError("Trusted notary key must be a 32-byte Ed25519 public key".into())
    })?;
    VerifyingKey::from_bytes(&array).map_err(|_| {
        AppError::RuntimeError("Trusted notary key is not a valid Ed25519 public key".into())
    })
}

/// Verify both the SHA-256 of a local artifact and its Ed25519 Notary record.
/// Read-only: never mutates the file or the record.
pub fn verify_local(
    local_path: &Path,
    record: &NotaryRecord,
    config: &CloudRegistryConfig,
    trusted_pubkey: Option<&str>,
) -> Result<bool, AppError> {
    let actual = notary::hash_file(local_path)?;
    if actual != record.sha256 {
        return Ok(false);
    }
    let key = verifying_key(config, trusted_pubkey)?;
    Ok(notary::verify_record_with_key(record, &key))
}

// ---------------------------------------------------------------------------
// XML helpers for S3 ListObjectsV2
// ---------------------------------------------------------------------------

fn xml_unescape(value: &str) -> String {
    value
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
        .replace("&amp;", "&")
}

fn xml_tag(body: &str, tag: &str) -> Option<String> {
    let open = format!("<{tag}>");
    let close = format!("</{tag}>");
    let start = body.find(&open)? + open.len();
    let end = body.get(start..)?.find(&close)? + start;
    Some(xml_unescape(&body[start..end]))
}

#[derive(Debug, Clone, Serialize)]
pub struct CloudRegistryEntry {
    pub key: String,
    pub size: u64,
    pub last_modified: String,
}

fn parse_list_objects(body: &str) -> Vec<CloudRegistryEntry> {
    body.split("<Contents>")
        .skip(1)
        .filter_map(|chunk| {
            let key = xml_tag(chunk, "Key")?;
            let size = xml_tag(chunk, "Size")
                .and_then(|value| value.parse::<u64>().ok())
                .unwrap_or(0);
            let last_modified = xml_tag(chunk, "LastModified").unwrap_or_default();
            Some(CloudRegistryEntry {
                key,
                size,
                last_modified,
            })
        })
        .collect()
}

// ---------------------------------------------------------------------------
// Public helpers (usable from headless host / tests without Tauri commands)
// ---------------------------------------------------------------------------

/// Upload a local model bundle plus its Notary record.
pub async fn push_bundle(
    config: &CloudRegistryConfig,
    local_path: &Path,
    name: &str,
    version: &str,
    filename: &str,
) -> Result<NotaryRecord, AppError> {
    let key = bundle_key(config, name, version, filename)?;
    let meta_key = record_key(config, name, version, filename)?;

    // Sign first: the record covers the exact bytes we are about to upload.
    let source = format!("cloud-registry:{name}:{version}");
    let record = notary::sign_record(local_path, &source)?;
    let payload_hash = record.sha256.clone();

    let (url, host, canonical_uri, query) = target(config, &key, &[])?;
    egress_gate(&url)?;
    let file = tokio::fs::File::open(local_path).await?;
    let builder = http_client()?
        .put(&url)
        .header("content-type", "application/octet-stream")
        .body(reqwest::Body::from(file));
    let builder = signed_request(
        builder,
        config,
        &host,
        &canonical_uri,
        &query,
        "PUT",
        &payload_hash,
    )
    .await?;
    let response = builder.send().await?;
    if !response.status().is_success() {
        return Err(AppError::NetworkError(format!(
            "S3 PUT of '{key}' failed with HTTP {}",
            response.status().as_u16()
        )));
    }

    let record_bytes = serde_json::to_vec(&record)?;
    let record_hash = hex::encode(Sha256::digest(&record_bytes));
    let (meta_url, meta_host, meta_uri, meta_query) = target(config, &meta_key, &[])?;
    egress_gate(&meta_url)?;
    let builder = http_client()?
        .put(&meta_url)
        .header("content-type", "application/json")
        .body(record_bytes);
    let builder = signed_request(
        builder,
        config,
        &meta_host,
        &meta_uri,
        &meta_query,
        "PUT",
        &record_hash,
    )
    .await?;
    let response = builder.send().await?;
    if !response.status().is_success() {
        return Err(AppError::NetworkError(format!(
            "S3 PUT of notary record for '{key}' failed with HTTP {}",
            response.status().as_u16()
        )));
    }
    Ok(record)
}

/// Download a bundle into a `.partial` file, verify hash + signature, and only
/// then atomically promote it to `destination`.
pub async fn pull_bundle(
    config: &CloudRegistryConfig,
    name: &str,
    version: &str,
    destination: &Path,
    trusted_pubkey: Option<&str>,
) -> Result<NotaryRecord, AppError> {
    // The filename is derived from the destination, so pushers must use the
    // same basename when uploading (documented in deploy/README.md).
    let filename = destination
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or_else(|| AppError::RuntimeError("Destination must have a file name".into()))?;
    let key = bundle_key(config, name, version, filename)?;
    let meta_key = record_key(config, name, version, filename)?;

    let (meta_url, meta_host, meta_uri, meta_query) = target(config, &meta_key, &[])?;
    egress_gate(&meta_url)?;
    let builder = http_client()?.get(&meta_url);
    let builder = signed_request(
        builder,
        config,
        &meta_host,
        &meta_uri,
        &meta_query,
        "GET",
        &empty_payload_hash(),
    )
    .await?;
    let response = builder.send().await?;
    if !response.status().is_success() {
        return Err(AppError::NetworkError(format!(
            "S3 GET of notary record for '{key}' failed with HTTP {}",
            response.status().as_u16()
        )));
    }
    let record: NotaryRecord = response.json().await?;

    let (url, host, canonical_uri, query) = target(config, &key, &[])?;
    egress_gate(&url)?;
    let builder = http_client()?.get(&url);
    let builder = signed_request(
        builder,
        config,
        &host,
        &canonical_uri,
        &query,
        "GET",
        &empty_payload_hash(),
    )
    .await?;
    let mut response = builder.send().await?;
    if !response.status().is_success() {
        return Err(AppError::NetworkError(format!(
            "S3 GET of '{key}' failed with HTTP {}",
            response.status().as_u16()
        )));
    }

    let partial = partial_path(destination);
    if let Some(parent) = partial.parent() {
        std::fs::create_dir_all(parent)?;
    }
    {
        use std::io::Write;
        let mut file = std::fs::File::create(&partial)?;
        while let Some(chunk) = response.chunk().await? {
            file.write_all(&chunk)?;
        }
        file.flush()?;
    }

    let verified = verify_local(&partial, &record, config, trusted_pubkey);
    match verified {
        Ok(true) => {
            std::fs::rename(&partial, destination)?;
            Ok(record)
        }
        Ok(false) => {
            let _ = std::fs::remove_file(&partial);
            Err(AppError::RuntimeError(format!(
                "Bundle '{key}' failed SHA-256 or Ed25519 verification; file quarantined and deleted"
            )))
        }
        Err(error) => {
            let _ = std::fs::remove_file(&partial);
            Err(error)
        }
    }
}

fn partial_path(destination: &Path) -> PathBuf {
    let name = destination
        .file_name()
        .map(|value| value.to_string_lossy().into_owned())
        .unwrap_or_else(|| "bundle".to_string());
    destination.with_file_name(format!("{name}.partial"))
}

pub async fn list_bundles(
    config: &CloudRegistryConfig,
    prefix: Option<String>,
) -> Result<Vec<CloudRegistryEntry>, AppError> {
    let prefix = prefix.unwrap_or_else(|| config.namespace());
    let query = [("list-type", "2"), ("prefix", prefix.as_str())];
    let (url, host, canonical_uri, canonical_query) = bucket_target(config, &query)?;
    egress_gate(&url)?;
    let builder = http_client()?.get(&url);
    let builder = signed_request(
        builder,
        config,
        &host,
        &canonical_uri,
        &canonical_query,
        "GET",
        &empty_payload_hash(),
    )
    .await?;
    let response = builder.send().await?;
    if !response.status().is_success() {
        return Err(AppError::NetworkError(format!(
            "S3 ListObjectsV2 failed with HTTP {}",
            response.status().as_u16()
        )));
    }
    let body = response.text().await?;
    Ok(parse_list_objects(&body))
}

// ---------------------------------------------------------------------------
// Tauri commands — register in lib.rs::generate_handler! (coordinator)
// ---------------------------------------------------------------------------

#[tauri::command(rename_all = "snake_case")]
pub async fn cloud_registry_push(
    config: CloudRegistryConfig,
    local_path: String,
    name: String,
    version: String,
    filename: String,
) -> Result<NotaryRecord, String> {
    push_bundle(
        &config,
        Path::new(&local_path),
        &name,
        &version,
        &filename,
    )
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command(rename_all = "snake_case")]
pub async fn cloud_registry_pull(
    config: CloudRegistryConfig,
    name: String,
    version: String,
    destination: String,
    trusted_pubkey: Option<String>,
) -> Result<NotaryRecord, String> {
    pull_bundle(
        &config,
        &name,
        &version,
        Path::new(&destination),
        trusted_pubkey.as_deref(),
    )
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command(rename_all = "snake_case")]
pub async fn cloud_registry_list(
    config: CloudRegistryConfig,
    prefix: Option<String>,
) -> Result<Vec<CloudRegistryEntry>, String> {
    list_bundles(&config, prefix)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command(rename_all = "snake_case")]
pub fn cloud_registry_verify(
    config: CloudRegistryConfig,
    local_path: String,
    record: NotaryRecord,
    trusted_pubkey: Option<String>,
) -> Result<bool, String> {
    verify_local(
        Path::new(&local_path),
        &record,
        &config,
        trusted_pubkey.as_deref(),
    )
    .map_err(|e| e.to_string())
}

/// Convenience re-export for callers that only need the JSON shape.
pub fn record_from_json(value: Value) -> Result<NotaryRecord, AppError> {
    serde_json::from_value(value).map_err(AppError::from)
}
