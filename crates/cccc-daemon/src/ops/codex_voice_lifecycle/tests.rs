use super::*;
use crate::ops::codex_voice_analyst::WorkspaceBinding;
use futures_util::{SinkExt, StreamExt};
use serde_json::{Value, json};
use std::path::PathBuf;
use std::time::Duration;
use tokio::net::TcpListener;
use tokio::sync::oneshot;
use tokio::task::JoinHandle;
use tokio_tungstenite::{accept_async, tungstenite::Message};

#[tokio::test]
async fn in_flight_snapshot_includes_starting_native_and_active_inputs_without_waiting() {
    let (session, server) = test_session().await;
    let session = Arc::new(session);
    let lifecycle = AnalystLifecycle::start(Arc::clone(&session));
    let mut state = lifecycle.state.lock().await;
    state.pending = Some(PendingStart {
        delegation_id: "starting".into(),
        origin: AnalystTurnOrigin::Voice,
        cancelling: false,
    });
    state.native_pending.push_back(PendingStart {
        delegation_id: "native".into(),
        origin: AnalystTurnOrigin::Terminal,
        cancelling: false,
    });
    state.queue.push_back(queue::QueuedInput::new(
        "queued",
        "later",
        AnalystTurnOrigin::Terminal,
    ));
    state.active = Some(ActiveTurn {
        turn_id: "turn".into(),
        latest_delegation_id: "active".into(),
        delegation_ids: vec!["active".into()],
        origin: AnalystTurnOrigin::Terminal,
        cancelling: false,
        deltas: String::new(),
        completed_text: String::new(),
        result_overflowed: false,
    });
    assert!(
        lifecycle.try_in_flight().is_none(),
        "locked is unknown, not empty"
    );
    drop(state);
    let (queued, working) = lifecycle.try_in_flight().expect("unlocked");
    assert_eq!(queued, ["starting", "native", "queued"]);
    assert_eq!(working, ["active"]);
    session.stop(session.generation()).await.expect("stop");
    server.await.expect("fake server");
}

#[tokio::test]
async fn busy_input_is_not_requeued_after_invalidation() {
    let (session, server) = test_session().await;
    let session = Arc::new(session);
    let lifecycle = AnalystLifecycle::start(Arc::clone(&session));
    let mut events = lifecycle.subscribe();
    let mut state = lifecycle.state.lock().await;
    lifecycle.requeue_after_busy(
        queue::QueuedInput::new("live", "later", AnalystTurnOrigin::Terminal),
        &mut state,
    );
    assert_eq!(
        state
            .queue
            .pop_front()
            .expect("live input requeued")
            .delegation_id,
        "live"
    );
    lifecycle
        .queue_len
        .store(0, std::sync::atomic::Ordering::Release);
    assert!(events.try_recv().is_err());
    state.invalidated = true;
    lifecycle.requeue_after_busy(
        queue::QueuedInput::new("busy", "later", AnalystTurnOrigin::Terminal),
        &mut state,
    );
    assert!(state.queue.is_empty());
    drop(state);
    assert!(matches!(
        events.recv().await.expect("not started"),
        AnalystLifecycleEvent::Completed {
            source: AnalystCompletionSource::HostNotStarted,
            delegation_id,
            ..
        } if delegation_id == "busy"
    ));
    session.stop(session.generation()).await.expect("stop");
    server.await.expect("fake server");
}

#[tokio::test]
async fn invalidated_lifecycle_refuses_native_input_registration() {
    let (session, server) = test_session().await;
    let session = Arc::new(session);
    let lifecycle = AnalystLifecycle::start(Arc::clone(&session));
    let mut state = lifecycle.state.lock().await;
    state.invalidated = true;
    let error = lifecycle
        .register_native_input("late", "question", AnalystTurnOrigin::Voice, state)
        .await
        .expect_err("an invalidated owner cannot register native input");
    assert!(error.to_string().contains("lifecycle ended"));
    assert!(lifecycle.state.lock().await.native_pending.is_empty());
    session.stop(session.generation()).await.expect("stop");
    server.await.expect("fake server");
}

