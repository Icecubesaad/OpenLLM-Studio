use serde::{Deserialize, Serialize};
use std::sync::Arc;
use tokio::sync::Mutex;
use chrono::{DateTime, Utc};
use std::fs;
use std::path::PathBuf;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LicenseInfo {
    pub status: String,
    pub customer_email: Option<String>,
    pub plan_name: Option<String>,
    pub expires_at: Option<String>,
    pub membership_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct CachedLicense {
    info: LicenseInfo,
    hwid: String,
    cached_at: DateTime<Utc>,
}

pub struct SubscriptionState {
    cached_license: Arc<Mutex<Option<CachedLicense>>>,
    client: reqwest::Client,
    whop_api_key: String,
    whop_app_id: String,
    app_data_dir: PathBuf,
}

impl SubscriptionState {
    pub fn new(whop_api_key: String, whop_app_id: String, app_data_dir: PathBuf) -> Self {
        // Try to load cached license from disk
        let cached = Self::load_from_disk(&app_data_dir);
        Self {
            cached_license: Arc::new(Mutex::new(cached)),
            client: reqwest::Client::new(),
            whop_api_key,
            whop_app_id,
            app_data_dir,
        }
    }

    /// Validate a license key with the Whop API
    pub async fn validate_license_key(&self, key: &str) -> Result<LicenseInfo, String> {
        let url = format!("https://api.whop.com/api/v2/memberships/{}/validate_license", key);

        let response = self.client
            .post(&url)
            .header("Authorization", format!("Bearer {}", self.whop_api_key))
            .json(&serde_json::json!({
                "metadata": {
                    "hwid": self.get_hwid()
                }
            }))
            .send()
            .await
            .map_err(|e| format!("Network error: {}", e))?;

        if !response.status().is_success() {
            let status = response.status();
            let body = response.text().await.unwrap_or_default();
            return Err(format!("Whop API error ({}): {}", status, body));
        }

        let data: serde_json::Value = response.json().await
            .map_err(|e| format!("Parse error: {}", e))?;

        let info = LicenseInfo {
            status: data.get("status")
                .and_then(|v| v.as_str())
                .unwrap_or("unknown")
                .to_string(),
            customer_email: data.get("customer")
                .and_then(|v| v.get("email"))
                .and_then(|v| v.as_str())
                .map(|s| s.to_string()),
            plan_name: data.get("plan")
                .and_then(|v| v.get("name"))
                .and_then(|v| v.as_str())
                .map(|s| s.to_string()),
            expires_at: None, // Whop doesn't expose expiry directly for recurring
            membership_id: data.get("id")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string()),
        };

        Ok(info)
    }

    /// Activate a license key: validate, cache, and bind HWID
    pub async fn activate_license(&self, key: &str) -> Result<LicenseInfo, String> {
        let info = self.validate_license_key(key).await?;

        if info.status != "active" && info.status != "trialing" {
            return Err(format!("License is not active (status: {})", info.status));
        }

        let cached = CachedLicense {
            info: info.clone(),
            hwid: self.get_hwid(),
            cached_at: Utc::now(),
        };

        // Save to memory and disk
        {
            let mut lock = self.cached_license.lock().await;
            *lock = Some(cached.clone());
        }
        self.save_to_disk(&cached);

        Ok(info)
    }

    /// Deactivate the current license
    pub async fn deactivate_license(&self) -> Result<(), String> {
        {
            let mut lock = self.cached_license.lock().await;
            *lock = None;
        }
        self.delete_from_disk();
        Ok(())
    }

    /// Check if the user has an active Pro subscription
    pub async fn is_pro(&self) -> bool {
        let lock = self.cached_license.lock().await;
        if let Some(cached) = lock.as_ref() {
            // Check if cache is within 7-day offline grace period
            let now = Utc::now();
            let age = now.signed_duration_since(cached.cached_at);
            if age.num_days() > 7 {
                return false;
            }
            return cached.info.status == "active" || cached.info.status == "trialing";
        }
        false
    }

    /// Get current subscription status
    pub async fn get_subscription_status(&self) -> Option<LicenseInfo> {
        let lock = self.cached_license.lock().await;
        lock.as_ref().map(|c| c.info.clone())
    }

    /// Refresh the license if cache is older than 24 hours
    pub async fn refresh_if_needed(&self) -> Result<(), String> {
        let membership_id = {
            let lock = self.cached_license.lock().await;
            match lock.as_ref() {
                Some(cached) => {
                    let age = Utc::now().signed_duration_since(cached.cached_at);
                    if age.num_hours() < 24 {
                        return Ok(()); // Cache is fresh
                    }
                    cached.info.membership_id.clone()
                }
                None => return Ok(()), // No license to refresh
            }
        };

        if let Some(key) = membership_id {
            match self.validate_license_key(&key).await {
                Ok(info) => {
                    let cached = CachedLicense {
                        info,
                        hwid: self.get_hwid(),
                        cached_at: Utc::now(),
                    };
                    {
                        let mut lock = self.cached_license.lock().await;
                        *lock = Some(cached.clone());
                    }
                    self.save_to_disk(&cached);
                    Ok(())
                }
                Err(e) => Err(format!("Failed to refresh license: {}", e)),
            }
        } else {
            Ok(())
        }
    }

    /// Generate a hardware ID from machine-specific info
    fn get_hwid(&self) -> String {
        use std::process::Command;
        let hostname = Command::new("hostname")
            .output()
            .ok()
            .and_then(|o| String::from_utf8(o.stdout).ok())
            .unwrap_or_default()
            .trim()
            .to_string();

        // On Windows, use volume serial number
        let disk_serial = if cfg!(windows) {
            Command::new("cmd")
                .args(["/C", "vol C:"])
                .output()
                .ok()
                .and_then(|o| String::from_utf8(o.stdout).ok())
                .unwrap_or_default()
        } else {
            String::new()
        };

        // Simple hash of hostname + disk serial
        let raw = format!("{}:{}", hostname, disk_serial);
        let hash: String = raw.chars()
            .map(|c| format!("{:02x}", c as u32))
            .collect();
        // Take first 32 chars as HWID
        hash.chars().take(32).collect()
    }

    fn cache_path(app_data_dir: &PathBuf) -> PathBuf {
        app_data_dir.join("license_cache.json")
    }

    fn load_from_disk(app_data_dir: &PathBuf) -> Option<CachedLicense> {
        let path = Self::cache_path(app_data_dir);
        fs::read_to_string(&path).ok().and_then(|s| {
            serde_json::from_str(&s).ok()
        })
    }

    fn save_to_disk(&self, cached: &CachedLicense) {
        let path = Self::cache_path(&self.app_data_dir);
        if let Ok(s) = serde_json::to_string_pretty(cached) {
            let _ = fs::create_dir_all(&self.app_data_dir);
            let _ = fs::write(&path, s);
        }
    }

    fn delete_from_disk(&self) {
        let path = Self::cache_path(&self.app_data_dir);
        let _ = fs::remove_file(&path);
    }
}

// ─── Tauri Commands ───

#[tauri::command]
pub async fn activate_license(
    state: tauri::State<'_, SubscriptionState>,
    key: String,
) -> Result<LicenseInfo, String> {
    state.activate_license(&key).await
}

#[tauri::command]
pub async fn whop_deactivate_license(
    state: tauri::State<'_, SubscriptionState>,
) -> Result<(), String> {
    state.deactivate_license().await
}

#[tauri::command]
pub async fn get_subscription_status(
    state: tauri::State<'_, SubscriptionState>,
) -> Result<Option<LicenseInfo>, String> {
    Ok(state.get_subscription_status().await)
}
