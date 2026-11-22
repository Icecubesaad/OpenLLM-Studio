use crate::error::AppError;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::OnceLock;
use std::time::{Duration, Instant};
use tokio::sync::RwLock;

/// D1 endpoint template. The account/database identifiers are deployment
/// configuration, not source-code constants: they come from
/// `OPENLLM_D1_ACCOUNT_ID` / `OPENLLM_D1_DATABASE_ID` (runtime) with optional
/// `option_env!` build-time fallbacks. Empty values fail closed.
pub const D1_QUERY_URL_TEMPLATE: &str =
    "https://api.cloudflare.com/client/v4/accounts/{account}/d1/database/{database}/query";

/// Non-routable placeholder retained for callers that only need a URL shape
/// (e.g. egress-policy tests). Real queries never use it — see
/// [`resolve_d1_query_url`].
pub const D1_QUERY_URL: &str = "https://api.cloudflare.com/client/v4/accounts/unconfigured/d1/database/unconfigured/query";

const CACHE_TTL_SECS: u64 = 60;

/// Resolve one identifier with runtime-over-compile-time precedence. Empty or
/// whitespace-only values are treated as unset so the client fails closed.
fn resolve_identifier(runtime: Option<String>, compile_time: Option<&'static str>) -> Option<String> {
    runtime
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .or_else(|| {
            compile_time
                .map(str::trim)
                .filter(|value| !value.is_empty())
                .map(str::to_string)
        })
}

/// Build the concrete D1 endpoint, or `None` when either identifier is absent.
pub fn resolve_d1_query_url() -> Option<String> {
    let account = resolve_identifier(
        std::env::var("OPENLLM_D1_ACCOUNT_ID").ok(),
        option_env!("OPENLLM_D1_ACCOUNT_ID"),
    )?;
    let database = resolve_identifier(
        std::env::var("OPENLLM_D1_DATABASE_ID").ok(),
        option_env!("OPENLLM_D1_DATABASE_ID"),
    )?;
    Some(
        D1_QUERY_URL_TEMPLATE
            .replace("{account}", &account)
            .replace("{database}", &database),
    )
}

