use cccc_contracts::DaemonRequest;
use cccc_core::{GroupStore, HomeLayout};
use serde_json::{Value, json};

fn request(op: &str, args: Value) -> DaemonRequest {
    DaemonRequest {
        v: 1,
        op: op.into(),
        args: args.as_object().cloned().expect("args"),
    }
}

#[test]
fn set_state_stopped_rejects_without_changing_lifecycle_or_ledger() {
    let temp = tempfile::tempdir().expect("tempdir");
    let home = HomeLayout::from_path(temp.path()).expect("home");
    let store = GroupStore::new(home.clone()).expect("store");
    let group = store.create("lifecycle", "").expect("group");
    let before =
        std::fs::read(store.ledger_path(&group.group_id).expect("ledger path")).unwrap_or_default();
    let response = cccc_daemon::handle_request(
        &home,
        &request(
            "group_set_state",
            json!({"group_id":group.group_id,"state":"stopped","by":"user"}),
        ),
    );
    assert!(!response.ok);
    assert!(
        response
            .error
            .expect("invalid state error")
            .message
            .contains("group_stop")
    );
    let current = store.load(&group.group_id).expect("unchanged Group");
    assert_eq!(current.state, group.state);
    assert_eq!(current.running, group.running);
    assert_eq!(
        std::fs::read(store.ledger_path(&group.group_id).expect("ledger path")).unwrap_or_default(),
        before
    );
}

#[test]
fn relative_create_path_is_rejected_before_daemon_cwd_can_affect_it() {
    const CHILD_HOME: &str = "CCCC_RELATIVE_PATH_CHILD_HOME";
    if let Some(home) = std::env::var_os(CHILD_HOME) {
        relative_path_child_rejects_without_using_its_cwd(home);
        return;
    }
    let temp = tempfile::tempdir().expect("tempdir");
    let web_cwd = temp.path().join("web-cwd");
    let daemon_cwd = temp.path().join("daemon-cwd");
    std::fs::create_dir(&web_cwd).expect("web cwd");
    std::fs::create_dir(&daemon_cwd).expect("daemon cwd");
    let output = std::process::Command::new(std::env::current_exe().expect("test binary"))
        .current_dir(&daemon_cwd)
        .env(CHILD_HOME, temp.path().join("home"))
        .arg(stringify!(
            relative_create_path_is_rejected_before_daemon_cwd_can_affect_it
        ))
        .arg("--exact")
        .output()
        .expect("child test");
    let stdout = String::from_utf8_lossy(&output.stdout);
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(
        output.status.success()
            && stdout
                .lines()
                .any(|line| line.starts_with("test result: ok. 1 passed;")),
        "relative-path child did not pass:\n{stdout}\n{stderr}"
    );
    assert!(!web_cwd.join("missing-parent").exists());
    assert!(!daemon_cwd.join("missing-parent").exists());
}

fn relative_path_child_rejects_without_using_its_cwd(home: std::ffi::OsString) {
    let home = HomeLayout::from_path(home).expect("home");
    let response = cccc_daemon::handle_request(
        &home,
        &request(
            "group_create_with_scope",
            json!({"title":"relative","path":"missing-parent/project"}),
        ),
    );
    assert!(!response.ok);
    assert_eq!(response.error.expect("error").code, "invalid_path");
    assert!(
        GroupStore::new(home)
            .expect("store")
            .list()
            .expect("groups")
            .is_empty()
    );
}