#[tokio::test]
async fn group_and_other_inputs_also_wait_during_an_unresolved_start() {
    for (starting_origin, arriving_origin) in [
        (AnalystTurnOrigin::Terminal, AnalystTurnOrigin::Group),
        (AnalystTurnOrigin::Group, AnalystTurnOrigin::Terminal),
        (AnalystTurnOrigin::Voice, AnalystTurnOrigin::Group),
        (AnalystTurnOrigin::Group, AnalystTurnOrigin::Voice),
        (
            AnalystTurnOrigin::ActorResult { speakable: false },
            AnalystTurnOrigin::Group,
        ),
        (
            AnalystTurnOrigin::Group,
            AnalystTurnOrigin::ActorResult { speakable: false },
        ),
    ] {
        let (session, server, start_seen, release_start) = test_session_with_delayed_start().await;
        let session = Arc::new(session);
        let lifecycle = AnalystLifecycle::start(Arc::clone(&session));
        let mut events = lifecycle.subscribe();
        let starting = Arc::clone(&lifecycle);
        let start = tokio::spawn(async move {
            starting
                .admit_input("first", "starting input", starting_origin)
                .await
        });
        tokio::time::timeout(Duration::from_secs(3), start_seen)
            .await
            .expect("start request")
            .expect("fake saw start");
        assert!(matches!(
            lifecycle
                .admit_input("next", "separate input", arriving_origin)
                .await
                .expect("enqueue"),
            VoiceDelegationAdmission::Queued { .. }
        ));
        assert!(matches!(
            events.recv().await.expect("queued"),
            AnalystLifecycleEvent::Queued { .. }
        ));
        release_start.send(()).expect("release first turn");
        assert!(matches!(
            start.await.expect("start task").expect("first accepted"),
            VoiceDelegationAdmission::Turn(_)
        ));
        assert!(matches!(events.recv().await.expect("started"),
            AnalystLifecycleEvent::Started { receipt, origin }
                if receipt.delegation_id == "first" && origin == starting_origin));
        let state = lifecycle.state.lock().await;
        assert_eq!(
            state
                .queue
                .front()
                .expect("next still queued")
                .delegation_id,
            "next"
        );
        assert!(
            state
                .active
                .as_ref()
                .expect("first active")
                .delegation_ids
                .iter()
                .all(|id| id != "next")
        );
        drop(state);
        session.stop(session.generation()).await.expect("stop");
        server.await.expect("fake server");
    }
}

#[tokio::test]
async fn group_and_other_inputs_remain_separate_during_native_admission() {
    let (session, server) = test_session().await;
    let session = Arc::new(session);
    let lifecycle = AnalystLifecycle::start(Arc::clone(&session));
    lifecycle
        .state
        .lock()
        .await
        .native_pending
        .push_back(PendingStart {
            delegation_id: "group".into(),
            origin: AnalystTurnOrigin::Group,
            cancelling: false,
        });

    assert!(matches!(
        lifecycle
            .begin_actor_result("old-voice-reply", "other source", false)
            .await
            .expect("queue notification"),
        VoiceDelegationAdmission::Queued { .. }
    ));
    let state = lifecycle.state.lock().await;
    assert_eq!(state.native_pending.len(), 1);
    assert_eq!(
        state.queue.front().expect("queued").delegation_id,
        "old-voice-reply"
    );
    drop(state);
    session.stop(session.generation()).await.expect("stop");
    server.await.expect("fake server");
}

#[tokio::test]
async fn cancelling_a_queued_user_input_still_starts_the_waiting_group_input() {
    let (session, server, start_seen, release_start) = test_session_with_delayed_start().await;
    let session = Arc::new(session);
    let lifecycle = AnalystLifecycle::start(Arc::clone(&session));
    let mut events = lifecycle.subscribe();
    {
        let mut state = lifecycle.state.lock().await;
        for (id, origin) in [
            ("user-input", AnalystTurnOrigin::Terminal),
            ("group", AnalystTurnOrigin::Group),
        ] {
            state
                .queue
                .push_back(queue::QueuedInput::new(id, id, origin));
        }
        lifecycle
            .queue_len
            .store(2, std::sync::atomic::Ordering::Release);
    }
    assert!(
        lifecycle
            .cancel_current()
            .await
            .expect("cancel queued user input")
    );
    assert!(matches!(
        events.recv().await.expect("user cancellation"),
        AnalystLifecycleEvent::Completed {
            source: AnalystCompletionSource::HostNotStarted,
            delegation_id,
            ..
        } if delegation_id == "user-input"
    ));
    tokio::time::timeout(Duration::from_secs(3), start_seen)
        .await
        .expect("retained Group starts")
        .expect("fake saw start");
    release_start.send(()).expect("release start");
    assert!(matches!(
        events.recv().await.expect("group started"),
        AnalystLifecycleEvent::Started { receipt, origin: AnalystTurnOrigin::Group }
            if receipt.delegation_id == "group"
    ));
    session.stop(session.generation()).await.expect("stop");
    server.await.expect("fake server");
}

