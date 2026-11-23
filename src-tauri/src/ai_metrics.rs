//! Small AI telemetry module for the four-family metrics dashboard.
//!
//! The rest of the app records usage, GPU pool and governance data already.
//! This module adds the one gap — per-request inference latency/cache/error
//! samples and gateway request outcomes — and exposes pure aggregators so the
//! numbers can be tested without a Tauri runtime or a database.
//!
//! No receipts are emitted here: telemetry is not governance evidence. The
//! signed receipt ledger stays owned by `audit_logger`.

use serde::Serialize;
use std::sync::{Mutex, OnceLock};

/// Nearest-rank percentiles. Every field is `None` until a sample exists;
/// an empty series is never reported as `0`.
#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub struct Percentiles {
    pub p50: Option<f64>,
    pub p95: Option<f64>,
    pub p99: Option<f64>,
}

/// Nearest-rank percentile of a finite, non-negative series.
///
/// Returns an all-`None` value for an empty series. Non-finite and negative
/// samples are ignored rather than silently corrupting the ordering.
pub fn metrics_percentiles(samples: &[f64]) -> Percentiles {
    let mut values: Vec<f64> = samples
        .iter()
        .copied()
        .filter(|value| value.is_finite() && *value >= 0.0)
        .collect();
    if values.is_empty() {
        return Percentiles::default();
    }
    values.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));

    let at = |quantile: f64| -> f64 {
        let rank = (quantile * values.len() as f64).ceil() as usize;
        let index = rank.saturating_sub(1).min(values.len() - 1);
        values[index]
    };

    Percentiles {
        p50: Some(at(0.50)),
        p95: Some(at(0.95)),
        p99: Some(at(0.99)),
    }
}

/// Cache hits divided by all observed requests. `None` with no requests.
pub fn cache_hit_rate(hits: usize, total: usize) -> Option<f64> {
    if total == 0 {
        return None;
    }
    Some((hits.min(total) as f64) / (total as f64))
}

/// Failed requests divided by all observed requests. `None` with no requests.
pub fn error_rate(errors: usize, total: usize) -> Option<f64> {
    if total == 0 {
        return None;
    }
    Some((errors.min(total) as f64) / (total as f64))
}

/// Output tokens per second. A missing/zero duration is not a measurement.
pub fn tokens_per_second(tokens: u64, duration_ms: f64) -> Option<f64> {
    if tokens == 0 || !duration_ms.is_finite() || duration_ms <= 0.0 {
        return None;
    }
    Some((tokens as f64) * 1000.0 / duration_ms)
}

/// Attributed spend divided by a counted outcome. No outcomes means no ratio.
pub fn cost_per_outcome(outcome_count: u64, total_cost: f64) -> Option<f64> {
    if outcome_count == 0 || !total_cost.is_finite() || total_cost < 0.0 {
        return None;
    }
    Some(total_cost / (outcome_count as f64))
}

/// One observed inference request.
#[derive(Debug, Clone, PartialEq)]
pub struct InferenceSample {
    pub model: String,
    pub ttft_ms: f64,
    pub itl_ms: f64,
    pub tokens_in: u64,
    pub tokens_out: u64,
    pub cache_hit: bool,
    pub error: bool,
}

/// One observed gateway request.
#[derive(Debug, Clone, PartialEq)]
pub struct GatewayRequest {
    pub key_id: String,
    pub tokens: u64,
    pub success: bool,
}

/// JSON-serializable view returned by `ai_metrics_snapshot`.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub struct AiMetricsSnapshot {
    pub inference_samples: usize,
    pub gateway_requests: usize,
    pub gateway_tokens: u64,
    pub ttft: Percentiles,
    pub itl: Percentiles,
    pub cache_hit_rate: Option<f64>,
    pub error_rate: Option<f64>,
    pub exception_rate: Option<f64>,
    pub tokens_per_second: Option<f64>,
}

/// Bounded, in-process telemetry buffer. Pure methods: no I/O, no receipts.
#[derive(Debug, Default)]
pub struct AiMetricsStore {
    inference: Vec<InferenceSample>,
    gateway: Vec<GatewayRequest>,
}

const MAX_SAMPLES: usize = 2048;

impl AiMetricsStore {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn record_inference_sample(
        &mut self,
        model: &str,
        ttft_ms: f64,
        itl_ms: f64,
        tokens_in: u64,
        tokens_out: u64,
        cache_hit: bool,
        error: bool,
    ) {
        if self.inference.len() >= MAX_SAMPLES {
            self.inference.remove(0);
        }
        self.inference.push(InferenceSample {
            model: model.to_string(),
            ttft_ms,
            itl_ms,
            tokens_in,
            tokens_out,
            cache_hit,
            error,
        });
    }

