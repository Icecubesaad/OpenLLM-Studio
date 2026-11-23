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

    // -----------------------------------------------------------------------
    // Command-boundary authorization (the real gate every B2B handler calls).
    // These exercise `authorize_command_with` with the exact license-derived
    // actor resolution the Tauri handlers use, for Free/Team/Enterprise.
    // -----------------------------------------------------------------------

    /// Governed DB: the signed-licence holder is an active admin, while the
    /// editable local profile claims to be a viewer. Under governance the
    /// signed licence must win; without one the viewer claim applies.
    fn governed_db() -> NamedTempFile {
        let tmp = NamedTempFile::new().unwrap();
        init_license_db(tmp.path());
        let conn = crate::team_host::rbac::open_governance_db(tmp.path()).unwrap();
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS team_members (
                 id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
                 role TEXT NOT NULL DEFAULT 'member', status TEXT NOT NULL DEFAULT 'active',
                 joined_at TEXT NOT NULL);
             CREATE TABLE IF NOT EXISTS user_profile (id INTEGER PRIMARY KEY, email TEXT NOT NULL);",
        )
        .unwrap();
        for (id, email, role) in [
            ("m-buyer", "buyer@example.com", "admin"),
            ("m-viewer", "viewer@example.com", "viewer"),
        ] {
            conn.execute(
                "INSERT INTO team_members (id, email, name, role, status, joined_at)
                 VALUES (?1, ?2, ?3, ?4, 'active', '1')",
                rusqlite::params![id, email, email, role],
            )
            .unwrap();
        }
        conn.execute(
            "INSERT INTO user_profile (id, email) VALUES (1, 'viewer@example.com')",
            [],
        )
        .unwrap();
        tmp
    }

    fn free_manager_at(path: &std::path::Path) -> LicenseManager {
        let manager = crate::license_manager::test_support::manager(path.to_path_buf());
        manager.load_from_db().unwrap();
        manager
    }

    fn authorize(
        path: &std::path::Path,
        manager: &LicenseManager,
        feature: Option<Feature>,
        permission: crate::team_host::rbac::Permission,
        command: &'static str,
    ) -> crate::commands::CommandAuthorization {
        use crate::commands::authorize_command_with;
        let conn = crate::team_host::rbac::open_governance_db(path).unwrap();
        authorize_command_with(&conn, Some(manager), feature, permission, command)
    }

    #[test]
    fn ungoverned_install_allows_gated_command_with_warn() {
        let tmp = NamedTempFile::new().unwrap();
        init_license_db(tmp.path());
        let manager = free_manager_at(tmp.path());
        let decision = authorize(
            tmp.path(),
            &manager,
            Some(Feature::AirGap),
            crate::team_host::rbac::Permission::PolicyWrite,
            "set_air_gap_mode",
        );
        assert!(!decision.governed);
        assert_eq!(
            decision.outcome,
            crate::commands::CommandAuthorizationOutcome::AllowedUngoverned
        );
        assert!(decision.is_allowed());
        assert!(decision.into_result().is_ok());
    }

    #[tokio::test]
    async fn governed_viewer_is_denied_policy_write() {
        let tmp = governed_db();
        // No signed licence: the local profile claim (viewer) is authoritative.
        let manager = free_manager_at(tmp.path());
        let decision = authorize(
            tmp.path(),
            &manager,
            Some(Feature::AirGap),
            crate::team_host::rbac::Permission::PolicyWrite,
            "set_air_gap_mode",
        );
        assert!(decision.governed);
        assert_eq!(decision.actor, "viewer@example.com");
        assert!(matches!(
            decision.outcome,
            crate::commands::CommandAuthorizationOutcome::DeniedPermission(_)
        ));
        assert!(decision.into_result().is_err());
    }

    #[tokio::test]
    async fn governed_enterprise_admin_is_allowed_air_gap() {
        let tmp = governed_db();
        let manager = crate::license_manager::test_support::manager(tmp.path().to_path_buf());
        manager
            .activate(&crate::license_manager::test_support::token("ENT-test-00000000"))
            .await
            .unwrap();
        let decision = authorize(
            tmp.path(),
            &manager,
            Some(Feature::AirGap),
            crate::team_host::rbac::Permission::PolicyWrite,
            "set_air_gap_mode",
        );
        // The signed licence (admin) overrides the viewer-shaped local profile.
        assert_eq!(decision.actor, "buyer@example.com");
        assert_eq!(
            decision.outcome,
            crate::commands::CommandAuthorizationOutcome::Allowed
        );
        assert!(decision.into_result().is_ok());
    }

    #[tokio::test]
    async fn governed_team_admin_is_denied_enterprise_feature_but_allows_team_feature() {
        let tmp = governed_db();
        let manager = crate::license_manager::test_support::manager(tmp.path().to_path_buf());
        manager
            .activate(&crate::license_manager::test_support::token("TEAM-test-00000000"))
            .await
            .unwrap();

        let air_gap = authorize(
            tmp.path(),
            &manager,
            Some(Feature::AirGap),
            crate::team_host::rbac::Permission::PolicyWrite,
            "set_air_gap_mode",
        );
        assert!(matches!(
            air_gap.outcome,
            crate::commands::CommandAuthorizationOutcome::DeniedTier(_)
        ));
        assert!(air_gap.into_result().is_err());

        let dashboard = authorize(
            tmp.path(),
            &manager,
            Some(Feature::TeamDashboard),
            crate::team_host::rbac::Permission::PolicyWrite,
            "set_team_host_persist",
        );
        assert_eq!(
            dashboard.outcome,
            crate::commands::CommandAuthorizationOutcome::Allowed
        );
    }

    #[tokio::test]
    async fn governed_free_admin_is_denied_air_gap_tier() {
        let tmp = governed_db();
        let manager = crate::license_manager::test_support::manager(tmp.path().to_path_buf());
        // Promote the local profile to the licensed admin email so the only
        // failing condition is the missing Enterprise tier.
        let conn = crate::team_host::rbac::open_governance_db(tmp.path()).unwrap();
        conn.execute("UPDATE user_profile SET email = 'buyer@example.com' WHERE id = 1", [])
            .unwrap();
        let decision = authorize(
            tmp.path(),
            &manager,
            Some(Feature::AirGap),
            crate::team_host::rbac::Permission::PolicyWrite,
            "set_air_gap_mode",
        );
        assert_eq!(decision.actor, "buyer@example.com");
        assert!(matches!(
            decision.outcome,
            crate::commands::CommandAuthorizationOutcome::DeniedTier(_)
        ));
        assert!(decision.into_result().unwrap_err().contains("higher tier"));
    }

    #[test]
    fn governed_viewer_can_read_audit_but_not_write_policy() {
        let tmp = governed_db();
        let manager = free_manager_at(tmp.path());
        let read = authorize(
            tmp.path(),
            &manager,
            None,
            crate::team_host::rbac::Permission::AuditRead,
            "query_audit_events",
        );
        assert_eq!(
            read.outcome,
            crate::commands::CommandAuthorizationOutcome::Allowed
        );
        let write = authorize(
            tmp.path(),
            &manager,
            None,
            crate::team_host::rbac::Permission::PolicyWrite,
            "query_audit_events",
        );
        assert!(matches!(
            write.outcome,
            crate::commands::CommandAuthorizationOutcome::DeniedPermission(_)
        ));
    }
}
