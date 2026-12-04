use super::persistence::{
    PersistedAnalyst, TEST_ANALYST_STATE_FILE, TEST_ANALYST_WORKSPACE_VERSION, resumable_thread,
};
use cccc_contracts::ActorRuntime;
use cccc_core::{GroupStore, HomeLayout};
use std::collections::BTreeMap;

fn test_identity(codex_home: &str) -> String {
    cccc_core::codex_voice_settings::ResolvedAgentRuntime {
        runtime: ActorRuntime::Codex,
        runtime_mode: cccc_contracts::RuntimeMode::default(),
        command: vec!["codex".into()],
        environment: BTreeMap::from([("CODEX_HOME".into(), codex_home.into())]),
    }
    .identity_fingerprint()
}

#[tokio::test]
async fn an_invalid_grok_workspace_key_does_not_replace_the_saved_chet_thread() {
    use cccc_core::codex_voice_settings as settings;
    use serde_json::json;

    let temp = tempfile::tempdir().expect("tempdir");
    let home = HomeLayout::from_path(temp.path().join("home")).expect("home");
    home.initialize().expect("initialize");
    let workdir = settings::workdir(&home).expect("workdir");
    let config = cccc_contracts::AgentRuntimeSettings {
        runtime: ActorRuntime::Grok,
        command: vec!["grok-fixture-must-not-start".into()],
        ..Default::default()
    };
    settings::save(&home, &config).expect("save settings");
    let identity = settings::resolve(&home, &config, &BTreeMap::new())
        .expect("resolve Grok")
        .identity_fingerprint_at(&workdir)
        .expect("identity");
    let path = home.daemon_dir().join(TEST_ANALYST_STATE_FILE);
    for invalid in [json!(null), json!(4), json!("another Grok workspace")] {
        let record = json!({
            "workspace_version": TEST_ANALYST_WORKSPACE_VERSION,
            "root": workdir,
            "thread_id": "saved-thread",
            "provider_workspace_path": invalid,
            "identity_fingerprint": identity,
            "materialized": true,
            "updated_at": cccc_contracts::utc_now(),
        });
        cccc_core::fs::write_json(&path, &record).expect("write receipt");
        let original = std::fs::read(&path).expect("receipt");
        let error = super::persistence::launch_analyst(&home)
            .await
            .err()
            .expect("invalid receipt must fail");
        assert_eq!(
            error
                .downcast_ref::<std::io::Error>()
                .map(std::io::Error::kind),
            Some(std::io::ErrorKind::InvalidData)
        );
        assert_eq!(std::fs::read(&path).expect("retained receipt"), original);
    }
}

#[test]
fn a_legacy_repo_bound_receipt_starts_fresh_with_a_migration_warning() {
    let temp = tempfile::tempdir().expect("tempdir");
    let home = HomeLayout::from_path(temp.path().join("home")).expect("home");
    home.initialize().expect("initialize");
    let legacy_root = temp.path().join("legacy-repo");
    std::fs::create_dir_all(&legacy_root).expect("legacy root");
    cccc_core::fs::write_json(
        &home.daemon_dir().join(TEST_ANALYST_STATE_FILE),
        &PersistedAnalyst {
            workspace_version: 0,
            group_id: "g_legacy".into(),
            root: legacy_root.to_string_lossy().into_owned(),
            thread_id: "thread-legacy".into(),
            provider_workspace_path: None,
            identity_fingerprint: String::new(),
            materialized: true,
            updated_at: cccc_contracts::utc_now(),
        },
    )
    .expect("write legacy state");

    let workdir = cccc_core::codex_voice_settings::workdir(&home).expect("workdir");
    assert_eq!(
        resumable_thread(&home, &workdir, &test_identity("/tmp/codex-current"))
            .expect("migration result"),
        (None, "analyst_workspace_migrated".into())
    );
}

#[test]
fn the_latest_legacy_group_receipt_is_detected_when_global_state_is_missing() {
    let temp = tempfile::tempdir().expect("tempdir");
    let home = HomeLayout::from_path(temp.path().join("home")).expect("home");
    home.initialize().expect("initialize");
    let store = GroupStore::new(home.clone()).expect("store");
    let group = store.create("Legacy Voice", "").expect("group");
    let legacy_path = store
        .state_dir(&group.group_id)
        .expect("state")
        .join(TEST_ANALYST_STATE_FILE);
    cccc_core::fs::write_json(
        &legacy_path,
        &PersistedAnalyst {
            workspace_version: 0,
            group_id: group.group_id,
            root: temp
                .path()
                .join("legacy-repo")
                .to_string_lossy()
                .into_owned(),
            thread_id: "thread-legacy".into(),
            provider_workspace_path: None,
            identity_fingerprint: String::new(),
            materialized: true,
            updated_at: "2026-09-01T00:00:00Z".into(),
        },
    )
    .expect("write legacy state");

    let workdir = cccc_core::codex_voice_settings::workdir(&home).expect("workdir");
    assert_eq!(
        resumable_thread(&home, &workdir, &test_identity("/tmp/codex-current"))
            .expect("legacy migration"),
        (None, "analyst_workspace_migrated".into())
    );
}