/// Resolve the D1 token without ever embedding a credential in source.
/// Runtime `OPENLLM_D1_API_TOKEN` wins, the legacy read-token name is still
/// honoured for existing deployments, and the optional compile-time value is
/// the last resort. Returning `None` makes the client fail closed.
fn resolve_d1_token(
    runtime: Option<String>,
    legacy_runtime: Option<String>,
    compile_time: Option<&'static str>,
) -> Option<String> {
    runtime
        .filter(|value| !value.is_empty())
        .or_else(|| legacy_runtime.filter(|value| !value.is_empty()))
        .or_else(|| {
            compile_time
                .map(str::to_string)
                .filter(|value| !value.is_empty())
        })
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct D1Model {
    pub model_id: String,
    pub author: Option<String>,
    pub parameter_count: Option<f64>,
    pub downloads: i64,
    pub likes: i64,
    pub last_modified: Option<String>,
    pub pipeline_tag: Option<String>,
    pub license: Option<String>,
    pub tags: Option<String>,
    pub description: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct D1GgufFile {
    pub id: i64,
    pub model_id: String,
    pub filename: String,
    pub quantization: Option<String>,
    pub size_gb: Option<f64>,
    pub estimated_ram_gb: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct D1Recommendation {
    pub model_id: String,
    pub author: Option<String>,
    pub parameter_count: Option<f64>,
    pub downloads: i64,
    pub likes: i64,
    pub filename: String,
    pub quantization: Option<String>,
    pub size_gb: Option<f64>,
    pub estimated_ram_gb: Option<f64>,
    pub pipeline_tag: Option<String>,
    pub license: Option<String>,
    pub description: Option<String>,
    pub last_modified: Option<String>,
}

static D1_CACHE: OnceLock<RwLock<HashMap<String, (Vec<serde_json::Value>, Instant)>>> = OnceLock::new();

fn d1_cache() -> &'static RwLock<HashMap<String, (Vec<serde_json::Value>, Instant)>> {
    D1_CACHE.get_or_init(|| RwLock::new(HashMap::new()))
}

fn is_split_gguf_filename(filename: &str) -> bool {
    let lower = filename.to_lowercase();
    lower.contains("part-")
        || lower.contains("-00001-of-")
        || lower.contains(".gguf.")
        || lower.contains("of-000")
}

pub struct D1Client {
    client: reqwest::Client,
    api_token: Option<String>,
    query_url: Option<String>,
}

impl D1Client {
    pub fn new() -> Self {
        let token = resolve_d1_token(
            std::env::var("OPENLLM_D1_API_TOKEN").ok(),
            std::env::var("OPENLLM_D1_READ_TOKEN").ok(),
            option_env!("OPENLLM_D1_API_TOKEN"),
        );
        Self {
            client: reqwest::Client::builder()
                .connect_timeout(Duration::from_secs(8))
                .timeout(Duration::from_secs(20))
                .redirect(crate::egress::egress_checked_redirect_policy())
                .build()
                .unwrap_or_else(|error| {
                    // Never degrade to an ungated `Client::new()`: that would
                    // leave redirects to denied hosts unchecked.
                    tracing::warn!("[d1_client] timed client build failed ({error}); using egress-gated client");
                    crate::egress::gated_client().expect("egress-gated reqwest client must build")
                }),
            api_token: token,
            query_url: resolve_d1_query_url(),
        }
    }

    /// Whether a credential was resolved (useful for fail-closed diagnostics).
    pub fn has_api_token(&self) -> bool {
        self.api_token.is_some()
    }

    /// Whether both the token and the account/database identifiers resolved.
    pub fn is_configured(&self) -> bool {
        self.api_token.is_some() && self.query_url.is_some()
    }

    /// Query D1 for models that fit the user's memory budget.
    /// RAM and VRAM are treated as separate pools:
    ///   - RAM is the primary budget (gguf models load into system RAM)
    ///   - VRAM determines if GPU offloading is possible (speed bonus)
    ///   - CPU-only systems (VRAM < 2GB): MoE models get a PENALTY because
    ///     they're larger files and CPU routing is slower than dense
    ///   - GPU systems: neutral for MoE, dense preferred
    pub async fn query_compatible_models(
        &self,
        available_ram_gb: f64,
        available_vram_gb: f64,
        limit: usize,
    ) -> Result<Vec<D1Recommendation>, AppError> {
        // GGUF models always load into system RAM first.
        // VRAM is only relevant for GPU offloading (partial or full).
        let memory_budget = available_ram_gb;
        let has_gpu = available_vram_gb >= 2.0;

        // Minimum RAM threshold: avoid tiny models on bigger hardware, but never
        // make low-memory systems query an impossible range.
        let min_ram = if memory_budget < 1.0 {
            0.0
        } else {
            (memory_budget * 0.15).max(0.5)
        };

        // Fetch a large pool — popular models with many quant files can consume
        // hundreds of rows before less-popular MoE/large models appear.
        let sql = format!(
            "SELECT \
                m.model_id, \
                m.author, \
                m.parameter_count, \
                m.downloads, \
                m.likes, \
                g.filename, \
                g.quantization, \
                g.size_gb, \
                g.estimated_ram_gb, \
                m.pipeline_tag, \
                m.license, \
                m.description, \
                m.last_modified \
            FROM models m \
            JOIN gguf_files g ON m.model_id = g.model_id \
            WHERE g.estimated_ram_gb <= {mem} \
                AND g.estimated_ram_gb >= {min_ram} \
                AND g.estimated_ram_gb IS NOT NULL \
                AND LOWER(g.filename) NOT LIKE '%part-%of%' \
                AND LOWER(g.filename) NOT LIKE '%-00001-of-%' \
                AND LOWER(g.filename) NOT LIKE '%.gguf.%' \
            ORDER BY m.downloads DESC, g.estimated_ram_gb ASC \
            LIMIT {limit}",
            mem = memory_budget,
            min_ram = min_ram,
            limit = limit * 15,
        );

        let rows = self.query::<D1Recommendation>(&sql).await?;

        // Junk/novelty model filter — these are meme models, not serious recommendations
        let junk_patterns = ["crack", "heretic", "uncensored", "ablated", "roleplay", "nsfw", "evil", "dark", "dolphin", "frank"];
        let is_junk = |model_id: &str| {
            let lower = model_id.to_lowercase();
            junk_patterns.iter().any(|p| lower.contains(p))
        };

        // Known high-quality model families — proven track records
        let known_families = ["qwen", "llama", "gemma", "phi", "mistral", "mixtral", "deepseek", "glm", "minimax", "nemotron", "gpt-oss", "kimi"];
        let is_known_family = |model_id: &str| {
            let lower = model_id.to_lowercase();
            known_families.iter().any(|f| lower.contains(f))
        };

        // Normalize model_id for dedup: strip author prefix and -GGUF/-gguf suffixes
        // so that bartowski/Qwen3-8B-GGUF and Qwen/Qwen3-8B-GGUF map to the same key.
        let normalize_key = |model_id: &str| -> String {
            let name_part = model_id.split('/').last().unwrap_or(model_id);
            name_part
                .replace("-GGUF", "").replace("-gguf", "")
                .replace("-Quant", "").replace("-BLAS", "")
                .to_lowercase()
        };

        // Deduplicate: keep only the best file per model (prefer Q4_K_M, Q5_K_M, etc.)
        // IQ4XS/IQ3S are DeepSeek's custom 4-bit/3-bit quants — quality comparable to Q4_K_M/Q3_K_M
        let preferred = ["Q4_K_M", "Q5_K_M", "IQ4XS", "Q4_K_S", "Q6_K", "Q8_0", "Q5_K_S", "IQ3S", "Q3_K_M", "IQ2XXS", "Q3_K_S", "IQ2XS", "Q2_K"];
        // Skip non-quantized files (F32, F16, etc.) — they're huge and impractical
        let skip_quants = ["F32", "F16", "BF16", "FP32", "FP16"];

        // Collect ALL rows per model (skip junk and skip_quants), then pick the
        // row with the highest-quality preferred quantization (lowest index in preferred[]).
        // This fixes the bug where Q2_K was picked over Q4_K_M because SQL orders by RAM ASC.
        // Key is normalized model name so different providers for the same model are merged.
        let mut best_per_model: std::collections::HashMap<String, (usize, D1Recommendation)> = std::collections::HashMap::new();

        for row in &rows {
            if is_junk(&row.model_id) {
                continue;
            }
            let quant = row.quantization.as_ref().map_or("", |q| q.as_str());
            if is_split_gguf_filename(&row.filename) {
                continue;
            }
            if skip_quants.contains(&quant) {
                continue;
            }
            let pref_idx = row.quantization.as_ref().and_then(|q| {
                preferred.iter().position(|&p| p == q.as_str())
            });
            // Only consider rows with a preferred quantization for best-pick
            if let Some(idx) = pref_idx {
                let key = normalize_key(&row.model_id);
                let entry = best_per_model.get(&key);
                // Same normalized name: keep the one with better quant OR more downloads
                let should_replace = match entry {
                    None => true,
                    Some((existing_idx, existing_row)) => {
                        if idx < *existing_idx {
                            true // Better quantization
                        } else if idx == *existing_idx && row.downloads > existing_row.downloads {
                            true // Same quant, more downloads
                        } else {
                            false
                        }
                    }
                };
                if should_replace {
                    best_per_model.insert(key, (idx, row.clone()));
                }
            }
        }

        // Sort best picks by downloads (descending) to maintain popularity ordering
        let mut deduped: Vec<D1Recommendation> = best_per_model.into_values().map(|(_, r)| r).collect();
        deduped.sort_by(|a, b| b.downloads.cmp(&a.downloads));

        // Second pass: fill remaining slots with any quantization (except skipped/junk)
        let mut seen_models: std::collections::HashSet<String> = deduped.iter().map(|r| normalize_key(&r.model_id)).collect();
        for row in &rows {
            if deduped.len() >= limit * 3 {
                break;
            }
            let key = normalize_key(&row.model_id);
            if seen_models.contains(&key) {
                continue;
            }
            if is_junk(&row.model_id) {
                continue;
            }
            let quant = row.quantization.as_ref().map_or("", |q| q.as_str());
            if is_split_gguf_filename(&row.filename) {
                continue;
            }
            if skip_quants.contains(&quant) {
                continue;
            }
            seen_models.insert(key);
            deduped.push(row.clone());
        }

        // Balanced scoring: size_fit * popularity + quality + MoE handling + GPU bonus
        let max_downloads = deduped.iter().map(|r| r.downloads).max().unwrap_or(1).max(1);

        // For large memory budgets, strongly prefer models that USE the available memory.
        // A 32GB system should not recommend 2GB models — that wastes the hardware.
        let popularity_weight = if memory_budget <= 8.0 {
            0.35
        } else if memory_budget <= 16.0 {
            0.2
        } else {
            0.15 // Large budget: size utilization matters most
        };
        let size_weight = if memory_budget <= 8.0 {
            0.35
        } else if memory_budget <= 16.0 {
            0.4
        } else {
            0.45 // Large budget: utilization dominates
        };
        let quality_weight = 1.0 - popularity_weight - size_weight; // ~0.3

        let mut scored: Vec<(f64, D1Recommendation)> = deduped
            .into_iter()
            .map(|r| {
                let ram = r.estimated_ram_gb.unwrap_or(1.0);
                // size_fit: use a power curve so models that use MORE of the budget
                // score significantly higher. A model using 70% of RAM scores much
                // better than one using 20%.
                let utilization = (ram / memory_budget).min(1.0);
                let size_fit = utilization.powf(0.5); // Square root curve: 0.2→0.45, 0.5→0.71, 0.7→0.84
                let popularity = (r.downloads as f64).ln() / (max_downloads as f64).ln();

                // Quality signal: absolute likes count indicates genuine quality.
                // Likes are inherited from the original model (via base_model tag),
                // so absolute thresholds are more reliable than likes/dl ratio
                // (which is broken when likes and downloads come from different sources).
                let quality = if r.likes < 50 {
                    0.3 // Very few likes — unproven
                } else if r.likes < 200 {
                    0.5 // Some community interest
                } else if r.likes < 1000 {
                    0.7 // Solid community approval
                } else if r.likes < 5000 {
                    0.85 // Strong community endorsement
                } else {
                    0.95 // Top-tier model with massive community support
                };

                // Known family bonus: proven model families get a boost,
                // unknown/novel families get a slight penalty
                let family_factor = if is_known_family(&r.model_id) {
                    1.1
                } else {
                    0.85 // Unproven family — slight penalty
                };

                // Recency bonus: newer models get a small boost.
                // Decays linearly over 365 days — a model released today gets 1.15x,
                // a model older than a year gets 1.0x (no penalty, just no bonus).
                let recency_bonus = if let Some(ref lm) = r.last_modified {
                    if let Ok(dt) = chrono::NaiveDateTime::parse_from_str(lm, "%Y-%m-%dT%H:%M:%S")
                        .or_else(|_| chrono::NaiveDateTime::parse_from_str(lm, "%Y-%m-%dT%H:%M:%S%.f"))
                        .or_else(|_| chrono::NaiveDate::parse_from_str(&lm[..lm.len().min(10)], "%Y-%m-%d")
                            .map(|d| d.and_hms_opt(0, 0, 0).unwrap()))
                    {
                        let now = chrono::Utc::now().naive_utc();
                        let age_days = (now - dt).num_days().max(0) as f64;
                        let recency = 1.0 + 0.15 * (1.0 - (age_days / 365.0).min(1.0));
                        recency
                    } else {
                        1.0
                    }
                } else {
                    1.0
                };

                // MoE detection via model_id naming patterns
                let model_lower = r.model_id.to_lowercase();
                let is_moe = model_lower.contains("-a3b") || model_lower.contains("-a22b")
                    || model_lower.contains("-a4b") || model_lower.contains("-a2b")
                    || model_lower.contains("-a13b") || model_lower.contains("-a8b")
                    || model_lower.contains("8x7b") || model_lower.contains("8x22b")
                    || model_lower.contains("moe");

                // Coder model detection
                let is_coder = model_lower.contains("coder") || model_lower.contains("code");

                // MoE scoring depends on hardware:
                // CPU-only: MoE is PENALIZED — larger files, slower expert routing.
                //   CPU inference is already bandwidth-bound; MoE makes it worse.
                // GPU: MoE is neutral — GPU handles routing efficiently.
                //   Coding MoE still valuable on GPU.
                let moe_factor = if is_moe {
                    if has_gpu {
                        if is_coder { 0.9 } else { 1.0 } // GPU: neutral, coder MoE gets slight penalty
                    } else {
                        0.8 // CPU: penalty — too large, slow routing
                    }
                } else {
                    1.0
                };

                // GPU offload bonus: scales with how much of the model fits in VRAM.
                // Full offload (model ≤ VRAM): big bonus. Partial: proportional bonus.
                let gpu_bonus = if has_gpu && ram <= available_vram_gb {
                    1.4 // Full GPU offload — fastest inference
                } else if has_gpu && available_vram_gb > 0.0 {
                    // Partial offload: bonus proportional to VRAM coverage
                    let vram_coverage = (available_vram_gb / ram).min(1.0);
                    1.0 + 0.3 * vram_coverage // e.g. 50% offload → 1.15x
                } else {
                    1.0 // CPU-only, no bonus
                };

                let score = (popularity * popularity_weight
                    + size_fit * size_weight
                    + quality * quality_weight)
                    * moe_factor * gpu_bonus * family_factor * recency_bonus;
                (score, r)
            })
            .collect();

        scored.sort_by(|a, b| b.0.partial_cmp(&a.0).unwrap_or(std::cmp::Ordering::Equal));

        Ok(scored.into_iter().take(limit).map(|(_, r)| r).collect())
    }

    /// Execute a raw SQL query against D1 and deserialize the result rows.
    /// Uses an in-memory TTL cache: repeated queries with the same SQL return
    /// cached results for up to CACHE_TTL_SECS, dropping latency to ~0ms.
    async fn query<T: serde::de::DeserializeOwned + Clone + Send + Sync + 'static>(
        &self,
        sql: &str,
    ) -> Result<Vec<T>, AppError> {
        // Fail closed when no credential is configured. The model recommender
        // treats this error as a signal to use its curated offline baseline.
        let api_token = self.api_token.as_deref().ok_or_else(|| {
            AppError::RuntimeError(
                "Cloudflare D1 API token is not configured; set OPENLLM_D1_API_TOKEN at runtime or compile time"
                    .to_string(),
            )
        })?;
        let query_url = self.query_url.as_deref().ok_or_else(|| {
            AppError::RuntimeError(
                "Cloudflare D1 account/database IDs are not configured; set OPENLLM_D1_ACCOUNT_ID and OPENLLM_D1_DATABASE_ID at runtime or compile time"
                    .to_string(),
            )
        })?;

        // Check in-memory cache
        {
            let cache = d1_cache().read().await;
            if let Some((cached_rows, timestamp)) = cache.get(sql) {
                if timestamp.elapsed() < Duration::from_secs(CACHE_TTL_SECS) {
                    tracing::info!(
                        "[D1] Cache hit: {}... ({} rows)",
                        &sql[..sql.len().min(120)],
                        cached_rows.len()
                    );
                    let mut parsed = Vec::new();
                    for row in cached_rows {
                        if let Ok(item) = serde_json::from_value::<T>(row.clone()) {
                            parsed.push(item);
                        }
                    }
                    return Ok(parsed);
                }
            }
        }

        tracing::info!("[D1] Querying: {}...", &sql[..sql.len().min(120)]);

        // Enforced egress guard. Checked only on a cache miss so cached/offline
        // recommendations keep working when the network is disabled.
        crate::egress::ensure_egress_allowed(query_url)?;

        let payload = serde_json::json!({ "sql": sql });

        let response = self
            .client
            .post(query_url)
            .header("Authorization", format!("Bearer {}", api_token))
            .header("Content-Type", "application/json")
            .json(&payload)
            .send()
            .await
            .map_err(|e| AppError::HfError(format!("D1 request failed: {}", e)))?;

        if !response.status().is_success() {
            let status = response.status();
            let error_text = response.text().await.unwrap_or_default();
            return Err(AppError::HfError(format!(
                "D1 query failed ({}): {}",
                status,
                &error_text[..error_text.len().min(300)]
            )));
        }

        let body: serde_json::Value = response
            .json()
            .await
            .map_err(|e| AppError::HfError(format!("Failed to parse D1 response: {}", e)))?;

        if !body["success"].as_bool().unwrap_or(false) {
            let errors = &body["errors"];
            return Err(AppError::HfError(format!(
                "D1 query error: {}",
                serde_json::to_string(errors).unwrap_or_default()
            )));
        }

        // D1 returns: { "result": [ { "results": [...rows...], "success": true, ... } ] }
        let result_array = body["result"].as_array().ok_or_else(|| {
            AppError::HfError("D1 response missing result array".to_string())
        })?;

        let first_result = result_array
            .first()
            .ok_or_else(|| AppError::HfError("D1 response result array is empty".to_string()))?;

        let rows = first_result["results"]
            .as_array()
            .ok_or_else(|| AppError::HfError("D1 response missing results array".to_string()))?;

        let mut parsed = Vec::new();
        for row in rows {
            match serde_json::from_value::<T>(row.clone()) {
                Ok(item) => parsed.push(item),
                Err(e) => {
                    tracing::warn!("[D1] Warning: failed to deserialize row: {}", e);
                }
            }
        }

        // Store in cache
        {
            let mut cache = d1_cache().write().await;
            cache.insert(sql.to_string(), (rows.clone(), Instant::now()));
        }

        tracing::info!("[D1] Got {} rows", parsed.len());
        Ok(parsed)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    static EGRESS_LOCK: Mutex<()> = Mutex::new(());

    #[test]
    fn token_resolution_precedence() {
        assert_eq!(
            resolve_d1_token(
                Some("runtime".into()),
                Some("legacy".into()),
                Some("compile")
            ),
            Some("runtime".to_string())
        );
        assert_eq!(
            resolve_d1_token(None, Some("legacy".into()), Some("compile")),
            Some("legacy".to_string())
        );
        assert_eq!(
            resolve_d1_token(None, None, Some("compile")),
            Some("compile".to_string())
        );
        assert_eq!(resolve_d1_token(None, None, None), None);
        assert_eq!(resolve_d1_token(Some(String::new()), None, None), None);
    }

    #[test]
    fn identifier_resolution_is_runtime_first_and_fails_on_empty() {
        assert_eq!(
            resolve_identifier(Some("runtime".into()), Some("compile")),
            Some("runtime".to_string())
        );
        assert_eq!(
            resolve_identifier(Some("  ".into()), Some("compile")),
            Some("compile".to_string())
        );
        assert_eq!(resolve_identifier(None, Some("")), None);
        assert_eq!(resolve_identifier(Some(String::new()), None), None);
        assert_eq!(resolve_identifier(None, None), None);
    }

    #[test]
    fn query_url_template_contains_no_hardcoded_identifiers() {
        let url = D1_QUERY_URL_TEMPLATE
            .replace("{account}", "acct")
            .replace("{database}", "db");
        assert_eq!(
            url,
            "https://api.cloudflare.com/client/v4/accounts/acct/d1/database/db/query"
        );
    }

    #[tokio::test]
    async fn missing_token_fails_closed_without_network() {
        let client = D1Client {
            client: reqwest::Client::new(),
            api_token: None,
            query_url: Some(D1_QUERY_URL.to_string()),
        };
        let error = client
            .query::<D1Model>("SELECT 1")
            .await
            .expect_err("missing token must fail closed");
        assert!(
            error.to_string().contains("not configured"),
            "unexpected error: {error}"
        );
    }

    #[tokio::test]
    async fn missing_identifiers_fail_closed_without_network() {
        let client = D1Client {
            client: reqwest::Client::new(),
            api_token: Some("unit-test-token".into()),
            query_url: None,
        };
        assert!(!client.is_configured());
        let error = client
            .query::<D1Model>("SELECT 1")
            .await
            .expect_err("missing account/database IDs must fail closed");
        assert!(
            error.to_string().contains("not configured"),
            "unexpected error: {error}"
        );
    }

    #[tokio::test]
    async fn denied_egress_blocks_d1_query_before_network() {
        let _guard = EGRESS_LOCK.lock().unwrap();
        crate::egress::set_egress_policy(crate::egress::EgressPolicy {
            enabled: true,
            allowlist: Vec::new(),
            deny_all: true,
        });
        let client = D1Client {
            client: reqwest::Client::new(),
            api_token: Some("unit-test-token".into()),
            query_url: Some(D1_QUERY_URL.to_string()),
        };
        let error = client
            .query::<D1Model>("SELECT 1")
            .await
            .expect_err("D1 query must be blocked by the egress policy");
        assert!(
            error.to_string().contains("Egress"),
            "unexpected error: {error}"
        );
        crate::egress::set_egress_policy(crate::egress::EgressPolicy::default());
    }
}
