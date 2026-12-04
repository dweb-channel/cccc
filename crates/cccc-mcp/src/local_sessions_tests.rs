use super::*;
use serde_json::json;

struct OwnedCommands(HomeLayout);

impl Drop for OwnedCommands {
    fn drop(&mut self) {
        shutdown(&self.0).expect("clean up owned authority command fixtures");
    }
}

struct Fixture {
    temp: tempfile::TempDir,
    home: HomeLayout,
    group: String,
}
impl Fixture {
    fn new() -> Self {
        let temp = tempfile::tempdir().expect("fixture");
        let home = HomeLayout::from_path(temp.path().join("home")).expect("home");
        Self {
            temp,
            home,
            group: format!("g_{}", uuid::Uuid::new_v4().simple()),
        }
    }
    async fn start(&self, script: &str, mut extra: Value) -> Value {
        extra["group_id"] = json!(self.group);
        extra["command"] = json!(["sh", "-c", script]);
        start(
            &self.home,
            self.temp.path(),
            extra.as_object().expect("fixture operation"),
        )
        .await
        .expect("start")
    }
    async fn poll(&self, id: &str, mut extra: Value) -> Value {
        extra["group_id"] = json!(self.group);
        extra["session_id"] = json!(id);
        write(&self.home, extra.as_object().expect("fixture operation"))
            .await
            .expect("poll")
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        shutdown(&self.home).expect("cleanup");
    }
}

#[tokio::test]
async fn dots_command_start_rejects_authority_revoked_before_process_creation() {
    let fixture = crate::local_tools::authority_tests::Fixture::new();
    let _owned = OwnedCommands(fixture.home.clone());
    let args = fixture.args(
        json!({"command":["sh","-c","printf started > revoked-start-marker"],"yield_time_ms":0}),
    );
    fixture.stop();
    let result = start(&fixture.home, &fixture.root, &args).await;
    assert!(
        result.is_err(),
        "a stopped Dots task must not create a local command process"
    );
    assert!(
        sessions()
            .lock()
            .expect("command registry")
            .values()
            .all(|session| session.home != fixture.home.root()),
        "rejected authority must not leave a command registration"
    );
    assert!(!fixture.root.join("revoked-start-marker").exists());
}

#[tokio::test]
async fn dots_stdin_waiting_for_io_rechecks_authority_after_actor_stop() {
    use std::future::Future;
    use std::task::{Context, Waker};

    let fixture = crate::local_tools::authority_tests::Fixture::new();
    let _owned = OwnedCommands(fixture.home.clone());
    let started = start(
        &fixture.home,
        &fixture.root,
        &fixture.args(json!({"command":["sh","-c","read value; printf '%s' \"$value\" > stdin-marker"],"yield_time_ms":0})),
    )
    .await
    .expect("start command under valid authority");
    let id = started["session_id"].as_str().expect("owned session ID");
    let args = fixture.args(json!({"session_id":id,"chars":"forbidden\n","yield_time_ms":0}));
    let (_, session) = session(&fixture.home, &args).expect("owned command session");
    let held = session.io.lock().await;
    let mut pending = Box::pin(write(&fixture.home, &args));
    let mut context = Context::from_waker(Waker::noop());
    assert!(
        pending.as_mut().poll(&mut context).is_pending(),
        "stdin request must be parked behind the held IO lock"
    );
    fixture.stop();
    drop(held);
    assert!(
        pending.await.is_err(),
        "a request parked before Stop must not write or return old-task output"
    );
    // Finish the owned fixture through its direct test handle. The marker must
    // contain only this control input, proving the rejected request wrote no bytes.
    session
        .command
        .write(b"cleanup-control\n")
        .expect("finish owned command fixture");
    wait_for_command_exit(&session.command).await;
    assert_eq!(
        std::fs::read_to_string(fixture.root.join("stdin-marker")).expect("fixture input marker"),
        "cleanup-control"
    );
}

