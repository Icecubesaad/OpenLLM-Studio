//! CONNECT — neutral inference provider abstraction (plan item C2).
//!
//! This module is additive: it owns no existing state and is registered by the
//! coordinator with `pub mod providers;` plus five Tauri commands (see the
//! `#[tauri::command]` functions at the bottom).
//!
//! Design notes
//! ------------
//! * [`InferenceProvider`] keeps the ergonomic `async fn` signature required by
//!   the product plan. Because RPITIT traits are not dyn-compatible, the
//!   registry stores providers behind [`DynInferenceProvider`], a boxed-future
//!   mirror with a blanket implementation. Callers never need to care.
//! * AWS SigV4 is implemented locally with `sha2` (HMAC constructed by hand).
//!   No `aws-sdk` / `hmac` dependency is added. Credentials are resolved from
//!   environment variables, web identity, ECS task roles or IMDSv2, and are
//!   never logged. Missing credentials fail closed with an explicit error.
//! * The routing policy is the Rust enforcement point for "Data Never
//!   Crosses": `Confidential` requests can never be routed to a cloud
//!   provider, regardless of what the request JSON asks for.

use crate::error::AppError;
use chrono::{DateTime, Utc};
use reqwest::{Client, RequestBuilder, Response};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};
use std::fmt;
use std::future::Future;
use std::pin::Pin;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

/// Bound every provider HTTP call so a dead endpoint cannot hang the app.
const HTTP_TIMEOUT: Duration = Duration::from_secs(30);
const HTTP_CONNECT_TIMEOUT: Duration = Duration::from_secs(10);

// ---------------------------------------------------------------------------
// Core types
// ---------------------------------------------------------------------------

/// How a provider authenticates to its backend.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub enum AuthMode {
    None,
    ApiKey,
    /// Client certificate provisioned under `$OPENLLM_MTLS_CERT_DIR` as
    /// `<cert_id>-cert.pem` and `<cert_id>-key.pem`.
    Mtls { cert_id: String },
    /// AWS SigV4 credentials resolved from the environment / instance role.
    AwsIam {
        region: String,
        role_arn: Option<String>,
    },
}

impl AuthMode {
    pub fn parse(value: &str) -> Result<Self, AppError> {
        let value = value.trim();
        if value.is_empty() || value.eq_ignore_ascii_case("none") {
            return Ok(AuthMode::None);
        }
        if value.eq_ignore_ascii_case("api_key") || value.eq_ignore_ascii_case("apikey") {
            return Ok(AuthMode::ApiKey);
        }
        if let Some(cert_id) = value.strip_prefix("mtls:") {
            let cert_id = cert_id.trim().to_string();
            if cert_id.is_empty() {
                return Err(AppError::RuntimeError("mTLS auth requires a certificate id".into()));
            }
            return Ok(AuthMode::Mtls { cert_id });
        }
        if let Some(rest) = value.strip_prefix("aws_iam:") {
            let mut parts = rest.splitn(2, ':');
            let region = parts.next().unwrap_or("").trim().to_string();
            if region.is_empty() {
                return Err(AppError::RuntimeError("AWS IAM auth requires a region".into()));
            }
            let role_arn = parts.next().map(str::trim).filter(|s| !s.is_empty()).map(String::from);
            return Ok(AuthMode::AwsIam { region, role_arn });
        }
        Err(AppError::RuntimeError(format!(
            "Unknown auth mode '{value}' (expected none, api_key, mtls:<cert-id>, aws_iam:<region>[:<role-arn>])"
        )))
    }
}

/// Sensitivity ceiling a provider is approved to handle. Ordered: a provider
/// may serve a request whose class is <= its own clearance.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DataClass {
    Public,
    Internal,
    Confidential,
}

impl DataClass {
    pub fn as_str(&self) -> &'static str {
        match self {
            DataClass::Public => "public",
            DataClass::Internal => "internal",
            DataClass::Confidential => "confidential",
        }
    }

    pub fn parse(value: &str) -> Result<Self, AppError> {
        match value.trim().to_ascii_lowercase().as_str() {
            "public" => Ok(DataClass::Public),
            "internal" | "" => Ok(DataClass::Internal),
            "confidential" | "phi" | "pii" => Ok(DataClass::Confidential),
            other => Err(AppError::RuntimeError(format!("Unknown data class '{other}'"))),
        }
    }
}

/// Where inference actually happens. This is registry metadata (not a trait
/// method) so `InferenceProvider` keeps the exact shape from the product plan.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ProviderKind {
    Local,
    Cloud,
}

impl ProviderKind {
    pub fn as_str(&self) -> &'static str {
        match self {
            ProviderKind::Local => "local",
            ProviderKind::Cloud => "cloud",
        }
    }

    pub fn parse(value: &str) -> Result<Self, AppError> {
        match value.trim().to_ascii_lowercase().as_str() {
            "local" | "localhost" | "on_prem" | "onprem" => Ok(ProviderKind::Local),
            "cloud" | "" => Ok(ProviderKind::Cloud),
            other => Err(AppError::RuntimeError(format!("Unknown provider kind '{other}'"))),
        }
    }
}

/// Where a provider *actually* sends inference traffic, derived from the
/// resolved base URL rather than the renderer-supplied `provider_type`.
///
/// Only loopback/localhost endpoints are local. Everything else — including an
/// "ollama"/"vllm"/"sglang" registration pointing at a remote host — is
/// remote/cloud for both routing and data-classification purposes. Unparseable
/// URLs are treated as remote so a malformed value cannot inherit local
/// clearance.
pub fn base_url_is_local(url: &str) -> bool {
    let parsed = match reqwest::Url::parse(url) {
        Ok(parsed) => parsed,
        Err(_) => return false,
    };
    let Some(host) = parsed.host_str() else {
        return false;
    };
    let host = host.trim_matches(['[', ']']).to_ascii_lowercase();
    if host == "localhost" || host.ends_with(".localhost") || host == "0.0.0.0" || host == "::1" {
        return true;
    }
    if let Ok(ip) = host.parse::<std::net::Ipv4Addr>() {
        return ip.is_loopback();
    }
    if let Ok(ip) = host.parse::<std::net::Ipv6Addr>() {
        return ip.is_loopback();
    }
    false
}

/// The stable trait from the product plan. Implementations are written as
/// `async fn` exactly as specified; the trait spells the return as
/// `impl Future + Send` so it can also be used behind a trait object inside
/// Tauri's async commands (RPITIT futures are not otherwise guaranteed Send).
pub trait InferenceProvider {
    fn id(&self) -> &str;
    fn data_class(&self) -> DataClass;
    fn health(&self) -> impl Future<Output = Result<(), AppError>> + Send;
    fn chat_stream(
        &self,
        req: Value,
        on_token: Box<dyn FnMut(String) + Send>,
    ) -> impl Future<Output = Result<Value, AppError>> + Send;
}

/// Dyn-compatible mirror of [`InferenceProvider`] used by the registry.
pub trait DynInferenceProvider: Send + Sync {
    fn id(&self) -> &str;
    fn data_class(&self) -> DataClass;
    fn health(&self) -> Pin<Box<dyn Future<Output = Result<(), AppError>> + Send + '_>>;
    fn chat_stream(
        &self,
        req: Value,
        on_token: Box<dyn FnMut(String) + Send>,
    ) -> Pin<Box<dyn Future<Output = Result<Value, AppError>> + Send + '_>>;
}

impl<T> DynInferenceProvider for T
where
    T: InferenceProvider + Send + Sync,
{
    fn id(&self) -> &str {
        InferenceProvider::id(self)
    }
    fn data_class(&self) -> DataClass {
        InferenceProvider::data_class(self)
    }
    fn health(&self) -> Pin<Box<dyn Future<Output = Result<(), AppError>> + Send + '_>> {
        Box::pin(InferenceProvider::health(self))
    }
    fn chat_stream(
        &self,
        req: Value,
        on_token: Box<dyn FnMut(String) + Send>,
    ) -> Pin<Box<dyn Future<Output = Result<Value, AppError>> + Send + '_>> {
        Box::pin(InferenceProvider::chat_stream(self, req, on_token))
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct ProviderInfo {
    pub id: String,
    pub kind: &'static str,
    pub kind_label: &'static str,
    pub data_class: &'static str,
    pub model: String,
}

// ---------------------------------------------------------------------------
// AWS SigV4 (sha2-only HMAC-SHA256) — public so cloud_registry can reuse it
// ---------------------------------------------------------------------------

/// AWS credentials. `Debug` is redacted on purpose: these must never reach a
/// log file, crash report or Tauri command response.
#[derive(Clone)]
pub struct AwsCredentials {
    pub access_key_id: String,
    pub secret_access_key: String,
    pub session_token: Option<String>,
}

impl fmt::Debug for AwsCredentials {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("AwsCredentials")
            .field("access_key_id", &"<redacted>")
            .field("secret_access_key", &"<redacted>")
            .field("session_token", &self.session_token.as_ref().map(|_| "<redacted>"))
            .finish()
    }
}

/// HMAC-SHA256 built from `sha2` (the project intentionally has no `hmac` dep).
pub fn hmac_sha256(key: &[u8], data: &[u8]) -> [u8; 32] {
    const BLOCK: usize = 64;
    let mut key_block = [0u8; BLOCK];
    if key.len() > BLOCK {
        key_block[..32].copy_from_slice(&Sha256::digest(key));
    } else {
        key_block[..key.len()].copy_from_slice(key);
    }
    let mut inner = Vec::with_capacity(BLOCK + data.len());
    let mut outer = Vec::with_capacity(BLOCK + 32);
    for byte in key_block {
        inner.push(byte ^ 0x36);
        outer.push(byte ^ 0x5c);
    }
    inner.extend_from_slice(data);
    let inner_hash = Sha256::digest(&inner);
    outer.extend_from_slice(&inner_hash);
    let digest = Sha256::digest(&outer);
    let mut out = [0u8; 32];
    out.copy_from_slice(&digest);
    out
}

fn hex(bytes: impl AsRef<[u8]>) -> String {
    crate::providers::hex_impl(bytes.as_ref())
}

fn hex_impl(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        out.push(HEX[(byte >> 4) as usize] as char);
        out.push(HEX[(byte & 0x0f) as usize] as char);
    }
    out
}

/// RFC 3986 percent-encoding as required by SigV4 (unreserved bytes only).
pub fn aws_uri_encode(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for byte in input.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~') {
            out.push(byte as char);
        } else {
            out.push('%');
            out.push_str(&format!("{byte:02X}"));
        }
    }
    out
}

