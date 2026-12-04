use super::super::*;
use crate::ops::codex_voice_lifecycle::{
    AnalystLifecycle, AnalystLifecycleEvent, VoiceDelegationAdmission,
};
use cccc_contracts::RuntimeMode;
use serde_json::{Value, json};
use std::path::Path;
use std::time::Duration;
use tokio::sync::broadcast;

fn fixture() -> (tempfile::TempDir, HomeLayout) {
    let temp = tempfile::tempdir().expect("fixture");
    let home = HomeLayout::from_path(temp.path().join("home")).expect("home");
    home.initialize().expect("initialize");
    crate::antigravity_acp_setup::install_fixture(&home, include_str!("antigravity_fixture.py"));
    (temp, home)
}

async fn analyst(home: &HomeLayout, root: &Path) -> AnalystSession {
    AnalystSession::launch(
        home,
        LaunchConfig {
            workdir: root.into(),
            runtime: ActorRuntime::Antigravity,
            runtime_mode: RuntimeMode::Acp,
            command: vec!["agy".into(), "--model=gemini-fixture".into()],
            environment: BTreeMap::from([("AGY_FIXTURE_CLI".into(), "/bin/true".into())]),
            resume_thread_id: None,
            grok_resume_workspace_path: None,
        },
    )
    .await
    .expect("official adapter")
}

