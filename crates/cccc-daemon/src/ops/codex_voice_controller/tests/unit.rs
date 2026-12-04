use super::super::provider::configured_auth_path;
use super::super::*;
use cccc_core::{HomeLayout, voice_recording_lease};
use serde_json::json;

#[test]
fn realtime_credentials_follow_only_the_host_identity() {
    assert_eq!(
        configured_auth_path(None, Some("/host/codex".into())),
        Some(std::path::PathBuf::from("/host/codex/auth.json"))
    );
    assert_eq!(
        configured_auth_path(
            Some("/explicit/auth.json".into()),
            Some("/host/codex".into()),
        ),
        Some(std::path::PathBuf::from("/explicit/auth.json"))
    );
    assert_eq!(configured_auth_path(None, None), None);
}

#[test]
fn codex_voice_uses_the_existing_global_recording_lease() {
    let temp = tempfile::tempdir().expect("tempdir");
    let home = HomeLayout::from_path(temp.path().join("home")).expect("home");
    home.initialize().expect("initialize");
    let voice_secretary = voice_recording_lease::update(
        &home,
        "g_one",
        "One",
        &json!({"action":"acquire","owner_id":"voice-secretary"}),
    )
    .expect("Voice Secretary lease");
    assert!(CallLease::acquire(&home, "g_two", "Two", "codex-voice:test").is_err());
    voice_recording_lease::release(
        &home,
        "g_one",
        "voice-secretary",
        voice_secretary["lease_id"].as_str().expect("lease id"),
    )
    .expect("release Voice Secretary");

    let codex_voice =
        CallLease::acquire(&home, "g_two", "Two", "codex-voice:test").expect("Codex Voice");
    codex_voice.heartbeat().expect("heartbeat");
    assert!(
        voice_recording_lease::update(
            &home,
            "g_one",
            "One",
            &json!({"action":"acquire","owner_id":"voice-secretary"}),
        )
        .is_err()
    );
    codex_voice.release().expect("release Codex Voice");
    assert_eq!(
        voice_recording_lease::current(&home).expect("recording lease state"),
        json!({})
    );
}
