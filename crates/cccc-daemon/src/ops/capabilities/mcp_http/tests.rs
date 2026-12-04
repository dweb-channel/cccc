use super::call_tool;
use crate::ops::codex_voice_analyst::managed_runtime;
use axum::{
    Json, Router,
    body::Body,
    extract::State,
    http::{HeaderMap, Response, StatusCode},
    response::IntoResponse,
    routing::post,
};
use serde_json::{Map, Value, json};
use std::sync::{Arc, Mutex};
use std::time::Duration;

#[derive(Default)]
struct Capture {
    requests: Vec<Value>,
    sse: bool,
    expire_call: bool,
    rpc_error: Option<String>,
    hold_call: bool,
    release: Arc<tokio::sync::Notify>,
}

async fn endpoint(
    State(state): State<Arc<Mutex<Capture>>>,
    headers: HeaderMap,
    Json(request): Json<Value>,
) -> axum::response::Response {
    let accept = headers
        .get("accept")
        .and_then(|value| value.to_str().ok())
        .unwrap_or("");
    if !accept.contains("application/json") || !accept.contains("text/event-stream") {
        return StatusCode::NOT_ACCEPTABLE.into_response();
    }
    let method = request["method"].as_str().unwrap_or("");
    let (sse, expire_call, rpc_error, hold_call, release) = {
        let mut captured = state.lock().expect("capture");
        captured.requests.push(json!({"request":request,
            "session":headers.get("mcp-session-id").and_then(|v|v.to_str().ok()),
            "authorization":headers.get("authorization").and_then(|v|v.to_str().ok())}));
        (
            captured.sse,
            captured.expire_call,
            captured.rpc_error.clone(),
            captured.hold_call,
            captured.release.clone(),
        )
    };
    if method == "notifications/initialized" {
        return StatusCode::ACCEPTED.into_response();
    }
    if method == "tools/call" && hold_call {
        release.notified().await;
        return StatusCode::GATEWAY_TIMEOUT.into_response();
    }
    if method == "tools/call" && expire_call {
        return StatusCode::NOT_FOUND.into_response();
    }
    if method == "tools/call"
        && let Some(message) = &rpc_error
    {
        return Json(json!({"jsonrpc":"2.0","id":request["id"],
            "error":{"code":-32603,"message":message}}))
        .into_response();
    }
    let result = match method {
        "initialize" => json!({"protocolVersion":request["params"]["protocolVersion"],
            "capabilities":{"tools":{}},"serverInfo":{"name":"fixture","version":"1"}}),
        "tools/list" if request["params"]["cursor"] == "second" => json!({"tools":[{
            "name":"second-page","description":"Last discovery page", "inputSchema":{"type":"object"}}]}),
        "tools/list" => json!({"tools":[{"name":"echo","description":"Fixture read",
            "inputSchema":{"type":"object","properties":{"value":{"type":"integer"}}}}],"nextCursor":"second"}),
        "tools/call" => json!({"content":[{"type":"text","text":"fixture-marker"}],
            "structuredContent":{"value":request["params"]["arguments"]["value"]},"isError":false}),
        _ => return StatusCode::BAD_REQUEST.into_response(),
    };
    let payload = json!({"jsonrpc":"2.0","id":request["id"],"result":result});
    let mut builder = Response::builder().status(StatusCode::OK);
    if method == "initialize" {
        builder = builder.header("Mcp-Session-Id", "fixture-session");
    }
    if sse {
        builder
            .header("Content-Type", "text/event-stream")
            .body(Body::from(format!("event: message\ndata: {payload}\n\n")))
            .expect("SSE response")
            .into_response()
    } else {
        builder
            .header("Content-Type", "application/json")
            .body(Body::from(payload.to_string()))
            .expect("JSON response")
            .into_response()
    }
}

struct Fixture {
    url: String,
    state: Arc<Mutex<Capture>>,
    task: tokio::task::JoinHandle<()>,
}

impl Fixture {
    fn new(sse: bool, expire_call: bool) -> Self {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("listen");
        listener.set_nonblocking(true).expect("nonblocking");
        let url = format!("http://{}/mcp", listener.local_addr().expect("address"));
        let state = Arc::new(Mutex::new(Capture {
            sse,
            expire_call,
            ..Default::default()
        }));
        let app = Router::new()
            .route(
                "/mcp",
                post(endpoint)
                    .get(|| async { StatusCode::METHOD_NOT_ALLOWED })
                    .delete(|| async { StatusCode::OK }),
            )
            .with_state(state.clone());
        let task = managed_runtime().spawn(async move {
            let listener = tokio::net::TcpListener::from_std(listener).expect("async listener");
            axum::serve(listener, app).await.expect("server");
        });
        Self { url, state, task }
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        self.state.lock().expect("capture").release.notify_waiters();
        self.task.abort();
    }
}

#[test]
fn remote_errors_preserve_the_error_kind_without_returning_known_credentials() {
    let fixture = Fixture::new(false, false);
    let url = format!("{}?key=fixture-query-secret", fixture.url);
    fixture.state.lock().expect("capture").rpc_error = Some(format!(
        "remote rejected {url}; bearer fixture-bearer-secret"
    ));
    let error = call_tool(
        &url,
        Some("fixture-bearer-secret"),
        "echo",
        Map::new(),
        Duration::from_secs(3),
    )
    .expect_err("remote error");
    assert!(error.remote, "{error:?}");
    assert!(!error.message.contains("fixture-query-secret"));
    assert!(!error.message.contains("fixture-bearer-secret"));
    assert!(error.message.contains("remote rejected"));
    let captured = fixture.state.lock().expect("capture");
    assert!(
        captured
            .requests
            .iter()
            .all(|row| row["authorization"] == "Bearer fixture-bearer-secret")
    );
}
