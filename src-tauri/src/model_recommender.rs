use crate::error::AppError;
use crate::huggingface::HfClient;
use tauri::Emitter;
use serde::{Deserialize, Serialize};
use std::env;
use std::io::Read;
use std::time::Duration;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ModelRecommendation {
    pub model_id: String,
    pub model_name: String,
    pub repo_id: String,
    pub filename: String,
    pub quantization: Option<String>,
    pub suitability_score: f64,
    pub estimated_memory_gb: f64,
    pub estimated_tokens_per_sec: f64,
    pub quality_rating: f64,
    pub description: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub enum UseCase {
    Coding,
    Chat,
    Agents,
}

pub struct ModelRecommender;

#[derive(Debug, Clone)]
struct VerifiedRepoCandidate {
    repo_id: String,
    filename: String,
    quantization: Option<String>,
    estimated_memory_gb: f64,
    downloads: i64,
    likes: i64,
    description: String,
}

impl ModelRecommender {
    /// Extract parameter count in billions from model name (e.g., "Qwen3-30B-A3B" → 30.0).
    /// Picks the largest number followed by 'B' (total params for MoE).
    fn extract_params_billions(name: &str) -> Option<f64> {
        let lower = name.to_lowercase();
        let bytes = lower.as_bytes();
        let mut best: Option<f64> = None;
        let mut i = 0;
        while i < bytes.len() {
            if bytes[i].is_ascii_digit() {
                let start = i;
                while i < bytes.len() && (bytes[i].is_ascii_digit() || bytes[i] == b'.') {
                    i += 1;
                }
                if i < bytes.len() && bytes[i] == b'b' {
                    if let Ok(n) = lower[start..i].parse::<f64>() {
                        best = Some(best.map_or(n, |b: f64| b.max(n)));
                    }
                }
            } else {
                i += 1;
            }
        }
        best
    }

    /// Apply use-case-specific filters to a list of recommendations.
    /// Currently: coding requires >= 20B parameters (smaller models struggle with multi-file edits).
    fn apply_use_case_filter(recs: Vec<ModelRecommendation>, use_case: &UseCase) -> Vec<ModelRecommendation> {
        if matches!(use_case, UseCase::Coding) {
            recs.into_iter()
                .filter(|r| {
                    let params = Self::extract_params_billions(&r.model_id)
                        .or_else(|| Self::extract_params_billions(&r.model_name));
                    params.map_or(false, |p| p >= 20.0)
                })
                .collect()
        } else {
            recs
        }
    }

    pub fn new() -> Self {
        Self
    }

    pub async fn recommend_models(
        &self,
        available_ram_gb: f64,
        available_vram_gb: f64,
        use_case: UseCase,
        api_key: Option<String>,
        provider: String,
        model: Option<String>,
        hf_token: Option<String>,
        app_handle: &tauri::AppHandle,
    ) -> Result<Vec<ModelRecommendation>, AppError> {
        let available_memory_gb = available_ram_gb.max(available_vram_gb);

        // ── Step 1 (PRIMARY): Query D1 for all compatible GGUF models ──
        // This is the fast path (~50ms) — no HuggingFace API calls needed.
        // Pass both RAM and VRAM so D1 can distinguish CPU-only from GPU systems.
        let _ = app_handle.emit("wizard-status", "Searching model database...");
        let d1_results = self.query_d1_models(available_ram_gb, available_vram_gb, &use_case).await;

        match d1_results {
            Ok(models) if !models.is_empty() => {
                println!("[ModelRecommender] D1 returned {} models", models.len());
                let _ = app_handle.emit("wizard-status", format!("Found {} compatible models", models.len()));

                // Step 2 (OPTIONAL): If AI key available, merge AI suggestions
                let resolved_api_key = api_key
                    .or_else(|| env::var("OPENROUTER_API_KEY").ok())
                    .or_else(|| env::var("ANTHROPIC_API_KEY").ok())
                    .or_else(|| env::var("OPENAI_API_KEY").ok());

                let mut all_models = models;
                if let Some(key) = resolved_api_key {
                    let _ = app_handle.emit("wizard-status", "Enhancing with AI recommendations...");
                    match self.get_ai_recommendations(available_ram_gb, available_vram_gb, &use_case, key, provider, model, hf_token, app_handle).await {
                        Ok(ai_recs) => {
                            let existing_ids: Vec<String> = all_models.iter().map(|c| c.model_id.clone()).collect();
                            let existing_names: Vec<String> = all_models.iter().map(|c| c.model_name.to_lowercase()).collect();
                            for rec in ai_recs {
                                if !existing_ids.contains(&rec.model_id)
                                    && !existing_names.contains(&rec.model_name.to_lowercase())
                                {
                                    all_models.push(rec);
                                }
                            }
                        }
                        Err(e) => {
                            println!("[ModelRecommender] AI enhancement failed (non-critical): {}", e);
                        }
                    }
                }

                let mut all_models = Self::apply_use_case_filter(all_models, &use_case);
                all_models.sort_by(|a, b| b.suitability_score.partial_cmp(&a.suitability_score).unwrap_or(std::cmp::Ordering::Equal));
                all_models.truncate(10);
                Ok(all_models)
            }
            _ => {
                // ── FALLBACK: D1 unreachable or empty → curated baseline ──
                println!("[ModelRecommender] D1 query failed or empty, falling back to curated baseline");
                let _ = app_handle.emit("wizard-status", "Using offline model catalog...");

                let fallback = self.get_curated_baseline(available_memory_gb, &use_case);
                let mut fallback = Self::apply_use_case_filter(fallback, &use_case);
                fallback.sort_by(|a, b| b.suitability_score.partial_cmp(&a.suitability_score).unwrap_or(std::cmp::Ordering::Equal));
                fallback.truncate(5);
                Ok(fallback)
            }
        }
    }

    /// Query Cloudflare D1 for all GGUF models that fit the user's memory budget.
    /// Returns recommendations with the best quantization per model, scored by suitability.
    /// Both RAM and VRAM are passed so the D1 client can distinguish CPU-only from GPU systems.
    async fn query_d1_models(
        &self,
        available_ram_gb: f64,
        available_vram_gb: f64,
        use_case: &UseCase,
    ) -> Result<Vec<ModelRecommendation>, AppError> {
        let d1 = crate::d1_client::D1Client::new();
        let mut d1_results = d1.query_compatible_models(available_ram_gb, available_vram_gb, 30).await?;

        // For coding use case, only recommend models with >= 20B parameters.
        // Smaller models tend to struggle with multi-file edits and complex refactors.
        if matches!(use_case, UseCase::Coding) {
            // Fallback: parse "20B", "30B", "70B" etc. from model_id when parameter_count is NULL.
            // Picks the largest number (total params for MoE like "30B-A3B").
            let extract_params_from_name = |id: &str| -> Option<f64> {
                let lower = id.to_lowercase();
                let bytes = lower.as_bytes();
                let mut best: Option<f64> = None;
                let mut i = 0;
                while i < bytes.len() {
                    if bytes[i].is_ascii_digit() {
                        let start = i;
                        while i < bytes.len() && (bytes[i].is_ascii_digit() || bytes[i] == b'.') {
                            i += 1;
                        }
                        if i < bytes.len() && bytes[i] == b'b' {
                            if let Ok(n) = lower[start..i].parse::<f64>() {
                                best = Some(best.map_or(n, |b: f64| b.max(n)));
                            }
                        }
                    } else {
                        i += 1;
                    }
                }
                best
            };
            let before = d1_results.len();
            d1_results.retain(|row| {
                let params = row.parameter_count
                    .or_else(|| extract_params_from_name(&row.model_id));
                params.map_or(false, |p| p >= 20.0)
            });
            println!(
                "[ModelRecommender] Coding filter: {}/{} models passed >=20B threshold",
                d1_results.len(), before
            );
        }

        let has_gpu = available_vram_gb >= 2.0;
        let mut recommendations = Vec::new();
        for row in d1_results {
            let mem_gb = row.estimated_ram_gb.unwrap_or(0.0);
            // Hardware fit: model fits in RAM budget (primary pool for GGUF)
            let hardware_fit = if mem_gb <= available_ram_gb && mem_gb > 0.0 {
                1.0
            } else if mem_gb > 0.0 {
                (available_ram_gb / mem_gb).clamp(0.0, 1.0)
            } else {
                0.5
            };

            // GPU offload bonus: models that fit in VRAM get a speed advantage
            let gpu_offload_bonus = if has_gpu && mem_gb <= available_vram_gb {
                0.08 // Full GPU offload — significant speed boost
            } else if has_gpu && available_vram_gb > 0.0 {
                0.03 // Partial offload — modest boost
            } else {
                0.0
            };

            // Quality signal from downloads + likes
            let quality_signal = ((row.likes as f64 / 500.0).min(0.08)
                + (row.downloads as f64 / 50_000.0).min(0.08))
            .min(0.12);

            // Use-case keyword bonus
            let model_text = format!(
                "{} {}",
                row.model_id.to_lowercase(),
                row.description.clone().unwrap_or_default().to_lowercase()
            );
            let keyword_bonus = self.use_case_keyword_bonus(&model_text, use_case);

            // MoE detection: MoE models use naming patterns like "30B-A3B" (30B total, 3B active),
            // "235B-A22B", "8x7B", "8x22B", etc. File size comparison doesn't work because
            // GGUF files store ALL expert weights, so MoE files are normal-sized for total params.
            let model_lower = row.model_id.to_lowercase();
            let is_moe = model_lower.contains("-a3b") || model_lower.contains("-a22b")
                || model_lower.contains("-a4b") || model_lower.contains("-a2b")
                || model_lower.contains("-a13b") || model_lower.contains("-a8b")
                || model_lower.contains("8x7b") || model_lower.contains("8x22b")
                || model_lower.contains("moe");

            // For quality scoring: MoE models are smart because of total params (all experts)
            // For speed/fit: MoE models are fast because of active params only
            let quality_params = if is_moe && !has_gpu {
                // CPU-only: MoE is great — full param quality (smart) + fast inference (active only)
                row.parameter_count.unwrap_or(0.0)
            } else if is_moe {
                // GPU: MoE doesn't fully utilize GPU — use active params estimate
                let file_gb = row.size_gb.unwrap_or(1.0);
                (file_gb * 1024.0 / 0.5).min(row.parameter_count.unwrap_or(0.0))
            } else {
                row.parameter_count.unwrap_or(0.0)
            };

            let param_quality = match quality_params {
                p if p <= 3.0 => 0.50,
                p if p <= 7.0 => 0.65,
                p if p <= 14.0 => 0.78,
                p if p <= 32.0 => 0.85,
                p if p <= 70.0 => 0.90,
                p if p > 0.0 => 0.88,
                _ => 0.60,
            };

            let suitability = (hardware_fit * 0.40
                + param_quality * 0.25
                + keyword_bonus * 0.15
                + quality_signal * 0.10
                + gpu_offload_bonus
                + 0.10)
            .clamp(0.0, 1.0);

            // TPS estimate: MoE models are faster (only active params compute)
            // GPU offload also boosts speed significantly
            let effective_mem_for_tps = if is_moe && !has_gpu {
                // MoE on CPU: only active params matter for speed, ~10x faster than dense equivalent
                mem_gb * 0.15 // Rough: active params are ~10-15% of total file
            } else {
                mem_gb
            };
            let base_tps = (32.0 / effective_mem_for_tps.max(1.0)).clamp(6.0, 40.0);
            let estimated_tps = if has_gpu && mem_gb <= available_vram_gb {
                (base_tps * 3.0).clamp(6.0, 80.0) // Full GPU offload: ~3x faster
            } else if has_gpu {
                (base_tps * 1.5).clamp(6.0, 60.0) // Partial offload: ~1.5x faster
            } else {
                base_tps
            };
            let model_name = self.repo_id_to_model_name(&row.model_id);

            recommendations.push(ModelRecommendation {
                model_id: row.model_id.clone(),
                model_name,
                repo_id: row.model_id,
                filename: row.filename,
                quantization: row.quantization,
                suitability_score: suitability,
                estimated_memory_gb: mem_gb,
                estimated_tokens_per_sec: estimated_tps,
                quality_rating: param_quality,
                description: row.description.unwrap_or_default(),
            });
        }

        // Deduplicate by model_name: multiple providers/repos can host the same model
        // (e.g. bartowski/Qwen3-8B-GGUF and Qwen/Qwen3-8B-GGUF). Keep the highest-scored.
        let mut seen_names: std::collections::HashMap<String, usize> = std::collections::HashMap::new();
        for (i, rec) in recommendations.iter().enumerate() {
            let key = rec.model_name.to_lowercase();
            match seen_names.get(&key) {
                Some(&existing_idx) => {
                    if rec.suitability_score > recommendations[existing_idx].suitability_score {
                        seen_names.insert(key, i);
                    }
                }
                None => {
                    seen_names.insert(key, i);
                }
            }
        }
        let keep_indices: std::collections::HashSet<usize> = seen_names.into_values().collect();
        let mut deduped: Vec<ModelRecommendation> = recommendations
            .into_iter()
            .enumerate()
            .filter(|(i, _)| keep_indices.contains(i))
            .map(|(_, r)| r)
            .collect();
        deduped.sort_by(|a, b| b.suitability_score.partial_cmp(&a.suitability_score).unwrap_or(std::cmp::Ordering::Equal));

        Ok(deduped)
    }

    async fn get_ai_recommendations(
        &self,
        available_ram_gb: f64,
        available_vram_gb: f64,
        use_case: &UseCase,
        api_key: String,
        provider: String,
        model: Option<String>,
        hf_token: Option<String>,
        app_handle: &tauri::AppHandle,
    ) -> Result<Vec<ModelRecommendation>, AppError> {
        let use_case_str = match use_case {
            UseCase::Coding => "code generation, refactoring, and technical tasks",
            UseCase::Chat => "conversational AI and general-purpose interactions",
            UseCase::Agents => "tool-calling and autonomous task execution",
        };
        let available_memory_gb = available_ram_gb.max(available_vram_gb);

        let prompt = format!(
            "You are an expert in local LLM deployment. Recommend exactly 5 strong local models for the following system.\n\n\
            - Use case: {}\n\
            - Available RAM: {:.1} GB\n\
            - Available VRAM: {:.1} GB\n\
            - Practical memory budget: {:.1} GB\n\n\
            Requirements:\n\
            - Recommend realistic GGUF-friendly local models that are commonly usable with Ollama or llama.cpp.\n\
            - Favor models that actually fit or nearly fit the available memory budget.\n\
            - Avoid duplicates, tiny toy models, and clearly impractical giant models.\n\
            - Prefer the strongest practical recommendations for the stated use case.\n\
            - Assume balanced quantizations such as Q4_K_M or Q5_K_M when estimating memory.\n\
            - Include a brief reason tailored to the use case and hardware.\n\n\
            Respond ONLY with a JSON array of 5 models in this exact format:\n\
            [{{\n  \
              \"model_id\": \"qwen2.5-coder:7b\",\n  \
              \"model_name\": \"Qwen 2.5 Coder 7B\",\n  \
              \"estimated_memory_gb\": 4.0,\n  \
              \"estimated_tokens_per_sec\": 22.0,\n  \
              \"quality_rating\": 0.85,\n  \
              \"suitability_score\": 0.91,\n  \
              \"description\": \"Fast and efficient for general tasks\"\n\
            }}]\n\n\
            Return only valid JSON with double-quoted keys and no markdown fences.",
            use_case_str, available_ram_gb, available_vram_gb, available_memory_gb
        );

        match provider.as_str() {
            "openrouter" => self.call_openrouter(&api_key, &prompt, model, available_memory_gb, use_case, hf_token, app_handle).await,
            "claude" => self.call_claude(&api_key, &prompt, model, available_memory_gb, use_case, hf_token, app_handle).await,
            "openai" => self.call_openai(&api_key, &prompt, model, available_memory_gb, use_case, hf_token, app_handle).await,
            _ => Err(AppError::HfError(format!("Unknown provider: {}", provider))),
        }
    }

    async fn call_openrouter(
        &self,
        api_key: &str,
        prompt: &str,
        model: Option<String>,
        available_memory_gb: f64,
        use_case: &UseCase,
        hf_token: Option<String>,
        app_handle: &tauri::AppHandle,
    ) -> Result<Vec<ModelRecommendation>, AppError> {
        let model_id = model.unwrap_or_else(|| "google/gemma-4-27b-it:free".to_string());
        println!("[ModelRecommender] OpenRouter using model: {}", model_id);

        let is_thinking_model = model_id.contains("thinking")
            || model_id.contains("deepseek-r1")
            || model_id.contains("nemotron-3")
            || model_id.contains("-a3b")
            || model_id.contains("-a12b");

        let max_tokens = if is_thinking_model { 8192 } else { 2048 };

        let mut payload = serde_json::json!({
            "model": model_id,
            "max_tokens": max_tokens,
            "stream": false,
            "messages": [
                {"role": "system", "content": "You recommend practical local GGUF models and respond with strict JSON only."},
                {"role": "user", "content": prompt}
            ]
        });

        // Enable reasoning/thinking effort for models that support it
        if is_thinking_model {
            payload["reasoning"] = serde_json::json!({ "effort": "low" });
        }

        let mut last_error: Option<AppError> = None;
        let mut body_text = None;

        for attempt in 1..=2 {
            println!("[ModelRecommender] Sending OpenRouter request to /chat/completions (attempt {})", attempt);

            let api_key = api_key.to_string();
            let payload = payload.clone();

            let response = tokio::time::timeout(
                Duration::from_secs(35),
                tokio::task::spawn_blocking(move || perform_openrouter_request(&api_key, &payload)),
            )
            .await
            .map_err(|_| AppError::HfError("OpenRouter request timed out after 35 seconds".to_string()))?
            .map_err(|e| AppError::HfError(format!("OpenRouter task failed: {}", e)))?;

            match response {
                Ok(text) => {
                    body_text = Some(text);
                    break;
                }
                Err(error) => {
                    last_error = Some(error);
                    if attempt < 2 {
                        tokio::time::sleep(Duration::from_millis(350 * attempt as u64)).await;
                    }
                }
            }
        }

        let body_text = body_text.ok_or_else(|| {
            last_error.unwrap_or_else(|| AppError::HfError("OpenRouter request failed without a response body".to_string()))
        })?;

        println!("[ModelRecommender] OpenRouter response length: {} bytes", body_text.len());

        let response_json: serde_json::Value = serde_json::from_str(&body_text)
            .map_err(|e| AppError::HfError(format!("Failed to parse OpenRouter JSON: {} | Body: {}", e, &body_text[..body_text.len().min(500)])))?;

        let finish_reason = response_json["choices"][0]["finish_reason"].as_str().unwrap_or("");

        let content = response_json["choices"][0]["message"]["content"]
            .as_str()
            .map(|value| value.to_string())
            .or_else(|| {
                response_json["choices"][0]["message"]["content"]
                    .as_array()
                    .and_then(|items| items.first())
                    .and_then(|item| item["text"].as_str())
                    .map(|value| value.to_string())
            });

        let content = match content {
            Some(c) if !c.trim().is_empty() => c,
            _ => {
                // Thinking models may exhaust tokens on reasoning, leaving content null
                if finish_reason == "length" {
                    return Err(AppError::HfError(
                        "The selected AI model ran out of tokens (thinking model). Try a non-thinking model or the recommendations will use the curated baseline.".to_string()
                    ));
                }
                return Err(AppError::HfError(format!("No content in OpenRouter response: {}", &body_text[..body_text.len().min(500)])));
            }
        };

        let parsed = self.parse_recommendations(&content, available_memory_gb, use_case)?;
        self.verify_recommendations(
            parsed,
            available_memory_gb,
            use_case,
            hf_token,
            app_handle,
        ).await
    }

    async fn call_claude(
        &self,
        api_key: &str,
        prompt: &str,
        model: Option<String>,
        available_memory_gb: f64,
        use_case: &UseCase,
        hf_token: Option<String>,
        app_handle: &tauri::AppHandle,
    ) -> Result<Vec<ModelRecommendation>, AppError> {
        let model_id = model.unwrap_or_else(|| "claude-sonnet-4-6".to_string());
        println!("[ModelRecommender] Claude using model: {}", model_id);
        
        let client = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(120))
            .build()
            .map_err(|e| AppError::HfError(format!("Failed to build HTTP client: {}", e)))?;

        let response = client
            .post("https://api.anthropic.com/v1/messages")
            .header("x-api-key", api_key)
            .header("anthropic-version", "2023-06-01")
            .header("Content-Type", "application/json")
            .json(&serde_json::json!({
                "model": model_id,
                "max_tokens": 2048,
                "messages": [{"role": "user", "content": prompt}]
            }))
            .send()
            .await
            .map_err(|e| AppError::HfError(format!("Claude request failed: {}", e)))?;

        if !response.status().is_success() {
            let status = response.status();
            let error_text = response.text().await.unwrap_or_else(|_| "Unknown error".to_string());
            return Err(AppError::HfError(format!("Claude API error ({}): {}", status, error_text)));
        }

        let body_text = response
            .text()
            .await
            .map_err(|e| AppError::HfError(format!("Failed to read Claude response body: {}", e)))?;

        let response_json: serde_json::Value = serde_json::from_str(&body_text)
            .map_err(|e| AppError::HfError(format!("Failed to parse Claude JSON: {} | Body: {}", e, &body_text[..body_text.len().min(500)])))?;

        let content = response_json["content"][0]["text"]
            .as_str()
            .ok_or_else(|| AppError::HfError(format!("No content in Claude response: {}", &body_text[..body_text.len().min(500)])))?;

        let parsed = self.parse_recommendations(content, available_memory_gb, use_case)?;
        self.verify_recommendations(
            parsed,
            available_memory_gb,
            use_case,
            hf_token,
            app_handle,
        ).await
    }

    async fn call_openai(
        &self,
        api_key: &str,
        prompt: &str,
        model: Option<String>,
        available_memory_gb: f64,
        use_case: &UseCase,
        hf_token: Option<String>,
        app_handle: &tauri::AppHandle,
    ) -> Result<Vec<ModelRecommendation>, AppError> {
        let model_id = model.unwrap_or_else(|| "gpt-5.4".to_string());
        println!("[ModelRecommender] OpenAI using model: {}", model_id);
        
        let client = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(30))
            .build()
            .map_err(|e| AppError::HfError(format!("Failed to build HTTP client: {}", e)))?;

        let response = client
            .post("https://api.openai.com/v1/chat/completions")
            .header("Authorization", format!("Bearer {}", api_key))
            .header("Content-Type", "application/json")
            .json(&serde_json::json!({
                "model": model_id,
                "messages": [
                    {"role": "system", "content": "You recommend practical local GGUF models and respond with strict JSON only."},
                    {"role": "user", "content": prompt}
                ]
            }))
            .send()
            .await
            .map_err(|e| AppError::HfError(format!("OpenAI request failed: {}", e)))?;

        if !response.status().is_success() {
            let status = response.status();
            let error_text = response.text().await.unwrap_or_else(|_| "Unknown error".to_string());
            return Err(AppError::HfError(format!("OpenAI API error ({}): {}", status, error_text)));
        }

        let body_text = response
            .text()
            .await
            .map_err(|e| AppError::HfError(format!("Failed to read OpenAI response body: {}", e)))?;

        let response_json: serde_json::Value = serde_json::from_str(&body_text)
            .map_err(|e| AppError::HfError(format!("Failed to parse OpenAI JSON: {} | Body: {}", e, &body_text[..body_text.len().min(500)])))?;

        let content = response_json["choices"][0]["message"]["content"]
            .as_str()
            .map(|value| value.to_string())
            .or_else(|| {
                response_json["choices"][0]["message"]["content"]
                    .as_array()
                    .and_then(|items| items.first())
                    .and_then(|item| item["text"].as_str())
                    .map(|value| value.to_string())
            })
            .ok_or_else(|| AppError::HfError(format!("No content in OpenAI response: {}", &body_text[..body_text.len().min(500)])))?;

        let parsed = self.parse_recommendations(&content, available_memory_gb, use_case)?;
        self.verify_recommendations(
            parsed,
            available_memory_gb,
            use_case,
            hf_token,
            app_handle,
        ).await
    }

    fn parse_recommendations(
        &self,
        content: &str,
        available_memory_gb: f64,
        use_case: &UseCase,
    ) -> Result<Vec<ModelRecommendation>, AppError> {
        // Extract JSON from markdown code blocks if present
        let json_str = if content.contains("```json") {
            content
                .split("```json")
                .nth(1)
                .and_then(|s| s.split("```").next())
                .unwrap_or(content)
                .trim()
        } else if content.contains("```") {
            content
                .split("```")
                .nth(1)
                .and_then(|s| s.split("```").next())
                .unwrap_or(content)
                .trim()
        } else {
            content.trim()
        };

        let models_value: serde_json::Value = serde_json::from_str(json_str)
            .map_err(|e| AppError::HfError(format!("Failed to parse model recommendations: {}", e)))?;
        let models = if let Some(array) = models_value.as_array() {
            array.clone()
        } else if let Some(array) = models_value.get("models").and_then(|value| value.as_array()) {
            array.clone()
        } else {
            return Err(AppError::HfError("Model recommendations were not returned as an array".to_string()));
        };

        let mut recommendations = Vec::new();
        let use_case_bonus = match use_case {
            UseCase::Coding => [("coder", 0.10), ("code", 0.08), ("qwen3-coder", 0.10), ("deepseek", 0.06), ("devstral", 0.08), ("codestral", 0.08), ("gpt-oss", 0.05), ("glm", 0.04), ("qwen", 0.04)].as_slice(),
            UseCase::Chat => [("instruct", 0.08), ("chat", 0.08), ("assistant", 0.06), ("gemma", 0.04), ("llama", 0.04), ("mistral", 0.04), ("qwen", 0.03), ("phi", 0.03)].as_slice(),
            UseCase::Agents => [("tool", 0.08), ("function", 0.08), ("agent", 0.08), ("hermes", 0.08), ("qwen3-coder", 0.06), ("glm", 0.06), ("gpt-oss", 0.06), ("kimi", 0.05), ("nemotron", 0.05), ("mistral", 0.04), ("qwen", 0.04)].as_slice(),
        };

        for model in models {
            let mem_req = model["estimated_memory_gb"].as_f64().unwrap_or(4.0);
            let quality = model["quality_rating"].as_f64().unwrap_or(0.7);
            let base_name = format!(
                "{} {}",
                model["model_id"].as_str().unwrap_or(""),
                model["model_name"].as_str().unwrap_or("")
            )
            .to_lowercase();
            let hardware_fit = if mem_req <= available_memory_gb {
                1.0
            } else {
                (available_memory_gb / mem_req).clamp(0.0, 1.0)
            };
            let keyword_bonus = use_case_bonus
                .iter()
                .filter(|(keyword, _)| base_name.contains(*keyword))
                .map(|(_, bonus)| bonus)
                .sum::<f64>()
                .min(0.12);
            let estimated_tokens_per_sec = model["estimated_tokens_per_sec"]
                .as_f64()
                .unwrap_or_else(|| (32.0 / mem_req.max(1.0)).clamp(6.0, 40.0));
            let model_suitability = model["suitability_score"].as_f64().unwrap_or(0.0);
            let suitability = (quality * 0.45 + hardware_fit * 0.45 + keyword_bonus + model_suitability * 0.1).clamp(0.0, 1.0);

            recommendations.push(ModelRecommendation {
                model_id: model["model_id"].as_str().unwrap_or("unknown").to_string(),
                model_name: model["model_name"].as_str().unwrap_or("Unknown").to_string(),
                repo_id: String::new(),
                filename: String::new(),
                quantization: None,
                suitability_score: suitability,
                estimated_memory_gb: mem_req,
                estimated_tokens_per_sec,
                quality_rating: quality,
                description: model["description"].as_str().unwrap_or("").to_string(),
            });
        }

        recommendations.sort_by(|a, b| b.suitability_score.partial_cmp(&a.suitability_score).unwrap_or(std::cmp::Ordering::Equal));
        recommendations.dedup_by(|a, b| a.model_id == b.model_id);
        recommendations.truncate(5);

        if recommendations.is_empty() {
            return Err(AppError::HfError("No usable recommendations were returned".to_string()));
        }

        Ok(recommendations)
    }

    async fn verify_recommendations(
        &self,
        recommendations: Vec<ModelRecommendation>,
        available_memory_gb: f64,
        use_case: &UseCase,
        hf_token: Option<String>,
        app_handle: &tauri::AppHandle,
    ) -> Result<Vec<ModelRecommendation>, AppError> {
        let _ = app_handle.emit("wizard-status", "Looking for models on Hugging Face...");
        let hf = HfClient::new(hf_token);
        let mut verified = Vec::new();

        for recommendation in &recommendations {
            println!("[ModelRecommender] Verifying: {} ({})", recommendation.model_id, recommendation.repo_id);

            // For curated models with a real repo_id, skip the search and directly get files
            let repo_result = if !recommendation.repo_id.is_empty() && recommendation.repo_id.contains('/') {
                // Direct lookup: get files from the known repo
                self.verify_direct_repo(&hf, recommendation, available_memory_gb, use_case).await?
            } else {
                // Full search for models without a known repo
                self.find_verified_repo(&hf, recommendation, available_memory_gb, use_case).await?
            };

            if let Some(repo) = repo_result {
                let quality_boost =
                    ((repo.likes as f64 / 500.0).min(0.08) + (repo.downloads as f64 / 50_000.0).min(0.08)).min(0.12);
                let hardware_fit = if repo.estimated_memory_gb <= available_memory_gb {
                    1.0
                } else {
                    (available_memory_gb / repo.estimated_memory_gb).clamp(0.0, 1.0)
                };

                verified.push(ModelRecommendation {
                    model_id: recommendation.model_id.clone(),
                    model_name: recommendation.model_name.clone(),
                    repo_id: repo.repo_id,
                    filename: repo.filename,
                    quantization: repo.quantization,
                    suitability_score: (recommendation.suitability_score * 0.72 + hardware_fit * 0.18 + quality_boost)
                        .clamp(0.0, 1.0),
                    estimated_memory_gb: repo.estimated_memory_gb,
                    estimated_tokens_per_sec: recommendation.estimated_tokens_per_sec,
                    quality_rating: recommendation.quality_rating,
                    description: if recommendation.description.is_empty() {
                        repo.description
                    } else {
                        recommendation.description.clone()
                    },
                });
            }

            // Early exit: once we have 5 verified, stop making API calls
            if verified.len() >= 5 {
                break;
            }
        }

        verified.sort_by(|a, b| b.suitability_score.partial_cmp(&a.suitability_score).unwrap_or(std::cmp::Ordering::Equal));
        verified.dedup_by(|a, b| a.repo_id == b.repo_id);
        verified.truncate(5);

        if verified.is_empty() {
            return Err(AppError::HfError(
                "No verified open-source GGUF models were found for these recommendations".to_string(),
            ));
        }

        Ok(verified)
    }

    /// Fast verification for curated models that already have a known HuggingFace repo_id
    async fn verify_direct_repo(
        &self,
        hf: &HfClient,
        recommendation: &ModelRecommendation,
        available_memory_gb: f64,
        use_case: &UseCase,
    ) -> Result<Option<VerifiedRepoCandidate>, AppError> {
        let details = match hf.get_model_details(&recommendation.repo_id).await {
            Ok(d) => d,
            Err(_) => return Ok(None),
        };

        if !self.is_open_source_llm_repo(&recommendation.repo_id, &details, use_case) {
            return Ok(None);
        }

        let files = match hf.get_model_files(&recommendation.repo_id).await {
            Ok(f) => f,
            Err(_) => return Ok(None),
        };

        let Some(file) = self.select_best_file(&files, available_memory_gb) else {
            return Ok(None);
        };

        Ok(Some(VerifiedRepoCandidate {
            repo_id: recommendation.repo_id.clone(),
            filename: file.filename.clone(),
            quantization: file.quantization.clone(),
            estimated_memory_gb: file.estimated_ram_gb,
            downloads: 0,
            likes: 0,
            description: details.description.unwrap_or_default(),
        }))
    }

    async fn find_verified_repo(
        &self,
        hf: &HfClient,
        recommendation: &ModelRecommendation,
        available_memory_gb: f64,
        use_case: &UseCase,
    ) -> Result<Option<VerifiedRepoCandidate>, AppError> {
        let queries = self.repo_queries(recommendation);
        let mut best: Option<(VerifiedRepoCandidate, f64)> = None;

        for query in queries {
            let repos = hf.search_models(&query, 0).await?;
            for repo in repos.into_iter().take(6) {
                let details = hf.get_model_details(&repo.id).await?;
                if !self.is_open_source_llm_repo(&repo.id, &details, use_case) {
                    continue;
                }

                let files = hf.get_model_files(&repo.id).await?;
                let Some(file) = self.select_best_file(&files, available_memory_gb) else {
                    continue;
                };

                let repo_text = format!(
                    "{} {}",
                    repo.id.to_lowercase(),
                    details.description.clone().unwrap_or_default().to_lowercase()
                );
                let name_match_bonus = self.query_match_bonus(&repo_text, recommendation);
                let hardware_fit = if file.estimated_ram_gb <= available_memory_gb {
                    1.0
                } else {
                    (available_memory_gb / file.estimated_ram_gb).clamp(0.0, 1.0)
                };
                let score = hardware_fit * 0.45
                    + recommendation.suitability_score * 0.25
                    + name_match_bonus * 0.15
                    + (repo.likes as f64 / 200.0).min(0.08)
                    + (repo.downloads as f64 / 20_000.0).min(0.07);

                let candidate = VerifiedRepoCandidate {
                    repo_id: repo.id.clone(),
                    filename: file.filename.clone(),
                    quantization: file.quantization.clone(),
                    estimated_memory_gb: file.estimated_ram_gb,
                    downloads: repo.downloads,
                    likes: repo.likes,
                    description: details.description.unwrap_or_default(),
                };

                match &best {
                    Some((_, best_score)) if *best_score >= score => {}
                    _ => best = Some((candidate, score)),
                }
            }

            if best.is_some() {
                break;
            }
        }

        Ok(best.map(|(candidate, _)| candidate))
    }

    fn repo_queries(&self, recommendation: &ModelRecommendation) -> Vec<String> {
        let mut queries = Vec::new();
        let base_id = recommendation.model_id.replace(':', " ").replace('-', " ");
        let base_name = recommendation.model_name.replace('-', " ");

        queries.push(format!("{} gguf", base_id));
        queries.push(format!("{} gguf instruct", base_name));

        let normalized = format!("{} {}", base_id, base_name).to_lowercase();
        if normalized.contains("qwen") {
            queries.push("qwen gguf instruct".to_string());
        }
        if normalized.contains("llama") {
            queries.push("llama gguf instruct".to_string());
        }
        if normalized.contains("mistral") {
            queries.push("mistral gguf instruct".to_string());
        }
        if normalized.contains("gemma") {
            queries.push("gemma gguf instruct".to_string());
        }
        if normalized.contains("deepseek") {
            queries.push("deepseek gguf instruct".to_string());
        }
        if normalized.contains("phi") {
            queries.push("phi gguf instruct".to_string());
        }
        if normalized.contains("gpt-oss") || normalized.contains("gptoss") {
            queries.push("gpt-oss gguf instruct".to_string());
        }
        if normalized.contains("glm") {
            queries.push("glm gguf instruct".to_string());
        }
        if normalized.contains("kimi") {
            queries.push("kimi gguf instruct".to_string());
        }
        if normalized.contains("nemotron") {
            queries.push("nemotron gguf instruct".to_string());
        }
        if normalized.contains("hermes") {
            queries.push("hermes gguf instruct".to_string());
        }
        if normalized.contains("codestral") || normalized.contains("devstral") {
            queries.push("codestral gguf instruct".to_string());
        }

        queries.dedup();
        queries
    }

    fn is_open_source_llm_repo(
        &self,
        repo_id: &str,
        details: &crate::models::HfModelDetails,
        _use_case: &UseCase,
    ) -> bool {
        let haystack = format!(
            "{} {} {} {} {}",
            repo_id.to_lowercase(),
            details.pipeline_tag.clone().unwrap_or_default().to_lowercase(),
            details.license.clone().unwrap_or_default().to_lowercase(),
            details.description.clone().unwrap_or_default().to_lowercase(),
            details.tags.join(" ").to_lowercase()
        );

        let blocked_terms = [
            "bge", "embedding", "embeddings", "rerank", "reranker", "e5", "gte", "stella", "clip",
            "whisper", "asr", "text-to-image", "diffusion", "vision-language", "vision", "visual",
            "multimodal", "image-text-to-text", "multimodal-embedding",
            "reward-model", "classifier", "classification", "sentence-similarity", "feature-extraction",
        ];

        if blocked_terms.iter().any(|term| haystack.contains(term)) {
            return false;
        }

        let license = details.license.clone().unwrap_or_default().to_lowercase();
        if !license.is_empty() && (license.contains("proprietary") || license.contains("unknown")) {
            return false;
        }

        let llm_terms = ["text-generation", "causal-lm", "instruct", "chat", "assistant", "llm", "language model", "coder"];
        llm_terms.iter().any(|term| haystack.contains(term))
    }

    fn select_best_file(
        &self,
        files: &[crate::models::HfModelFile],
        available_memory_gb: f64,
    ) -> Option<crate::models::HfModelFile> {
        let preferred = ["Q4_K_M", "Q5_K_M", "Q4_K_S", "Q6_K", "Q8_0", "Q3_K_M", "Q3_K_S", "Q2_K"];

        preferred
            .iter()
            .find_map(|wanted| {
                files.iter().find(|file| {
                    file.quantization.as_deref() == Some(*wanted)
                        && file.estimated_ram_gb <= available_memory_gb * 1.15
                })
            })
            .cloned()
            .or_else(|| {
                files.iter()
                    .filter(|file| file.estimated_ram_gb <= available_memory_gb * 1.15)
                    .min_by(|a, b| {
                        let a_delta = (available_memory_gb - a.estimated_ram_gb).abs();
                        let b_delta = (available_memory_gb - b.estimated_ram_gb).abs();
                        a_delta.partial_cmp(&b_delta).unwrap_or(std::cmp::Ordering::Equal)
                    })
                    .cloned()
            })
    }

    fn query_match_bonus(&self, repo_text: &str, recommendation: &ModelRecommendation) -> f64 {
        let mut bonus: f64 = 0.0;
        let needles = [
            recommendation.model_id.to_lowercase(),
            recommendation.model_name.to_lowercase(),
        ];

        for needle in needles {
            if needle.is_empty() {
                continue;
            }
            if repo_text.contains(&needle) {
                bonus += 0.12;
                continue;
            }
            for token in needle.split(|ch: char| !ch.is_ascii_alphanumeric()) {
                if token.len() >= 4 && repo_text.contains(token) {
                    bonus += 0.03;
                }
            }
        }

        bonus.min(0.2)
    }

    fn get_curated_baseline(&self, available_memory_gb: f64, use_case: &UseCase) -> Vec<ModelRecommendation> {
        // Verified 2026 model catalog — all repos confirmed on HuggingFace
        // (model_id, model_name, hf_repo_id, estimated_memory_gb at Q4_K_M, quality_rating, description, use_cases)
        let catalog: Vec<(&str, &str, &str, f64, f64, &str, Vec<UseCase>)> = vec![
            // Ultra-small (< 4GB) — fits even 4GB RAM machines
            ("qwen3:1.7b", "Qwen 3 1.7B", "Qwen/Qwen3-1.7B-GGUF", 1.2, 0.55, "Compact multilingual + reasoning model", vec![UseCase::Chat, UseCase::Coding]),
            ("phi-4-mini:3.8b", "Phi-4 Mini 3.8B", "microsoft/Phi-4-mini-instruct-gguf", 2.8, 0.65, "Best for low-resource machines, fits 4GB RAM", vec![UseCase::Chat, UseCase::Agents, UseCase::Coding]),
            ("gemma3:1b", "Gemma 3 1B", "ggml-org/gemma-3-1b-it-GGUF", 0.9, 0.50, "Google's ultra-lightweight model", vec![UseCase::Chat]),
            ("qwen2.5-coder:1.5b", "Qwen 2.5 Coder 1.5B", "Qwen/Qwen2.5-Coder-1.5B-Instruct-GGUF", 1.2, 0.58, "Tiny coding specialist", vec![UseCase::Coding]),

            // Small (4-8GB) — best value tier
            ("qwen2.5-coder:7b", "Qwen 2.5 Coder 7B", "Qwen/Qwen2.5-Coder-7B-Instruct-GGUF", 5.0, 0.82, "Best small coding model, top HumanEval in class", vec![UseCase::Coding]),
            ("qwen3:8b", "Qwen 3 8B", "Qwen/Qwen3-8B-GGUF", 5.5, 0.80, "Highest HumanEval under 10B, strong multilingual", vec![UseCase::Coding, UseCase::Chat, UseCase::Agents]),
            ("llama3.1:8b", "Llama 3.1 8B", "meta-llama/Meta-Llama-3.1-8B-Instruct-GGUF", 5.5, 0.78, "Best all-rounder in the 8B class", vec![UseCase::Chat]),
            ("gemma3:4b", "Gemma 3 4B", "ggml-org/gemma-3-4b-it-GGUF", 3.2, 0.68, "Efficient and safety-oriented", vec![UseCase::Chat]),
            ("glm4:9b", "GLM-4 9B", "THUDM/GLM-4-9B-Chat-GGUF", 6.0, 0.76, "Production-oriented agent workflows", vec![UseCase::Agents, UseCase::Coding]),

            // Medium (8-16GB)
            ("qwen3:14b", "Qwen 3 14B", "Qwen/Qwen3-14B-GGUF", 9.0, 0.85, "Strong reasoning at medium hardware", vec![UseCase::Coding, UseCase::Chat]),
            ("phi-4:14b", "Phi-4 14B", "microsoft/phi-4-gguf", 9.0, 0.82, "Microsoft's mid-size reasoning model", vec![UseCase::Chat, UseCase::Agents]),
            ("qwen3-coder:30b-a3b", "Qwen3 Coder 30B (3B active MoE)", "bartowski/Qwen3-Coder-30B-A3B-Instruct-GGUF", 18.0, 0.88, "Agentic coding, only 3B active params", vec![UseCase::Coding, UseCase::Agents]),
            ("mistral-small3:24b", "Mistral Small 3.1 24B", "bartowski/mistralai_Mistral-Small-3.1-24B-Instruct-2503-GGUF", 14.3, 0.84, "Fastest tok/s in its class, vision+text", vec![UseCase::Chat, UseCase::Agents]),

            // Large (16-32GB)
            ("gemma3:27b", "Gemma 3 27B", "ggml-org/gemma-3-27b-it-GGUF", 17.0, 0.85, "Google's flagship open model", vec![UseCase::Chat]),
            ("qwen3-coder-next:80b-a3b", "Qwen3 Coder Next (3B active MoE)", "bartowski/Qwen_Qwen3-Coder-Next-GGUF", 45.0, 0.92, "Best agentic coding model, 3B active of 80B", vec![UseCase::Coding, UseCase::Agents]),
            ("kimi-k2:thinking", "Kimi-K2 Thinking (MoE)", "moonshotai/Kimi-K2-GGUF", 20.0, 0.86, "Multi-step reasoning and agents", vec![UseCase::Agents]),

            // XL (32GB+)
            ("llama4-scout:109b", "Llama 4 Scout 109B (MoE)", "bartowski/meta-llama_Llama-4-Scout-17B-16E-Instruct-GGUF", 60.0, 0.90, "Meta's MoE flagship, 17B×16 experts", vec![UseCase::Chat]),
            ("qwen3:32b", "Qwen 3 32B", "Qwen/Qwen3-32B-GGUF", 20.0, 0.88, "Top dense open-source quality", vec![UseCase::Coding, UseCase::Chat]),
        ];

        let mut recommendations = Vec::new();

        for (id, name, repo_id, mem_req, quality, desc, relevant_use_cases) in &catalog {
            if !relevant_use_cases.contains(use_case) {
                continue;
            }

            // Only include models that could fit at some quantization (allow 1.5x headroom)
            if *mem_req > available_memory_gb * 1.5 {
                continue;
            }

            let hardware_fit = if *mem_req <= available_memory_gb {
                1.0
            } else {
                (available_memory_gb / *mem_req).clamp(0.0, 1.0)
            };

            let suitability = (hardware_fit * 0.5 + *quality * 0.4 + 0.1).clamp(0.0, 1.0);
            let estimated_tps = (32.0 / mem_req.max(1.0)).clamp(6.0, 40.0);

            recommendations.push(ModelRecommendation {
                model_id: id.to_string(),
                model_name: name.to_string(),
                repo_id: repo_id.to_string(),
                filename: String::new(),
                quantization: None,
                suitability_score: suitability,
                estimated_memory_gb: *mem_req,
                estimated_tokens_per_sec: estimated_tps,
                quality_rating: *quality,
                description: desc.to_string(),
            });
        }

        recommendations.sort_by(|a, b| b.suitability_score.partial_cmp(&a.suitability_score).unwrap_or(std::cmp::Ordering::Equal));
        recommendations.truncate(10);
        recommendations
    }

    #[allow(dead_code)]
    async fn fetch_trending_gguf_models(
        &self,
        available_memory_gb: f64,
        use_case: &UseCase,
        hf_token: Option<String>,
        app_handle: &tauri::AppHandle,
    ) -> Result<Vec<ModelRecommendation>, AppError> {
        let hf = HfClient::new(hf_token);
        let _ = app_handle.emit("wizard-status", "Fetching trending models from Hugging Face...");

        let repos = hf.search_trending_gguf(30).await?;
        let mut candidates = Vec::new();

        for repo in repos.into_iter().take(12) {
            let details = match hf.get_model_details(&repo.id).await {
                Ok(d) => d,
                Err(_) => continue,
            };

            if !self.is_open_source_llm_repo(&repo.id, &details, use_case) {
                continue;
            }

            let files = match hf.get_model_files(&repo.id).await {
                Ok(f) => f,
                Err(_) => continue,
            };

            let Some(file) = self.select_best_file(&files, available_memory_gb) else {
                continue;
            };

            let hardware_fit = if file.estimated_ram_gb <= available_memory_gb {
                1.0
            } else {
                (available_memory_gb / file.estimated_ram_gb).clamp(0.0, 1.0)
            };

            let repo_text = format!(
                "{} {}",
                repo.id.to_lowercase(),
                details.description.clone().unwrap_or_default().to_lowercase()
            );
            let keyword_bonus = self.use_case_keyword_bonus(&repo_text, use_case);
            let quality_signal = ((repo.likes as f64 / 500.0).min(0.08) + (repo.downloads as f64 / 50_000.0).min(0.08)).min(0.12);

            let suitability = (hardware_fit * 0.45 + keyword_bonus * 0.25 + quality_signal + 0.15).clamp(0.0, 1.0);
            let model_name = self.repo_id_to_model_name(&repo.id);
            let model_id = repo.id.split('/').last().unwrap_or(&repo.id).to_string();

            candidates.push(ModelRecommendation {
                model_id,
                model_name,
                repo_id: repo.id.clone(),
                filename: file.filename.clone(),
                quantization: file.quantization.clone(),
                suitability_score: suitability,
                estimated_memory_gb: file.estimated_ram_gb,
                estimated_tokens_per_sec: (32.0 / file.estimated_ram_gb.max(1.0)).clamp(6.0, 40.0),
                quality_rating: (suitability * 0.9).clamp(0.5, 1.0),
                description: details.description.unwrap_or_default(),
            });
        }

        candidates.sort_by(|a, b| b.suitability_score.partial_cmp(&a.suitability_score).unwrap_or(std::cmp::Ordering::Equal));
        Ok(candidates)
    }

    fn use_case_keyword_bonus(&self, text: &str, use_case: &UseCase) -> f64 {
        let text_lower = text.to_lowercase();
        let keywords: &[(&str, f64)] = match use_case {
            UseCase::Coding => &[
                ("coder", 0.10), ("code", 0.08), ("coding", 0.08),
                ("qwen3-coder", 0.10), ("deepseek", 0.06), ("devstral", 0.08),
                ("codestral", 0.08), ("gpt-oss", 0.05), ("glm", 0.04),
            ],
            UseCase::Chat => &[
                ("instruct", 0.08), ("chat", 0.08), ("assistant", 0.06),
                ("gemma", 0.04), ("llama", 0.04), ("mistral", 0.04),
                ("qwen", 0.03), ("phi", 0.03),
            ],
            UseCase::Agents => &[
                ("tool", 0.08), ("function", 0.08), ("agent", 0.08),
                ("hermes", 0.08), ("qwen3-coder", 0.06), ("glm", 0.06),
                ("gpt-oss", 0.06), ("kimi", 0.05), ("nemotron", 0.05),
                ("mistral", 0.04), ("qwen", 0.04),
            ],
        };

        keywords
            .iter()
            .filter(|(keyword, _)| text_lower.contains(*keyword))
            .map(|(_, bonus)| bonus)
            .sum::<f64>()
            .min(0.15)
    }

    fn repo_id_to_model_name(&self, repo_id: &str) -> String {
        let name_part = repo_id.split('/').last().unwrap_or(repo_id);
        let cleaned = name_part
            .replace("-GGUF", "")
            .replace("-gguf", "")
            .replace("-Quant", "")
            .replace("-BLAS", "");

        cleaned
            .split('-')
            .map(|word| {
                if word.chars().next().map(|c| c.is_ascii_digit()).unwrap_or(false) {
                    word.to_string()
                } else {
                    let mut chars = word.chars();
                    match chars.next() {
                        Some(first) => first.to_uppercase().collect::<String>() + chars.as_str(),
                        None => word.to_string(),
                    }
                }
            })
            .collect::<Vec<_>>()
            .join(" ")
    }

}