    pub fn record_gateway_request(&mut self, key_id: &str, tokens: u64, success: bool) {
        if self.gateway.len() >= MAX_SAMPLES {
            self.gateway.remove(0);
        }
        self.gateway.push(GatewayRequest {
            key_id: key_id.to_string(),
            tokens,
            success,
        });
    }

    pub fn inference_samples(&self) -> usize {
        self.inference.len()
    }

    pub fn gateway_requests(&self) -> usize {
        self.gateway.len()
    }

    pub fn snapshot(&self) -> AiMetricsSnapshot {
        let total = self.inference.len();
        let ttft_samples: Vec<f64> = self.inference.iter().map(|s| s.ttft_ms).collect();
        let itl_samples: Vec<f64> = self.inference.iter().map(|s| s.itl_ms).collect();
        let hits = self.inference.iter().filter(|s| s.cache_hit).count();
        let errors = self.inference.iter().filter(|s| s.error).count();

        // Non-error output tokens divided by their estimated generation time
        // (mean inter-token latency x emitted tokens). This is the only
        // throughput denominator available without instrumenting every call
        // site, and it is derived from real recorded samples.
        let tokens: u64 = self
            .inference
            .iter()
            .filter(|s| !s.error)
            .map(|s| s.tokens_out)
            .sum();
        let generation_ms: f64 = self
            .inference
            .iter()
            .filter(|s| !s.error && s.itl_ms > 0.0)
            .map(|s| s.itl_ms * s.tokens_out as f64)
            .sum();

        let gateway_total = self.gateway.len();
        let gateway_failures = self.gateway.iter().filter(|r| !r.success).count();
        let gateway_tokens = self.gateway.iter().map(|r| r.tokens).sum();

        AiMetricsSnapshot {
            inference_samples: total,
            gateway_requests: gateway_total,
            gateway_tokens,
            ttft: metrics_percentiles(&ttft_samples),
            itl: metrics_percentiles(&itl_samples),
            cache_hit_rate: cache_hit_rate(hits, total),
            error_rate: error_rate(errors, total),
            exception_rate: error_rate(gateway_failures, gateway_total),
            tokens_per_second: tokens_per_second(tokens, generation_ms),
        }
    }
}

static STORE: OnceLock<Mutex<AiMetricsStore>> = OnceLock::new();

fn store() -> &'static Mutex<AiMetricsStore> {
    STORE.get_or_init(|| Mutex::new(AiMetricsStore::new()))
}

/// Process-wide recording used by the command wrappers. Lock poisoning is not
/// fatal: telemetry must never take down the app.
pub fn record_inference_sample(
    model: &str,
    ttft_ms: f64,
    itl_ms: f64,
    tokens_in: u64,
    tokens_out: u64,
    cache_hit: bool,
    error: bool,
) {
    if let Ok(mut store) = store().lock() {
        store.record_inference_sample(
            model, ttft_ms, itl_ms, tokens_in, tokens_out, cache_hit, error,
        );
    }
}

/// Process-wide gateway outcome recording.
pub fn record_gateway_request(key_id: &str, tokens: u64, success: bool) {
    if let Ok(mut store) = store().lock() {
        store.record_gateway_request(key_id, tokens, success);
    }
}

pub fn global_snapshot() -> AiMetricsSnapshot {
    store()
        .lock()
        .map(|store| store.snapshot())
        .unwrap_or_default()
}

#[tauri::command(rename_all = "snake_case")]
pub fn ai_metrics_record(
    model: String,
    ttft_ms: f64,
    itl_ms: f64,
    tokens_in: u64,
    tokens_out: u64,
    cache_hit: bool,
    error: bool,
) -> AiMetricsSnapshot {
    record_inference_sample(
        &model, ttft_ms, itl_ms, tokens_in, tokens_out, cache_hit, error,
    );
    global_snapshot()
}

#[tauri::command(rename_all = "snake_case")]
pub fn ai_metrics_record_gateway_request(
    key_id: String,
    tokens: u64,
    success: bool,
) -> AiMetricsSnapshot {
    record_gateway_request(&key_id, tokens, success);
    global_snapshot()
}

#[tauri::command(rename_all = "snake_case")]
pub fn ai_metrics_snapshot() -> AiMetricsSnapshot {
    global_snapshot()
}