pub(crate) async fn collect_normalized_events_for_test(
    events: Vec<AnalystEvent>,
    pending: Option<&str>,
) -> Vec<AnalystLifecycleEvent> {
    let (session, server) = test_session().await;
    let session = Arc::new(session);
    let lifecycle = AnalystLifecycle::start(Arc::clone(&session));
    let mut receiver = lifecycle.subscribe();
    lifecycle.state.lock().await.pending = pending.map(|delegation| PendingStart {
        delegation_id: delegation.into(),
        origin: AnalystTurnOrigin::Voice,
        cancelling: false,
    });
    for mut event in events {
        event.generation = session.generation().to_owned();
        event.message["params"]["threadId"] = json!(session.thread_id());
        lifecycle.handle(event).await;
    }
    let result = std::iter::from_fn(|| receiver.try_recv().ok()).collect();
    session
        .stop(session.generation())
        .await
        .expect("stop fixture");
    server.await.expect("fixture server exit");
    result
}

#[tokio::test]
async fn actor_results_and_voice_share_busy_native_admission_and_all_completion_sources() {
    let (session, server) = test_session().await;
    let session = Arc::new(session);
    let lifecycle = AnalystLifecycle::start(Arc::clone(&session));
    let mut events = lifecycle.subscribe();
    session.publish_event_for_test(json!({
        "method":"turn/started", "params":{"threadId":"thread-lifecycle","turn":{"id":"mixed"}}
    }));
    events.recv().await.expect("started");
    lifecycle
        .state
        .lock()
        .await
        .active
        .as_mut()
        .expect("active")
        .cancelling = true;
    assert!(matches!(
        lifecycle
            .admit_voice("voice-first", "user followup")
            .await
            .expect("voice"),
        VoiceDelegationAdmission::NativeInput { .. }
    ));
    assert!(matches!(
        lifecycle
            .begin_actor_result("reply-second", "Actor data", false)
            .await
            .expect("reply"),
        VoiceDelegationAdmission::NativeInput { .. }
    ));
    for id in ["voice-first", "reply-second"] {
        session.publish_event_with_delegation_for_test(
            json!({
                "method":crate::ops::codex_voice_analyst::MANAGED_AGENT_DELEGATION_ATTACHED_METHOD,
                "params":{"threadId":"thread-lifecycle","turnId":"mixed"}
            }),
            Some(id.into()),
        );
        assert!(matches!(
            events.recv().await.expect("association"),
            AnalystLifecycleEvent::Associated { .. }
        ));
    }
    session.publish_event_for_test(json!({
        "method":"item/completed", "params":{"turnId":"mixed","item":{"type":"agentMessage","text":"Combined answer"}}
    }));
    session.publish_event_for_test(json!({
        "method":"turn/completed", "params":{"turn":{"id":"mixed","status":"completed"}}
    }));
    let AnalystLifecycleEvent::Completed {
        delegation_ids,
        speakable,
        ..
    } = events.recv().await.expect("completed")
    else {
        panic!("completion required")
    };
    assert_eq!(delegation_ids, ["voice-first", "reply-second"]);
    assert!(
        speakable,
        "a non-speaking background update must not silence the user answer"
    );
    session.stop(session.generation()).await.expect("stop");
    server.await.expect("fake server");
}

