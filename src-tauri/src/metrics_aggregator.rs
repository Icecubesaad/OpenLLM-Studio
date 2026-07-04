use axum::{
    http::StatusCode,
    response::{IntoResponse, Response},
    routing::get,
    Router,
};
use std::collections::HashMap;
use std::net::SocketAddr;
use std::sync::{Arc, Mutex};

/// A snapshot of per-node llama-server metrics.
#[derive(Debug, Clone, Default)]
pub struct NodeMetrics {
    pub node_id: String,
    pub vram_total_gb: f64,
    pub vram_free_gb: f64,
    pub tokens_per_second: f64,
    pub healthy: bool,
}

/// Aggregates llama-server `--metrics` Prometheus text from all cluster nodes
/// and exposes a single `/metrics` endpoint for the UI dashboard.
#[derive(Debug, Clone, Default)]
pub struct MetricsAggregator {
    samples: Arc<Mutex<HashMap<String, NodeMetrics>>>,
}

impl MetricsAggregator {
    pub fn new() -> Self {
        Self::default()
    }

    /// Register or update a node's latest metrics snapshot.
    pub fn record(&self, node_id: &str, metrics: NodeMetrics) {
        let mut samples = self.samples.lock().unwrap();
        samples.insert(node_id.to_string(), metrics);
    }

    /// Remove a node from aggregation.
    pub fn remove(&self, node_id: &str) {
        let mut samples = self.samples.lock().unwrap();
        samples.remove(node_id);
    }

    /// Build aggregated Prometheus text from the latest snapshots.
    pub fn aggregate(&self) -> String {
        let samples = self.samples.lock().unwrap();
        let mut out = String::new();
        out.push_str("# HELP openllm_node_vram_total_gb Total GPU VRAM per node\n");
        out.push_str("# TYPE openllm_node_vram_total_gb gauge\n");
        for m in samples.values() {
            out.push_str(&format!(
                "openllm_node_vram_total_gb{{node=\"{}\"}} {}\n",
                m.node_id, m.vram_total_gb
            ));
        }

        out.push_str("# HELP openllm_node_vram_free_gb Free GPU VRAM per node\n");
        out.push_str("# TYPE openllm_node_vram_free_gb gauge\n");
        for m in samples.values() {
            out.push_str(&format!(
                "openllm_node_vram_free_gb{{node=\"{}\"}} {}\n",
                m.node_id, m.vram_free_gb
            ));
        }

        out.push_str("# HELP openllm_node_tokens_per_second Inference throughput per node\n");
        out.push_str("# TYPE openllm_node_tokens_per_second gauge\n");
        for m in samples.values() {
            out.push_str(&format!(
                "openllm_node_tokens_per_second{{node=\"{}\"}} {}\n",
                m.node_id, m.tokens_per_second
            ));
        }

        out.push_str("# HELP openllm_node_healthy Whether the node is healthy\n");
        out.push_str("# TYPE openllm_node_healthy gauge\n");
        for m in samples.values() {
            let value = if m.healthy { 1.0 } else { 0.0 };
            out.push_str(&format!(
                "openllm_node_healthy{{node=\"{}\"}} {}\n",
                m.node_id, value
            ));
        }

        out
    }

    /// Start the aggregator HTTP server on `addr`.
    ///
    /// Exposes:
    /// - `GET /metrics` — aggregated Prometheus text from all nodes.
    /// - `GET /health` — liveness/readiness probe, returns 200 OK.
    ///
    /// This is a blocking call intended to be spawned on its own task.
    /// Returns the first bind or serve error so callers can log/retry.
    pub async fn start(self, addr: SocketAddr) -> std::io::Result<()> {
        let metrics_state = self.clone();
        let app = Router::new()
            .route(
                "/metrics",
                get(move || async move {
                    let body = metrics_state.aggregate();
                    Response::builder()
                        .status(StatusCode::OK)
                        .header("content-type", "text/plain; charset=utf-8")
                        .body(body)
                        .unwrap()
                }),
            )
            .route("/health", get(|| async { "ok" }));

        let listener = tokio::net::TcpListener::bind(addr).await?;
        axum::serve(listener, app).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn aggregator_serves_prometheus_text() {
        let aggregator = MetricsAggregator::new();
        aggregator.record(
            "node-a",
            NodeMetrics {
                node_id: "node-a".to_string(),
                vram_total_gb: 24.0,
                vram_free_gb: 18.0,
                tokens_per_second: 42.5,
                healthy: true,
            },
        );

        let addr: SocketAddr = "127.0.0.1:0".parse().unwrap();
        let listener = tokio::net::TcpListener::bind(addr).await.unwrap();
        let port = listener.local_addr().unwrap().port();

        let agg = aggregator.clone();
        tokio::spawn(async move {
            let app = Router::new().route("/metrics", get(move || async move {
                let body = agg.aggregate();
                Response::builder()
                    .status(StatusCode::OK)
                    .header("content-type", "text/plain; charset=utf-8")
                    .body(body)
                    .unwrap()
            }));
            axum::serve(listener, app).await.unwrap();
        });

        // Give the server a moment to start.
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;

        let url = format!("http://127.0.0.1:{}/metrics", port);
        let text = reqwest::get(&url).await.unwrap().text().await.unwrap();

        assert!(text.contains("openllm_node_vram_total_gb{node=\"node-a\"} 24"));
        assert!(text.contains("openllm_node_tokens_per_second{node=\"node-a\"} 42.5"));
        assert!(text.contains("openllm_node_healthy{node=\"node-a\"} 1"));
    }
}