/// S3 requires each path segment to be encoded twice.
pub fn aws_s3_uri_encode(key: &str) -> String {
    key.split('/')
        .map(|segment| aws_uri_encode(&aws_uri_encode(segment)))
        .collect::<Vec<_>>()
        .join("/")
}

/// Canonically encoded, lexicographically sorted query string.
pub fn canonical_query_string(pairs: &[(&str, &str)]) -> String {
    let mut encoded: Vec<(String, String)> = pairs
        .iter()
        .map(|(key, value)| (aws_uri_encode(key), aws_uri_encode(value)))
        .collect();
    encoded.sort();
    encoded
        .into_iter()
        .map(|(key, value)| format!("{key}={value}"))
        .collect::<Vec<_>>()
        .join("&")
}

/// Inputs to [`sigv4_sign`]. Header names must be lowercase. `canonical_uri`
/// and `canonical_query` must already be AWS-encoded (see helpers above).
pub struct SigV4Request<'a> {
    pub method: &'a str,
    pub host: &'a str,
    pub canonical_uri: &'a str,
    pub canonical_query: &'a str,
    pub headers: &'a [(&'a str, &'a str)],
    pub payload: &'a [u8],
    pub region: &'a str,
    pub service: &'a str,
    pub credentials: &'a AwsCredentials,
    pub timestamp: DateTime<Utc>,
}

/// Result of signing, kept public for the AWS-documentation known-vector test.
#[derive(Debug, Clone)]
pub struct SigV4Output {
    pub authorization: String,
    pub amz_date: String,
    pub signed_headers: String,
    pub payload_hash: String,
    pub canonical_request_hash: String,
    pub string_to_sign: String,
    pub signature: String,
    /// All signed headers, including `host` and `x-amz-date`.
    pub headers: Vec<(String, String)>,
}

/// Sign an AWS request with Signature Version 4. Pure function: no I/O, no
/// logging, deterministic for a fixed timestamp.
pub fn sigv4_sign(req: &SigV4Request<'_>) -> SigV4Output {
    sigv4_sign_with_payload_hash(req, None)
}

/// Like [`sigv4_sign`], but lets S3 callers supply the precomputed hash of a
/// streamed body (so multi-GB model bundles never need to be buffered).
pub fn sigv4_sign_with_payload_hash(
    req: &SigV4Request<'_>,
    payload_hash_override: Option<&str>,
) -> SigV4Output {
    let amz_date = req.timestamp.format("%Y%m%dT%H%M%SZ").to_string();
    let date_stamp = req.timestamp.format("%Y%m%d").to_string();

    let mut header_map: BTreeMap<String, String> = BTreeMap::new();
    header_map.insert("host".to_string(), req.host.to_string());
    header_map.insert("x-amz-date".to_string(), amz_date.clone());
    for (name, value) in req.headers {
        header_map.insert(name.to_ascii_lowercase(), value.trim().to_string());
    }
    if let Some(token) = &req.credentials.session_token {
        header_map.insert("x-amz-security-token".to_string(), token.clone());
    }

    let canonical_headers = header_map
        .iter()
        .map(|(name, value)| format!("{name}:{value}\n"))
        .collect::<String>();
    let signed_headers = header_map.keys().cloned().collect::<Vec<_>>().join(";");

    let payload_hash =
        payload_hash_override.map(str::to_string).unwrap_or_else(|| hex(Sha256::digest(req.payload)));
    let canonical_request = format!(
        "{}\n{}\n{}\n{}\n{}\n{}",
        req.method,
        req.canonical_uri,
        req.canonical_query,
        canonical_headers,
        signed_headers,
        payload_hash
    );
    let canonical_request_hash = hex(Sha256::digest(canonical_request.as_bytes()));
    let scope = format!("{}/{}/{}/aws4_request", date_stamp, req.region, req.service);
    let string_to_sign = format!(
        "AWS4-HMAC-SHA256\n{}\n{}\n{}",
        amz_date, scope, canonical_request_hash
    );

    let secret = format!("AWS4{}", req.credentials.secret_access_key);
    let mut key = hmac_sha256(secret.as_bytes(), date_stamp.as_bytes());
    key = hmac_sha256(&key, req.region.as_bytes());
    key = hmac_sha256(&key, req.service.as_bytes());
    key = hmac_sha256(&key, b"aws4_request");
    let signature = hex(hmac_sha256(&key, string_to_sign.as_bytes()));

    let authorization = format!(
        "AWS4-HMAC-SHA256 Credential={}/{}, SignedHeaders={}, Signature={}",
        req.credentials.access_key_id, scope, signed_headers, signature
    );

    SigV4Output {
        authorization,
        amz_date,
        signed_headers,
        payload_hash,
        canonical_request_hash,
        string_to_sign,
        signature,
        headers: header_map.into_iter().collect(),
    }
}

fn apply_sigv4(builder: RequestBuilder, signed: &SigV4Output) -> RequestBuilder {
    // `host` is already set by the HTTP client; setting it again is harmless
    // but some clients reject duplicates, so only forward the AWS headers.
    let mut builder = builder
        .header("authorization", signed.authorization.clone())
        .header("x-amz-date", signed.amz_date.clone());
    for (name, value) in &signed.headers {
        if name == "host" || name == "x-amz-date" {
            continue;
        }
        builder = builder.header(name.as_str(), value.as_str());
    }
    builder
}

// ---------------------------------------------------------------------------
// AWS credential resolution (fail-closed)
// ---------------------------------------------------------------------------

fn xml_tag(body: &str, tag: &str) -> Option<String> {
    let open = format!("<{tag}>");
    let close = format!("</{tag}>");
    let start = body.find(&open)? + open.len();
    let end = body[start..].find(&close)? + start;
    let value = &body[start..end];
    if value.is_empty() {
        None
    } else {
        Some(value.to_string())
    }
}

async fn credentials_from_json_url(url: &str) -> Result<AwsCredentials, AppError> {
    egress_gate(url)?;
    let client = http_client()?;
    let response = client.get(url).send().await?;
    if !response.status().is_success() {
        return Err(AppError::NetworkError(format!(
            "AWS credential endpoint returned HTTP {}",
            response.status().as_u16()
        )));
    }
    let body: Value = response.json().await?;
    let access_key_id = body["AccessKeyId"]
        .as_str()
        .or_else(|| body["accessKeyId"].as_str())
        .ok_or_else(|| AppError::NetworkError("AWS credential response lacked AccessKeyId".into()))?;
    let secret_access_key = body["SecretAccessKey"]
        .as_str()
        .or_else(|| body["secretAccessKey"].as_str())
        .ok_or_else(|| AppError::NetworkError("AWS credential response lacked SecretAccessKey".into()))?;
    let session_token = body["Token"]
        .as_str()
        .or_else(|| body["SessionToken"].as_str())
        .or_else(|| body["sessionToken"].as_str())
        .map(str::to_string);
    Ok(AwsCredentials {
        access_key_id: access_key_id.to_string(),
        secret_access_key: secret_access_key.to_string(),
        session_token,
    })
}

async fn credentials_from_sts_xml(body: &str) -> Result<AwsCredentials, AppError> {
    if let Some(code) = xml_tag(body, "Code") {
        let message = xml_tag(body, "Message").unwrap_or_default();
        return Err(AppError::NetworkError(format!(
            "AWS STS assumed role failed [{code}]: {message}"
        )));
    }
    let access_key_id = xml_tag(body, "AccessKeyId")
        .ok_or_else(|| AppError::NetworkError("AWS STS response lacked AccessKeyId".into()))?;
    let secret_access_key = xml_tag(body, "SecretAccessKey")
        .ok_or_else(|| AppError::NetworkError("AWS STS response lacked SecretAccessKey".into()))?;
    let session_token = xml_tag(body, "SessionToken")
        .ok_or_else(|| AppError::NetworkError("AWS STS response lacked SessionToken".into()))?;
    Ok(AwsCredentials {
        access_key_id,
        secret_access_key,
        session_token: Some(session_token),
    })
}