#[tokio::test]
async fn an_undelivered_native_voice_input_rolls_back_without_reclassifying_terminal_work() {
    let (session, server) = test_session().await;
    let session = Arc::new(session);
    let lifecycle = AnalystLifecycle::start(Arc::clone(&session));
    let mut events = lifecycle.subscribe();

    session.publish_event_for_test(json!({
        "method":"turn/started",
        "params":{"threadId":"thread-lifecycle","turn":{"id":"turn-tui"}}
    }));
    let started = tokio::time::timeout(Duration::from_secs(2), events.recv())
        .await
        .expect("terminal start timeout")
        .expect("terminal start event");
    assert!(matches!(
        started,
        AnalystLifecycleEvent::Started {
            origin: AnalystTurnOrigin::Terminal,
            ..
        }
    ));
    assert!(
        session.tui_ready(),
        "the native TUI is attachable before any turn starts"
    );
    lifecycle
        .state
        .lock()
        .await
        .active
        .as_mut()
        .expect("active terminal turn")
        .cancelling = true;
    assert_eq!(
        lifecycle
            .admit_voice("voice-parallel", "deliver through the Runtime")
            .await
            .expect("native route"),
        VoiceDelegationAdmission::NativeInput {
            delegation_id: "voice-parallel".into(),
            text: "deliver through the Runtime".into(),
        }
    );
    assert!(
        lifecycle
            .reject_native_voice("voice-parallel")
            .await
            .expect("roll back failed terminal delivery")
    );

    session.publish_event_for_test(json!({
        "method":"turn/completed",
        "params":{
            "threadId":"thread-lifecycle",
            "turn":{"id":"turn-tui","status":"completed"}
        }
    }));
    let completed = tokio::time::timeout(Duration::from_secs(2), events.recv())
        .await
        .expect("terminal completion timeout")
        .expect("terminal completion event");
    assert!(matches!(
        completed,
        AnalystLifecycleEvent::Completed {
            speakable: false,
            ..
        }
    ));
    assert!(!lifecycle.is_busy().await);

    session
        .stop(session.generation())
        .await
        .expect("stop test session");
    server.await.expect("test app-server");
}

#[tokio::test]
async fn a_competing_tui_start_cannot_claim_a_pending_voice_delegation() {
    let (session, server) = test_session_with_competing_tui_start().await;
    let session = Arc::new(session);
    let lifecycle = AnalystLifecycle::start(Arc::clone(&session));
    let mut events = lifecycle.subscribe();

    let starting = {
        let lifecycle = Arc::clone(&lifecycle);
        tokio::spawn(async move {
            lifecycle
                .admit_voice("voice-pending", "must remain Voice-owned")
                .await
        })
    };
    let disconnected = tokio::time::timeout(Duration::from_secs(2), events.recv())
        .await
        .expect("competing start timeout")
        .expect("competing start event");
    assert!(matches!(disconnected, AnalystLifecycleEvent::Disconnected));
    assert!(starting.await.expect("start task").is_err());
    assert!(!lifecycle.is_busy().await);
    server.await.expect("test app-server");
}

#[tokio::test]
async fn an_unreplayable_event_gap_invalidates_the_lifecycle() {
    let (session, server) = test_session().await;
    let session = Arc::new(session);
    let lifecycle = AnalystLifecycle::start(Arc::clone(&session));
    let mut events = lifecycle.subscribe();
    let state_guard = lifecycle.state.lock().await;
    for index in 0..3_000 {
        session.publish_event_for_test(json!({
            "method":"item/agentMessage/delta",
            "params":{"threadId":"thread-lifecycle","turnId":"turn-gap","delta":index.to_string()}
        }));
    }
    drop(state_guard);

    let disconnected = tokio::time::timeout(Duration::from_secs(2), events.recv())
        .await
        .expect("event gap timeout")
        .expect("event gap signal");
    assert!(matches!(disconnected, AnalystLifecycleEvent::Disconnected));
    assert!(
        lifecycle.terminal_input_allowed().await,
        "an invalidated control lifecycle must release the still-live native terminal to the user"
    );
    assert!(
        lifecycle
            .admit_voice("after-gap", "must fail closed")
            .await
            .is_err()
    );
    server.await.expect("test app-server");
}

