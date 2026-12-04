use super::*;
use tokio::io::DuplexStream;
use tokio_tungstenite::tungstenite::protocol::Role;

async fn pair() -> (WebSocketStream<DuplexStream>, WebSocketStream<DuplexStream>) {
    let (client, server) = tokio::io::duplex(8192);
    (
        WebSocketStream::from_raw_socket(client, Role::Client, None).await,
        WebSocketStream::from_raw_socket(server, Role::Server, None).await,
    )
}

async fn incoming(socket: &mut WebSocketStream<DuplexStream>, method: &str) -> Value {
    let message = tokio::time::timeout(Duration::from_secs(3), socket.next())
        .await
        .expect("bounded fixture request")
        .expect("request frame")
        .expect("WebSocket frame");
    let request: Value =
        serde_json::from_str(message.to_text().expect("text frame")).expect("JSON");
    assert_eq!(request["method"], method);
    request
}

async fn answer(socket: &mut WebSocketStream<DuplexStream>, id: &Value, result: Value) {
    socket
        .send(Message::Text(
            json!({"id":id,"result":result}).to_string().into(),
        ))
        .await
        .expect("fixture reply");
}

#[tokio::test]
async fn missing_or_settled_turn_is_not_an_admission_target() {
    for data in [
        json!([]),
        json!([{"id":"ended","status":"completed"}]),
        json!([{"id":"","status":"inProgress"}]),
    ] {
        let (mut client, mut server) = pair().await;
        let peer = tokio::spawn(async move {
            let request = incoming(&mut server, "thread/read").await;
            answer(&mut server, &request["id"], json!({"thread":{"canAcceptDirectInput":true,"status":{"type":"active","activeFlags":[]}}})).await;
            let request = incoming(&mut server, "thread/turns/list").await;
            answer(
                &mut server,
                &request["id"],
                json!({"data":data,"nextCursor":null}),
            )
            .await;
        });
        assert_eq!(
            prepare_steer(&mut client, "native")
                .await
                .expect("read-only"),
            None
        );
        peer.await.expect("fixture");
    }
}

#[tokio::test]
async fn malformed_or_mismatched_success_is_ambiguous() {
    for response in [json!({"turnId":"another-turn"}), json!({}), Value::Null] {
        let (mut client, mut server) = pair().await;
        let peer = tokio::spawn(async move {
            let request = incoming(&mut server, "turn/steer").await;
            answer(&mut server, &request["id"], response).await;
        });
        assert_eq!(
            submit_steer(
                &mut client,
                "native",
                "exact-turn",
                "input",
                &AtomicBool::new(false)
            )
            .await,
            NativeCodexSteerOutcome::Ambiguous
        );
        peer.await.expect("fixture");
    }
}

#[tokio::test]
async fn unanswered_write_has_a_bounded_ambiguous_outcome() {
    let (mut client, mut server) = pair().await;
    let peer = tokio::spawn(async move {
        incoming(&mut server, "turn/steer").await;
        tokio::time::sleep(Duration::from_millis(10100)).await;
    });
    assert_eq!(
        submit_steer(
            &mut client,
            "native",
            "exact-turn",
            "input",
            &AtomicBool::new(false)
        )
        .await,
        NativeCodexSteerOutcome::Ambiguous
    );
    peer.await.expect("fixture");
}

#[test]
fn the_origin_label_follows_the_recorded_originator_before_source() {
    let label = |thread: Value| {
        serde_json::from_value::<ThreadOrigin>(json!({ "thread": thread }))
            .expect("origin metadata")
            .thread
            .label()
    };
    // Codex's terminal UI records its threads with source "vscode".
    assert_eq!(
        label(json!({"source":"vscode","originator":"codex-tui"})).as_deref(),
        Some("cli")
    );
    assert_eq!(
        label(json!({"source":"cli","originator":"codex_cli_rs"})).as_deref(),
        Some("cli")
    );
    assert_eq!(
        label(json!({"source":"vscode","originator":"codex_vscode"})).as_deref(),
        Some("vscode")
    );
    // Any other client gets no label, whatever its source says.
    assert_eq!(label(json!({"source":"vscode","originator":"cccc"})), None);
    assert_eq!(
        label(json!({"source":"exec","originator":"codex_exec"})),
        None
    );
    // Without a recorded originator, source still decides.
    assert_eq!(
        label(json!({"source":"vscode","originator":null})).as_deref(),
        Some("vscode")
    );
    assert_eq!(label(json!({"source":"cli"})).as_deref(), Some("cli"));
    assert_eq!(label(json!({"source":{"subAgent":"other"}})), None);
}
