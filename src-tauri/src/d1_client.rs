use crate::error::AppError;
use serde::{Deserialize, Serialize};
use std::time::Duration;

const D1_QUERY_URL: &str = "https://api.cloudflare.com/client/v4/accounts/760d1df0d4084da63f08748b729501ea/d1/database/51a9d731-58bd-4ba3-aef9-33930e33c506/query";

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
}

pub struct D1Client {
    client: reqwest::Client,
    api_token: String,
}

impl D1Client {
    pub fn new() -> Self {
        // Read-only D1 token — safe to embed in client app
        const D1_READ_TOKEN: &str = "OPENLLM_D1_API_TOKEN_NOT_CONFIGURED";
        Self {
            client: reqwest::Client::builder()
                .no_proxy()
                .connect_timeout(Duration::from_secs(8))
                .timeout(Duration::from_secs(20))
                .build()
                .unwrap_or_else(|_| reqwest::Client::new()),
            api_token: D1_READ_TOKEN.to_string(),
        }
    }

    /// Query D1 for models that fit the user's memory budget.
    /// RAM and VRAM are treated as separate pools:
    ///   - RAM is the primary budget (gguf models load into system RAM)
    ///   - VRAM determines if GPU offloading is possible (speed bonus)
    ///   - CPU-only systems (VRAM < 2GB): MoE models get a BONUS because
    ///     only active params matter for CPU inference speed
    ///   - GPU systems: dense models preferred for full GPU offload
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

        // Minimum RAM threshold: don't show tiny models on big hardware
        let min_ram = (memory_budget * 0.15).max(1.0);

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
                m.description \
            FROM models m \
            JOIN gguf_files g ON m.model_id = g.model_id \
            WHERE g.estimated_ram_gb <= {mem} \
                AND g.estimated_ram_gb >= {min_ram} \
                AND g.estimated_ram_gb IS NOT NULL \
            ORDER BY m.downloads DESC, g.estimated_ram_gb ASC \
            LIMIT {limit}",
            mem = memory_budget,
            min_ram = min_ram,
            limit = limit * 15, // Large pool to capture MoE/large models
        );

        let rows = self.query::<D1Recommendation>(&sql).await?;

        // Junk/novelty model filter — these are meme models, not serious recommendations
        let junk_patterns = ["crack", "heretic", "uncensored", "ablated", "roleplay"];
        let is_junk = |model_id: &str| {
            let lower = model_id.to_lowercase();
            junk_patterns.iter().any(|p| lower.contains(p))
        };

        // Known high-quality model families — proven track records
        let known_families = ["qwen", "llama", "gemma", "phi", "mistral", "mixtral", "deepseek", "glm", "minimax", "nemotron"];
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
        let preferred = ["Q4_K_M", "Q5_K_M", "Q4_K_S", "Q6_K", "Q8_0", "Q5_K_S", "Q3_K_M", "Q3_K_S", "Q2_K"];
        // Skip non-quantized files (F32, F16, etc.) — they're huge and impractical
        let skip_quants = ["F32", "F16", "BF16"];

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
                // CPU-only: MoE is GREAT — only active params run, so a 30B MoE with 3B active
                //   runs as fast as a 3B dense model but is much smarter. BONUS.
                // GPU: Dense models preferred for full offload, but coding MoE models
                //   still valuable — lighter penalty for coder MoE.
                let moe_factor = if is_moe {
                    if has_gpu {
                        if is_coder { 0.8 } else { 0.6 } // Coder MoE: lighter GPU penalty
                    } else {
                        1.4 // CPU: boost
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
                    * moe_factor * gpu_bonus * family_factor;
                (score, r)
            })
            .collect();

        scored.sort_by(|a, b| b.0.partial_cmp(&a.0).unwrap_or(std::cmp::Ordering::Equal));

        Ok(scored.into_iter().take(limit).map(|(_, r)| r).collect())
    }

    /// Execute a raw SQL query against D1 and deserialize the result rows.
    async fn query<T: serde::de::DeserializeOwned>(&self, sql: &str) -> Result<Vec<T>, AppError> {
        println!("[D1] Querying: {}...", &sql[..sql.len().min(120)]);

        let payload = serde_json::json!({ "sql": sql });

        let response = self
            .client
            .post(D1_QUERY_URL)
            .header("Authorization", format!("Bearer {}", self.api_token))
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
                    println!("[D1] Warning: failed to deserialize row: {}", e);
                }
            }
        }

        println!("[D1] Got {} rows", parsed.len());
        Ok(parsed)
    }
}