async fn test_session() -> (AnalystSession, JoinHandle<()>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("listener");
    let endpoint = format!("ws://{}", listener.local_addr().expect("address"));
    let server = tokio::spawn(async move {
        let (stream, _) = listener.accept().await.expect("accept");
        let mut socket = accept_async(stream).await.expect("websocket");
        while let Some(frame) = socket.next().await {
            let Message::Text(text) = frame.expect("frame") else {
                continue;
            };
            let request: Value = serde_json::from_str(&text).expect("request");
            let Some(id) = request["id"].as_u64() else {
                continue;
            };
            let result = match request["method"].as_str().expect("method") {
                "initialize" | "thread/name/set" | "turn/steer" => json!({}),
                "thread/start" => json!({"thread":{"id":"thread-lifecycle"}}),
                "thread/read" => json!({"thread":{"id":"thread-lifecycle","turns":[]}}),
                method => panic!("unexpected lifecycle test method: {method}"),
            };
            socket
                .send(Message::Text(
                    json!({"jsonrpc":"2.0","id":id,"result":result})
                        .to_string()
                        .into(),
                ))
                .await
                .expect("response");
        }
    });
    let session = AnalystSession::connect_for_test(
        WorkspaceBinding {
            root: PathBuf::from("/tmp"),
        },
        "generation-lifecycle".into(),
        endpoint,
        PathBuf::from("codex"),
    )
    .await
    .expect("connect test Analyst");
    (session, server)
}

async fn test_session_with_delayed_start() -> (
    AnalystSession,
    JoinHandle<()>,
    oneshot::Receiver<()>,
    oneshot::Sender<()>,
) {
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("listener");
    let endpoint = format!("ws://{}", listener.local_addr().expect("address"));
    let (seen_tx, seen_rx) = oneshot::channel();
    let (release_tx, release_rx) = oneshot::channel();
    let server = tokio::spawn(async move {
        let (stream, _) = listener.accept().await.expect("accept");
        let mut socket = accept_async(stream).await.expect("websocket");
        let mut start_gate = Some((seen_tx, release_rx));
        while let Some(frame) = socket.next().await {
            let Message::Text(text) = frame.expect("frame") else {
                continue;
            };
            let request: Value = serde_json::from_str(&text).expect("request");
            let Some(id) = request["id"].as_u64() else {
                continue;
            };
            let result = match request["method"].as_str().expect("method") {
                "initialize" | "thread/name/set" | "turn/steer" => json!({}),
                "thread/start" => json!({"thread":{"id":"thread-lifecycle"}}),
                "thread/read" => json!({"thread":{"id":"thread-lifecycle","turns":[]}}),
                "turn/start" => {
                    let (seen, release) = start_gate.take().expect("single start");
                    seen.send(()).expect("notify start");
                    release.await.expect("release start");
                    json!({"turn":{"id":"late-turn"}})
                }
                method => panic!("unexpected lifecycle test method: {method}"),
            };
            socket
                .send(Message::Text(
                    json!({"jsonrpc":"2.0","id":id,"result":result})
                        .to_string()
                        .into(),
                ))
                .await
                .expect("response");
        }
    });
    let session = AnalystSession::connect_for_test(
        WorkspaceBinding {
            root: PathBuf::from("/tmp"),
        },
        "generation-lifecycle".into(),
        endpoint,
        PathBuf::from("codex"),
    )
    .await
    .expect("connect test Analyst");
    (session, server, seen_rx, release_tx)
}

async fn test_session_with_competing_tui_start() -> (AnalystSession, JoinHandle<()>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("listener");
    let endpoint = format!("ws://{}", listener.local_addr().expect("address"));
    let server = tokio::spawn(async move {
        let (stream, _) = listener.accept().await.expect("accept");
        let mut socket = accept_async(stream).await.expect("websocket");
        while let Some(frame) = socket.next().await {
            let Ok(Message::Text(text)) = frame else {
                // The production client deliberately invalidates this conflicted session, so an
                // ungraceful peer close is the expected terminal condition for this fake server.
                break;
            };
            let request: Value = serde_json::from_str(&text).expect("request");
            let Some(id) = request["id"].as_u64() else {
                continue;
            };
            let result = match request["method"].as_str().expect("method") {
                "initialize" | "thread/name/set" => json!({}),
                "thread/start" => json!({"thread":{"id":"thread-lifecycle"}}),
                "thread/read" => json!({"thread":{"id":"thread-lifecycle","turns":[]}}),
                "turn/start" => {
                    socket
                        .send(Message::Text(
                            json!({
                                "jsonrpc":"2.0",
                                "method":"turn/started",
                                "params":{"threadId":"thread-lifecycle","turn":{"id":"turn-tui"}}
                            })
                            .to_string()
                            .into(),
                        ))
                        .await
                        .expect("competing TUI start");
                    json!({"turn":{"id":"turn-voice"}})
                }
                method => panic!("unexpected lifecycle test method: {method}"),
            };
            socket
                .send(Message::Text(
                    json!({"jsonrpc":"2.0","id":id,"result":result})
                        .to_string()
                        .into(),
                ))
                .await
                .expect("response");
        }
    });
    let session = AnalystSession::connect_for_test(
        WorkspaceBinding {
            root: PathBuf::from("/tmp"),
        },
        "generation-lifecycle".into(),
        endpoint,
        PathBuf::from("codex"),
    )
    .await
    .expect("connect test Analyst");
    (session, server)
}

