use super::*;

fn inner() -> (Inner, broadcast::Receiver<AnalystEvent>) {
    let (events, receiver) = broadcast::channel(128);
    (
        Inner {
            http: reqwest::Client::new(),
            endpoint: "http://127.0.0.1:1".into(),
            session_id: "ses_fixture".into(),
            generation: "generation".into(),
            events,
            state: Mutex::new(events::State::default()),
            running: AtomicBool::new(true),
            resumed_inbox: AtomicBool::new(false),
        },
        receiver,
    )
}

fn observe(state: &mut events::State, inner: &Inner, kind: &str, mut data: Value) {
    data["sessionID"] = json!("ses_fixture");
    state
        .observe(inner, &json!({"type":kind,"data":data}))
        .expect("V2 event");
}

fn enqueue(state: &mut events::State, inner: &Inner, id: &str, text: &str) {
    observe(
        state,
        inner,
        "session.inbox.enqueued",
        json!({"inboxID":id,"item":{"type":"user","payload":{"text":text},"delivery":"queue"}}),
    );
}

fn deliver(state: &mut events::State, inner: &Inner, id: &str) {
    observe(
        state,
        inner,
        "session.inbox.delivered",
        json!({"inboxID":id}),
    );
    observe(
        state,
        inner,
        "session.step.started",
        json!({"assistantMessageID":format!("assistant-{id}")}),
    );
}

#[allow(dead_code)]
fn answer(state: &mut events::State, inner: &Inner, id: &str) {
    observe(
        state,
        inner,
        "session.text.delta",
        json!({"assistantMessageID":format!("assistant-{id}"),"ordinal":0,"delta":format!("answer-{id}")}),
    );
    observe(
        state,
        inner,
        "session.step.ended",
        json!({"assistantMessageID":format!("assistant-{id}"),"finish":"stop"}),
    );
}

fn drain(receiver: &mut broadcast::Receiver<AnalystEvent>) -> Vec<AnalystEvent> {
    std::iter::from_fn(|| receiver.try_recv().ok()).collect()
}

#[tokio::test]
async fn opencode_bound_submission_preserves_voice_and_console_admission() {
    use crate::ops::codex_voice_analyst::{AnalystSession, WorkspaceBinding};
    use crate::ops::codex_voice_lifecycle::{
        AnalystLifecycle, AnalystLifecycleEvent, VoiceDelegationAdmission,
    };
    use std::future::IntoFuture;
    use std::sync::atomic::AtomicUsize;
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("bind the test OpenCode endpoint");
    let (mut inner, _) = inner();
    inner.endpoint = format!(
        "http://{}",
        listener.local_addr().expect("bound OpenCode test address")
    );
    let calls = Arc::new(AtomicUsize::new(0));
    let seen = Arc::clone(&calls);
    let app = axum::Router::new().route(
        "/api/session/ses_fixture/prompt",
        axum::routing::post(move |axum::Json(prompt): axum::Json<Value>| {
            let seq = seen.fetch_add(1, Ordering::SeqCst);
            let expected = if seq == 0 { "ordinary input" } else { "keep this out of the pending voice turn" };
            assert_eq!(prompt, json!({"text":expected}));
            async move { axum::Json(json!({"data":{"id":format!("msg_ordinary{seq}"),"sessionID":"ses_fixture","delivery":"steer"}})) }
        }),
    );
    let server = tokio::spawn(axum::serve(listener, app).into_future());
    let (stop, _) = watch::channel(false);
    let session = Arc::new(AnalystSession {
        binding: WorkspaceBinding {
            root: "/tmp".into(),
        },
        generation: inner.generation.clone(),
        runtime: crate::ops::codex_voice_analyst::ActorRuntime::Opencode,
        endpoint: inner.endpoint.clone(),
        thread_id: inner.session_id.clone(),
        remote_tui_prefix: Vec::new(),
        environment: BTreeMap::new(),
        protocol: ManagedProtocol::OpenCode(OpenCodeClient {
            inner: Arc::new(inner),
            stop,
            lease: None,
        }),
        process: None,
        auxiliary_processes: Vec::new(),
        native_tui_command: Some(vec!["offline-terminal".into()]),
        cleanup_paths: Vec::new(),
        thread_resumed: false,
        delegations: Mutex::new(std::collections::HashMap::new()),
    });
    assert!(!session.structured_only());
    assert!(session.tui_ready());
    assert_eq!(session.tui_command(), ["offline-terminal"]);
    let lifecycle = AnalystLifecycle::start(Arc::clone(&session));
    let mut events = lifecycle.subscribe();
    session.publish_event_for_test(json!({"method":"turn/started",
        "params":{"threadId":"ses_fixture","turn":{"id":"busy"}}}));
    assert!(matches!(
        events.recv().await.expect("active"),
        AnalystLifecycleEvent::Started { .. }
    ));
    for _ in 0..2 {
        session
            .submit_bound_opencode(session.generation(), "actor:fixed", "ordinary input")
            .await
            .expect("confirmed ordinary admission");
    }
    assert_eq!(calls.load(Ordering::SeqCst), 1);
    // Voice still offers its native handoff; direct console entries keep their old queue.
    assert!(
        matches!(lifecycle.admit_voice("voice", "spoken request").await.expect("Voice admission"),
        VoiceDelegationAdmission::NativeInput { delegation_id, .. } if delegation_id == "voice")
    );
    assert!(matches!(
        lifecycle
            .admit_chet_text("private", "keep this out of the pending voice turn")
            .await
            .expect("private Chat waits for Voice"),
        VoiceDelegationAdmission::Queued { .. }
    ));
    assert_eq!(calls.load(Ordering::SeqCst), 1);
    assert!(matches!(
        lifecycle
            .admit_terminal("text", "typed request")
            .await
            .expect("console input"),
        VoiceDelegationAdmission::Queued { .. }
    ));
    assert!(matches!(
        lifecycle
            .begin_actor_result("result", "worker result", false)
            .await
            .expect("notification"),
        VoiceDelegationAdmission::Queued { .. }
    ));
    lifecycle
        .reject_native_voice("voice")
        .await
        .expect("reject the pending Voice input");
    session.publish_event_for_test(json!({"method":"turn/completed",
        "params":{"threadId":"ses_fixture","turn":{"id":"busy","status":"completed"}}}));
    tokio::time::timeout(Duration::from_secs(3), async {
        while calls.load(Ordering::SeqCst) != 2 {
            tokio::task::yield_now().await;
        }
        loop {
            if let Some((queued, working)) = lifecycle.try_in_flight() {
                assert!(!working.iter().any(|id| id == "private"));
                if queued.iter().any(|id| id == "private") {
                    break;
                }
            }
            tokio::task::yield_now().await;
        }
    })
    .await
    .expect("queued private input awaiting delivery");
    session.publish_event_for_test(json!({
        "method":crate::ops::codex_voice_analyst::MANAGED_AGENT_DISCONNECTED_METHOD,
        "params":{"threadId":"ses_fixture","reason":"offline fixture cleanup"}
    }));
    tokio::time::timeout(Duration::from_secs(3), async {
        while !matches!(
            events.recv().await.expect("cleanup event"),
            AnalystLifecycleEvent::Disconnected
        ) {}
    })
    .await
    .expect("fixture disconnected");
    server.abort();
    session
        .stop(session.generation())
        .await
        .expect("stop fixture");
}

