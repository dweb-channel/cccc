use super::*;
use axum::extract::{OriginalUri, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::post;
use axum::{Json, Router};
use serde_json::json;
use tokio::sync::mpsc;

#[path = "dingtalk_outbound_webp_tests.rs"]
mod webp;

#[derive(Debug, PartialEq, Eq)]
struct CapturedUpload {
    raw: Vec<u8>,
    file_type: String,
    filename: String,
    mime: String,
}

struct FakeMedia {
    uploads: mpsc::UnboundedSender<CapturedUpload>,
}

#[async_trait::async_trait]
impl AttachmentMedia for FakeMedia {
    async fn upload(
        &self,
        raw: &[u8],
        file_type: &str,
        filename: &str,
        mime: &str,
    ) -> Result<String, String> {
        self.uploads
            .send(CapturedUpload {
                raw: raw.to_vec(),
                file_type: file_type.into(),
                filename: filename.into(),
                mime: mime.into(),
            })
            .expect("capture upload");
        Ok(if file_type == "image" {
            "@media"
        } else {
            "@file"
        }
        .into())
    }

    async fn access_token(&self) -> Result<String, String> {
        Ok("access-token".into())
    }
}

#[derive(Clone, Copy)]
enum ServerMode {
    Success,
    #[allow(dead_code)]
    OtoFails,
}

#[derive(Clone)]
struct ServerState {
    requests: mpsc::UnboundedSender<(String, HeaderMap, Value)>,
    mode: ServerMode,
}

async fn capture(
    State(state): State<ServerState>,
    OriginalUri(uri): OriginalUri,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Response {
    state
        .requests
        .send((uri.path().to_owned(), headers, body))
        .expect("capture");
    if matches!(state.mode, ServerMode::OtoFails) && uri.path().contains("oToMessages") {
        return (StatusCode::BAD_GATEWAY, "upstream failed").into_response();
    }
    Json(json!({"processQueryKey":"accepted"})).into_response()
}

async fn test_sender(
    mode: ServerMode,
) -> (
    tempfile::TempDir,
    DingTalkOutboundSender,
    mpsc::UnboundedReceiver<(String, HeaderMap, Value)>,
    mpsc::UnboundedReceiver<CapturedUpload>,
) {
    let temp = tempfile::tempdir().expect("tempdir");
    let home = HomeLayout::from_path(temp.path().join("home")).expect("home");
    let store = cccc_core::GroupStore::new(home.clone()).expect("store");
    let group = store.create("DingTalk outbound", "").expect("group");
    let (tx, rx) = mpsc::unbounded_channel();
    let (upload_tx, upload_rx) = mpsc::unbounded_channel();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("listener");
    let address = listener.local_addr().expect("address");
    tokio::spawn(async move {
        axum::serve(
            listener,
            Router::new()
                .route("/v1.0/robot/groupMessages/send", post(capture))
                .route("/v1.0/robot/oToMessages/batchSend", post(capture))
                .with_state(ServerState { requests: tx, mode }),
        )
        .await
        .expect("server");
    });
    let sender = DingTalkOutboundSender {
        home,
        group_id: group.group_id,
        media: std::sync::Arc::new(FakeMedia { uploads: upload_tx }),
        http: reqwest::Client::new(),
        openapi_base: format!("http://{address}"),
        robot_code: "fallback-robot".into(),
    };
    (temp, sender, rx, upload_rx)
}

fn target(conversation_type: &str, chat_id: &str, user_id: &str) -> DingTalkTarget {
    DingTalkTarget {
        chat_id: chat_id.into(),
        robot_code: "callback-robot".into(),
        conversation_type: conversation_type.into(),
        user_id: user_id.into(),
    }
}

#[tokio::test]
async fn invalid_routes_are_reported_without_upload_or_wrong_endpoint_fallback() {
    let (_temp, sender, mut requests, _uploads) = test_sender(ServerMode::Success).await;
    let blob = cccc_core::blobs::store(&sender.home, &sender.group_id, b"file").expect("blob");
    let report = sender
        .send_attachments(
            &[
                target("1", "cid-private", ""),
                target("2", "", ""),
                target("", "cid-group", "staff-1"),
                target("unexpected", "cid-group", "staff-1"),
            ],
            &[json!({"path":blob.path,"title":"report.md"})],
        )
        .await;
    assert_eq!(report.failures.len(), 4);
    assert!(requests.try_recv().is_err());
}

#[tokio::test]
async fn proactive_markdown_fallback_supports_group_and_direct_targets() {
    let (_temp, sender, mut requests, mut uploads) = test_sender(ServerMode::Success).await;
    let delivered = sender
        .send_text(
            &[
                target("2", "cid-group", ""),
                target("1", "cid-private", "staff-1"),
            ],
            "final fallback",
        )
        .await;
    assert_eq!(
        delivered,
        std::collections::HashSet::from(["cid-group".to_owned(), "cid-private".to_owned()])
    );
    assert!(uploads.try_recv().is_err());

    let mut captured = Vec::new();
    while let Ok(request) = requests.try_recv() {
        captured.push(request);
    }
    assert_eq!(captured.len(), 2);
    for (path, headers, body) in captured {
        assert_eq!(headers["x-acs-dingtalk-access-token"], "access-token");
        assert_eq!(body["robotCode"], "callback-robot");
        assert_eq!(body["msgKey"], "sampleMarkdown");
        let params: Value = serde_json::from_str(
            body["msgParam"]
                .as_str()
                .expect("markdown params must be a JSON string"),
        )
        .expect("valid markdown params");
        assert_eq!(params, json!({"title":"CCCC","text":"final fallback"}));
        if path == OTO_ENDPOINT {
            assert_eq!(body["userIds"], json!(["staff-1"]));
        } else {
            assert_eq!(path, GROUP_ENDPOINT);
            assert_eq!(body["openConversationId"], "cid-group");
        }
    }
}