#[tokio::test]
async fn inconsistent_opencode_association_suppresses_all_result_text_and_drains_the_queue() {
    let (session, server) = test_session().await;
    let lifecycle = AnalystLifecycle::start(Arc::new(session.into_opencode_lifecycle_fixture()));
    let mut stream = lifecycle.subscribe();
    {
        let mut state = lifecycle.state.lock().await;
        state.active = Some(ActiveTurn {
            turn_id: "T".into(),
            latest_delegation_id: "G".into(),
            delegation_ids: vec!["G".into()],
            origin: AnalystTurnOrigin::Group,
            cancelling: false,
            deltas: String::new(),
            completed_text: "fixture result".into(),
            result_overflowed: false,
        });
        state.native_pending.push_back(PendingStart {
            delegation_id: "P".into(),
            origin: AnalystTurnOrigin::Terminal,
            cancelling: false,
        });
        state.queue.push_back(queue::QueuedInput::new(
            "waiting",
            "fixture",
            AnalystTurnOrigin::Group,
        ));
    }
    let gen_id = lifecycle.session.generation().to_owned();
    lifecycle
        .handle(AnalystEvent {
            generation: gen_id.clone(),
            requested_delegation_id: Some("P".into()),
            message: json!({"method":"turn/started","params":{"turn":{"id":"T"}}}),
        })
        .await;
    lifecycle.handle(AnalystEvent{
        generation:gen_id, requested_delegation_id:None,
        message:json!({"method":"turn/completed","params":{"turn":{"id":"T","status":"completed"}}}),
    }).await;
    let state = lifecycle.state.lock().await;
    assert!(
        state.invalidated
            && state.active.is_none()
            && state.native_pending.is_empty()
            && state.queue.is_empty()
    );
    drop(state);
    assert!(
        matches!(stream.recv().await.expect("queued Group completion"), AnalystLifecycleEvent::Completed {
        source:AnalystCompletionSource::HostNotStarted,delegation_id,result,..}
        if delegation_id=="waiting" && result.is_empty())
    );
    assert!(matches!(
        stream.recv().await.expect("lifecycle disconnection"),
        AnalystLifecycleEvent::Disconnected
    ));
    assert!(stream.try_recv().is_err());
    drop(lifecycle);
    server.abort();
}

#[test]
fn queued_private_chat_can_resume_a_held_inbox_after_the_group_leaves() {
    let mut state = LifecycleState::default();
    state.native_pending.push_back(PendingStart {
        delegation_id: "held-private".into(),
        origin: AnalystTurnOrigin::ChetText,
        cancelling: false,
    });
    // User input can be ordered ahead of a Group while remaining fenced.
    state.queue.push_back(queue::QueuedInput::new(
        "next-private",
        "continue",
        AnalystTurnOrigin::ChetText,
    ));
    state.queue.push_back(queue::QueuedInput::new(
        "waiting-group",
        "question",
        AnalystTurnOrigin::Group,
    ));
    assert!(!queue::can_dispatch_front(&state));
    state.queue.pop_back();
    assert!(queue::can_dispatch_front(&state));
    state
        .native_pending
        .front_mut()
        .expect("pending private input")
        .origin = AnalystTurnOrigin::Voice;
    assert!(!queue::can_dispatch_front(&state));
}