#[test]
fn resumed_inbox_blocks_until_all_existing_items_settle_without_reassigning_them() {
    let (inner, mut receiver) = inner();
    let mut state = events::State::default();
    let item = |id: &str| {
        json!({"sessionID":"ses_fixture","id":id,"type":"user",
        "payload":{"text":"same"},"delivery":"steer"})
    };
    state
        .restore_inbox(
            "ses_fixture",
            &json!({"data":[item("msg_old"),item("msg_other")]}),
        )
        .expect("restore both stored inbox items");
    inner.resumed_inbox.store(true, Ordering::Release);
    native_input::register(&mut state.native, "new-request".into(), "same".into())
        .expect("register the new input with matching text");
    deliver(&mut state, &inner, "msg_old");
    assert!(inner.resumed_inbox.load(Ordering::Acquire));
    assert!(
        drain(&mut receiver)
            .iter()
            .all(|e| e.requested_delegation_id.is_none())
    );
    observe(
        &mut state,
        &inner,
        "session.inbox.cancelled",
        json!({"inboxID":"msg_other"}),
    );
    assert!(!inner.resumed_inbox.load(Ordering::Acquire));
    let events = drain(&mut receiver);
    assert_eq!(events.len(), 1);
    assert_eq!(
        events[0].message["method"],
        crate::ops::codex_voice_analyst::MANAGED_RESUMED_INBOX_DRAINED_METHOD
    );
    assert_eq!(state.native.len(), 1);
}

#[tokio::test]
async fn v2_final_snapshot_survives_completion_in_the_analyst_lifecycle() {
    use crate::ops::codex_voice_lifecycle::{
        AnalystLifecycleEvent, collect_normalized_events_for_test,
    };
    for delta in ["", "partial"] {
        let (inner, mut receiver) = inner();
        let mut state = events::State::default();
        enqueue(&mut state, &inner, "msg_final", "question");
        deliver(&mut state, &inner, "msg_final");
        if !delta.is_empty() {
            observe(
                &mut state,
                &inner,
                "session.text.delta",
                json!({
                    "assistantMessageID":"assistant-msg_final","ordinal":0,"delta":delta
                }),
            );
        }
        observe(
            &mut state,
            &inner,
            "session.text.ended",
            json!({
                "assistantMessageID":"assistant-msg_final","ordinal":0,"text":"Complete authoritative answer"
            }),
        );
        observe(
            &mut state,
            &inner,
            "session.step.ended",
            json!({
                "assistantMessageID":"assistant-msg_final","finish":"stop"
            }),
        );
        observe(&mut state, &inner, "session.execution.succeeded", json!({}));
        let collected = collect_normalized_events_for_test(drain(&mut receiver), None).await;
        let completed = collected.iter().find_map(|event| match event {
            AnalystLifecycleEvent::Completed { status, result, .. } => {
                Some((status.as_str(), result.as_str()))
            }
            _ => None,
        });
        assert_eq!(
            completed,
            Some(("completed", "Complete authoritative answer"))
        );
    }
}

