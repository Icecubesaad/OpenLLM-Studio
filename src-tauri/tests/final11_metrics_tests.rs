//! FINAL ROUND 11 — AI telemetry / metrics coverage acceptance tests.
//!
//! Exercises the shipped `ai_metrics.rs` source via `#[path]` so the real
//! aggregators (not copies) are tested. The module is self-contained: no DB,
//! no Tauri runtime, no receipts.

#[path = "../src/ai_metrics.rs"]
mod ai_metrics;

use ai_metrics::*;

// ── Percentile math ────────────────────────────────────────────────────────

#[test]
fn final11_percentiles_empty_series_is_never_zero() {
    let p = metrics_percentiles(&[]);
    assert_eq!(p, Percentiles::default());
    assert_eq!(p.p50, None);
    assert_eq!(p.p95, None);
    assert_eq!(p.p99, None);
}

#[test]
fn final11_percentiles_nearest_rank_math() {
    let samples = [10.0, 20.0, 30.0, 40.0, 50.0, 60.0, 70.0, 80.0, 90.0, 100.0];
    let p = metrics_percentiles(&samples);
    // ceil(0.50 * 10) = rank 5 -> index 4 -> 50
    assert_eq!(p.p50, Some(50.0));
    // ceil(0.95 * 10) = rank 10 -> index 9 -> 100
    assert_eq!(p.p95, Some(100.0));
    assert_eq!(p.p99, Some(100.0));

    let single = metrics_percentiles(&[42.0]);
    assert_eq!(single.p50, Some(42.0));
    assert_eq!(single.p95, Some(42.0));
    assert_eq!(single.p99, Some(42.0));
}

#[test]
fn final11_percentiles_p99_tracks_the_outlier() {
    // With 99 samples, nearest-rank p99 is rank 99 — the last (outlier) value.
    let mut samples = vec![100.0; 98];
    samples.push(9999.0);
    let p = metrics_percentiles(&samples);
    assert_eq!(p.p50, Some(100.0));
    assert_eq!(p.p95, Some(100.0));
    assert_eq!(p.p99, Some(9999.0));
}

#[test]
fn final11_percentiles_ignore_non_finite_and_negative_samples() {
    let p = metrics_percentiles(&[f64::NAN, f64::INFINITY, -5.0, 8.0, 12.0]);
    assert_eq!(p.p50, Some(8.0));
    assert_eq!(p.p99, Some(12.0));
    assert_eq!(metrics_percentiles(&[f64::NAN, -1.0]), Percentiles::default());
}

// ── Rates, throughput and cost ─────────────────────────────────────────────

#[test]
fn final11_cache_hit_rate_has_no_zero_sample_fallback() {
    assert_eq!(cache_hit_rate(0, 0), None);
    assert_eq!(cache_hit_rate(3, 4), Some(0.75));
    assert_eq!(cache_hit_rate(0, 5), Some(0.0));
    // A bad caller cannot push the ratio above 1.
    assert_eq!(cache_hit_rate(9, 4), Some(1.0));
}

#[test]
fn final11_error_rate_has_no_zero_sample_fallback() {
    assert_eq!(error_rate(0, 0), None);
    assert_eq!(error_rate(1, 5), Some(0.2));
    assert_eq!(error_rate(2, 4), Some(0.5));
}

#[test]
fn final11_tokens_per_second_requires_a_real_window() {
    assert_eq!(tokens_per_second(0, 0.0), None);
    assert_eq!(tokens_per_second(100, 0.0), None);
    assert_eq!(tokens_per_second(100, -5.0), None);
    assert_eq!(tokens_per_second(100, f64::NAN), None);
    assert_eq!(tokens_per_second(1_000, 1_000.0), Some(1_000.0));
    assert_eq!(tokens_per_second(200, 100.0), Some(2_000.0));
}

#[test]
fn final11_cost_per_outcome_requires_an_outcome() {
    assert_eq!(cost_per_outcome(0, 500.0), None);
    assert_eq!(cost_per_outcome(5, f64::NAN), None);
    assert_eq!(cost_per_outcome(5, -1.0), None);
    assert_eq!(cost_per_outcome(5, 250.0), Some(50.0));
}

// ── Store + snapshot ───────────────────────────────────────────────────────

#[test]
fn final11_empty_snapshot_reports_none_not_zero() {
    let store = AiMetricsStore::new();
    let snap = store.snapshot();
    assert_eq!(snap.inference_samples, 0);
    assert_eq!(snap.gateway_requests, 0);
    assert_eq!(snap.gateway_tokens, 0);
    assert_eq!(snap.ttft, Percentiles::default());
    assert_eq!(snap.itl, Percentiles::default());
    assert_eq!(snap.cache_hit_rate, None);
    assert_eq!(snap.error_rate, None);
    assert_eq!(snap.exception_rate, None);
    assert_eq!(snap.tokens_per_second, None);
}

#[test]
fn final11_recorded_inference_samples_drive_the_snapshot() {
    let mut store = AiMetricsStore::new();
    store.record_inference_sample("llama3.2:3b", 120.0, 20.0, 100, 50, true, false);
    store.record_inference_sample("llama3.2:3b", 380.0, 60.0, 80, 40, false, false);
    store.record_inference_sample("llama3.2:3b", 800.0, 10.0, 60, 30, false, true);

    let snap = store.snapshot();
    assert_eq!(snap.inference_samples, 3);
    assert_eq!(snap.ttft.p50, Some(380.0));
    assert_eq!(snap.ttft.p99, Some(800.0));
    assert_eq!(snap.itl.p99, Some(60.0));
    // 1 cache hit / 3 samples, 1 error / 3 samples.
    assert!((snap.cache_hit_rate.unwrap() - 1.0 / 3.0).abs() < 1e-9);
    assert!((snap.error_rate.unwrap() - 1.0 / 3.0).abs() < 1e-9);
    // Errors are excluded from throughput; 90 tokens over (20*50 + 60*40) ms.
    assert!(snap.tokens_per_second.unwrap() > 0.0);
}

#[test]
fn final11_gateway_requests_drive_exception_rate() {
    let mut store = AiMetricsStore::new();
    store.record_gateway_request("key-1", 100, true);
    store.record_gateway_request("key-2", 200, false);
    store.record_gateway_request("key-1", 300, true);

    let snap = store.snapshot();
    assert_eq!(snap.gateway_requests, 3);
    assert_eq!(snap.gateway_tokens, 600);
    assert!((snap.exception_rate.unwrap() - 1.0 / 3.0).abs() < 1e-9);
    // No inference samples were recorded, so their series stay empty.
    assert_eq!(snap.cache_hit_rate, None);
    assert_eq!(snap.ttft, Percentiles::default());
}

#[test]
fn final11_snapshot_serializes_to_snake_case() {
    let mut store = AiMetricsStore::new();
    store.record_inference_sample("m", 10.0, 2.0, 1, 2, true, false);
    let json = serde_json::to_value(store.snapshot()).expect("snapshot JSON");
    for key in [
        "inference_samples",
        "gateway_requests",
        "gateway_tokens",
        "ttft",
        "itl",
        "cache_hit_rate",
        "error_rate",
        "exception_rate",
        "tokens_per_second",
    ] {
        assert!(json.get(key).is_some(), "missing snake_case key: {key}");
    }
    assert!(json["ttft"].get("p99").is_some());
}