#[tokio::test]
async fn opencode_private_inputs_precede_a_waiting_group_only_while_a_group_is_running() {
    let (session, server) = test_session().await;
    let session = Arc::new(session.into_opencode_lifecycle_fixture());
    let lifecycle = AnalystLifecycle::start(Arc::clone(&session));
    let mut events = lifecycle.subscribe();
    session.publish_event_for_test(json!({
        "method":"turn/started", "params":{"threadId":"thread-lifecycle","turn":{"id":"busy"}}
    }));
    events.recv().await.expect("active turn");
    lifecycle
        .state
        .lock()
        .await
        .active
        .as_mut()
        .expect("active")
        .origin = AnalystTurnOrigin::Group;
    lifecycle
        .admit_group("next-group", "question")
        .await
        .expect("queue Group");
    lifecycle
        .admit_chet_text("first-private", "first")
        .await
        .expect("queue private during Group");
    lifecycle
        .state
        .lock()
        .await
        .active
        .as_mut()
        .expect("active")
        .origin = AnalystTurnOrigin::ChetText;
    lifecycle
        .admit_chet_text("later-private", "later")
        .await
        .expect("queue private during private turn");
    let state = lifecycle.state.lock().await;
    let order: Vec<_> = state
        .queue
        .iter()
        .map(|input| input.delegation_id.as_str())
        .collect();
    assert_eq!(order, ["first-private", "next-group", "later-private"]);
    drop(state);
    drop(lifecycle);
    server.abort();
}

#[tokio::test]
async fn opencode_group_expiry_reserves_only_unsent_work_until_persisted() {
    let (session, server) = test_session().await;
    let lifecycle = AnalystLifecycle::start(Arc::new(session.into_opencode_lifecycle_fixture()));
    let mut events = lifecycle.subscribe();
    // The intake owner computes absolute deadlines from two distinct source events.
    let start = tokio::time::Instant::now();
    let deadline = start + std::time::Duration::from_secs(600);
    {
        let mut state = lifecycle.state.lock().await;
        state.native_pending.push_back(PendingStart {
            delegation_id: "private".into(),
            origin: AnalystTurnOrigin::ChetText,
            cancelling: false,
        });
    }
    for (id, due) in [
        ("group-one", deadline),
        ("group-two", deadline + std::time::Duration::from_secs(1)),
    ] {
        lifecycle
            .admit_group_until(id, "request", &GroupWaitDeadline::new(due))
            .await
            .expect("admit the Group request with its source deadline");
    }
    {
        let mut state = lifecycle.state.lock().await;
        assert_eq!(
            queue::update_group_waits(&mut state, start + std::time::Duration::from_secs(599)),
            Some(deadline)
        );
        assert!(!state.queue[0].wait_expired());
        assert_eq!(
            queue::update_group_waits(&mut state, deadline),
            Some(deadline + std::time::Duration::from_secs(1))
        );
        assert!(state.queue[0].wait_expired());
        // The private input is consumed after the first deadline, before the second.
        state.native_pending.clear();
        assert_eq!(
            queue::update_group_waits(&mut state, deadline),
            Some(deadline + Duration::from_secs(1))
        );
        assert!(state.queue[0].wait_expired());
        assert!(!state.queue[1].wait_expired());
        // Simulate a long running tool after the private inbox item is consumed.
        queue::update_group_waits(&mut state, deadline + std::time::Duration::from_secs(900));
        assert!(!state.queue[1].wait_expired());
        // A private input entering the inbox now did not hold this Group
        // request at its deadline, regardless of its host queue position.
        state.native_pending.push_back(PendingStart {
            delegation_id: "later-private".into(),
            origin: AnalystTurnOrigin::ChetText,
            cancelling: false,
        });
        queue::update_group_waits(&mut state, deadline + Duration::from_secs(901));
        assert!(!state.queue[1].wait_expired());
    }
    assert!(lifecycle.group_wait_expired("group-one").await);
    lifecycle.invalidate().await;
    assert!(lifecycle.group_wait_expired("group-one").await);
    lifecycle
        .settle_group_wait("group-one", AnalystCompletionSource::HostGroupWaitExpired)
        .await;
    lifecycle
        .settle_group_wait("group-one", AnalystCompletionSource::HostGroupWaitExpired)
        .await;
    assert!(!lifecycle.group_wait_expired("group-one").await);
    let mut persisted = vec![];
    while let Ok(event) = events.try_recv() {
        if let AnalystLifecycleEvent::Completed {
            source: AnalystCompletionSource::HostGroupWaitExpired,
            delegation_id,
            ..
        } = event
        {
            persisted.push(delegation_id);
        }
    }
    assert_eq!(persisted, ["group-one"]);
    server.abort();
}
