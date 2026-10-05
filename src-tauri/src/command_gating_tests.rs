//! Command-level tier-rejection tests.
//!
//! Every B2B command in `commands.rs` now begins with a
//! `license_manager.require_feature(crate::license_manager::Feature::X)?` call.
//! These tests verify that a Free-tier `LicenseManager` rejects each of those
//! feature gates, which is the exact error path a Free/Pro caller hits when
//! invoking the gated commands.

#[cfg(test)]
mod tests {
    use crate::license_manager::{Feature, LicenseManager};
    use rusqlite::Connection;
    use tempfile::NamedTempFile;

    fn init_license_db(path: &std::path::Path) {
        let conn = Connection::open(path).unwrap();
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS licenses_v2 (
                id INTEGER PRIMARY KEY,
                key_hash TEXT NOT NULL,
                tier TEXT NOT NULL,
                email TEXT,
                license_type TEXT,
                activated_at INTEGER,
                expires_at INTEGER,
                offline_until INTEGER,
                seat_limit INTEGER,
                metadata TEXT
            );",
        )
        .unwrap();
    }

    fn free_manager() -> (LicenseManager, NamedTempFile) {
        let tmp = NamedTempFile::new().unwrap();
        init_license_db(tmp.path());
        let manager = crate::license_manager::test_support::manager(tmp.path().to_path_buf());
        manager.load_from_db().unwrap();
        (manager, tmp)
    }

    /// Assert that the given feature is rejected for a freshly created
    /// Free-tier license manager.
    fn assert_feature_rejected_on_free(feature: Feature) {
        let (manager, _tmp) = free_manager();
        let result = manager.require_feature(feature);
        assert!(
            result.is_err(),
            "expected Free tier to be rejected for {:?}, got Ok",
            feature
        );
        let err = result.unwrap_err();
        assert!(
            err.contains("higher tier"),
            "expected a tier error, got: {}",
            err
        );
    }

    // Macro: emit one async test per gated command that checks the feature
    // gate the command uses. The command name appears in the test name so
    // failures map directly back to a command.
    macro_rules! gated_command_rejects_free_tier {
        ($test_name:ident, $feature:expr) => {
            #[tokio::test]
            async fn $test_name() {
                assert_feature_rejected_on_free($feature);
            }
        };
    }

    // Team host / remote workforce (Team+)
    gated_command_rejects_free_tier!(start_team_host_rejects_free_tier, Feature::TeamDashboard);
    gated_command_rejects_free_tier!(stop_team_host_rejects_free_tier, Feature::TeamDashboard);
    gated_command_rejects_free_tier!(get_team_host_status_rejects_free_tier, Feature::TeamDashboard);
    gated_command_rejects_free_tier!(connect_team_host_rejects_free_tier, Feature::TeamDashboard);
    gated_command_rejects_free_tier!(disconnect_team_host_rejects_free_tier, Feature::TeamDashboard);
    gated_command_rejects_free_tier!(is_using_remote_host_rejects_free_tier, Feature::TeamDashboard);
    gated_command_rejects_free_tier!(get_team_host_persist_rejects_free_tier, Feature::TeamDashboard);
    gated_command_rejects_free_tier!(set_team_host_persist_rejects_free_tier, Feature::TeamDashboard);

    // Audit & compliance (Pro+)
    gated_command_rejects_free_tier!(query_audit_events_rejects_free_tier, Feature::ComplianceExport);
    gated_command_rejects_free_tier!(export_audit_events_rejects_free_tier, Feature::ComplianceExport);
    gated_command_rejects_free_tier!(log_access_event_rejects_free_tier, Feature::ComplianceExport);
    gated_command_rejects_free_tier!(generate_access_control_report_rejects_free_tier, Feature::ComplianceExport);

    // Enterprise compliance reports
    gated_command_rejects_free_tier!(generate_soc2_evidence_package_rejects_free_tier, Feature::CustomReportTemplates);
    gated_command_rejects_free_tier!(render_custom_compliance_report_rejects_free_tier, Feature::CustomReportTemplates);

    // Air-gap / data residency (Enterprise)
    gated_command_rejects_free_tier!(set_air_gap_mode_rejects_free_tier, Feature::AirGap);
    gated_command_rejects_free_tier!(check_url_allowed_rejects_free_tier, Feature::AirGap);
    gated_command_rejects_free_tier!(get_data_residency_config_rejects_free_tier, Feature::AirGap);
    gated_command_rejects_free_tier!(set_data_residency_config_rejects_free_tier, Feature::AirGap);

    // Team member management (Team+)
    gated_command_rejects_free_tier!(list_team_members_rejects_free_tier, Feature::TeamDashboard);
    gated_command_rejects_free_tier!(invite_team_member_rejects_free_tier, Feature::TeamDashboard);
    gated_command_rejects_free_tier!(revoke_seat_rejects_free_tier, Feature::TeamDashboard);
    gated_command_rejects_free_tier!(update_member_role_rejects_free_tier, Feature::TeamDashboard);

    // Prompt library (Team+)
    gated_command_rejects_free_tier!(list_prompts_rejects_free_tier, Feature::TeamDashboard);
    gated_command_rejects_free_tier!(create_prompt_rejects_free_tier, Feature::TeamDashboard);
    gated_command_rejects_free_tier!(delete_prompt_rejects_free_tier, Feature::TeamDashboard);
    gated_command_rejects_free_tier!(update_prompt_rejects_free_tier, Feature::TeamDashboard);
    gated_command_rejects_free_tier!(get_prompt_versions_rejects_free_tier, Feature::TeamDashboard);
    gated_command_rejects_free_tier!(rollback_prompt_rejects_free_tier, Feature::TeamDashboard);

    // Shared model registry (Team+)
    gated_command_rejects_free_tier!(list_published_models_rejects_free_tier, Feature::SharedRegistry);
    gated_command_rejects_free_tier!(publish_model_to_registry_rejects_free_tier, Feature::SharedRegistry);
    gated_command_rejects_free_tier!(unpublish_model_rejects_free_tier, Feature::SharedRegistry);

    // Shared sessions (Team+)
    gated_command_rejects_free_tier!(list_shared_sessions_rejects_free_tier, Feature::SharedSessions);
    gated_command_rejects_free_tier!(share_agent_session_rejects_free_tier, Feature::SharedSessions);
    gated_command_rejects_free_tier!(share_agent_session_full_rejects_free_tier, Feature::SharedSessions);
    gated_command_rejects_free_tier!(get_shared_session_context_rejects_free_tier, Feature::SharedSessions);
    gated_command_rejects_free_tier!(continue_shared_session_rejects_free_tier, Feature::SharedSessions);
    gated_command_rejects_free_tier!(update_shared_session_permission_rejects_free_tier, Feature::SharedSessions);
    gated_command_rejects_free_tier!(delete_shared_session_rejects_free_tier, Feature::SharedSessions);

    // Settings enforcement (Team+)
    gated_command_rejects_free_tier!(push_team_enforcement_rejects_free_tier, Feature::SettingsEnforcement);
    gated_command_rejects_free_tier!(update_team_enforcement_config_rejects_free_tier, Feature::SettingsEnforcement);
    gated_command_rejects_free_tier!(get_team_enforcement_rejects_free_tier, Feature::SettingsEnforcement);

    // Shared inference endpoints (Team+)
    gated_command_rejects_free_tier!(list_shared_inference_endpoints_rejects_free_tier, Feature::SharedRegistry);
    gated_command_rejects_free_tier!(save_shared_inference_endpoint_rejects_free_tier, Feature::SharedRegistry);
    gated_command_rejects_free_tier!(delete_shared_inference_endpoint_rejects_free_tier, Feature::SharedRegistry);

    // Usage reporting (Team+)
    gated_command_rejects_free_tier!(get_usage_stats_rejects_free_tier, Feature::UsageReportingApi);
    gated_command_rejects_free_tier!(get_usage_by_member_rejects_free_tier, Feature::UsageReportingApi);
    gated_command_rejects_free_tier!(get_usage_by_model_rejects_free_tier, Feature::UsageReportingApi);
    gated_command_rejects_free_tier!(get_team_billing_stats_rejects_free_tier, Feature::UsageReportingApi);
    gated_command_rejects_free_tier!(list_agent_sessions_count_rejects_free_tier, Feature::UsageReportingApi);

    // Proxy (Enterprise)
    gated_command_rejects_free_tier!(get_proxy_settings_rejects_free_tier, Feature::ProxySupport);
    gated_command_rejects_free_tier!(set_proxy_settings_rejects_free_tier, Feature::ProxySupport);

    // SSO (Enterprise)
    gated_command_rejects_free_tier!(sso_configure_sso_rejects_free_tier, Feature::Sso);
    gated_command_rejects_free_tier!(sso_get_sso_config_rejects_free_tier, Feature::Sso);
    gated_command_rejects_free_tier!(sso_is_sso_enabled_rejects_free_tier, Feature::Sso);
    gated_command_rejects_free_tier!(sso_begin_oidc_auth_rejects_free_tier, Feature::Sso);
    gated_command_rejects_free_tier!(sso_complete_oidc_auth_rejects_free_tier, Feature::Sso);
    gated_command_rejects_free_tier!(sso_process_saml_response_rejects_free_tier, Feature::Sso);
    gated_command_rejects_free_tier!(sso_get_sso_session_rejects_free_tier, Feature::Sso);
    gated_command_rejects_free_tier!(sso_has_valid_sso_session_rejects_free_tier, Feature::Sso);
    gated_command_rejects_free_tier!(sso_sso_sign_out_rejects_free_tier, Feature::Sso);

    #[tokio::test]
    async fn sso_feature_rejects_pro_and_team() {
        for key in ["PRO-test-00000000", "TEAM-test-00000000"] {
            let tmp = NamedTempFile::new().unwrap();
            init_license_db(tmp.path());
            let manager = crate::license_manager::test_support::manager(tmp.path().to_path_buf());
            manager.activate(&crate::license_manager::test_support::token(key)).await.unwrap();
            assert!(
                manager.require_feature(Feature::Sso).is_err(),
                "{key} should be rejected for Feature::Sso"
            );
        }
    }

    // IT Administration (Enterprise)
    gated_command_rejects_free_tier!(apply_deployment_config_rejects_free_tier, Feature::AirGap);
    gated_command_rejects_free_tier!(load_deployment_config_rejects_free_tier, Feature::AirGap);
    gated_command_rejects_free_tier!(get_auto_update_config_rejects_free_tier, Feature::AutoUpdateControl);
    gated_command_rejects_free_tier!(set_auto_update_config_rejects_free_tier, Feature::AutoUpdateControl);
    gated_command_rejects_free_tier!(export_gpo_template_rejects_free_tier, Feature::AirGap);

    // IT Administration usage report (Team+)
    gated_command_rejects_free_tier!(generate_it_usage_report_rejects_free_tier, Feature::UsageReportingApi);

    #[tokio::test]
    async fn it_admin_air_gap_rejects_pro_and_team() {
        for key in ["PRO-test-00000000", "TEAM-test-00000000"] {
            let tmp = NamedTempFile::new().unwrap();
            init_license_db(tmp.path());
            let manager = crate::license_manager::test_support::manager(tmp.path().to_path_buf());
            manager.activate(&crate::license_manager::test_support::token(key)).await.unwrap();
            assert!(
                manager.require_feature(Feature::AirGap).is_err(),
                "{key} should be rejected for Feature::AirGap"
            );
        }
    }

    #[tokio::test]
    async fn it_admin_air_gap_allows_enterprise() {
        let tmp = NamedTempFile::new().unwrap();
        init_license_db(tmp.path());
        let manager = crate::license_manager::test_support::manager(tmp.path().to_path_buf());
        manager.activate(&crate::license_manager::test_support::token("ENT-test-00000000")).await.unwrap();
        assert!(
            manager.require_feature(Feature::AirGap).is_ok(),
            "Enterprise should allow Feature::AirGap"
        );
    }

    #[tokio::test]
    async fn it_admin_auto_update_rejects_pro_and_team() {
        for key in ["PRO-test-00000000", "TEAM-test-00000000"] {
            let tmp = NamedTempFile::new().unwrap();
            init_license_db(tmp.path());
            let manager = crate::license_manager::test_support::manager(tmp.path().to_path_buf());
            manager.activate(&crate::license_manager::test_support::token(key)).await.unwrap();
            assert!(
                manager.require_feature(Feature::AutoUpdateControl).is_err(),
                "{key} should be rejected for Feature::AutoUpdateControl"
            );
        }
    }

    #[tokio::test]
    async fn it_admin_auto_update_allows_enterprise() {
        let tmp = NamedTempFile::new().unwrap();
        init_license_db(tmp.path());
        let manager = crate::license_manager::test_support::manager(tmp.path().to_path_buf());
        manager.activate(&crate::license_manager::test_support::token("ENT-test-00000000")).await.unwrap();
        assert!(
            manager.require_feature(Feature::AutoUpdateControl).is_ok(),
            "Enterprise should allow Feature::AutoUpdateControl"
        );
    }

    #[tokio::test]
    async fn it_admin_usage_report_rejects_pro() {
        let tmp = NamedTempFile::new().unwrap();
        init_license_db(tmp.path());
        let manager = crate::license_manager::test_support::manager(tmp.path().to_path_buf());
        manager.activate(&crate::license_manager::test_support::token("PRO-test-00000000")).await.unwrap();
        assert!(
            manager.require_feature(Feature::UsageReportingApi).is_err(),
            "Pro should be rejected for Feature::UsageReportingApi"
        );
    }

    #[tokio::test]
    async fn it_admin_usage_report_allows_team_and_enterprise() {
        for key in ["TEAM-test-00000000", "ENT-test-00000000"] {
            let tmp = NamedTempFile::new().unwrap();
            init_license_db(tmp.path());
            let manager = crate::license_manager::test_support::manager(tmp.path().to_path_buf());
            manager.activate(&crate::license_manager::test_support::token(key)).await.unwrap();
            assert!(
                manager.require_feature(Feature::UsageReportingApi).is_ok(),
                "{key} should allow Feature::UsageReportingApi"
            );
        }
    }

    #[tokio::test]
    async fn sso_feature_allows_enterprise() {
        let tmp = NamedTempFile::new().unwrap();
        init_license_db(tmp.path());
        let manager = crate::license_manager::test_support::manager(tmp.path().to_path_buf());
        manager.activate(&crate::license_manager::test_support::token("ENT-test-00000000")).await.unwrap();
        assert!(
            manager.require_feature(Feature::Sso).is_ok(),
            "Enterprise should allow Feature::Sso"
        );
    }
}