async fn wait_for_command_exit(command: &CommandSession) -> cccc_runtime::SessionStatus {
    tokio::time::timeout(Duration::from_secs(10), async {
        loop {
            let command = command.clone();
            let status = blocking(move || command.status().map_err(|error| error.to_string()))
                .await
                .expect("fixture command status");
            if !status.running {
                return status;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("fixture command did not exit within 10 seconds")
}

#[tokio::test]
async fn waits_for_output_and_does_not_replay_consumed_bytes() {
    let f = Fixture::new();
    let result = f
        .start(
            "sleep 0.12; printf first; sleep 0.2; printf second; sleep 0.2",
            json!({}),
        )
        .await;
    assert_eq!(result["output"], "first");
    let id = result["session_id"].as_str().expect("fixture operation");
    let empty = f.poll(id, json!({"yield_time_ms":0})).await;
    assert_eq!(empty["output"], "");
    let result = f.poll(id, json!({})).await;
    assert_eq!(result["output"], "second");
    let ended = f.poll(id, json!({})).await;
    assert_eq!(ended["output"], "");
    assert_eq!(ended["closed"], true);
    assert_eq!(ended["status"]["exit_code"], 0);
}

#[tokio::test]
async fn ownership_shutdown_and_reaping_do_not_touch_other_sessions() {
    let f = Fixture::new();
    let other = Fixture::new();
    let first = f.start("sleep 30", json!({"yield_time_ms":0})).await;
    let second = other.start("sleep 30", json!({"yield_time_ms":0})).await;
    let id = first["session_id"].as_str().expect("fixture operation");
    let (_, first_owner) = session(
        &f.home,
        json!({"session_id":id})
            .as_object()
            .expect("fixture operation"),
    )
    .expect("fixture operation");
    let (_, other_owner) = session(
        &other.home,
        json!({"session_id":second["session_id"]})
            .as_object()
            .expect("fixture operation"),
    )
    .expect("fixture operation");
    assert!(
        write(
            &other.home,
            json!({"session_id":id})
                .as_object()
                .expect("fixture operation")
        )
        .await
        .is_err()
    );
    assert!(
        write(
            &f.home,
            json!({"session_id":id,"group_id":"wrong"})
                .as_object()
                .expect("fixture operation")
        )
        .await
        .is_err()
    );
    // Local commands must not join the Actor registry or its global reaper.
    assert!(cccc_runtime::status(&f.group, id).is_err());
    crate::shutdown(&f.home).await;
    assert!(
        !first_owner
            .command
            .status()
            .expect("fixture operation")
            .running
    );
    assert!(
        other_owner
            .command
            .status()
            .expect("fixture operation")
            .running
    );
}

#[tokio::test]
async fn cwd_environment_and_invalid_arguments_are_handled_before_launch() {
    let f = Fixture::new();
    std::fs::create_dir(f.temp.path().join("subdir")).expect("fixture operation");
    let result = f
        .start(
            "printf '%s:%s' \"${PWD##*/}\" \"$CCCC_TOOL_CONTRACT_VALUE\"",
            json!({"workdir":"subdir","env":{"CCCC_TOOL_CONTRACT_VALUE":"fixture"}}),
        )
        .await;
    assert_eq!(result["output"], "subdir:fixture");
    for args in [
        json!({"yield_time_ms":-1}),
        json!({"timeout_s":0}),
        json!({"max_output_bytes":"8"}),
    ] {
        assert!(
            start(
                &f.home,
                f.temp.path(),
                args.as_object().expect("fixture operation")
            )
            .await
            .is_err()
        );
    }
}

#[tokio::test]
async fn concurrent_polls_consume_each_output_byte_once() {
    let f = Fixture::new();
    let start = f
        .start(
            "sleep 0.1; printf abcdefgh; sleep 1",
            json!({"yield_time_ms":0}),
        )
        .await;
    let id = start["session_id"].as_str().expect("fixture operation");
    let (a, b) = tokio::join!(
        f.poll(id, json!({"max_output_bytes":4})),
        f.poll(id, json!({"max_output_bytes":4}))
    );
    assert_eq!(
        format!(
            "{}{}",
            a["output"].as_str().expect("fixture operation"),
            b["output"].as_str().expect("fixture operation")
        ),
        "abcdefgh"
    );
}

#[tokio::test]
async fn unicode_paging_and_incomplete_final_utf8_make_forward_progress() {
    let f = Fixture::new();
    let mut result = f
        .start(
            "printf '你好abc'; printf '\\342'",
            json!({"yield_time_ms":0,"max_output_bytes":1}),
        )
        .await;
    let id = result["session_id"]
        .as_str()
        .expect("fixture operation")
        .to_owned();
    let mut output = result["output"]
        .as_str()
        .expect("fixture operation")
        .to_owned();
    for _ in 0..12 {
        if result["closed"] == true {
            break;
        }
        result = f.poll(&id, json!({"max_output_bytes":1})).await;
        assert!(result["output"].as_str().expect("fixture operation").len() <= 4);
        output.push_str(result["output"].as_str().expect("fixture operation"));
    }
    assert_eq!(output, "你好abc?");
    assert_eq!(result["closed"], true);
}

#[tokio::test]
async fn termination_interrupts_a_pending_long_poll() {
    let f = Fixture::new();
    let result = f.start("sleep 30", json!({"yield_time_ms":0})).await;
    let id = result["session_id"].as_str().expect("fixture operation");
    let begin = Instant::now();
    let (_, stopped) = tokio::join!(f.poll(id, json!({"yield_time_ms":30000})), async {
        tokio::time::sleep(Duration::from_millis(100)).await;
        f.poll(id, json!({"terminate":true})).await
    });
    assert!(begin.elapsed() < Duration::from_secs(2));
    assert_eq!(stopped["closed"], true);
}

#[tokio::test]
async fn timeout_breaks_backpressured_input_and_stops_descendants() {
    let f = Fixture::new();
    let started = f
        .start(
            "stty -icanon -echo; (sleep 2; printf leaked > child-leak) & printf ready; sleep 30",
            json!({"timeout_s":1}),
        )
        .await;
    let id = started["session_id"].as_str().expect("fixture operation");
    let args = json!({"session_id":id,"chars":"x".repeat(2_000_000)});
    let result = tokio::time::timeout(
        Duration::from_secs(3),
        write(&f.home, args.as_object().expect("fixture operation")),
    )
    .await;
    assert!(
        result.is_ok(),
        "backpressured input prevented deadline cleanup"
    );
    let ended = f.poll(id, json!({})).await;
    assert_eq!(ended["timed_out"], true);
    assert_eq!(ended["status"]["running"], false);
    tokio::time::sleep(Duration::from_millis(1300)).await;
    assert!(!f.temp.path().join("child-leak").exists());
}