#[tokio::test]
async fn v2_cancelled_controlled_input_settles_and_allows_the_next_prompt() {
    use axum::{Json, Router, routing::post};
    use std::future::IntoFuture;
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("isolated backend");
    let (mut inner, mut receiver) = inner();
    inner.endpoint = format!("http://{}", listener.local_addr().expect("address"));
    let server = tokio::spawn(axum::serve(listener, Router::new().route(
        "/api/session/ses_fixture/prompt", post(|| async {
            Json(json!({"data":{"id":"msg_next","sessionID":"ses_fixture","delivery":"queue"}}))
        })
    )).into_future());
    let inner = Arc::new(inner);
    {
        let mut state = inner.state.lock().await;
        state.controlled = Some(("msg_cancelled".into(), "cancelled-delegation".into()));
        enqueue(&mut state, &inner, "msg_cancelled", "cancel me");
        enqueue(&mut state, &inner, "msg_unrelated", "other native input");
        observe(
            &mut state,
            &inner,
            "session.inbox.cancelled",
            json!({"inboxID":"msg_unrelated"}),
        );
        assert!(
            state.controlled.is_some(),
            "another input cannot cancel CCCC ownership"
        );
        observe(
            &mut state,
            &inner,
            "session.inbox.cancelled",
            json!({"inboxID":"msg_cancelled"}),
        );
        observe(
            &mut state,
            &inner,
            "session.inbox.cancelled",
            json!({"inboxID":"msg_cancelled"}),
        );
    }
    let events = drain(&mut receiver);
    let cancelled = events
        .iter()
        .filter(|event| event.message["method"] == "turn/completed")
        .collect::<Vec<_>>();
    assert_eq!(
        cancelled.len(),
        1,
        "one terminal receipt for the cancelled delegation"
    );
    assert_eq!(
        cancelled[0].message["params"]["turn"]["id"],
        "msg_cancelled"
    );
    assert_eq!(
        cancelled[0].message["params"]["turn"]["status"],
        "cancelled"
    );
    assert!(
        events
            .iter()
            .any(|event| event.requested_delegation_id.as_deref() == Some("cancelled-delegation"))
    );
    let collected = crate::ops::codex_voice_lifecycle::collect_normalized_events_for_test(
        events,
        Some("cancelled-delegation"),
    )
    .await;
    assert!(
        collected.iter().any(|event| matches!(
            event,
            crate::ops::codex_voice_lifecycle::AnalystLifecycleEvent::Completed {
                status, delegation_id, ..
            } if status == "cancelled" && delegation_id == "cancelled-delegation"
        )),
        "the pending Voice delegation receives its terminal event"
    );
    let (stop, _) = watch::channel(false);
    let client = OpenCodeClient {
        inner,
        stop,
        lease: None,
    };
    assert_eq!(
        client
            .start_prompt("next-delegation", "next input")
            .await
            .expect("ownership released"),
        "msg_next"
    );
    {
        let mut state = client.inner.state.lock().await;
        enqueue(
            &mut state,
            &client.inner,
            "msg_native_active",
            "native task",
        );
        deliver(&mut state, &client.inner, "msg_native_active");
        drain(&mut receiver);
        observe(
            &mut state,
            &client.inner,
            "session.inbox.cancelled",
            json!({"inboxID":"msg_next"}),
        );
        assert!(state.controlled.is_none());
        assert_eq!(
            state.active.as_ref().expect("native turn retained").id,
            "msg_native_active"
        );
        let events = drain(&mut receiver);
        assert!(
            !events
                .iter()
                .any(|event| event.message["method"] == "turn/started"),
            "queued cancellation cannot announce an overlapping native turn"
        );
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].message["params"]["turn"]["id"], "msg_next");
    }
    server.abort();
}

#[tokio::test]
async fn v2_cancellation_never_substitutes_an_unfenced_session_interrupt() {
    let (inner, _) = inner();
    let inner = Arc::new(inner);
    {
        let mut state = inner.state.lock().await;
        enqueue(&mut state, &inner, "msg_active", "active");
        deliver(&mut state, &inner, "msg_active");
    }
    let (stop, _) = watch::channel(false);
    let client = OpenCodeClient {
        inner,
        stop,
        lease: None,
    };
    assert_eq!(
        client
            .cancel("old-turn")
            .await
            .expect_err("stale turn")
            .kind(),
        io::ErrorKind::NotFound
    );
    assert_eq!(
        client
            .cancel("msg_active")
            .await
            .expect_err("no expected-turn API")
            .kind(),
        io::ErrorKind::Unsupported
    );
}