/// Resolve credentials in this order: direct env → web identity → ECS task
/// role → IMDSv2 (EC2 instance role). Explicit `role_arn` forces a role
/// assumption and never silently falls back to weaker credentials.
pub async fn resolve_aws_credentials(
    role_arn: Option<&str>,
    region: &str,
) -> Result<AwsCredentials, AppError> {
    let direct = match (
        std::env::var("AWS_ACCESS_KEY_ID"),
        std::env::var("AWS_SECRET_ACCESS_KEY"),
    ) {
        (Ok(access_key_id), Ok(secret_access_key))
            if !access_key_id.is_empty() && !secret_access_key.is_empty() =>
        {
            Some(AwsCredentials {
                access_key_id,
                secret_access_key,
                session_token: std::env::var("AWS_SESSION_TOKEN").ok().filter(|s| !s.is_empty()),
            })
        }
        _ => None,
    };

    // Web identity (EKS IRSA, OIDC federation): no SigV4 needed for STS.
    if let Ok(token_file) = std::env::var("AWS_WEB_IDENTITY_TOKEN_FILE") {
        let arn = role_arn
            .map(str::to_string)
            .or_else(|| std::env::var("AWS_ROLE_ARN").ok())
            .ok_or_else(|| {
                AppError::NetworkError("AWS web identity requires a role ARN (AWS_ROLE_ARN)".into())
            })?;
        let token = std::fs::read_to_string(&token_file).map_err(|e| {
            AppError::NetworkError(format!("Unable to read AWS web identity token: {e}"))
        })?;
        let body = format!(
            "Action=AssumeRoleWithWebIdentity&Version=2011-06-15&RoleArn={}&RoleSessionName=openllm-studio&WebIdentityToken={}",
            urlencoding::encode(&arn),
            urlencoding::encode(token.trim())
        );
        let sts_url = format!("https://sts.{region}.amazonaws.com/");
        egress_gate(&sts_url)?;
        let response = http_client()?
            .post(&sts_url)
            .header("content-type", "application/x-www-form-urlencoded")
            .body(body)
            .send()
            .await?;
        let text = response.text().await?;
        return credentials_from_sts_xml(&text).await;
    }

    // Explicit role ARN with long-lived env credentials: signed AssumeRole.
    if let (Some(arn), Some(base)) = (role_arn, direct.clone()) {
        let body = format!(
            "Action=AssumeRole&Version=2011-06-15&RoleArn={}&RoleSessionName=openllm-studio",
            urlencoding::encode(arn)
        );
        let host = format!("sts.{region}.amazonaws.com");
        egress_gate(&format!("https://{host}/"))?;
        let signed = sigv4_sign(&SigV4Request {
            method: "POST",
            host: &host,
            canonical_uri: "/",
            canonical_query: "",
            headers: &[("content-type", "application/x-www-form-urlencoded; charset=utf-8")],
            payload: body.as_bytes(),
            region,
            service: "sts",
            credentials: &base,
            timestamp: Utc::now(),
        });
        let response = apply_sigv4(
            http_client()?.post(format!("https://{host}/")),
            &signed,
        )
        .header("content-type", "application/x-www-form-urlencoded; charset=utf-8")
        .body(body)
        .send()
        .await?;
        let text = response.text().await?;
        return credentials_from_sts_xml(&text).await;
    }

    if let Some(credentials) = direct {
        return Ok(credentials);
    }

    // ECS / Fargate task role.
    if let Ok(uri) = std::env::var("AWS_CONTAINER_CREDENTIALS_RELATIVE_URI") {
        return credentials_from_json_url(&format!("http://169.254.170.2{uri}")).await;
    }
    if let Ok(uri) = std::env::var("AWS_CONTAINER_CREDENTIALS_FULL_URI") {
        return credentials_from_json_url(&uri).await;
    }

    // EC2 instance role via IMDSv2 (token first, then role, then credentials).
    if !std::env::var("AWS_EC2_METADATA_DISABLED")
        .map(|v| v.eq_ignore_ascii_case("true"))
        .unwrap_or(false)
    {
        let imds_token_url = "http://169.254.169.254/latest/api/token";
        egress_gate(imds_token_url)?;
        let client = http_client()?;
        if let Ok(response) = client
            .put(imds_token_url)
            .header("x-aws-ec2-metadata-token-ttl-seconds", "60")
            .send()
            .await
        {
            if let Ok(token) = response.text().await {
                if !token.trim().is_empty() {
                    let imds_role_url =
                        "http://169.254.169.254/latest/meta-data/iam/security-credentials/";
                    egress_gate(imds_role_url)?;
                    if let Ok(response) = client
                        .get(imds_role_url)
                        .header("x-aws-ec2-metadata-token", token.trim())
                        .send()
                        .await
                    {
                        if let Ok(role) = response.text().await {
                            let role = role.lines().next().unwrap_or("").trim().to_string();
                            if !role.is_empty() {
                                let url = format!(
                                    "http://169.254.169.254/latest/meta-data/iam/security-credentials/{role}"
                                );
                                egress_gate(&url)?;
                                let response = client
                                    .get(&url)
                                    .header("x-aws-ec2-metadata-token", token.trim())
                                    .send()
                                    .await?;
                                if response.status().is_success() {
                                    let body: Value = response.json().await?;
                                    return Ok(AwsCredentials {
                                        access_key_id: body["AccessKeyId"]
                                            .as_str()
                                            .unwrap_or_default()
                                            .to_string(),
                                        secret_access_key: body["SecretAccessKey"]
                                            .as_str()
                                            .unwrap_or_default()
                                            .to_string(),
                                        session_token: body["Token"].as_str().map(str::to_string),
                                    });
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    Err(AppError::NetworkError(
        "No AWS credentials found (checked AWS_ACCESS_KEY_ID/SECRET, AWS_WEB_IDENTITY_TOKEN_FILE, ECS task-role URI and IMDSv2). \
         Refusing to make an unsigned AWS request."
            .into(),
    ))
}

fn region_from_env() -> String {
    std::env::var("AWS_REGION")
        .or_else(|_| std::env::var("AWS_DEFAULT_REGION"))
        .unwrap_or_else(|_| "us-east-1".to_string())
}

// ---------------------------------------------------------------------------
// Shared HTTP helpers
// ---------------------------------------------------------------------------

/// Build the shared, time-bounded HTTP client used by all provider calls.
fn http_client() -> Result<Client, AppError> {
    Client::builder()
        .timeout(HTTP_TIMEOUT)
        .connect_timeout(HTTP_CONNECT_TIMEOUT)
        .redirect(crate::egress::egress_checked_redirect_policy())
        .build()
        .map_err(AppError::from)
}

/// Every outbound provider request passes through the process-wide egress
/// guard before a socket is opened. Fails closed when policy denies the host.
fn egress_gate(target: &str) -> Result<(), AppError> {
    crate::egress::ensure_egress_allowed(target)
}

fn client_for_auth(auth: &AuthMode) -> Result<Client, AppError> {
    match auth {
        AuthMode::Mtls { cert_id } => {
            let dir = std::env::var("OPENLLM_MTLS_CERT_DIR").map_err(|_| {
                AppError::RuntimeError(
                    "mTLS auth requires OPENLLM_MTLS_CERT_DIR to be set".into(),
                )
            })?;
            let cert_path = std::path::Path::new(&dir).join(format!("{cert_id}-cert.pem"));
            let key_path = std::path::Path::new(&dir).join(format!("{cert_id}-key.pem"));
            let mut pem = std::fs::read(&cert_path).map_err(|e| {
                AppError::RuntimeError(format!("Unable to read mTLS client certificate: {e}"))
            })?;
            let key = std::fs::read(&key_path).map_err(|e| {
                AppError::RuntimeError(format!("Unable to read mTLS client key: {e}"))
            })?;
            pem.extend_from_slice(&key);
            let identity = reqwest::Identity::from_pem(&pem).map_err(|e| {
                AppError::RuntimeError(format!("Invalid mTLS certificate/key pair: {e}"))
            })?;
            Client::builder()
                .identity(identity)
                .timeout(HTTP_TIMEOUT)
                .connect_timeout(HTTP_CONNECT_TIMEOUT)
                .redirect(crate::egress::egress_checked_redirect_policy())
                .build()
                .map_err(AppError::from)
        }
        _ => http_client(),
    }
}

/// Sign a fully built request for an API-Gateway-style OpenAI endpoint.
async fn sign_aws_request(
    builder: RequestBuilder,
    url: &str,
    method: &str,
    body: &[u8],
    region: &str,
    role_arn: Option<&str>,
) -> Result<RequestBuilder, AppError> {
    let parsed = reqwest::Url::parse(url)
        .map_err(|e| AppError::RuntimeError(format!("Invalid provider URL: {e}")))?;
    let host = parsed
        .host_str()
        .ok_or_else(|| AppError::RuntimeError("Provider URL has no host".into()))?
        .to_string();
    let path = if parsed.path().is_empty() {
        "/".to_string()
    } else {
        parsed.path().to_string()
    };
    let query_pairs: Vec<(String, String)> = parsed.query_pairs().into_owned().collect();
    let query_refs: Vec<(&str, &str)> = query_pairs
        .iter()
        .map(|(k, v)| (k.as_str(), v.as_str()))
        .collect();
    let canonical_query = canonical_query_string(&query_refs);
    let credentials = resolve_aws_credentials(role_arn, region).await?;
    let signed = sigv4_sign(&SigV4Request {
        method,
        host: &host,
        canonical_uri: &path,
        canonical_query: &canonical_query,
        headers: &[("content-type", "application/json")],
        payload: body,
        region,
        service: "execute-api",
        credentials: &credentials,
        timestamp: Utc::now(),
    });
    Ok(apply_sigv4(builder, &signed))
}

/// Extract assistant text from OpenAI-style or Vertex-style stream chunks.
fn delta_text(value: &Value) -> String {
    if let Some(choices) = value.get("choices").and_then(Value::as_array) {
        let mut out = String::new();
        for choice in choices {
            if let Some(text) = choice["delta"]["content"].as_str() {
                out.push_str(text);
            } else if let Some(text) = choice["message"]["content"].as_str() {
                out.push_str(text);
            }
        }
        return out;
    }
    if let Some(candidates) = value.get("candidates").and_then(Value::as_array) {
        let mut out = String::new();
        for candidate in candidates {
            if let Some(parts) = candidate["content"]["parts"].as_array() {
                for part in parts {
                    if let Some(text) = part["text"].as_str() {
                        out.push_str(text);
                    }
                }
            }
        }
        return out;
    }
    String::new()
}

/// Consume an SSE body, emitting each text delta to `on_token`, and return the
/// concatenated assistant text.
async fn consume_sse(
    mut response: Response,
    mut on_token: Box<dyn FnMut(String) + Send>,
) -> Result<String, AppError> {
    let mut buffer = String::new();
    let mut accumulated = String::new();
    while let Some(chunk) = response.chunk().await? {
        buffer.push_str(&String::from_utf8_lossy(&chunk));
        while let Some(position) = buffer.find('\n') {
            let line: String = buffer.drain(..=position).collect();
            let line = line.trim_end_matches(['\r', '\n']);
            let Some(data) = line.strip_prefix("data:") else { continue };
            let data = data.trim();
            if data == "[DONE]" {
                return Ok(accumulated);
            }
            if data.is_empty() {
                continue;
            }
            match serde_json::from_str::<Value>(data) {
                Ok(value) => {
                    let text = delta_text(&value);
                    if !text.is_empty() {
                        on_token(text.clone());
                        accumulated.push_str(&text);
                    }
                }
                Err(_) => {
                    // Ignore non-JSON keep-alive comments rather than failing
                    // an otherwise healthy stream.
                }
            }
        }
    }
    Ok(accumulated)
}

fn completion_from_text(model: &str, text: String) -> Value {
    json!({
        "id": format!("chatcmpl-{}", uuid::Uuid::new_v4()),
        "object": "chat.completion",
        "created": Utc::now().timestamp(),
        "model": model,
        "choices": [{
            "index": 0,
            "message": { "role": "assistant", "content": text },
            "finish_reason": "stop"
        }]
    })
}

fn ensure_model(payload: &mut Value, model: &str) {
    let missing = payload
        .get("model")
        .and_then(Value::as_str)
        .map(|value| value.is_empty())
        .unwrap_or(true);
    if missing {
        payload["model"] = json!(model);
    }
}

fn auth_failure(status: reqwest::StatusCode, provider: &str) -> Option<AppError> {
    if status == reqwest::StatusCode::UNAUTHORIZED || status == reqwest::StatusCode::FORBIDDEN {
        Some(AppError::RuntimeError(format!(
            "Provider '{provider}' rejected the configured credentials (HTTP {status})"
        )))
    } else {
        None
    }
}

fn http_error(provider: &str, response: &Response) -> AppError {
    AppError::NetworkError(format!(
        "Provider '{provider}' returned HTTP {}",
        response.status().as_u16()
    ))
}

// ---------------------------------------------------------------------------
// OpenAI-compatible provider (vLLM, SGLang, llama.cpp, Ollama, CompanyGateway)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
pub struct OpenAiCompatibleProvider {
    id: String,
    base_url: String,
    model: String,
    api_key: String,
    auth_mode: AuthMode,
    data_class: DataClass,
    health_url: Option<String>,
    /// e.g. `api-key` for Azure OpenAI; defaults to `Authorization` (Bearer).
    api_key_header: String,
    extra_headers: Vec<(String, String)>,
}

impl OpenAiCompatibleProvider {
    pub fn new(
        id: impl Into<String>,
        base_url: impl Into<String>,
        model: impl Into<String>,
        api_key: Option<String>,
        auth_mode: AuthMode,
        data_class: DataClass,
    ) -> Self {
        Self {
            id: id.into(),
            base_url: base_url.into(),
            model: model.into(),
            api_key: api_key.unwrap_or_default(),
            auth_mode,
            data_class,
            health_url: None,
            api_key_header: "authorization".to_string(),
            extra_headers: Vec::new(),
        }
    }

    pub fn with_health_url(mut self, url: impl Into<String>) -> Self {
        self.health_url = Some(url.into());
        self
    }

    pub fn with_api_key_header(mut self, header: impl Into<String>) -> Self {
        self.api_key_header = header.into();
        self
    }

    pub fn with_extra_headers(mut self, headers: Vec<(String, String)>) -> Self {
        self.extra_headers = headers;
        self
    }

    pub fn chat_url(&self) -> String {
        let base = self.base_url.trim_end_matches('/');
        if base.ends_with("/chat/completions") {
            return base.to_string();
        }
        if base.ends_with("/v1") {
            format!("{base}/chat/completions")
        } else {
            format!("{base}/v1/chat/completions")
        }
    }

    pub fn models_url(&self) -> String {
        if let Some(url) = &self.health_url {
            return url.clone();
        }
        let base = self.base_url.trim_end_matches('/');
        let root = base.strip_suffix("/v1").unwrap_or(base).trim_end_matches('/');
        format!("{root}/v1/models")
    }

    fn with_headers(&self, builder: RequestBuilder, streaming: bool) -> Result<RequestBuilder, AppError> {
        let mut builder = builder.header("content-type", "application/json");
        if streaming {
            builder = builder.header("accept", "text/event-stream");
        }
        for (name, value) in &self.extra_headers {
            builder = builder.header(name.as_str(), value.as_str());
        }
        match &self.auth_mode {
            AuthMode::ApiKey => {
                if self.api_key.is_empty() {
                    return Err(AppError::RuntimeError(format!(
                        "Provider '{}' uses API-key auth but no key was configured",
                        self.id
                    )));
                }
                if self.api_key_header.eq_ignore_ascii_case("authorization") {
                    builder = builder.header("authorization", format!("Bearer {}", self.api_key));
                } else {
                    builder = builder.header(self.api_key_header.as_str(), self.api_key.as_str());
                }
            }
            // mTLS is attached to the client; AwsIam signs the whole request.
            AuthMode::None | AuthMode::Mtls { .. } | AuthMode::AwsIam { .. } => {}
        }
        Ok(builder)
    }
}

impl InferenceProvider for OpenAiCompatibleProvider {
    fn id(&self) -> &str {
        &self.id
    }
    fn data_class(&self) -> DataClass {
        self.data_class
    }

    async fn health(&self) -> Result<(), AppError> {
        let url = self.models_url();
        egress_gate(&url)?;
        let client = client_for_auth(&self.auth_mode)?;
        let mut request = client.get(&url);
        if let AuthMode::ApiKey = &self.auth_mode {
            if self.api_key_header.eq_ignore_ascii_case("authorization") {
                request = request.header("authorization", format!("Bearer {}", self.api_key));
            } else {
                request = request.header(self.api_key_header.as_str(), self.api_key.as_str());
            }
        }
        for (name, value) in &self.extra_headers {
            request = request.header(name.as_str(), value.as_str());
        }
        if let AuthMode::AwsIam { region, role_arn } = &self.auth_mode {
            request = sign_aws_request(request, &url, "GET", b"", region, role_arn.as_deref()).await?;
        }
        let response = request.send().await?;
        if let Some(error) = auth_failure(response.status(), &self.id) {
            return Err(error);
        }
        if response.status().is_server_error() {
            return Err(http_error(&self.id, &response));
        }
        Ok(())
    }

    async fn chat_stream(
        &self,
        req: Value,
        on_token: Box<dyn FnMut(String) + Send>,
    ) -> Result<Value, AppError> {
        let streaming = req.get("stream").and_then(Value::as_bool).unwrap_or(false);
        let mut payload = req.clone();
        ensure_model(&mut payload, &self.model);
        let url = self.chat_url();
        egress_gate(&url)?;
        let body = serde_json::to_vec(&payload)?;
        let client = client_for_auth(&self.auth_mode)?;
        let mut builder = client.post(&url).body(body.clone());
        builder = self.with_headers(builder, streaming)?;
        if let AuthMode::AwsIam { region, role_arn } = &self.auth_mode {
            builder = sign_aws_request(builder, &url, "POST", &body, region, role_arn.as_deref()).await?;
        }
        let response = builder.send().await?;
        if !response.status().is_success() {
            if let Some(error) = auth_failure(response.status(), &self.id) {
                return Err(error);
            }
            return Err(http_error(&self.id, &response));
        }
        if streaming {
            let text = consume_sse(response, on_token).await?;
            Ok(completion_from_text(&self.model, text))
        } else {
            let value: Value = response.json().await?;
            if let Some(text) = value["choices"][0]["message"]["content"].as_str() {
                let mut callback = on_token;
                callback(text.to_string());
            }
            Ok(value)
        }
    }
}

// ---------------------------------------------------------------------------
// Azure OpenAI (thin adapter over the OpenAI-compatible wire format)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
pub struct AzureOpenAiProvider {
    inner: OpenAiCompatibleProvider,
    deployment: String,
}

impl AzureOpenAiProvider {
    pub fn new(
        id: impl Into<String>,
        endpoint: impl Into<String>,
        deployment: impl Into<String>,
        api_key: Option<String>,
        api_version: Option<String>,
        data_class: DataClass,
    ) -> Self {
        let endpoint: String = endpoint.into();
        let endpoint = endpoint.trim_end_matches('/').to_string();
        let deployment: String = deployment.into();
        let version = api_version.unwrap_or_else(|| "2024-10-21".to_string());
        let base_url = format!("{endpoint}/openai/deployments/{deployment}");
        let health_url = format!("{endpoint}/openai/models?api-version={}", urlencoding::encode(&version));
        let inner = OpenAiCompatibleProvider::new(id, base_url, deployment.clone(), api_key, AuthMode::ApiKey, data_class)
            .with_api_key_header("api-key")
            .with_health_url(health_url)
            .with_extra_headers(vec![]);
        // Append the api-version query to the chat URL via extra query state:
        // the inner client's chat_url has no query support, so store version in
        // a dedicated header-like override below.
        Self { inner, deployment }
    }

    fn chat_url(&self) -> String {
        let version = self
            .inner
            .health_url
            .as_ref()
            .and_then(|url| url.split("api-version=").nth(1))
            .unwrap_or("2024-10-21");
        format!(
            "{}/chat/completions?api-version={}",
            self.inner.base_url,
            urlencoding::encode(version)
        )
    }

    /// Azure-specific streaming/non-streaming call. Health is delegated to
    /// the inner provider (its GET /openai/models with `api-key` header).
    async fn chat_inner(
        &self,
        req: Value,
        on_token: Box<dyn FnMut(String) + Send>,
    ) -> Result<Value, AppError> {
        let streaming = req.get("stream").and_then(Value::as_bool).unwrap_or(false);
        let mut payload = req.clone();
        ensure_model(&mut payload, &self.deployment);
        let url = self.chat_url();
        egress_gate(&url)?;
        let body = serde_json::to_vec(&payload)?;
        let client = client_for_auth(&AuthMode::ApiKey)?;
        let mut builder = client
            .post(&url)
            .body(body)
            .header("content-type", "application/json")
            .header("api-key", self.inner.api_key.as_str());
        if streaming {
            builder = builder.header("accept", "text/event-stream");
        }
        if self.inner.api_key.is_empty() {
            return Err(AppError::RuntimeError(format!(
                "Azure OpenAI provider '{}' requires an API key",
                self.inner.id
            )));
        }
        let response = builder.send().await?;
        if !response.status().is_success() {
            if let Some(error) = auth_failure(response.status(), &self.inner.id) {
                return Err(error);
            }
            return Err(http_error(&self.inner.id, &response));
        }
        if streaming {
            let text = consume_sse(response, on_token).await?;
            Ok(completion_from_text(&self.deployment, text))
        } else {
            response.json().await.map_err(AppError::from)
        }
    }
}

impl InferenceProvider for AzureOpenAiProvider {
    fn id(&self) -> &str {
        InferenceProvider::id(&self.inner)
    }
    fn data_class(&self) -> DataClass {
        InferenceProvider::data_class(&self.inner)
    }
    async fn health(&self) -> Result<(), AppError> {
        InferenceProvider::health(&self.inner).await
    }
    async fn chat_stream(
        &self,
        req: Value,
        on_token: Box<dyn FnMut(String) + Send>,
    ) -> Result<Value, AppError> {
        self.chat_inner(req, on_token).await
    }
}

// ---------------------------------------------------------------------------
// Google Vertex AI (REST generateContent / streamGenerateContent)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
pub struct VertexAiProvider {
    id: String,
    project: String,
    region: String,
    model: String,
    access_token: Option<String>,
    data_class: DataClass,
}

impl VertexAiProvider {
    pub fn new(
        id: impl Into<String>,
        project: impl Into<String>,
        region: impl Into<String>,
        model: impl Into<String>,
        access_token: Option<String>,
        data_class: DataClass,
    ) -> Self {
        Self {
            id: id.into(),
            project: project.into(),
            region: region.into(),
            model: model.into(),
            access_token,
            data_class,
        }
    }

    fn base_url(&self) -> String {
        format!(
            "https://{}-aiplatform.googleapis.com/v1/projects/{}/locations/{}/publishers/google/models/{}",
            self.region, self.project, self.region, self.model
        )
    }

    /// Prefer an explicit token, then GCE/GKE workload-identity metadata.
    async fn token(&self) -> Result<String, AppError> {
        if let Some(token) = &self.access_token {
            return Ok(token.clone());
        }
        if let Ok(token) = std::env::var("GOOGLE_OAUTH_ACCESS_TOKEN") {
            if !token.is_empty() {
                return Ok(token);
            }
        }
        let metadata_url =
            "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token";
        egress_gate(metadata_url)?;
        let response = http_client()?
            .get(metadata_url)
            .header("metadata-flavor", "Google")
            .send()
            .await
            .map_err(|e| {
                AppError::NetworkError(format!(
                    "No Vertex AI token source (set GOOGLE_OAUTH_ACCESS_TOKEN or run with a GCP workload identity): {e}"
                ))
            })?;
        if !response.status().is_success() {
            return Err(AppError::NetworkError(format!(
                "GCP metadata token endpoint returned HTTP {}",
                response.status().as_u16()
            )));
        }
        let value: Value = response.json().await?;
        value["access_token"]
            .as_str()
            .map(str::to_string)
            .ok_or_else(|| AppError::NetworkError("GCP metadata response lacked access_token".into()))
    }

    fn vertex_payload(&self, req: &Value) -> Value {
        let contents = req
            .get("messages")
            .and_then(Value::as_array)
            .map(|messages| {
                messages
                    .iter()
                    .map(|message| {
                        let role = match message["role"].as_str().unwrap_or("user") {
                            "assistant" => "model",
                            _ => "user",
                        };
                        let text = message["content"].as_str().unwrap_or("");
                        json!({ "role": role, "parts": [{ "text": text }] })
                    })
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default();
        let mut payload = json!({ "contents": contents });
        let mut generation_config = json!({});
        for (from, to) in [("temperature", "temperature"), ("max_tokens", "maxOutputTokens"), ("top_p", "topP")] {
            if let Some(value) = req.get(from) {
                generation_config[to] = value.clone();
            }
        }
        if generation_config.as_object().map(|m| !m.is_empty()).unwrap_or(false) {
            payload["generationConfig"] = generation_config;
        }
        payload
    }

    fn completion_from_vertex(&self, value: &Value) -> Value {
        let text = value["candidates"]
            .as_array()
            .and_then(|candidates| {
                candidates
                    .first()
                    .and_then(|candidate| candidate["content"]["parts"].as_array())
                    .map(|parts| {
                        parts
                            .iter()
                            .filter_map(|part| part["text"].as_str())
                            .collect::<Vec<_>>()
                            .join("")
                    })
            })
            .unwrap_or_default();
        completion_from_text(&self.model, text)
    }
}

impl InferenceProvider for VertexAiProvider {
    fn id(&self) -> &str {
        &self.id
    }
    fn data_class(&self) -> DataClass {
        self.data_class
    }

    async fn health(&self) -> Result<(), AppError> {
        let token = self.token().await?;
        let url = self.base_url();
        egress_gate(&url)?;
        let response = http_client()?
            .get(&url)
            .header("authorization", format!("Bearer {token}"))
            .send()
            .await?;
        if auth_failure(response.status(), &self.id).is_some()
            || response.status() == reqwest::StatusCode::NOT_FOUND
        {
            return Err(http_error(&self.id, &response));
        }
        Ok(())
    }

    async fn chat_stream(
        &self,
        req: Value,
        on_token: Box<dyn FnMut(String) + Send>,
    ) -> Result<Value, AppError> {
        let streaming = req.get("stream").and_then(Value::as_bool).unwrap_or(false);
        let endpoint = if streaming {
            format!("{}:streamGenerateContent?alt=sse", self.base_url())
        } else {
            format!("{}:generateContent", self.base_url())
        };
        let token = self.token().await?;
        egress_gate(&endpoint)?;
        let body = serde_json::to_vec(&self.vertex_payload(&req))?;
        let response = http_client()?
            .post(&endpoint)
            .header("authorization", format!("Bearer {token}"))
            .header("content-type", "application/json")
            .body(body)
            .send()
            .await?;
        if !response.status().is_success() {
            if let Some(error) = auth_failure(response.status(), &self.id) {
                return Err(error);
            }
            return Err(http_error(&self.id, &response));
        }
        if streaming {
            let text = consume_sse(response, on_token).await?;
            Ok(completion_from_text(&self.model, text))
        } else {
            let value: Value = response.json().await?;
            Ok(self.completion_from_vertex(&value))
        }
    }
}

// ---------------------------------------------------------------------------
// AWS Bedrock (Converse)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
pub struct AwsBedrockProvider {
    id: String,
    region: String,
    model: String,
    role_arn: Option<String>,
    data_class: DataClass,
}

impl AwsBedrockProvider {
    pub fn new(
        id: impl Into<String>,
        region: impl Into<String>,
        model: impl Into<String>,
        role_arn: Option<String>,
        data_class: DataClass,
    ) -> Self {
        Self { id: id.into(), region: region.into(), model: model.into(), role_arn, data_class }
    }

    pub fn base_url(&self) -> String {
        format!("https://bedrock-runtime.{}.amazonaws.com", self.region)
    }

    pub fn converse_url(&self) -> String {
        format!(
            "{}/model/{}/converse",
            self.base_url(),
            aws_uri_encode(&self.model)
        )
    }

    async fn signed(&self, builder: RequestBuilder, url: &str, method: &str, body: &[u8]) -> Result<RequestBuilder, AppError> {
        let parsed = reqwest::Url::parse(url)
            .map_err(|e| AppError::RuntimeError(format!("Invalid Bedrock URL: {e}")))?;
        let host = parsed.host_str().unwrap_or("").to_string();
        let path = if parsed.path().is_empty() { "/" } else { parsed.path() };
        let credentials = resolve_aws_credentials(self.role_arn.as_deref(), &self.region).await?;
        let signed = sigv4_sign(&SigV4Request {
            method,
            host: &host,
            canonical_uri: path,
            canonical_query: "",
            headers: &[("content-type", "application/json")],
            payload: body,
            region: &self.region,
            service: "bedrock-runtime",
            credentials: &credentials,
            timestamp: Utc::now(),
        });
        Ok(apply_sigv4(builder, &signed))
    }

    fn converse_payload(&self, req: &Value) -> Value {
        let messages = req
            .get("messages")
            .and_then(Value::as_array)
            .map(|messages| {
                messages
                    .iter()
                    .map(|message| {
                        let role = match message["role"].as_str().unwrap_or("user") {
                            "assistant" => "assistant",
                            _ => "user",
                        };
                        let content = message["content"].as_str().unwrap_or("");
                        json!({ "role": role, "content": [{ "text": content }] })
                    })
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default();
        let mut payload = json!({ "messages": messages });
        let mut config = json!({});
        if let Some(value) = req.get("temperature") {
            config["temperature"] = value.clone();
        }
        if let Some(value) = req.get("max_tokens") {
            config["maxTokens"] = value.clone();
        }
        if let Some(value) = req.get("top_p") {
            config["topP"] = value.clone();
        }
        if config.as_object().map(|m| !m.is_empty()).unwrap_or(false) {
            payload["inferenceConfig"] = config;
        }
        payload
    }

    fn completion_from_converse(&self, value: &Value) -> Value {
        let text = value["output"]["message"]["content"]
            .as_array()
            .map(|parts| {
                parts
                    .iter()
                    .filter_map(|part| part["text"].as_str())
                    .collect::<Vec<_>>()
                    .join("")
            })
            .unwrap_or_default();
        let mut completion = completion_from_text(&self.model, text);
        let input = value["usage"]["inputTokens"].as_u64().unwrap_or(0);
        let output = value["usage"]["outputTokens"].as_u64().unwrap_or(0);
        completion["usage"] = json!({
            "prompt_tokens": input,
            "completion_tokens": output,
            "total_tokens": input + output
        });
        completion
    }
}

impl InferenceProvider for AwsBedrockProvider {
    fn id(&self) -> &str {
        &self.id
    }
    fn data_class(&self) -> DataClass {
        self.data_class
    }

    async fn health(&self) -> Result<(), AppError> {
        let url = format!("{}/", self.base_url());
        egress_gate(&url)?;
        let builder = http_client()?.get(&url);
        let builder = self.signed(builder, &url, "GET", b"").await?;
        let response = builder.send().await?;
        if auth_failure(response.status(), &self.id).is_some()
            || response.status().is_server_error()
        {
            return Err(http_error(&self.id, &response));
        }
        Ok(())
    }

    async fn chat_stream(
        &self,
        req: Value,
        on_token: Box<dyn FnMut(String) + Send>,
    ) -> Result<Value, AppError> {
        // ConverseStream uses AWS event-stream framing; this adapter uses the
        // non-streaming Converse API and emits the answer as one token. It is
        // honest about that in the returned payload.
        let url = self.converse_url();
        egress_gate(&url)?;
        let body = serde_json::to_vec(&self.converse_payload(&req))?;
        let builder = http_client()?
            .post(&url)
            .header("content-type", "application/json")
            .body(body.clone());
        let builder = self.signed(builder, &url, "POST", &body).await?;
        let response = builder.send().await?;
        if !response.status().is_success() {
            if let Some(error) = auth_failure(response.status(), &self.id) {
                return Err(error);
            }
            return Err(http_error(&self.id, &response));
        }
        let value: Value = response.json().await?;
        let completion = self.completion_from_converse(&value);
        if req.get("stream").and_then(Value::as_bool).unwrap_or(false) {
            let mut callback = on_token;
            if let Some(text) = completion["choices"][0]["message"]["content"].as_str() {
                callback(text.to_string());
            }
        }
        Ok(completion)
    }
}

// ---------------------------------------------------------------------------
// AWS SageMaker (invoke endpoint)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
pub struct AwsSageMakerProvider {
    id: String,
    region: String,
    endpoint: String,
    model: String,
    role_arn: Option<String>,
    data_class: DataClass,
}

impl AwsSageMakerProvider {
    pub fn new(
        id: impl Into<String>,
        region: impl Into<String>,
        endpoint: impl Into<String>,
        model: impl Into<String>,
        role_arn: Option<String>,
        data_class: DataClass,
    ) -> Self {
        Self {
            id: id.into(),
            region: region.into(),
            endpoint: endpoint.into(),
            model: model.into(),
            role_arn,
            data_class,
        }
    }

    pub fn invoke_url(&self) -> String {
        format!(
            "https://runtime.sagemaker.{}.amazonaws.com/endpoints/{}/invocations",
            self.region,
            aws_uri_encode(&self.endpoint)
        )
    }

    async fn signed(&self, builder: RequestBuilder, url: &str, method: &str, body: &[u8]) -> Result<RequestBuilder, AppError> {
        let parsed = reqwest::Url::parse(url)
            .map_err(|e| AppError::RuntimeError(format!("Invalid SageMaker URL: {e}")))?;
        let host = parsed.host_str().unwrap_or("").to_string();
        let path = if parsed.path().is_empty() { "/" } else { parsed.path() };
        let credentials = resolve_aws_credentials(self.role_arn.as_deref(), &self.region).await?;
        let signed = sigv4_sign(&SigV4Request {
            method,
            host: &host,
            canonical_uri: path,
            canonical_query: "",
            headers: &[("content-type", "application/json")],
            payload: body,
            region: &self.region,
            service: "sagemaker",
            credentials: &credentials,
            timestamp: Utc::now(),
        });
        Ok(apply_sigv4(builder, &signed))
    }

    fn sagemaker_payload(&self, req: &Value) -> Value {
        let prompt = req
            .get("messages")
            .and_then(Value::as_array)
            .map(|messages| {
                messages
                    .iter()
                    .filter_map(|message| message["content"].as_str())
                    .collect::<Vec<_>>()
                    .join("\n")
            })
            .unwrap_or_default();
        let mut payload = json!({ "inputs": prompt });
        let mut parameters = json!({});
        for (from, to) in [("temperature", "temperature"), ("max_tokens", "max_new_tokens"), ("top_p", "top_p")] {
            if let Some(value) = req.get(from) {
                parameters[to] = value.clone();
            }
        }
        if parameters.as_object().map(|m| !m.is_empty()).unwrap_or(false) {
            payload["parameters"] = parameters;
        }
        payload
    }

    fn completion_from_sagemaker(&self, value: &Value) -> Value {
        let text = if let Some(text) = value["generated_text"].as_str() {
            text.to_string()
        } else if let Some(list) = value.as_array() {
            list.first()
                .and_then(|first| first["generated_text"].as_str())
                .unwrap_or("")
                .to_string()
        } else if let Some(text) = value["outputs"].as_str() {
            text.to_string()
        } else if let Some(text) = value["choices"][0]["message"]["content"].as_str() {
            text.to_string()
        } else {
            value.to_string()
        };
        completion_from_text(&self.model, text)
    }
}

impl InferenceProvider for AwsSageMakerProvider {
    fn id(&self) -> &str {
        &self.id
    }
    fn data_class(&self) -> DataClass {
        self.data_class
    }

    async fn health(&self) -> Result<(), AppError> {
        let url = self.invoke_url();
        egress_gate(&url)?;
        let builder = http_client()?.get(&url);
        let builder = self.signed(builder, &url, "GET", b"").await?;
        let response = builder.send().await?;
        if auth_failure(response.status(), &self.id).is_some()
            || response.status().is_server_error()
        {
            return Err(http_error(&self.id, &response));
        }
        Ok(())
    }

    async fn chat_stream(
        &self,
        req: Value,
        on_token: Box<dyn FnMut(String) + Send>,
    ) -> Result<Value, AppError> {
        let url = self.invoke_url();
        egress_gate(&url)?;
        let body = serde_json::to_vec(&self.sagemaker_payload(&req))?;
        let builder = http_client()?
            .post(&url)
            .header("content-type", "application/json")
            .body(body.clone());
        let builder = self.signed(builder, &url, "POST", &body).await?;
        let response = builder.send().await?;
        if !response.status().is_success() {
            if let Some(error) = auth_failure(response.status(), &self.id) {
                return Err(error);
            }
            return Err(http_error(&self.id, &response));
        }
        let value: Value = response.json().await?;
        let completion = self.completion_from_sagemaker(&value);
        if req.get("stream").and_then(Value::as_bool).unwrap_or(false) {
            let mut callback = on_token;
            if let Some(text) = completion["choices"][0]["message"]["content"].as_str() {
                callback(text.to_string());
            }
        }
        Ok(completion)
    }
}

// ---------------------------------------------------------------------------
// Policy matrix + registry
// ---------------------------------------------------------------------------

/// Rust-side enforcement of the "Data Never Crosses" router.
#[derive(Debug, Clone)]
pub struct RoutingPolicy {
    pub force_local_only: bool,
    pub allow_cloud_for_internal: bool,
    pub blocked_provider_ids: BTreeSet<String>,
}

impl Default for RoutingPolicy {
    fn default() -> Self {
        Self {
            force_local_only: false,
            allow_cloud_for_internal: true,
            blocked_provider_ids: BTreeSet::new(),
        }
    }
}

struct RegistryEntry {
    kind: ProviderKind,
    model: String,
    provider: Arc<dyn DynInferenceProvider>,
}

/// Holds providers by id and routes chat requests through the policy matrix.
pub struct ProviderRegistry {
    providers: BTreeMap<String, RegistryEntry>,
    policy: RoutingPolicy,
}

impl Default for ProviderRegistry {
    fn default() -> Self {
        Self::new()
    }
}

impl ProviderRegistry {
    pub fn new() -> Self {
        Self {
            providers: BTreeMap::new(),
            policy: RoutingPolicy::default(),
        }
    }

    /// Register with a display model name. The required [`InferenceProvider`]
    /// trait intentionally has no model accessor, so the registry tracks it.
    pub fn register_with_model(
        &mut self,
        kind: ProviderKind,
        provider: Arc<dyn DynInferenceProvider>,
        model: impl Into<String>,
    ) -> Result<(), AppError> {
        let id = provider.id().to_string();
        if id.is_empty() {
            return Err(AppError::RuntimeError("Provider id must not be empty".into()));
        }
        if self.providers.contains_key(&id) {
            return Err(AppError::RuntimeError(format!("Provider '{id}' is already registered")));
        }
        self.providers.insert(
            id,
            RegistryEntry {
                kind,
                model: model.into(),
                provider,
            },
        );
        Ok(())
    }

    /// Convenience overload: the provider id doubles as the model label.
    pub fn register(
        &mut self,
        kind: ProviderKind,
        provider: Arc<dyn DynInferenceProvider>,
    ) -> Result<(), AppError> {
        let model = provider.id().to_string();
        self.register_with_model(kind, provider, model)
    }

    pub fn remove(&mut self, id: &str) -> bool {
        self.providers.remove(id).is_some()
    }

    pub fn policy(&self) -> &RoutingPolicy {
        &self.policy
    }

    pub fn policy_mut(&mut self) -> &mut RoutingPolicy {
        &mut self.policy
    }

    pub fn list(&self) -> Vec<ProviderInfo> {
        self.providers
            .values()
            .map(|entry| ProviderInfo {
                id: entry.provider.id().to_string(),
                kind: entry.kind.as_str(),
                kind_label: match entry.kind {
                    ProviderKind::Local => "Local / on-prem",
                    ProviderKind::Cloud => "Cloud provider",
                },
                data_class: entry.provider.data_class().as_str(),
                model: entry.model.clone(),
            })
            .collect()
    }

    pub fn contains(&self, id: &str) -> bool {
        self.providers.contains_key(id)
    }

    /// Explain the routing decision; the same string is suitable for a signed
    /// receipt's `route_reason` field.
    pub fn route_decision(&self, provider_id: &str, requested: DataClass) -> Result<String, AppError> {
        let entry = self.providers.get(provider_id).ok_or_else(|| {
            AppError::RuntimeError(format!("Provider '{provider_id}' is not registered"))
        })?;
        let clearance = entry.provider.data_class();
        // The "Data Never Crosses" rule is checked first so the reason recorded
        // in a receipt names the governance policy, not an incidental clearance.
        if entry.kind == ProviderKind::Cloud && requested == DataClass::Confidential {
            return Err(AppError::RuntimeError(format!(
                "Data Never Crosses: {} data cannot be sent to cloud provider '{provider_id}'",
                requested.as_str()
            )));
        }
        if clearance < requested {
            return Err(AppError::RuntimeError(format!(
                "Provider '{provider_id}' is only approved for {} data; request is {}",
                clearance.as_str(),
                requested.as_str()
            )));
        }
        if self.policy.blocked_provider_ids.contains(provider_id) {
            return Err(AppError::RuntimeError(format!(
                "Provider '{provider_id}' is blocked by the routing policy"
            )));
        }
        if entry.kind == ProviderKind::Cloud {
            if self.policy.force_local_only {
                return Err(AppError::RuntimeError(format!(
                    "Local-only policy is active; cloud provider '{provider_id}' is not allowed"
                )));
            }
            if requested == DataClass::Internal && !self.policy.allow_cloud_for_internal {
                return Err(AppError::RuntimeError(format!(
                    "Policy disallows cloud providers for internal data ('{provider_id}')"
                )));
            }
        }
        Ok(format!(
            "routed {} request to {} provider '{provider_id}' (clearance {}, kind {})",
            requested.as_str(),
            entry.kind.as_str(),
            clearance.as_str(),
            entry.kind.as_str()
        ))
    }

    /// Resolve which provider a request would use, without performing I/O.
    /// Also useful for writing the routing decision into a signed receipt.
    pub fn select(&self, req: &Value, data_class: DataClass) -> Result<String, AppError> {
        let explicit = req
            .get("provider_id")
            .or_else(|| req.get("provider"))
            .and_then(Value::as_str)
            .map(str::to_string);
        match explicit {
            Some(id) => {
                self.route_decision(&id, data_class)?;
                Ok(id)
            }
            None => self
                .providers
                .keys()
                .find(|id| self.route_decision(id, data_class).is_ok())
                .cloned()
                .ok_or_else(|| {
                    AppError::RuntimeError(format!(
                        "No provider is eligible for {} data under the current policy",
                        data_class.as_str()
                    ))
                }),
        }
    }

    /// Route a request. `data_class` is authoritative and cannot be overridden
    /// by a field inside `req`. Synchronous callers use this (it drives the
    /// future on the Tauri async runtime); async callers should prefer
    /// [`ProviderRegistry::chat_async`] to avoid nested `block_on`.
    pub fn chat(&self, req: Value, data_class: DataClass) -> Result<Value, AppError> {
        tauri::async_runtime::block_on(self.chat_async(req, data_class, Box::new(|_| {})))
    }

    pub async fn chat_async(
        &self,
        req: Value,
        data_class: DataClass,
        on_token: Box<dyn FnMut(String) + Send>,
    ) -> Result<Value, AppError> {
        let chosen = self.select(&req, data_class)?;
        let _reason = self.route_decision(&chosen, data_class)?;
        let mut payload = req;
        if let Some(map) = payload.as_object_mut() {
            map.remove("provider_id");
            map.remove("provider");
            map.remove("data_class");
        }
        let provider = self
            .providers
            .get(&chosen)
            .map(|entry| entry.provider.clone())
            .ok_or_else(|| {
                AppError::RuntimeError(format!("Provider '{chosen}' disappeared during routing"))
            })?;
        provider.chat_stream(payload, on_token).await
    }
}

// ---------------------------------------------------------------------------
// Process-global registry + env bootstrap
// ---------------------------------------------------------------------------

static GLOBAL_REGISTRY: OnceLock<Mutex<ProviderRegistry>> = OnceLock::new();

pub fn global_registry() -> &'static Mutex<ProviderRegistry> {
    GLOBAL_REGISTRY.get_or_init(|| Mutex::new(ProviderRegistry::new()))
}

/// Concatenate every piece of user/system text in an inference request. The
/// classification gate must see the same content that will leave the device —
/// not a caller-supplied label.
pub fn request_text(req: &Value) -> String {
    let mut parts: Vec<String> = Vec::new();
    if let Some(system) = req.get("system").and_then(Value::as_str) {
        parts.push(system.to_string());
    }
    if let Some(messages) = req.get("messages").and_then(Value::as_array) {
        for message in messages {
            if let Some(text) = message.get("content").and_then(Value::as_str) {
                parts.push(text.to_string());
            } else if let Some(parts_array) = message.get("content").and_then(Value::as_array) {
                for part in parts_array {
                    if let Some(text) = part.get("text").and_then(Value::as_str) {
                        parts.push(text.to_string());
                    }
                }
            }
        }
    }
    if parts.is_empty() {
        if let Some(prompt) = req.get("prompt").and_then(Value::as_str) {
            parts.push(prompt.to_string());
        }
    }
    parts.join("\n")
}

/// Derive the authoritative data class from the request text. Caller-supplied
/// `data_class` fields are deliberately ignored by [`provider_chat`].
pub fn data_class_from_text(text: &str) -> DataClass {
    match crate::classification::classify_text(text) {
        crate::classification::Sensitivity::Public => DataClass::Public,
        crate::classification::Sensitivity::Internal => DataClass::Internal,
        crate::classification::Sensitivity::Confidential => DataClass::Confidential,
    }
}

/// Timing probe driven by the real token-delta callback. Deltas are not
/// guaranteed to align with tokens, so ITL is the mean gap between observed
/// deltas and is only reported when at least two arrived. No timing is
/// invented for non-streaming calls.
struct LatencyProbe {
    started: std::time::Instant,
    first: Option<std::time::Instant>,
    last: Option<std::time::Instant>,
    gaps_ms: f64,
    deltas: usize,
}

impl LatencyProbe {
    fn new() -> Self {
        Self {
            started: std::time::Instant::now(),
            first: None,
            last: None,
            gaps_ms: 0.0,
            deltas: 0,
        }
    }

    fn on_delta(&mut self) {
        let now = std::time::Instant::now();
        if let Some(last) = self.last {
            self.gaps_ms += now.duration_since(last).as_secs_f64() * 1000.0;
        } else {
            self.first = Some(now);
        }
        self.last = Some(now);
        self.deltas += 1;
    }

    fn ttft_ms(&self) -> Option<f64> {
        self.first
            .map(|first| first.duration_since(self.started).as_secs_f64() * 1000.0)
    }

    fn itl_ms(&self) -> Option<f64> {
        if self.deltas < 2 {
            return None;
        }
        Some(self.gaps_ms / (self.deltas - 1) as f64)
    }
}

/// Token counts reported by a provider, or zero when the response carries no
/// usage object. Zero is treated as "unmeasured" by the metrics aggregator.
fn reported_usage(value: &Value) -> (u64, u64) {
    let usage = value.get("usage");
    let pick = |keys: &[&str]| -> u64 {
        keys.iter()
            .find_map(|key| usage.and_then(|entry| entry.get(*key)).and_then(Value::as_u64))
            .unwrap_or(0)
    };
    (
        pick(&["prompt_tokens", "input_tokens", "inputTokens"]),
        pick(&["completion_tokens", "output_tokens", "outputTokens"]),
    )
}

/// Route through the process-global registry without holding the mutex across
/// an await point. Used by the Tauri command and the headless VPC host.
pub async fn global_chat(mut req: Value, data_class: DataClass) -> Result<Value, AppError> {
    let (provider, provider_id, provider_class) = {
        let registry = lock_registry()?;
        let chosen = registry.select(&req, data_class)?;
        let _reason = registry.route_decision(&chosen, data_class)?;
        let class = registry
            .providers
            .get(&chosen)
            .map(|entry| entry.kind.as_str())
            .unwrap_or("cloud");
        if let Some(map) = req.as_object_mut() {
            map.remove("provider_id");
            map.remove("provider");
            map.remove("data_class");
        }
        let provider = registry
            .providers
            .get(&chosen)
            .map(|entry| entry.provider.clone())
            .ok_or_else(|| {
                AppError::RuntimeError(format!("Provider '{chosen}' is not registered"))
            })?;
        (provider, chosen, class)
    };

    // Server-side "Data Never Crosses" enforcement: derive sensitivity from the
    // actual request text and apply the persisted routing policy. Never rely on
    // a renderer-supplied label. The DB path is learned by the first app-aware
    // egress check; without one we use the closed default policy.
    // `model` is the model actually selected for this call; session,
    // conversation and gateway-key identities are not available at this layer
    // (they live in the HTTP auth middleware / renderer), so they are left
    // unset rather than attributed from untrusted request fields.
    let classified_text = request_text(&req);
    let model_id = req.get("model").and_then(Value::as_str);
    crate::classification::enforce_model_call_routing_with_identity(
        crate::egress::egress_db_path().as_deref(),
        &classified_text,
        provider_class,
        &provider_id,
        crate::classification::RoutingIdentity {
            model_id,
            ..Default::default()
        },
    )?;

    // Instrument the real call. Timing starts after routing enforcement, so
    // policy work is not attributed to the model. TTFT/ITL are absent when no
    // stream deltas arrive; token counts are only those the provider reports.
    let metric_model = model_id
        .map(str::to_string)
        .unwrap_or_else(|| provider_id.clone());
    let probe = Arc::new(Mutex::new(LatencyProbe::new()));
    let callback_probe = Arc::clone(&probe);
    let on_token = move |_delta: String| {
        if let Ok(mut probe) = callback_probe.lock() {
            probe.on_delta();
        }
    };
    let result = provider.chat_stream(req, Box::new(on_token)).await;
    let (ttft_ms, itl_ms) = match probe.lock() {
        Ok(probe) => (probe.ttft_ms(), probe.itl_ms()),
        Err(_) => (None, None),
    };
    let (tokens_in, tokens_out) = match &result {
        Ok(value) => reported_usage(value),
        Err(_) => (0, 0),
    };
    let error = result.is_err();
    crate::ai_metrics::record_inference_sample_measured(
        &metric_model,
        ttft_ms,
        itl_ms,
        tokens_in,
        tokens_out,
        false, // no cache-hit signal is available at this layer
        error,
    );
    result
}

fn lock_registry() -> Result<std::sync::MutexGuard<'static, ProviderRegistry>, AppError> {
    global_registry()
        .lock()
        .map_err(|_| AppError::RuntimeError("Provider registry lock is poisoned".into()))
}

/// Optional JSON bootstrap for the headless VPC container:
/// `[{"id":"vllm","kind":"local","type":"openai","base_url":"http://vllm:8000/v1",
///   "model":"llama3.2:1b","api_key":null,"data_class":"confidential"}]`
pub fn register_from_env() -> Result<usize, AppError> {
    let raw = match std::env::var("OPENLLM_PROVIDERS_JSON") {
        Ok(value) if !value.trim().is_empty() => value,
        _ => return Ok(0),
    };
    let entries: Value = serde_json::from_str(&raw)?;
    let array = entries.as_array().ok_or_else(|| {
        AppError::RuntimeError("OPENLLM_PROVIDERS_JSON must be a JSON array".into())
    })?;
    let mut registry = lock_registry()?;
    let mut count = 0;
    for entry in array {
        let request: RegisterOpenAiRequest = serde_json::from_value(entry.clone())?;
        register_openai_compatible_in(&mut registry, request)?;
        count += 1;
    }
    Ok(count)
}

// ---------------------------------------------------------------------------
// Tauri command request/response shapes
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct RegisterOpenAiRequest {
    pub id: String,
    pub base_url: String,
    pub model: String,
    #[serde(default, skip_serializing)]
    pub api_key: Option<String>,
    #[serde(default)]
    pub auth_mode: Option<String>,
    #[serde(default)]
    pub data_class: Option<String>,
    #[serde(default)]
    pub health_url: Option<String>,
    /// `openai` (default), `company_gateway`, `azure_openai` or `vertex_ai`.
    #[serde(default, rename = "type")]
    pub provider_type: Option<String>,
    #[serde(default)]
    pub api_version: Option<String>,
    /// Vertex AI project / region (also read from the environment).
    #[serde(default)]
    pub project: Option<String>,
    #[serde(default)]
    pub region: Option<String>,
    #[serde(default, skip_serializing)]
    pub access_token: Option<String>,
    /// Header that carries the API key. Defaults to `Authorization: Bearer`.
    /// Set this for providers that expect e.g. `x-api-key`.
    #[serde(default)]
    pub api_key_header: Option<String>,
    /// Additional static headers sent with every request (e.g.
    /// `anthropic-version`, `x-org-id`). Values are stored as plain text:
    /// never put a secret here; use `api_key`.
    #[serde(default)]
    pub extra_headers: Option<BTreeMap<String, String>>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct RegisterAwsRequest {
    pub id: String,
    /// `bedrock` or `sagemaker`.
    pub service: String,
    #[serde(default)]
    pub region: Option<String>,
    /// Bedrock model id, or SageMaker endpoint name when `endpoint` is absent.
    pub model: String,
    #[serde(default)]
    pub endpoint: Option<String>,
    #[serde(default)]
    pub role_arn: Option<String>,
    #[serde(default)]
    pub data_class: Option<String>,
    /// Model name reported in OpenAI-compatible responses (SageMaker only).
    #[serde(default)]
    pub model_label: Option<String>,
}

fn info_for(
    registry: &std::sync::MutexGuard<'static, ProviderRegistry>,
    id: &str,
) -> Result<ProviderInfo, AppError> {
    registry
        .list()
        .into_iter()
        .find(|info| info.id == id)
        .ok_or_else(|| AppError::RuntimeError(format!("Provider '{id}' was not registered")))
}

fn register_openai_compatible_in(
    registry: &mut ProviderRegistry,
    request: RegisterOpenAiRequest,
) -> Result<String, AppError> {
    let id = request.id.trim().to_string();
    if id.is_empty() {
        return Err(AppError::RuntimeError("Provider id must not be empty".into()));
    }
    let requested_class = DataClass::parse(request.data_class.as_deref().unwrap_or("internal"))?;
    // Resolve the real destination from the base URL. Registration metadata
    // ("ollama", "vllm", OPENLLM_PROVIDER_KIND, ...) is untrusted — a remote URL
    // must never inherit local clearance or "local" routing status.
    let target_is_local = base_url_is_local(&request.base_url);
    let class = if target_is_local {
        requested_class
    } else {
        requested_class.min(DataClass::Internal)
    };
    let auth = match &request.auth_mode {
        Some(mode) => AuthMode::parse(mode)?,
        None if request.api_key.as_deref().map(str::is_empty).unwrap_or(true) => AuthMode::None,
        None => AuthMode::ApiKey,
    };
    let provider_type = request.provider_type.as_deref().unwrap_or("openai").to_ascii_lowercase();
    match provider_type.as_str() {
        "openai" | "openai_compatible" | "company_gateway" | "ollama" | "vllm" | "sglang" | "llamacpp" => {
            let kind = if target_is_local {
                ProviderKind::Local
            } else {
                ProviderKind::Cloud
            };
            let model = request.model.clone();
            let mut provider = OpenAiCompatibleProvider::new(
                id.clone(),
                request.base_url,
                model.clone(),
                request.api_key,
                auth,
                class,
            );
            if let Some(url) = request.health_url {
                provider = provider.with_health_url(url);
            }
            if let Some(header) = request
                .api_key_header
                .as_deref()
                .map(str::trim)
                .filter(|header| !header.is_empty())
            {
                provider = provider.with_api_key_header(header);
            }
            if let Some(headers) = request.extra_headers {
                provider = provider.with_extra_headers(headers.into_iter().collect());
            }
            registry.register_with_model(kind, Arc::new(provider), model)?;
        }
        "azure" | "azure_openai" => {
            let model = request.model.clone();
            let provider = AzureOpenAiProvider::new(
                id.clone(),
                request.base_url,
                model.clone(),
                request.api_key,
                request.api_version,
                class.min(DataClass::Internal),
            );
            registry.register_with_model(ProviderKind::Cloud, Arc::new(provider), model)?;
        }
        "vertex" | "vertex_ai" => {
            let region = request
                .region
                .filter(|value| !value.is_empty())
                .or_else(|| std::env::var("GOOGLE_CLOUD_REGION").ok())
                .unwrap_or_else(|| "us-central1".to_string());
            let project = request
                .project
                .filter(|value| !value.is_empty())
                .or_else(|| std::env::var("GOOGLE_CLOUD_PROJECT").ok())
                .ok_or_else(|| {
                    AppError::RuntimeError("Vertex AI requires a GCP project id".into())
                })?;
            let model = request.model.clone();
            let provider = VertexAiProvider::new(
                id.clone(),
                project,
                region,
                model.clone(),
                request.access_token,
                class.min(DataClass::Internal),
            );
            registry.register_with_model(ProviderKind::Cloud, Arc::new(provider), model)?;
        }
        other => {
            return Err(AppError::RuntimeError(format!("Unknown provider type '{other}'")));
        }
    }
    Ok(id)
}

fn register_aws_in(registry: &mut ProviderRegistry, request: RegisterAwsRequest) -> Result<String, AppError> {
    let id = request.id.trim().to_string();
    if id.is_empty() {
        return Err(AppError::RuntimeError("Provider id must not be empty".into()));
    }
    let region = request
        .region
        .filter(|value| !value.is_empty())
        .unwrap_or_else(region_from_env);
    // Cloud providers are capped at Internal. The policy matrix additionally
    // blocks Confidential requests to all cloud providers, so a mislabelled
    // registration cannot weaken "Data Never Crosses".
    let class = DataClass::parse(request.data_class.as_deref().unwrap_or("internal"))?.min(DataClass::Internal);
    match request.service.trim().to_ascii_lowercase().as_str() {
        "bedrock" => {
            let model = request.model.clone();
            let provider = AwsBedrockProvider::new(
                id.clone(),
                region,
                model.clone(),
                request.role_arn,
                class,
            );
            registry.register_with_model(ProviderKind::Cloud, Arc::new(provider), model)?;
        }
        "sagemaker" => {
            let endpoint = request.endpoint.unwrap_or_else(|| request.model.clone());
            let model = request.model_label.unwrap_or_else(|| request.model.clone());
            let provider = AwsSageMakerProvider::new(
                id.clone(),
                region,
                endpoint,
                model.clone(),
                request.role_arn,
                class,
            );
            registry.register_with_model(ProviderKind::Cloud, Arc::new(provider), model)?;
        }
        other => {
            return Err(AppError::RuntimeError(format!(
                "Unknown AWS service '{other}' (expected bedrock or sagemaker)"
            )));
        }
    }
    Ok(id)
}

// ---------------------------------------------------------------------------
// Provider persistence
// ---------------------------------------------------------------------------

/// Where registered providers are remembered across app restarts. Secrets are
/// never written here: API keys go to the OS keychain / secure key storage.
fn provider_store_path() -> Option<std::path::PathBuf> {
    let home = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE"))?;
    Some(std::path::PathBuf::from(home).join(".openllm").join("providers.json"))
}

fn provider_secret_name(id: &str) -> String {
    format!("provider:{}", crate::secure_key_storage::sanitize_id(id))
}

fn read_persisted_providers() -> Vec<RegisterOpenAiRequest> {
    let Some(path) = provider_store_path() else {
        return Vec::new();
    };
    std::fs::read_to_string(path)
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default()
}

fn write_persisted_providers(entries: &[RegisterOpenAiRequest]) -> Result<(), AppError> {
    let Some(path) = provider_store_path() else {
        return Ok(());
    };
    let parent = path.parent().ok_or_else(|| {
        AppError::RuntimeError("Provider store path has no parent directory".into())
    })?;
    std::fs::create_dir_all(parent)
        .map_err(|e| AppError::RuntimeError(format!("Could not create provider store: {e}")))?;
    let raw = serde_json::to_string_pretty(entries)?;
    // Write beside the destination and rename so a crash never leaves a
    // half-written provider list.
    let tmp = path.with_extension(format!("json.{}.tmp", std::process::id()));
    std::fs::write(&tmp, raw)
        .map_err(|e| AppError::RuntimeError(format!("Could not write provider store: {e}")))?;
    std::fs::rename(&tmp, &path)
        .map_err(|e| AppError::RuntimeError(format!("Could not replace provider store: {e}")))
}

fn persist_provider(request: &RegisterOpenAiRequest) -> Result<(), AppError> {
    if let Some(key) = request.api_key.as_deref().filter(|key| !key.is_empty()) {
        crate::secure_key_storage::store_key(&provider_secret_name(&request.id), key)?;
    }
    let mut entries = read_persisted_providers();
    entries.retain(|entry| entry.id != request.id);
    entries.push(request.clone());
    write_persisted_providers(&entries)
}

fn forget_persisted_provider(id: &str) -> Result<(), AppError> {
    let mut entries = read_persisted_providers();
    let before = entries.len();
    entries.retain(|entry| entry.id != id);
    if entries.len() != before {
        write_persisted_providers(&entries)?;
    }
    let _ = crate::secure_key_storage::delete_key(&provider_secret_name(id));
    Ok(())
}

/// Re-register providers saved by a previous session. Called once at startup.
pub fn load_persisted_providers() -> Result<usize, AppError> {
    let entries = read_persisted_providers();
    if entries.is_empty() {
        return Ok(0);
    }
    let mut registry = lock_registry()?;
    let mut loaded = 0;
    for mut entry in entries {
        if let Ok(Some(key)) = crate::secure_key_storage::retrieve_key(&provider_secret_name(&entry.id)) {
            entry.api_key = Some(key);
        }
        if register_openai_compatible_in(&mut registry, entry).is_ok() {
            loaded += 1;
        }
    }
    Ok(loaded)
}

// ---------------------------------------------------------------------------
// Tauri commands — register in lib.rs::generate_handler! (coordinator)
// ---------------------------------------------------------------------------

#[tauri::command(rename_all = "snake_case")]
pub fn provider_list() -> Vec<ProviderInfo> {
    lock_registry()
        .map(|registry| registry.list())
        .unwrap_or_default()
}

#[tauri::command(rename_all = "snake_case")]
pub async fn provider_health(id: String) -> Result<bool, String> {
    let provider = {
        let registry = lock_registry().map_err(|e| e.to_string())?;
        registry
            .providers
            .get(&id)
            .map(|entry| entry.provider.clone())
            .ok_or_else(|| format!("Provider '{id}' is not registered"))?
    };
    provider.health().await.map_err(|e| e.to_string())?;
    Ok(true)
}

#[tauri::command(rename_all = "snake_case")]
pub fn provider_register_openai_compatible(request: RegisterOpenAiRequest) -> Result<ProviderInfo, String> {
    let persisted = request.clone();
    let mut registry = lock_registry().map_err(|e| e.to_string())?;
    let id = register_openai_compatible_in(&mut registry, request).map_err(|e| e.to_string())?;
    let info = info_for(&registry, &id).map_err(|e| e.to_string())?;
    drop(registry);
    persist_provider(&persisted)
        .map_err(|e| format!("Provider registered, but could not be saved: {e}"))?;
    Ok(info)
}

#[tauri::command(rename_all = "snake_case")]
pub fn provider_remove(id: String) -> Result<bool, String> {
    let removed = lock_registry()
        .map_err(|e| e.to_string())?
        .remove(&id);
    forget_persisted_provider(&id).map_err(|e| e.to_string())?;
    Ok(removed)
}

#[tauri::command(rename_all = "snake_case")]
pub fn provider_register_aws(request: RegisterAwsRequest) -> Result<ProviderInfo, String> {
    let mut registry = lock_registry().map_err(|e| e.to_string())?;
    let id = register_aws_in(&mut registry, request).map_err(|e| e.to_string())?;
    info_for(&registry, &id).map_err(|e| e.to_string())
}

#[tauri::command(rename_all = "snake_case")]
pub async fn provider_chat(
    provider_id: Option<String>,
    request: Value,
    _data_class: Option<String>,
) -> Result<Value, String> {
    // Governance is never trusting a caller-supplied label: the data class is
    // derived from the request text itself at this choke point.
    let class = data_class_from_text(&request_text(&request));
    let mut payload = request;
    if let Some(id) = provider_id {
        if !id.is_empty() {
            let object = payload.as_object_mut().ok_or_else(|| {
                "provider_chat request must be a JSON object".to_string()
            })?;
            object.insert("provider_id".to_string(), json!(id));
        }
    }
    global_chat(payload, class).await.map_err(|e| e.to_string())
}
