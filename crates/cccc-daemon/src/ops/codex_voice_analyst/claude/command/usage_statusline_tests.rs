use super::super::super::SessionPurpose;
use super::prepare_with_host;
use cccc_core::HomeLayout;
use serde_json::{Value, json};
use std::collections::BTreeMap;

struct Fixture {
    _temp: tempfile::TempDir,
    home: HomeLayout,
    user_home: std::path::PathBuf,
    workspace: std::path::PathBuf,
    command: Vec<String>,
}

fn fixture() -> Fixture {
    let temp = tempfile::tempdir().expect("tempdir");
    let home = HomeLayout::from_path(temp.path().join("cccc")).expect("home");
    home.initialize().expect("initialize");
    let user_home = temp.path().join("user");
    let workspace = temp.path().join("workspace");
    std::fs::create_dir_all(user_home.join(".claude")).expect("user config");
    std::fs::create_dir_all(&workspace).expect("workspace");
    let executable = temp.path().join(if cfg!(windows) {
        "claude.exe"
    } else {
        "claude"
    });
    std::fs::write(&executable, "fixture").expect("fake Claude executable");
    Fixture {
        command: vec![executable.to_string_lossy().into_owned()],
        _temp: temp,
        home,
        user_home,
        workspace,
    }
}

fn member_environment(fixture: &Fixture) -> BTreeMap<String, String> {
    BTreeMap::from([
        ("CCCC_CLI".into(), "/opt/cccc bin/cccc".into()),
        (
            "CCCC_HOME".into(),
            fixture.home.root().to_string_lossy().into_owned(),
        ),
        ("CCCC_GROUP_ID".into(), "g_usage".into()),
        ("CCCC_ACTOR_ID".into(), "it's-claude".into()),
    ])
}

fn prepare(
    fixture: &Fixture,
    purpose: SessionPurpose,
    environment: &BTreeMap<String, String>,
) -> Value {
    let host = BTreeMap::from([(
        "HOME".into(),
        fixture.user_home.to_string_lossy().into_owned(),
    )]);
    let prepared = prepare_with_host(
        &fixture.home,
        &fixture.command,
        environment,
        &fixture.workspace,
        "actor:g_usage:it's-claude",
        purpose,
        json!({}),
        &host,
    )
    .expect("prepare");
    assert!(prepared.settings_path.starts_with(fixture.home.root()));
    serde_json::from_slice(&std::fs::read(&prepared.settings_path).expect("settings"))
        .expect("settings JSON")
}

#[test]
fn member_launch_settings_carry_the_recording_status_line() {
    let fixture = fixture();
    let settings = prepare(
        &fixture,
        SessionPurpose::Actor,
        &member_environment(&fixture),
    );
    assert_eq!(settings["statusLine"]["type"], "command");
    let command = settings["statusLine"]["command"].as_str().expect("command");
    assert_eq!(
        command,
        format!(
            "'/opt/cccc bin/cccc' 'runtime' 'usage-statusline' '--home' '{}' '--group' 'g_usage' '--actor' 'it'\\''s-claude'",
            fixture.home.root().display()
        )
    );
}

#[test]
fn the_users_status_line_is_forwarded_and_their_settings_file_is_untouched() {
    let fixture = fixture();
    let user_settings = fixture.user_home.join(".claude/settings.json");
    let original = br#"{"statusLine":{"type":"command","command":"~/bin/my-line","padding":2},"model":"opus"}"#;
    std::fs::write(&user_settings, original).expect("user settings");
    let before = std::fs::metadata(&user_settings)
        .and_then(|meta| meta.modified())
        .expect("mtime");

    let settings = prepare(
        &fixture,
        SessionPurpose::Actor,
        &member_environment(&fixture),
    );
    let command = settings["statusLine"]["command"].as_str().expect("command");
    assert!(
        command.ends_with("'--forward' '~/bin/my-line'"),
        "{command}"
    );
    assert_eq!(
        settings["statusLine"]["padding"], 2,
        "user options are kept"
    );

    assert_eq!(std::fs::read(&user_settings).expect("read back"), original);
    assert_eq!(
        std::fs::metadata(&user_settings)
            .and_then(|meta| meta.modified())
            .expect("mtime"),
        before
    );
    let entries = std::fs::read_dir(fixture.user_home.join(".claude"))
        .expect("user config")
        .count();
    assert_eq!(entries, 1, "nothing is added to the user's Claude config");
}

#[test]
fn sessions_without_a_member_identity_get_no_status_line() {
    let fixture = fixture();
    for (purpose, environment) in [
        (SessionPurpose::VoiceAnalyst, member_environment(&fixture)),
        (SessionPurpose::Actor, BTreeMap::new()),
    ] {
        let settings = prepare(&fixture, purpose, &environment);
        assert!(settings.get("statusLine").is_none());
    }
}
