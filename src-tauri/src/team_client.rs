use std::sync::{Arc, RwLock};

use tokio::task::JoinHandle;
use tokio::time::{interval, Duration};

use crate::team_host::{
    HostMessage, SharedModel, SharedSession, TeamConfigResponse, TeamEnforcementConfig,
    UsageReport,
};

// ---------------------------------------------------------------------------
// TeamClient — manages connection to a team host
// ---------------------------------------------------------------------------

/// Build a client whose redirects are re-gated by the egress policy. The initial
/// URL of every call below is gated separately; this closes the 302-to-denied-
/// host gap that `Client::new()`'s default redirect behaviour would leave open.
fn gated_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .redirect(crate::egress::egress_checked_redirect_policy())
        .build()
        .map_err(|e| format!("Failed to create HTTP client: {e}"))
}

pub struct TeamClient {
    host: RwLock<Option<String>>,
    token: RwLock<Option<String>>,
    enforcement_config: RwLock<Option<TeamEnforcementConfig>>,
    poll_handle: RwLock<Option<JoinHandle<()>>>,
    poll_interval_seconds: RwLock<u64>,
}

impl TeamClient {
    pub fn new() -> Self {
        Self {
            host: RwLock::new(None),
            token: RwLock::new(None),
            enforcement_config: RwLock::new(None),
            poll_handle: RwLock::new(None),
            poll_interval_seconds: RwLock::new(60),
        }
    }

    /// Store an enforcement config received from the team host.
    pub fn set_enforcement_config(&self, config: TeamEnforcementConfig) {
        *self.enforcement_config.write().unwrap() = Some(config);
    }

    /// Set the interval at which the team config poll task runs.
    pub fn set_poll_interval(&self, seconds: u64) {
        *self.poll_interval_seconds.write().unwrap() = seconds;
    }

    /// Fetch and apply the current team enforcement config from the host.
    pub async fn apply_team_config(&self) {
        if let Ok(response) = self.fetch_team_config().await {
            let config = TeamEnforcementConfig {
                force_local_only: response.force_local_only,
                enforce_shared_model_host: response.model_host.is_some(),
                shared_model_host_url: response.model_host,
                allowed_models: None,
                blocked_cloud_providers: if response.disabled_features.is_empty() {
                    None
                } else {
                    Some(response.disabled_features)
                },
                endpoint_id: response.endpoint_id.clone(),
                endpoint: response.endpoint.clone(),
                updated_at: chrono::Utc::now().timestamp_millis(),
            };
            self.set_enforcement_config(config);
        }
    }

    /// Spawn a background task that polls the team config at a fixed interval.
    pub fn start_config_poll(self: Arc<Self>) {
        let seconds = *self.poll_interval_seconds.read().unwrap();
        let this = self.clone();
        let handle = tokio::spawn(async move {
            let mut interval = interval(Duration::from_secs(seconds));
            loop {
                interval.tick().await;
                this.apply_team_config().await;
            }
        });
        if let Ok(mut guard) = self.poll_handle.write() {
            *guard = Some(handle);
        }
    }

    /// Return the last enforcement config received from the host, if any.
    pub fn enforcement_config(&self) -> Option<TeamEnforcementConfig> {
        self.enforcement_config.read().unwrap().clone()
    }

    /// Handle a push message from the team host, updating local state.
    pub fn handle_host_message(&self, message: HostMessage) {
        match message {
            HostMessage::EnforcementConfigUpdate(config) => {
                self.set_enforcement_config(config);
            }
        }
    }

    /// Connect to a team host.
    pub fn connect(&self, host: String, token: String) {
        *self.host.write().unwrap() = Some(host);
        *self.token.write().unwrap() = Some(token);
    }

    /// Disconnect from the team host.
    pub fn disconnect(&self) {
        if let Ok(mut handle) = self.poll_handle.write() {
            if let Some(h) = handle.take() {
                h.abort();
            }
        }
        *self.host.write().unwrap() = None;
        *self.token.write().unwrap() = None;
    }

    pub fn is_connected(&self) -> bool {
        self.host.read().unwrap().is_some()
    }

    pub fn connection_info(&self) -> Option<(String, String)> {
        let host = self.host.read().unwrap().clone()?;
        let token = self.token.read().unwrap().clone()?;
        Some((host, token))
    }