async fn completion(
    events: &mut broadcast::Receiver<crate::ops::codex_voice_lifecycle::AnalystLifecycleEvent>,
) -> (String, String) {
    tokio::time::timeout(Duration::from_secs(4), async {
        loop {
            if let AnalystLifecycleEvent::Completed {
                delegation_id,
                result,
                ..
            } = events.recv().await.expect("event")
            {
                return (delegation_id, result);
            }
        }
    })
    .await
    .expect("completion")
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn antigravity_permissions_and_fifo_use_one_shared_adapter_without_terminal() {
    let (temp, home) = fixture();
    let session = Arc::new(analyst(&home, temp.path()).await);
    assert!(session.structured_only());
    assert!(!session.tui_ready());
    assert!(session.tui_command().is_empty());
    let lifecycle = AnalystLifecycle::start(Arc::clone(&session));
    let mut events = lifecycle.subscribe();
    assert!(matches!(
        lifecycle
            .admit_voice("first", "HOLD first")
            .await
            .expect("fixture operation"),
        VoiceDelegationAdmission::Queued { position: 1, .. }
    ));
    tokio::time::timeout(Duration::from_secs(3), async {
        loop {
            if matches!(
                events.recv().await.expect("fixture operation"),
                AnalystLifecycleEvent::Started { .. }
            ) {
                break;
            }
        }
    })
    .await
    .expect("fixture operation");
    assert!(
        lifecycle
            .admit_voice("first", "different content")
            .await
            .is_err()
    );
    assert!(matches!(
        lifecycle
            .admit_terminal("second", "second instruction")
            .await
            .expect("fixture operation"),
        VoiceDelegationAdmission::Queued { position: 1, .. }
    ));
    let ManagedProtocol::Acp(protocol) = &session.protocol else {
        panic!("ACP")
    };
    protocol
        .request("fixture/finish", json!({}), Duration::from_secs(2))
        .await
        .expect("fixture operation");
    assert_eq!(completion(&mut events).await.0, "first");
    let (id, text) = completion(&mut events).await;
    assert_eq!(id, "second");
    assert!(text.contains("second instruction"));
    assert!(matches!(
        lifecycle
            .admit_voice("first", "HOLD first")
            .await
            .expect("fixture operation"),
        VoiceDelegationAdmission::Turn(_)
    ));
    lifecycle
        .admit_voice("third", "PERMISSION")
        .await
        .expect("fixture operation");
    tokio::time::timeout(Duration::from_secs(3), async {
        while session.permissions().is_empty() {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    })
    .await
    .expect("fixture operation");
    let permission = session.permissions().pop().expect("fixture operation");
    let id = permission["request_id"]
        .as_str()
        .expect("fixture operation");
    assert!(
        session
            .respond_permission("wrong-generation", id, true)
            .await
            .is_err()
    );
    session
        .respond_permission(session.generation(), id, false)
        .await
        .expect("fixture operation");
    let (id, text) = completion(&mut events).await;
    assert_eq!(id, "third");
    assert!(text.contains("never"));
    assert!(session.permissions().is_empty());
    assert!(
        session
            .respond_permission(session.generation(), "\"permission-opaque-id\"", true)
            .await
            .is_err()
    );
    let requests = std::fs::read_to_string(temp.path().join("fixture_requests.jsonl"))
        .expect("fixture operation");
    assert_eq!(
        requests
            .matches("You are Chet, CCCC's global assistant")
            .count(),
        1,
        "host instructions injected only once"
    );
    assert!(!text.contains("REPLAY"));
    assert!(!text.contains("FOREIGN"));
    session
        .stop(session.generation())
        .await
        .expect("fixture operation");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn antigravity_cancel_clears_queued_input_and_pending_permission() {
    let (temp, home) = fixture();
    let session = Arc::new(analyst(&home, temp.path()).await);
    let lifecycle = AnalystLifecycle::start(Arc::clone(&session));
    let mut events = lifecycle.subscribe();
    lifecycle
        .admit_voice("cancel", "PERMISSION")
        .await
        .expect("fixture operation");
    tokio::time::timeout(Duration::from_secs(3), async {
        while session.permissions().is_empty() {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    })
    .await
    .expect("fixture operation");
    lifecycle
        .admit_voice("never-submit", "must stay queued")
        .await
        .expect("fixture operation");
    assert!(lifecycle.cancel_current().await.expect("fixture operation"));
    assert_eq!(lifecycle.queued_inputs(), 0);
    assert!(session.permissions().is_empty());
    let requests = std::fs::read_to_string(temp.path().join("fixture_requests.jsonl"))
        .expect("fixture operation");
    assert!(!requests.contains("must stay queued"));
    let _ = completion(&mut events).await;
    assert!(!lifecycle.is_busy().await);
    session
        .stop(session.generation())
        .await
        .expect("fixture operation");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn antigravity_actor_receipts_isolate_sessions_and_reapply_model_on_resume() {
    let (temp, home) = fixture();
    let group = cccc_core::GroupStore::new(home.clone())
        .expect("fixture operation")
        .create("ACP fixture", "")
        .expect("fixture operation");
    let launch = |actor: &str| ActorLaunchConfig {
        workdir: temp.path().into(),
        group_id: group.group_id.clone(),
        actor_id: actor.into(),
        runtime: ActorRuntime::Antigravity,
        runtime_mode: RuntimeMode::Acp,
        command: vec!["agy".into(), "--model=gemini-fixture".into()],
        environment: BTreeMap::from([("AGY_FIXTURE_CLI".into(), "/bin/true".into())]),
    };
    let first = AnalystSession::launch_actor(&home, launch("alpha"))
        .await
        .expect("fixture operation");
    let second = AnalystSession::launch_actor(&home, launch("beta"))
        .await
        .expect("fixture operation");
    assert_ne!(first.thread_id(), second.thread_id());
    let id = first.thread_id().to_owned();
    first
        .stop(first.generation())
        .await
        .expect("fixture operation");
    let resumed = AnalystSession::launch_actor(&home, launch("alpha"))
        .await
        .expect("fixture operation");
    assert_eq!(resumed.thread_id(), id);
    assert!(resumed.thread_resumed);
    let requests = std::fs::read_to_string(temp.path().join("fixture_requests.jsonl"))
        .expect("fixture operation");
    let frames: Vec<Value> = requests
        .lines()
        .map(|line| serde_json::from_str(line).expect("fixture operation"))
        .collect();
    assert_eq!(
        frames
            .iter()
            .filter(|r| r["method"] == "session/set_config_option"
                && r["params"]["configId"] == "model")
            .count(),
        3
    );
    for actor in ["alpha", "beta"] {
        assert!(frames.iter().any(|r| {
            r["params"]["mcpServers"][0]["env"]
                .as_array()
                .is_some_and(|env| {
                    env.iter()
                        .any(|entry| entry["name"] == "CCCC_ACTOR_ID" && entry["value"] == actor)
                })
        }));
    }
    second
        .stop(second.generation())
        .await
        .expect("fixture operation");
    resumed
        .stop(resumed.generation())
        .await
        .expect("fixture operation");

    std::fs::write(temp.path().join("fixture_reject_load"), b"").expect("reject fixture");
    assert!(
        AnalystSession::launch_actor(&home, launch("alpha"))
            .await
            .is_err()
    );
    let requests =
        std::fs::read_to_string(temp.path().join("fixture_requests.jsonl")).expect("requests");
    assert_eq!(
        requests.matches("\"method\": \"session/new\"").count(),
        2,
        "failed resume cannot silently create a new conversation"
    );
    std::fs::remove_file(temp.path().join("fixture_reject_load")).expect("remove flag");
    crate::ops::runtime_session::antigravity::remove(&home, &group.group_id, "alpha")
        .expect("new session");
    let fresh = AnalystSession::launch_actor(&home, launch("alpha"))
        .await
        .expect("fresh session");
    assert_ne!(fresh.thread_id(), id);
    fresh.stop(fresh.generation()).await.expect("stop");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn antigravity_cancel_before_admission_is_bounded_and_keeps_distinct_outcomes() {
    let (temp, home) = fixture();
    let session = Arc::new(analyst(&home, temp.path()).await);
    let lifecycle = AnalystLifecycle::start(Arc::clone(&session));
    let mut events = lifecycle.subscribe();
    lifecycle
        .admit_voice("pending", "DELAY_RECEIPT")
        .await
        .expect("enqueue");
    tokio::time::timeout(Duration::from_secs(3), async {
        loop {
            if std::fs::read_to_string(temp.path().join("fixture_requests.jsonl"))
                .unwrap_or_default()
                .contains("DELAY_RECEIPT")
            {
                break;
            }
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    })
    .await
    .expect("provider has prompt, no receipt");
    for id in ["source-a", "source-b"] {
        lifecycle
            .begin_actor_result(id, id, false)
            .await
            .expect("queue result");
    }
    let cancelled = tokio::time::timeout(Duration::from_secs(3), lifecycle.cancel_current()).await;
    // Stop our fixture even on the old deadlock, before asserting.
    if cancelled.is_err() {
        session
            .stop(session.generation())
            .await
            .expect("cleanup old deadlock");
    }
    assert!(
        cancelled
            .expect("cancel must not wait for admission")
            .expect("cancel")
    );
    assert_eq!(lifecycle.queued_inputs(), 0);
    let mut outcomes = std::collections::BTreeMap::new();
    tokio::time::timeout(Duration::from_secs(3), async {
        while outcomes.len() < 3 {
            if let AnalystLifecycleEvent::Completed {
                turn_id,
                delegation_id,
                status,
                ..
            } = events.recv().await.expect("event")
            {
                assert_eq!(status, "cancelled");
                assert!(!turn_id.is_empty());
                assert!(
                    outcomes.insert(delegation_id, turn_id).is_none(),
                    "one outcome per input"
                );
            }
        }
    })
    .await
    .expect("all cancellation outcomes");
    assert_eq!(
        outcomes
            .values()
            .collect::<std::collections::BTreeSet<_>>()
            .len(),
        3
    );
    let requests =
        std::fs::read_to_string(temp.path().join("fixture_requests.jsonl")).expect("trace");
    assert!(!requests.contains("source-a"));
    assert!(!requests.contains("source-b"));
    let prior = lifecycle
        .admit_voice("pending", "DELAY_RECEIPT")
        .await
        .expect("reuse prior receipt");
    assert!(
        matches!(prior, VoiceDelegationAdmission::Turn(ref receipt) if receipt.turn_id == outcomes["pending"])
    );
    assert_eq!(
        std::fs::read_to_string(temp.path().join("fixture_requests.jsonl"))
            .expect("trace")
            .matches("DELAY_RECEIPT")
            .count(),
        1
    );
    assert!(!lifecycle.is_busy().await);
    assert!(
        session.process_running(),
        "confirmed cancellation keeps the warm session"
    );
    lifecycle
        .admit_voice("after-cancel", "continue safely")
        .await
        .expect("new input");
    assert_eq!(completion(&mut events).await.0, "after-cancel");
    session.stop(session.generation()).await.expect("stop");
}
