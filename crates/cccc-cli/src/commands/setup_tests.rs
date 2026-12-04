use super::*;
use cccc_contracts::ActorRuntime;

#[test]
fn public_launcher_override_must_be_an_existing_absolute_file() {
    let temp = tempfile::tempdir().expect("tempdir");
    let current = temp.path().join("cccc-rust");
    let launcher = temp.path().join("cccc");
    std::fs::write(&launcher, b"launcher").expect("write launcher");

    assert_eq!(
        select_public_executable(current.clone(), Some(launcher.clone())),
        launcher
    );
    assert_eq!(
        select_public_executable(current.clone(), Some(PathBuf::from("cccc"))),
        current
    );
    let other = temp.path().join("other");
    std::fs::write(&other, b"other").expect("write other");
    assert_eq!(
        select_public_executable(current.clone(), Some(other)),
        current
    );
}

#[test]
fn registration_commands_use_each_providers_supported_cli_form() {
    let executable = Path::new("/opt/cccc");
    for (runtime, expected) in [
        (
            "codex",
            &["codex", "mcp", "add", "cccc", "--", "/opt/cccc", "mcp"][..],
        ),
        (
            "antigravity",
            &["agy", "mcp", "add", "cccc", "cccc", "mcp"][..],
        ),
        (
            "cline",
            &[
                "cline",
                "mcp",
                "add",
                "cccc",
                "--yes",
                "--",
                "/opt/cccc",
                "mcp",
            ][..],
        ),
    ] {
        assert_eq!(
            add_command(runtime, executable).expect("registration command"),
            expected,
            "{runtime}"
        );
    }
}

#[test]
fn overview_lists_each_runtime_once_with_what_setup_would_write() {
    let listed = overview();
    let names = listed
        .iter()
        .map(|item| item["runtime"].as_str().expect("runtime"))
        .collect::<Vec<_>>();
    assert_eq!(names, SUPPORTED);
    let entry = |name: &str| {
        listed
            .iter()
            .find(|item| item["runtime"] == name)
            .expect("listed runtime")
            .clone()
    };
    assert_eq!(
        entry("claude"),
        json!({"runtime":"claude","members":"per_launch","setup_writes":null})
    );
    for name in ["codex", "copilot"] {
        assert_eq!(entry(name)["members"], "per_launch");
        assert!(entry(name)["setup_writes"].is_string());
    }
    assert!(!names.contains(&"cursor"));
    assert_eq!(entry("custom")["members"], "manual");
}

#[test]
fn managed_runtimes_report_per_session_mcp_from_the_same_installation() {
    let temp = tempfile::tempdir().expect("tempdir");
    let home = HomeLayout::from_path(temp.path().join("home")).expect("home");
    let executable = Path::new("/opt/cccc");
    let global_config = json!({"mcpServers":{}});
    for actor_runtime in [
        ActorRuntime::Claude,
        ActorRuntime::Opencode,
        ActorRuntime::Pi,
    ] {
        let runtime = actor_runtime.wire_name();
        let args = SetupArgs {
            runtime: Some(runtime.into()),
            path: ".".into(),
            runtime_mode: "default".into(),
            login: false,
        };
        let value =
            setup_one(&home, &args, runtime, executable, &global_config).expect("managed setup");
        assert_eq!(value["status"], "ready", "{runtime}");
        assert_eq!(value["managed"], true, "{runtime}");
        assert_eq!(value["mode"], "managed_session", "{runtime}");
        assert_eq!(value["mcp"], "injected_per_session", "{runtime}");
        assert!(
            cccc_core::runtime_mcp::add_command(actor_runtime, executable).is_none(),
            "{runtime}"
        );
        assert!(
            cccc_core::runtime_mcp::remove_command(actor_runtime).is_none(),
            "{runtime}"
        );
    }
}

#[test]
fn deepseek_ready_setup_reports_managed_session_mode() {
    let temp = tempfile::tempdir().expect("tempdir");
    let home = HomeLayout::from_path(temp.path().join("home")).expect("home");
    let value = deepseek_setup_json(
        &home,
        Ok(cccc_daemon::deepseek_setup::DeepSeekSetupOutcome {
            dsh_home: temp.path().join("dsh"),
            profile: temp.path().join("profile.json"),
            packages_installed: false,
            profile_created: false,
        }),
    );
    assert_eq!(value["runtime"], "deepseek");
    assert_eq!(value["mode"], "managed_session");
    assert_eq!(value["status"], "ready");
    assert_eq!(value["managed"], true);
    assert_eq!(value["mcp"], "injected_per_session");
}