    /// Fetch available models from the team host.
    pub async fn fetch_models(&self) -> Result<Vec<SharedModel>, String> {
        let (host, token) = self.connection_info().ok_or("Not connected to a team")?;
        let url = format!("{host}/v1/models");
        crate::egress::ensure_egress_allowed(&url).map_err(|e| e.to_string())?;
        let client = gated_client()?;
        let resp = client
            .get(&url)
            .header("Authorization", format!("Bearer {token}"))
            .send()
            .await
            .map_err(|e| format!("Failed to fetch models: {e}"))?;
        resp.json()
            .await
            .map_err(|e| format!("Failed to parse models: {e}"))
    }

    /// Fetch shared sessions from the team host.
    pub async fn fetch_shared_sessions(&self) -> Result<Vec<SharedSession>, String> {
        let (host, token) = self.connection_info().ok_or("Not connected to a team")?;
        let url = format!("{host}/v1/sessions");
        crate::egress::ensure_egress_allowed(&url).map_err(|e| e.to_string())?;
        let client = gated_client()?;
        let resp = client
            .get(&url)
            .header("Authorization", format!("Bearer {token}"))
            .send()
            .await
            .map_err(|e| format!("Failed to fetch sessions: {e}"))?;
        resp.json()
            .await
            .map_err(|e| format!("Failed to parse sessions: {e}"))
    }

    /// Fetch team config (enforced settings) from the team host.
    pub async fn fetch_team_config(&self) -> Result<TeamConfigResponse, String> {
        let (host, token) = self.connection_info().ok_or("Not connected to a team")?;
        let url = format!("{host}/v1/config");
        crate::egress::ensure_egress_allowed(&url).map_err(|e| e.to_string())?;
        let client = gated_client()?;
        let resp = client
            .get(&url)
            .header("Authorization", format!("Bearer {token}"))
            .send()
            .await
            .map_err(|e| format!("Failed to fetch config: {e}"))?;
        resp.json()
            .await
            .map_err(|e| format!("Failed to parse config: {e}"))
    }

    /// Validate the connection token against the team host.
    pub async fn validate_connection(&self) -> Result<bool, String> {
        let (host, token) = self.connection_info().ok_or("Not connected to a team")?;
        let url = format!("{host}/v1/validate_token");
        crate::egress::ensure_egress_allowed(&url).map_err(|e| e.to_string())?;
        let client = gated_client()?;
        let resp = client
            .post(&url)
            .json(&serde_json::json!({ "token": token }))
            .send()
            .await
            .map_err(|e| format!("Failed to validate: {e}"))?;
        let result: serde_json::Value = resp
            .json()
            .await
            .map_err(|e| format!("Failed to parse response: {e}"))?;
        Ok(result["valid"].as_bool().unwrap_or(false))
    }

    /// Share a session on the team host.
    pub async fn share_session(
        &self,
        session_id: &str,
        title: &str,
    ) -> Result<SharedSession, String> {
        let (host, token) = self.connection_info().ok_or("Not connected to a team")?;
        let url = format!("{host}/v1/sessions/share");
        crate::egress::ensure_egress_allowed(&url).map_err(|e| e.to_string())?;
        let client = gated_client()?;
        let resp = client
            .post(&url)
            .header("Authorization", format!("Bearer {token}"))
            .json(&serde_json::json!({
                "session_id": session_id,
                "title": title,
            }))
            .send()
            .await
            .map_err(|e| format!("Failed to share session: {e}"))?;
        resp.json()
            .await
            .map_err(|e| format!("Failed to parse response: {e}"))
    }

    /// Fetch usage report from the team host (IT admin only).
    pub async fn fetch_usage_report(&self) -> Result<UsageReport, String> {
        let (host, token) = self.connection_info().ok_or("Not connected to a team")?;
        let url = format!("{host}/v1/usage");
        crate::egress::ensure_egress_allowed(&url).map_err(|e| e.to_string())?;
        let client = gated_client()?;
        let resp = client
            .get(&url)
            .header("Authorization", format!("Bearer {token}"))
            .send()
            .await
            .map_err(|e| format!("Failed to fetch usage: {e}"))?;
        resp.json()
            .await
            .map_err(|e| format!("Failed to parse usage: {e}"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn apply_team_config_stores_enforcement_config() {
        let client = TeamClient::new();
        let config = TeamEnforcementConfig {
            force_local_only: true,
            enforce_shared_model_host: false,
            shared_model_host_url: None,
            allowed_models: None,
            blocked_cloud_providers: Some(vec!["openai".to_string()]),
            endpoint_id: None,
            endpoint: None,
            updated_at: 1234567890,
        };
        client.set_enforcement_config(config.clone());
        assert_eq!(client.enforcement_config(), Some(config));
    }
}
