//! Real CLI/configuration path; native executable and unavailable key are fixture boundaries.
#![cfg(unix)]
#[path = "session_node_setup/fixture.rs"]
mod fixture;
#[path = "session_node_setup/preflight.rs"]
mod preflight;
use cccc_core::session_nodes;
use fixture::Fixture;

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn failed_enable_never_starts_pairing_or_changes_reconnect_state() {
    let mut f = Fixture::new();
    f.start().await;
    let ticket = f.ticket().await;
    std::fs::write(f.root().join("fail-native"), b"fail configuration").expect("fault");
    let old = f.saved(false);
    session_nodes::set_client(&f.node, &old).expect("old route");
    let before = f.client_bytes();
    let response = f
        .run(&["--runtime", "codex", "--ticket-stdin"], &ticket)
        .await;
    assert!(!response.status.success());
    assert_eq!(f.client_bytes(), before);
    assert!(session_nodes::peers(&f.hub).expect("hub").is_empty());
    assert!(!f.provider("codex").join("hooks.json").exists());
    assert!(String::from_utf8_lossy(&response.stderr).contains("configuration failed"));
    f.assert_private(&response, &ticket);
    f.close().await;
}
