use std::sync::RwLock;

use crate::team_host::{
    SharedModel, SharedSession, TeamConfigResponse, UsageReport,
};

// ---------------------------------------------------------------------------
// TeamClient — manages connection to a team host
// ---------------------------------------------------------------------------

pub struct TeamClient {
    host: RwLock<Option<String>>,
    token: RwLock<Option<String>>,
}

impl TeamClient {
    pub fn new() -> Self {
        Self {
            host: RwLock::new(None),
            token: RwLock::new(None),
        }
    }

    /// Connect to a team host.
    pub fn connect(&self, host: String, token: String) {
        *self.host.write().unwrap() = Some(host);
        *self.token.write().unwrap() = Some(token);
    }

    /// Disconnect from the team host.
    pub fn disconnect(&self) {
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
        let client = reqwest::Client::new();
        let resp = client
            .get(format!("{host}/v1/models"))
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
        let client = reqwest::Client::new();
        let resp = client
            .get(format!("{host}/v1/sessions"))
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
        let client = reqwest::Client::new();
        let resp = client
            .get(format!("{host}/v1/config"))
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
        let client = reqwest::Client::new();
        let resp = client
            .post(format!("{host}/v1/validate_token"))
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
        let client = reqwest::Client::new();
        let resp = client
            .post(format!("{host}/v1/sessions/share"))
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
        let client = reqwest::Client::new();
        let resp = client
            .get(format!("{host}/v1/usage"))
            .header("Authorization", format!("Bearer {token}"))
            .send()
            .await
            .map_err(|e| format!("Failed to fetch usage: {e}"))?;
        resp.json()
            .await
            .map_err(|e| format!("Failed to parse usage: {e}"))
    }
}
