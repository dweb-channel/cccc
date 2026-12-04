use super::*;
use crate::ops::codex_voice_analyst::{ActorLaunchConfig, AnalystEvent, AnalystSession};
use cccc_contracts::RuntimeMode;
use cccc_core::HomeLayout;
use std::{collections::BTreeMap, os::unix::fs::PermissionsExt};
use tokio::sync::broadcast;

fn fixture(runtime: ActorRuntime) -> (tempfile::TempDir, HomeLayout, String) {
    let temp = tempfile::tempdir().expect("fixture");
    let home = HomeLayout::from_path(temp.path().join("cccc")).expect("home");
    home.initialize().expect("initialize");
    let program = temp.path().join(name(runtime));
    std::fs::write(&program, include_str!("candidate_fixture.py")).expect("script");
    std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o700)).expect("mode");
    (temp, home, program.to_string_lossy().into_owned())
}

fn environment(root: &Path) -> BTreeMap<String, String> {
    BTreeMap::from([
        (
            "HOME".into(),
            root.join("provider").to_string_lossy().into_owned(),
        ),
        (
            "KIMI_CODE_HOME".into(),
            root.join("provider/kimi").to_string_lossy().into_owned(),
        ),
        (
            "XDG_CONFIG_HOME".into(),
            root.join("provider/config").to_string_lossy().into_owned(),
        ),
        (
            "XDG_DATA_HOME".into(),
            root.join("provider/data").to_string_lossy().into_owned(),
        ),
        ("ACP_FIXTURE_CLI".into(), "/bin/true".into()),
    ])
}

fn requests(root: &Path) -> Vec<Value> {
    std::fs::read_to_string(root.join("candidate_requests.jsonl"))
        .expect("requests")
        .lines()
        .map(|line| serde_json::from_str(line).expect("frame"))
        .collect()
}

async fn terminal(events: &mut broadcast::Receiver<AnalystEvent>) -> Value {
    tokio::time::timeout(Duration::from_secs(4), async {
        loop {
            let event = events.recv().await.expect("event");
            if event.message["method"] == "turn/completed" {
                return event.message;
            }
        }
    })
    .await
    .expect("completion")
}

#[test]
fn kimi_native_policy_is_preserved_without_spelling_based_escalation() {
    let default = options(ActorRuntime::Kimi, &[]).expect("default");
    assert_eq!(default.command, ["kimi", "acp"]);
    assert_eq!(default.mode.as_deref(), Some("auto"));
    assert!(
        !default.unrestricted,
        "Kimi applies its own permission policy"
    );
    let ask_when_needed =
        options(ActorRuntime::Kimi, &["kimi".into(), "--yolo".into()]).expect("Ask When Needed");
    assert_eq!(ask_when_needed.mode.as_deref(), Some("yolo"));
    assert!(!ask_when_needed.unrestricted);
    let plan = options(ActorRuntime::Kimi, &["kimi".into(), "--plan".into()]).expect("plan");
    assert_eq!(plan.mode.as_deref(), Some("plan"));
    assert!(!plan.unrestricted);
    let ask = options(ActorRuntime::Auggie, &["auggie".into(), "-a".into()]).expect("ask");
    assert_eq!(ask.command, ["auggie", "--acp"]);
    assert_eq!(ask.mode.as_deref(), Some("ask"));
    assert!(!ask.unrestricted);
    for runtime in [ActorRuntime::Kimi, ActorRuntime::Auggie] {
        for flag in [
            "--resume",
            "--prompt",
            "--mcp-config",
            "--workspace-root",
            "--allow-indexing",
        ] {
            assert!(
                options(
                    runtime,
                    &[name(runtime).into(), flag.into(), "value".into()]
                )
                .is_err()
            );
        }
        assert!(options(runtime, &["sh".into(), name(runtime).into()]).is_err());
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn candidate_auggie_late_indexing_permission_remains_explicit_and_cancellable() {
    let (temp, home, program) = fixture(ActorRuntime::Auggie);
    std::fs::write(temp.path().join("candidate_late_index"), "").expect("late index fixture");
    let group = cccc_core::GroupStore::new(home.clone())
        .expect("store")
        .create("fixture", "")
        .expect("group");
    let session = AnalystSession::launch_actor(
        &home,
        ActorLaunchConfig {
            workdir: temp.path().into(),
            group_id: group.group_id,
            actor_id: "alpha".into(),
            runtime: ActorRuntime::Auggie,
            runtime_mode: RuntimeMode::Acp,
            command: vec![program],
            environment: environment(temp.path()),
        },
    )
    .await
    .expect("launch");
    let mut events = session.subscribe();
    session
        .start_turn(session.generation(), "first", "LATE_INDEX")
        .await
        .expect("admission");
    let request = tokio::time::timeout(Duration::from_secs(4), async {
        loop {
            if let Some(request) = session.permissions().first() {
                return request.clone();
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("index consent");
    assert_eq!(request["title"], "Index workspace");
    let frames = requests(temp.path());
    assert!(
        !frames
            .iter()
            .any(|frame| frame["id"] == "candidate-late-index" && frame.get("result").is_some()),
        "index upload has no automatic approval"
    );
    while let Ok(event) = events.try_recv() {
        assert_ne!(
            event.message["method"], "turn/completed",
            "a consent request is not completion"
        );
    }
    session
        .interrupt(session.generation(), "ignored-by-acp")
        .await
        .expect("cancel");
    assert_eq!(
        terminal(&mut events).await["params"]["turn"]["status"],
        "cancelled"
    );
    assert!(session.permissions().is_empty());
    let frames = requests(temp.path());
    assert!(
        frames
            .iter()
            .any(|frame| frame["id"] == "candidate-late-index"
                && frame["result"]["outcome"]["outcome"] == "cancelled")
    );
    session
        .start_turn(session.generation(), "second", "fixture after cancellation")
        .await
        .expect("next turn");
    assert_eq!(
        terminal(&mut events).await["params"]["turn"]["status"],
        "completed"
    );
    session.stop(session.generation()).await.expect("stop");
}
