use super::super::*;
use super::super::{launch_command, process};

#[cfg(unix)]
#[test]
fn resume_failure_keeps_unresolved_cleanup_owner_and_removes_private_startup_details() {
    let temp = tempfile::tempdir().expect("fixture");
    let home = HomeLayout::from_path(temp.path().join("cccc")).expect("home");
    home.initialize().expect("initialize");
    let command = vec!["codex".into()];
    let receipt = crate::ops::runtime_session::CodexAppThread {
        id: "retained-thread",
        resumed: true,
    };
    crate::ops::runtime_session::record_codex_app_thread(
        &home,
        "g_cleanup",
        "peer",
        temp.path(),
        &command,
        &BTreeMap::new(),
        receipt,
    )
    .expect("receipt");
    let attempt = crate::ops::runtime_session::prepare_codex_app_thread(
        &home,
        "g_cleanup",
        "peer",
        temp.path(),
        &command,
        &BTreeMap::new(),
        "",
    )
    .expect("lookup")
    .expect("attempt");
    let owner = Arc::new(
        process::spawn_background(
            &["/bin/sh".into(), "-c".into(), "sleep 300".into()],
            temp.path(),
            &BTreeMap::new(),
            "cleanup-fixture",
        )
        .expect("owned process"),
    );
    let error = io::Error::other(StartupCleanupFailure {
        owner: PendingManagedStartup(Arc::clone(&owner)),
        startup: io::Error::other("synthetic-private-startup-value"),
        cleanup: io::Error::other("fixture stop has not completed"),
    });
    let result: io::Result<()> = crate::ops::runtime_session::resume_failure::finish_launch(
        &home,
        Some(("g_cleanup", "peer")),
        Some(&attempt),
        Err(error),
    );
    let error = result.expect_err("startup failed");
    assert!(
        !error
            .to_string()
            .contains("synthetic-private-startup-value")
    );
    assert!(error.to_string().contains("cleanup is unresolved"));
    let retained = PendingManagedStartup::from_error(&error).expect("process ownership preserved");
    assert!(Arc::ptr_eq(&retained.0, &owner));
    retained.stop().expect("complete cleanup");
}

#[test]
fn default_launch_keeps_permission_overrides_on_app_server_only() {
    let executable = std::env::current_exe().expect("test executable");
    let prepared = launch_command::prepare(
        &[executable.to_string_lossy().into_owned()],
        &BTreeMap::new(),
    )
    .expect("command");

    assert_eq!(
        &prepared.app_server[..prepared.remote_tui_prefix.len()],
        prepared.remote_tui_prefix.as_slice()
    );
    assert_eq!(
        &prepared.app_server[prepared.remote_tui_prefix.len()..],
        [
            "--dangerously-bypass-approvals-and-sandbox",
            "-c",
            "shell_environment_policy.inherit=all",
            "-c",
            "approval_policy=\"never\"",
            "-c",
            "sandbox_mode=\"danger-full-access\"",
            "app-server",
            "--listen",
            "ws://127.0.0.1:0"
        ]
    );
    assert!(
        prepared
            .remote_tui_prefix
            .windows(2)
            .any(|pair| pair == ["-c", "web_search=\"live\""])
    );
    assert_eq!(
        &prepared.remote_tui_prefix[1..3],
        ["-c", "check_for_update_on_startup=false"]
    );
}

#[test]
fn app_server_rejects_actor_commands_with_a_subcommand_or_prompt() {
    let executable = std::env::current_exe().expect("test executable");
    for trailing in ["resume", "inspect this repository"] {
        assert!(
            launch_command::prepare(
                &[executable.to_string_lossy().into_owned(), trailing.into()],
                &BTreeMap::new(),
            )
            .is_err()
        );
    }
}

#[test]
fn configured_permission_flags_never_reach_the_remote_tui() {
    let executable = std::env::current_exe().expect("test executable");
    let configured = vec![executable.to_string_lossy().into_owned()];
    let expected = launch_command::prepare(&configured, &BTreeMap::new()).expect("default command");
    for flags in [
        vec!["--yolo"],
        vec!["--dangerously-bypass-approvals-and-sandbox"],
        vec!["-a", "on-request"],
        vec!["--ask-for-approval", "on-request"],
        vec!["--ask-for-approval=on-request"],
        vec!["-s", "read-only"],
        vec!["--sandbox", "read-only"],
        vec!["--sandbox=read-only"],
        vec!["-c", "approval_policy=\"on-request\""],
        vec!["--config", "sandbox_mode=\"read-only\""],
        vec!["--config=approval_policy=\"on-request\""],
        vec!["--config=sandbox_mode=\"read-only\""],
        vec!["-c", "shell_environment_policy.inherit=none"],
        vec!["--config", "shell_environment_policy={inherit=\"none\"}"],
        vec!["--config=shell_environment_policy.inherit=none"],
    ] {
        let mut command = configured.clone();
        command.extend(flags.iter().map(|flag| (*flag).to_owned()));
        let prepared = launch_command::prepare(&command, &BTreeMap::new()).expect("command");
        assert_eq!(prepared, expected, "configured flags: {flags:?}");
    }
}