fn perform_openrouter_request(api_key: &str, payload: &serde_json::Value) -> Result<String, AppError> {
    println!("[ModelRecommender] Preparing OpenRouter HTTP request");

    let request = attohttpc::post("https://openrouter.ai/api/v1/chat/completions")
        .connect_timeout(Duration::from_secs(8))
        .proxy_settings(attohttpc::ProxySettings::builder().build())
        .header("Authorization", format!("Bearer {}", api_key))
        .header("Content-Type", "application/json")
        .header("Accept", "application/json")
        .header("Accept-Encoding", "identity")
        .header("Connection", "close")
        .header("HTTP-Referer", "https://openllm.studio")
        .header("X-Title", "OpenLLM Studio")
        .json(payload)
        .map_err(|e| AppError::HfError(format!("Failed to serialize OpenRouter request: {}", e)))?;

    println!("[ModelRecommender] OpenRouter send() starting");
    let response = request
        .send()
        .map_err(|e| AppError::HfError(format!("OpenRouter request failed: {}", e)))?;
    println!("[ModelRecommender] OpenRouter send() finished with status {}", response.status());
    println!(
        "[ModelRecommender] OpenRouter headers: content-length={:?}, transfer-encoding={:?}, content-encoding={:?}",
        response.headers().get("content-length").and_then(|v| v.to_str().ok()),
        response.headers().get("transfer-encoding").and_then(|v| v.to_str().ok()),
        response.headers().get("content-encoding").and_then(|v| v.to_str().ok())
    );

    if !response.is_success() {
        let status = response.status();
        let error_text = response
            .text()
            .unwrap_or_else(|_| "Unknown error".to_string());
        return Err(AppError::HfError(format!("OpenRouter API error ({}): {}", status, error_text)));
    }

    println!("[ModelRecommender] OpenRouter body read starting");
    let (headers, mut reader) = {
        let (_status, headers, reader) = response.split();
        (headers, reader)
    };

    let body_bytes = if let Some(length) = headers
        .get("content-length")
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.parse::<usize>().ok())
    {
        let mut bytes = vec![0u8; length];
        reader
            .read_exact(&mut bytes)
            .map_err(|e| AppError::HfError(format!("Failed to read OpenRouter response body: {}", e)))?;
        bytes
    } else {
        let mut bytes = Vec::new();
        let mut chunk = [0u8; 4096];

        loop {
            let read = reader
                .read(&mut chunk)
                .map_err(|e| AppError::HfError(format!("Failed to read OpenRouter response body: {}", e)))?;

            if read == 0 {
                break;
            }

            bytes.extend_from_slice(&chunk[..read]);

            if serde_json::from_slice::<serde_json::Value>(&bytes).is_ok() {
                println!("[ModelRecommender] OpenRouter JSON became complete before EOF");
                break;
            }
        }

        bytes
    };

    println!("[ModelRecommender] OpenRouter body read finished ({} bytes)", body_bytes.len());
    Ok(String::from_utf8_lossy(&body_bytes).to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::thread;

    #[tokio::test]
    async fn openrouter_outer_timeout_is_enforced_on_slow_server() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();

        let handle = thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut buffer = [0u8; 1024];
            let _ = stream.read(&mut buffer);
            thread::sleep(Duration::from_millis(250));
            let response = "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}";
            let _ = stream.write_all(response.as_bytes());
        });

        let result = tokio::time::timeout(
            Duration::from_millis(50),
            tokio::task::spawn_blocking(move || {
                attohttpc::post(format!("http://127.0.0.1:{port}"))
                    .connect_timeout(Duration::from_secs(1))
                    .json(&serde_json::json!({"ok": true}))
                    .unwrap()
                    .send()
            }),
        )
        .await;

        assert!(result.is_err(), "outer timeout should fire before the slow response completes");
        handle.join().unwrap();
    }
}
