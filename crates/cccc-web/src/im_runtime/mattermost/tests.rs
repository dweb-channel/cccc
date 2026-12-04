// Non-ASCII fixture bodies and filenames verify Unicode chunking and file round trips.
use super::super::AuthorizedChat;
use super::*;
use axum::{
    Router,
    extract::{Request, State, ws::WebSocketUpgrade},
    http::HeaderMap,
    response::{IntoResponse, Response},
    routing::{any, get},
};
use cccc_contracts::Event;
use std::sync::{
    Arc, Mutex,
    atomic::{AtomicBool, AtomicUsize, Ordering},
};
use std::time::Instant;

#[derive(Default)]
struct MockState {
    posts: Mutex<Vec<Value>>,
    fail_edit: AtomicBool,
    fail_create: AtomicBool,
    ws_mode: AtomicUsize,
    ws_connections: AtomicUsize,
    ws_attempts: AtomicUsize,
    ws_queries: Mutex<Vec<std::collections::HashMap<String, String>>>,
    blocked_identity: AtomicBool,
    identity_requests: AtomicUsize,
    identity_entered: tokio::sync::Notify,
    release_identity: tokio::sync::Notify,
    ws_events: Mutex<Vec<Value>>,
    ws_pings: AtomicUsize,
    ws_pongs: AtomicUsize,
    blocked_download: AtomicBool,
    release_download: tokio::sync::Notify,
    uploads: Mutex<Vec<Vec<u8>>>,
    upload_metadata: Mutex<Vec<Value>>,
    downloads: Mutex<usize>,
    inbound_files: Mutex<std::collections::HashMap<String, Value>>,
    file_stream_entered: tokio::sync::Notify,
    rate_requests: Mutex<usize>,
    reactions: Mutex<Vec<(Method, String, Value)>>,
    forbidden: AtomicBool,
    other_user_is_bot: AtomicBool,
    fail_lookup: AtomicUsize,
    lookup_calls: AtomicUsize,
    failed_posts: AtomicUsize,
    token: String,
    bot_id: String,
}

struct Fixture {
    api: MattermostApi,
    state: Arc<MockState>,
    task: JoinHandle<()>,
}
impl Drop for Fixture {
    fn drop(&mut self) {
        self.task.abort();
    }
}

async fn fixture() -> Fixture {
    fixture_for_bot("test-token", &"b".repeat(26)).await
}

async fn authenticate(config: &Map<String, Value>) -> Result<MattermostApi, String> {
    let token = resolve_config_credential(config, "bot_token", "bot_token_env")?;
    MattermostApi::authenticate(config, token).await
}

fn worker_state(home: &HomeLayout, group: &str) -> WorkerState {
    let store = GroupStore::new(home.clone()).expect("store");
    cccc_core::im_state::update(&store, group, |state| {
        if !state["config"].is_object() {
            state["config"] = json!({"platform":"mattermost"});
        }
        Ok(())
    })
    .expect("config");
    WorkerState {
        config: cccc_core::im_state::load(&store, group).expect("state")["config"]
            .as_object()
            .expect("config")
            .clone(),
        generation: 1,
        generations: Arc::new(Mutex::new([(group.to_owned(), 1)].into_iter().collect())),
    }
}

async fn fixture_for_bot(token: &str, bot_id: &str) -> Fixture {
    async fn ws(
        State(state): State<Arc<MockState>>,
        axum::extract::Query(query): axum::extract::Query<
            std::collections::HashMap<String, String>,
        >,
        headers: HeaderMap,
        upgrade: WebSocketUpgrade,
    ) -> Response {
        assert_eq!(
            headers
                .get("authorization")
                .expect("Mattermost test operation"),
            format!("Bearer {}", state.token).as_str()
        );
        let mode = state.ws_mode.load(Ordering::SeqCst);
        state.ws_queries.lock().expect("queries").push(query);
        state.ws_attempts.fetch_add(1, Ordering::SeqCst);
        if let Some(status) = match mode {
            1 => Some(StatusCode::UNAUTHORIZED),
            6 => Some(StatusCode::FORBIDDEN),
            7 => Some(StatusCode::SERVICE_UNAVAILABLE),
            8 => Some(StatusCode::TOO_MANY_REQUESTS),
            _ => None,
        } {
            return status.into_response();
        }
        let connection = state.ws_connections.fetch_add(1, Ordering::SeqCst);
        upgrade.on_upgrade(move |mut socket| async move {
            let text = match mode {
                2 => json!({"error":{"message":"test authentication rejection"}}).to_string(),
                4 => "invalid-json".to_owned(),
                10 if connection > 0 => json!({"event":"hello","data":{"connection_id":"n".repeat(26)},"seq":0}).to_string(),
                _ => json!({"event":"hello","data":{"connection_id":"s".repeat(26)},"seq":0}).to_string(),
            };
            if !(mode == 9 && connection > 0) {
                socket
                    .send(axum::extract::ws::Message::Text(text.into()))
                    .await
                    .expect("Mattermost test operation");
            }
            if mode == 9 {
                // Skip seq=2 after the first connection's seq=1; resume must request next=2 without requiring hello.
                let sequences: &[u64] = if connection == 0 { &[1, 3] } else { &[1, 2, 2, 3, 4] };
                for seq in sequences {
                    let event = if *seq == 3 {
                        json!({"event":"status_change","seq":seq})
                    } else {
                        let post = json!({"id":format!("{seq:026}"),"user_id":"u".repeat(26),"channel_id":"c".repeat(26),"root_id":"","message":"@cccc_bot /help","type":""});
                        json!({"event":"posted","seq":seq,"data":{"channel_type":"O","post":post.to_string()}})
                    };
                    let _ = socket.send(axum::extract::ws::Message::Text(event.to_string().into())).await;
                }
            }
            if (mode == 3 && connection == 0) || (mode == 10 && connection < 2) {
                let _ = socket.send(axum::extract::ws::Message::Close(None)).await;
                return;
            }
            let events = state.ws_events.lock().expect("events").clone();
            for (index, mut event) in events.into_iter().enumerate() {
                event["seq"] = json!(index + 1);
                socket.send(axum::extract::ws::Message::Text(event.to_string().into())).await.expect("event");
            }
            let mut heartbeat = tokio::time::interval(Duration::from_millis(30));
            loop {
                tokio::select! {
                    message = socket.next() => match message {
                        Some(Ok(axum::extract::ws::Message::Ping(data))) => {
                            state.ws_pings.fetch_add(1, Ordering::SeqCst);
                            if socket.send(axum::extract::ws::Message::Pong(data)).await.is_err() { break; }
                        }
                        Some(Ok(axum::extract::ws::Message::Pong(_))) => { state.ws_pongs.fetch_add(1, Ordering::SeqCst); }
                        None | Some(Err(_)) | Some(Ok(axum::extract::ws::Message::Close(_))) => break,
                        _ => {}
                    },
                    _ = heartbeat.tick(), if mode == 5 => {
                        if socket.send(axum::extract::ws::Message::Ping(vec![1].into())).await.is_err() { break; }
                    }
                }
            }
        })
    }
    async fn http(State(state): State<Arc<MockState>>, request: Request) -> Response {
        if request
            .headers()
            .get("authorization")
            .and_then(|v| v.to_str().ok())
            != Some(format!("Bearer {}", state.token).as_str())
        {
            return StatusCode::UNAUTHORIZED.into_response();
        }
        let method = request.method().clone();
        let path = request.uri().path().to_owned();
        if path == "/sub/api/v4/test-redirect" {
            return (
                StatusCode::TEMPORARY_REDIRECT,
                [("location", "/sub/api/v4/users/me")],
            )
                .into_response();
        }
        if path == "/sub/api/v4/test-rate" {
            let mut count = state.rate_requests.lock().expect("rate requests");
            *count += 1;
            if *count == 1 {
                return (StatusCode::TOO_MANY_REQUESTS, [("retry-after", "1")]).into_response();
            }
            return axum::Json(json!({"ok":true})).into_response();
        }
        if path == "/sub/api/v4/users/me" {
            state.identity_requests.fetch_add(1, Ordering::SeqCst);
            if state.blocked_identity.swap(false, Ordering::SeqCst) {
                state.identity_entered.notify_one();
                state.release_identity.notified().await;
            }
            return axum::Json(json!({"id":state.bot_id,"username":"cccc_bot","is_bot":true}))
                .into_response();
        }
        if path.starts_with("/sub/api/v4/users/") && method == Method::GET {
            state.lookup_calls.fetch_add(1, Ordering::SeqCst);
            if state.fail_lookup.load(Ordering::SeqCst) == 2 {
                return StatusCode::SERVICE_UNAVAILABLE.into_response();
            }
            let id = if state.fail_lookup.load(Ordering::SeqCst) == 3 {
                Some("identity-mismatch")
            } else {
                path.rsplit('/').next()
            };
            return axum::Json(
                json!({"id":id,"is_bot":state.other_user_is_bot.load(Ordering::SeqCst)}),
            )
            .into_response();
        }
        if path.starts_with("/sub/api/v4/channels/") && method == Method::GET {
            state.lookup_calls.fetch_add(1, Ordering::SeqCst);
            if state.fail_lookup.load(Ordering::SeqCst) == 1 {
                return StatusCode::SERVICE_UNAVAILABLE.into_response();
            }
            return axum::Json(json!({"id":path.rsplit('/').next(),"type":"O"})).into_response();
        }
        if path.starts_with("/sub/api/v4/files/") && method == Method::GET {
            *state.downloads.lock().expect("downloads") += 1;
            if state.blocked_download.load(Ordering::SeqCst) {
                state.release_download.notified().await;
            }
            let id = path.split('/').nth(5).expect("file ID");
            let file = state
                .inbound_files
                .lock()
                .expect("test attachment")
                .get(id)
                .cloned();
            let Some(file) = file else {
                return StatusCode::NOT_FOUND.into_response();
            };
            if path.ends_with("/info") {
                return axum::Json(file).into_response();
            }
            let data = field(&file, "data").as_bytes().to_vec();
            let mode = field(&file, "body_mode").to_owned();
            if mode == "http_error" {
                return StatusCode::NOT_FOUND.into_response();
            }
            if mode.is_empty() {
                return data.into_response();
            }
            let body = async_stream::stream! {
                yield Ok::<_, std::io::Error>(axum::body::Bytes::from(data));
                state.file_stream_entered.notify_one();
                if mode == "blocked" {
                    state.release_download.notified().await;
                } else if mode == "stream_error" {
                    yield Err(std::io::Error::other("test stream interruption"));
                }
            };
            return axum::body::Body::from_stream(body).into_response();
        }
        let upload_metadata = if path == "/sub/api/v4/files" && method == Method::POST {
            let url = reqwest::Url::parse(&format!("http://localhost{}", request.uri()))
                .expect("upload request URL");
            let query: std::collections::HashMap<String, String> =
                url.query_pairs().into_owned().collect();
            let channel = query.get("channel_id").expect("upload channel");
            let filename = query.get("filename").expect("upload filename");
            assert!(valid_id(channel));
            assert!(!filename.is_empty());
            assert_eq!(
                request
                    .headers()
                    .get("content-type")
                    .expect("upload content type"),
                "application/octet-stream"
            );
            Some(
                json!({"channel_id":channel,"filename":filename,"content_type":"application/octet-stream"}),
            )
        } else {
            None
        };
        let raw = axum::body::to_bytes(request.into_body(), 20 * 1024 * 1024)
            .await
            .expect("Mattermost test operation");
        if path == "/sub/api/v4/reactions"
            || (path.contains("/reactions/") && method == Method::DELETE)
        {
            let body = serde_json::from_slice(&raw).unwrap_or(Value::Null);
            state
                .reactions
                .lock()
                .expect("reactions")
                .push((method, path, body));
            if state.forbidden.load(Ordering::SeqCst) {
                return StatusCode::FORBIDDEN.into_response();
            }
            return axum::Json(json!({"status":"OK"})).into_response();
        }
        if path == "/sub/api/v4/files" && method == Method::POST {
            state
                .upload_metadata
                .lock()
                .expect("upload metadata")
                .push(upload_metadata.expect("validated upload metadata"));
            state
                .uploads
                .lock()
                .expect("Mattermost test operation")
                .push(raw.to_vec());
            if state.forbidden.load(Ordering::SeqCst) {
                return StatusCode::FORBIDDEN.into_response();
            }
            return axum::Json(json!({"file_infos":[{"id":"f".repeat(26)}]})).into_response();
        }
        if path == "/sub/api/v4/posts" && method == Method::POST {
            if state.fail_create.load(Ordering::Relaxed) {
                state.failed_posts.fetch_add(1, Ordering::SeqCst);
                return StatusCode::FORBIDDEN.into_response();
            }
            let value: Value = serde_json::from_slice(&raw).expect("Mattermost test operation");
            let mut posts = state.posts.lock().expect("Mattermost test operation");
            posts.push(value);
            return axum::Json(json!({"id":format!("{:026}", posts.len())})).into_response();
        }
        if path.starts_with("/sub/api/v4/posts/") && path.ends_with("/patch") {
            assert_eq!(method, Method::PUT);
            if state.fail_edit.load(Ordering::Relaxed) {
                return StatusCode::FORBIDDEN.into_response();
            }
            let id = path.split('/').nth(5).expect("edited post ID");
            let index = id.parse::<usize>().expect("mock post index") - 1;
            let patch: Value = serde_json::from_slice(&raw).expect("edited body");
            state.posts.lock().expect("posts")[index]["message"] = patch["message"].clone();
            return axum::Json(json!({"id":path.split('/').nth(5).unwrap_or_default()}))
                .into_response();
        }
        StatusCode::NOT_FOUND.into_response()
    }
    let state = Arc::new(MockState {
        token: token.to_owned(),
        bot_id: bot_id.to_owned(),
        ..MockState::default()
    });
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("Mattermost test operation");
    let site = format!(
        "http://{}/sub",
        listener.local_addr().expect("Mattermost test operation")
    );
    let router = Router::new()
        .route("/sub/api/v4/websocket", get(ws))
        .fallback(any(http))
        .with_state(state.clone());
    let task = tokio::spawn(async move {
        axum::serve(listener, router)
            .await
            .expect("Mattermost test operation");
    });
    let api = MattermostApi {
        http: reqwest::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .expect("Mattermost test operation"),
        site,
        token: token.to_owned(),
        bot_id: bot_id.to_owned(),
        username: "cccc_bot".into(),
        worker: None,
    };
    Fixture { api, state, task }
}

fn scope() -> (tempfile::TempDir, HomeLayout, String) {
    let temp = tempfile::tempdir().expect("Mattermost test operation");
    let home = HomeLayout::from_path(temp.path().join("home")).expect("Mattermost test operation");
    let group = GroupStore::new(home.clone())
        .expect("Mattermost test operation")
        .create("Mattermost", "")
        .expect("Mattermost test operation");
    (temp, home, group.group_id)
}

fn authorize_target(home: &HomeLayout, group: &str, thread_id: &str, paused: bool) {
    let store = GroupStore::new(home.clone()).expect("store");
    cccc_core::im_state::update(&store, group, |state| {
        let target = json!([{"platform":"mattermost","chat_id":"c".repeat(26),"thread_id":thread_id,"authorized_at":1,"paused":paused}]);
        state["authorized"] = target.clone();
        state["subscribers"] = target;
        Ok(())
    }).expect("authorize target");
}

fn attachment_request(
    fixture: &Fixture,
    home: &HomeLayout,
    group: &str,
) -> (MattermostInbound, Value) {
    authorize_target(home, group, "", false);
    let files = [
        ("f", "first", "材料.txt", "text/plain"),
        ("g", "second", "图片.png", "image/png"),
    ];
    *fixture.state.inbound_files.lock().expect("test attachment") = files.into_iter().map(|(id, data, name, mime)| {
        let id = id.repeat(26);
        (id.clone(), json!({"id":id,"post_id":"p".repeat(26),"name":name,"mime_type":mime,"size":data.len(),"data":data}))
    }).collect();
    let config = json!({"files":{"max_mb":1}});
    let inbound = MattermostInbound::new(
        home.clone(),
        group,
        DaemonClient::new(home.clone()).with_timeout(Duration::from_secs(3)),
        fixture.api.clone(),
        MattermostReactions::new(home.clone(), group, fixture.api.clone()),
        config.as_object().expect("config"),
    );
    let post = json!({"id":"p".repeat(26),"user_id":"u".repeat(26),"channel_id":"c".repeat(26),"root_id":"","message":"@cccc_bot /send @user See attachments","type":"","file_ids":["f".repeat(26),"g".repeat(26)]});
    (
        inbound,
        json!({"event":"posted","data":{"channel_type":"O","post":post.to_string()}}),
    )
}

fn blob_names(home: &HomeLayout, group: &str) -> std::collections::BTreeSet<String> {
    let path = GroupStore::new(home.clone())
        .expect("GroupStore")
        .state_dir(group)
        .expect("state directory")
        .join("blobs");
    std::fs::read_dir(path)
        .expect("Blob directory")
        .map(|entry| {
            entry
                .expect("Blob file")
                .file_name()
                .to_str()
                .expect("filename")
                .to_owned()
        })
        .collect()
}

#[tokio::test]
async fn later_attachment_failure_cleans_staging_without_deleting_existing_blobs() {
    for mode in [
        "http_error",
        "source",
        "size",
        "length",
        "chunked",
        "stream_error",
        "metadata_larger",
        "metadata_smaller",
        "invalid_id",
        "existing",
    ] {
        let fixture = fixture().await;
        let (_temp, home, group) = scope();
        let (mut inbound, mut event) = attachment_request(&fixture, &home, &group);
        let existing = (mode == "existing").then(|| {
            cccc_core::blobs::store(&home, &group, b"first")
                .expect("Blob shared by existing messages")
        });
        {
            let mut files = fixture.state.inbound_files.lock().expect("attachments");
            let second = files.get_mut(&"g".repeat(26)).expect("second attachment");
            match mode {
                "source" => second["post_id"] = json!("q".repeat(26)),
                "size" => second["size"] = json!(1024 * 1024 + 1),
                "metadata_larger" => second["size"] = json!(100),
                "metadata_smaller" => second["size"] = json!(1),
                "length" | "chunked" => {
                    second["data"] = json!("x".repeat(1024 * 1024 + 1));
                    if mode == "chunked" {
                        second["body_mode"] = json!(mode);
                    }
                }
                "existing" => second["body_mode"] = json!("http_error"),
                "invalid_id" => {
                    let mut post: Value =
                        serde_json::from_str(field(&event["data"], "post")).expect("posts");
                    post["file_ids"][1] = json!("invalid");
                    event["data"]["post"] = json!(post.to_string());
                }
                _ => second["body_mode"] = json!(mode),
            }
        }
        let error = inbound
            .handle(&event)
            .await
            .expect_err("second attachment failure");
        assert!(
            !error.contains("submission outcome is unknown"),
            "{mode}: no daemon submission"
        );
        assert!(!error.contains("test-token"));
        let names = blob_names(&home, &group);
        if mode.starts_with("metadata_") {
            assert!(
                error.contains("size does not match file metadata"),
                "{mode}: {error}"
            );
        }
        if let Some(blob) = existing {
            assert_eq!(names, [blob.sha256].into_iter().collect(), "{mode}");
            let path = cccc_core::blobs::resolve(&home, &group, &blob.path).expect("original file");
            assert_eq!(std::fs::read(path).expect("original content"), b"first");
        } else {
            assert!(
                names.is_empty(),
                "{mode}: no final or temporary files remain {names:?}"
            );
        }
        let store = GroupStore::new(home).expect("GroupStore");
        let events = cccc_core::ledger::read_all(&store.ledger_path(&group).expect("Ledger"))
            .expect("events");
        assert!(
            !events.iter().any(|event| event.kind == "chat.message"),
            "{mode}"
        );
        let posts = fixture.state.posts.lock().expect("feedback");
        assert_eq!(posts.len(), 1, "{mode}");
        assert!(
            field(&posts[0], "message")
                .contains("Could not deliver the message or attachments to CCCC"),
            "{mode}"
        );
    }
}

#[tokio::test]
async fn completed_attachments_are_committed_together_with_full_metadata() {
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
    let fixture = fixture().await;
    let (_temp, home, group) = scope();
    home.initialize().expect("Home");
    let (mut inbound, event) = attachment_request(&fixture, &home, &group);
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("listen");
    let address = cccc_contracts::DaemonAddress {
        v: 1,
        transport: cccc_contracts::Transport::Tcp,
        path: String::new(),
        host: "127.0.0.1".into(),
        port: listener.local_addr().expect("address").port(),
        pid: std::process::id(),
        version: "test".into(),
        source_id: String::new(),
        ts: "test".into(),
    };
    std::fs::write(
        home.daemon_dir().join("ccccd.addr.json"),
        serde_json::to_vec(&address).expect("address JSON"),
    )
    .expect("address file");
    let server_home = home.clone();
    let server = tokio::spawn(async move {
        let (stream, _) = listener.accept().await.expect("accept request");
        let mut stream = BufReader::new(stream);
        let mut line = String::new();
        stream.read_line(&mut line).await.expect("request");
        let request: cccc_contracts::DaemonRequest =
            serde_json::from_str(&line).expect("request JSON");
        let response = cccc_daemon::handle_request(&server_home, &request);
        assert!(response.ok, "{:?}", response.error);
        let mut bytes = serde_json::to_vec(&response).expect("response");
        bytes.push(b'\n');
        stream
            .get_mut()
            .write_all(&bytes)
            .await
            .expect("write response");
    });
    let result = inbound.handle(&event).await;
    if result.is_err() {
        server.abort();
    }
    result.expect("submit both attachments");
    server.await.expect("real daemon request completed");
    inbound
        .handle(&event)
        .await
        .expect("replay must not download or submit again");
    assert_eq!(*fixture.state.downloads.lock().expect("download count"), 4);
    assert_eq!(blob_names(&home, &group).len(), 2, "only two final Blobs");
    let store = GroupStore::new(home.clone()).expect("GroupStore");
    let events =
        cccc_core::ledger::read_all(&store.ledger_path(&group).expect("Ledger")).expect("events");
    let messages: Vec<_> = events
        .iter()
        .filter(|event| event.kind == "chat.message")
        .collect();
    assert_eq!(messages.len(), 1);
    let attachments = messages[0].data["attachments"]
        .as_array()
        .expect("attachments");
    assert_eq!(attachments.len(), 2);
    for (attachment, (id, data, title, mime, kind)) in attachments.iter().zip([
        ("f", "first", "材料.txt", "text/plain", "file"),
        ("g", "second", "图片.png", "image/png", "image"),
    ]) {
        use sha2::Digest;
        assert_eq!(attachment["source_media_id"], id.repeat(26));
        assert_eq!(attachment["title"], title);
        assert_eq!(attachment["mime_type"], mime);
        assert_eq!(attachment["kind"], kind);
        assert_eq!(attachment["bytes"], data.len());
        assert_eq!(
            attachment["sha256"],
            format!("{:x}", sha2::Sha256::digest(data.as_bytes()))
        );
        let path =
            cccc_core::blobs::resolve(&home, &group, attachment["path"].as_str().expect("path"))
                .expect("Blob path");
        assert_eq!(std::fs::read(path).expect("content"), data.as_bytes());
    }
}

#[tokio::test]
async fn lookup_failure_replays_are_deduplicated_but_new_posts_can_retry() {
    for failure in [1, 2, 3] {
        for reject_reply in [false, true] {
            let fixture = fixture().await;
            fixture.state.fail_lookup.store(failure, Ordering::SeqCst);
            fixture
                .state
                .fail_create
                .store(reject_reply, Ordering::SeqCst);
            let (_temp, home, group) = scope();
            authorize_target(&home, &group, "", false);
            let reactions = MattermostReactions::new(home.clone(), &group, fixture.api.clone());
            let mut inbound = MattermostInbound::new(
                home.clone(),
                &group,
                DaemonClient::new(home.clone()),
                fixture.api.clone(),
                reactions,
                &Map::new(),
            );
            let mut post = json!({"id":"p".repeat(26),"user_id":"u".repeat(26),"channel_id":"c".repeat(26),"root_id":"","message":"@cccc_bot hello","file_ids":["f".repeat(26)],"type":""});
            let event = |post: &Value| json!({"event":"posted","data":{"channel_type":if failure == 1 { "" } else { "O" },"post":post.to_string()}});
            inbound
                .handle(&event(&post))
                .await
                .expect_err("first lookup failure");
            inbound
                .handle(&event(&post))
                .await
                .expect("duplicate ignored");
            assert_eq!(fixture.state.lookup_calls.load(Ordering::SeqCst), 1);
            assert_eq!(
                fixture.state.posts.lock().expect("posts").len(),
                usize::from(!reject_reply)
            );
            assert_eq!(
                fixture.state.failed_posts.load(Ordering::SeqCst),
                usize::from(reject_reply)
            );
            // A new source post can retry; an identity lookup failure must not permanently classify the sender as a Bot.
            post["id"] = json!("q".repeat(26));
            inbound
                .handle(&event(&post))
                .await
                .expect_err("new post retries");
            assert_eq!(fixture.state.lookup_calls.load(Ordering::SeqCst), 2);
            assert_eq!(
                fixture.state.posts.lock().expect("posts").len(),
                2 * usize::from(!reject_reply)
            );
            assert_eq!(
                fixture.state.failed_posts.load(Ordering::SeqCst),
                2 * usize::from(reject_reply)
            );
            assert_eq!(*fixture.state.downloads.lock().expect("downloads"), 0);
            let store = GroupStore::new(home).expect("store");
            assert!(
                cccc_core::ledger::read_all(&store.ledger_path(&group).expect("ledger"))
                    .expect("ledger")
                    .iter()
                    .all(|event| event.kind != "chat.message")
            );
        }
    }
}

#[tokio::test]
async fn daemon_failure_is_private_and_lost_acceptance_is_not_retried() {
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
    for lose_reply in [false, true] {
        let mut fixture = fixture().await;
        let (_temp, home, group) = scope();
        home.initialize().expect("home");
        authorize_target(&home, &group, "", false);
        fixture.api.worker = Some(worker_state(&home, &group));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("listen");
        let address = cccc_contracts::DaemonAddress {
            v: 1,
            transport: cccc_contracts::Transport::Tcp,
            path: String::new(),
            host: "127.0.0.1".into(),
            port: listener.local_addr().expect("address").port(),
            pid: std::process::id(),
            version: "test".into(),
            source_id: String::new(),
            ts: "test".into(),
        };
        std::fs::write(
            home.daemon_dir().join("ccccd.addr.json"),
            serde_json::to_vec(&address).expect("address JSON"),
        )
        .expect("address file");
        let server_home = home.clone();
        let server = tokio::spawn(async move {
            let (stream, _) = listener.accept().await.expect("accept");
            let mut stream = BufReader::new(stream);
            let mut line = String::new();
            stream.read_line(&mut line).await.expect("request");
            let request: cccc_contracts::DaemonRequest =
                serde_json::from_str(&line).expect("request JSON");
            let response = cccc_daemon::handle_request(&server_home, &request);
            assert_eq!(response.ok, lose_reply, "{:?}", response.error);
            if !lose_reply {
                assert!(
                    response
                        .error
                        .as_ref()
                        .expect("rejection")
                        .message
                        .contains("synthetic-private-recipient")
                );
                let mut bytes = serde_json::to_vec(&response).expect("response");
                bytes.push(b'\n');
                stream
                    .get_mut()
                    .write_all(&bytes)
                    .await
                    .expect("response write");
            }
            drop(stream); // Drop the response after a real daemon submission; this is not a rejection.
            assert!(
                tokio::time::timeout(Duration::from_millis(400), listener.accept())
                    .await
                    .is_err(),
                "must not resubmit"
            );
        });
        let reactions = MattermostReactions::new(home.clone(), &group, fixture.api.clone());
        let mut inbound = MattermostInbound::new(
            home.clone(),
            &group,
            DaemonClient::new(home.clone()).with_timeout(Duration::from_secs(3)),
            fixture.api.clone(),
            reactions,
            &Map::new(),
        );
        let text = if lose_reply {
            "@cccc_bot /send @user synthetic-private-body"
        } else {
            "@cccc_bot /send @synthetic-private-recipient synthetic-private-body"
        };
        let post = json!({"id":"p".repeat(26),"user_id":"u".repeat(26),"channel_id":"c".repeat(26),"root_id":"","message":text,"type":""});
        let event = json!({"event":"posted","data":{"channel_type":"O","post":post.to_string()}});
        let error = inbound.handle(&event).await.expect_err("safe failure");
        fixture.api.log_error(&home, &group, "inbound", &error);
        fixture.api.persist_error(&home, &group, Some(&error));
        inbound
            .handle(&event)
            .await
            .expect("duplicate rejected or uncertain post is ignored");
        server.await.expect("daemon fixture");
        let store = GroupStore::new(home).expect("store");
        let log = std::fs::read_to_string(
            store
                .state_dir(&group)
                .expect("state dir")
                .join("im_bridge.log"),
        )
        .expect("log");
        let state = cccc_core::im_state::load(&store, &group).expect("state");
        let posts = fixture.state.posts.lock().expect("posts");
        assert_eq!(posts.len(), 1);
        for recorded in [
            &error,
            &log,
            &state["last_error"].to_string(),
            &posts[0].to_string(),
        ] {
            assert!(
                !recorded.contains("synthetic-private"),
                "private input in error output"
            );
            assert!(
                !recorded.contains("test-token"),
                "bot credential in error output"
            );
        }
        assert!(error.contains(&"p".repeat(26)), "safe source ID retained");
        assert!(field(&posts[0], "message").contains(if lose_reply {
            "Cannot confirm"
        } else {
            "rejected this request"
        }));
        let events = cccc_core::ledger::read_all(&store.ledger_path(&group).expect("ledger"))
            .expect("events");
        assert_eq!(
            events
                .iter()
                .filter(|event| event.kind == "chat.message")
                .count(),
            usize::from(lose_reply)
        );
        if lose_reply {
            assert!(
                !fixture
                    .state
                    .reactions
                    .lock()
                    .expect("reactions")
                    .iter()
                    .any(|(_, _, body)| field(body, "emoji_name") == "x")
            );
        }
    }
}

#[test]
fn group_error_log_appends_redacts_and_isolates_without_tracing() {
    let (_temp, home, group) = scope();
    let store = GroupStore::new(home.clone()).expect("store");
    let other = store.create("Other", "").expect("other group");
    let error = "attachment error\nBearer synthetic-secret";
    log_error(&home, &group, "inbound", error, "synthetic-secret");
    log_error(&home, &group, "inbound", error, "synthetic-secret");
    let path = store
        .state_dir(&group)
        .expect("state")
        .join("im_bridge.log");
    let raw = std::fs::read_to_string(&path).expect("log");
    assert!(!raw.contains("synthetic-secret"));
    let rows: Vec<Value> = raw
        .lines()
        .map(|line| serde_json::from_str(line).expect("JSON line"))
        .collect();
    assert_eq!(rows.len(), 2);
    assert_eq!(rows[0]["group_id"], group);
    assert_eq!(rows[0]["operation"], "inbound");
    assert_eq!(rows[0]["error"], "attachment error\nBearer [REDACTED]");
    assert!(!rows[0]["ts"].as_str().expect("timestamp").is_empty());
    assert!(
        !store
            .state_dir(&other.group_id)
            .expect("other state")
            .join("im_bridge.log")
            .exists()
    );
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(
            path.metadata().expect("mode").permissions().mode() & 0o777,
            0o600
        );
    }
    let worker = worker_state(&home, &group);
    let api = MattermostApi {
        http: reqwest::Client::new(),
        site: String::new(),
        token: "synthetic-secret".into(),
        bot_id: String::new(),
        username: String::new(),
        worker: Some(worker),
    };
    api.persist_error(&home, &group, None);
    assert_eq!(std::fs::read_to_string(&path).expect("retained log"), raw);
}

fn target(thread: bool) -> AuthorizedChat {
    AuthorizedChat {
        chat_id: "c".repeat(26),
        thread_id: if thread {
            "t".repeat(26)
        } else {
            String::new()
        },
        verbose: false,
        relay: crate::im_runtime::RelayMode::Mentions,
    }
}

fn stream(group: &str, op: &str, text: &str) -> Event {
    let mut event = Event::new("chat.stream", group);
    event.by = "reviewer".into();
    event.data = json!({"stream_id":"s1","op":op,"text":text})
        .as_object()
        .expect("Mattermost test operation")
        .clone();
    event
}

#[tokio::test]
async fn tls_protocol_errors_are_explicit_and_do_not_echo_credentials() {
    let fixture = fixture().await;
    // Send TLS to a plaintext fixture; never disable certificate validation to make it pass.
    let config = json!({"mattermost_url":fixture.api.site.replacen("http://", "https://", 1),"bot_token":"tls-test-secret"});
    let result = authenticate(config.as_object().expect("config")).await;
    let error = match result {
        Ok(_) => panic!("TLS protocol failure must prevent authentication"),
        Err(error) => error,
    };
    assert!(!error.is_empty());
    assert!(!error.contains("tls-test-secret"));
    assert!(!error.contains(&fixture.api.site));
}

#[tokio::test]
async fn proxy_environment_applies_to_rest_and_websocket() {
    const CASE: &str = "CCCC_MM_PROXY_TEST_CASE";
    if let Ok(case) = std::env::var(CASE) {
        let config = json!({"mattermost_url":std::env::var("CCCC_MM_PROXY_TEST_SITE").expect("site"),"bot_token":"test-token"});
        let result = authenticate(config.as_object().expect("config")).await;
        if case == "rejected" {
            let error = match result {
                Ok(_) => panic!("an unreachable proxy must prevent authentication"),
                Err(error) => error,
            };
            assert!(!error.is_empty());
            assert!(!error.contains("test-token"));
            return;
        }
        let api = result.unwrap_or_else(|error| panic!("REST: {error}"));
        let socket = api.socket().await;
        if case == "ws_rejected" {
            let error = socket.expect_err("report the proxied WebSocket rejection");
            assert!(error.to_string().contains("401"));
            assert!(!error.to_string().contains("test-token"));
        } else {
            socket.expect("REST and WebSocket must use the same proxy policy");
        }
        return;
    }
    let fixture = fixture().await;
    for case in ["proxied", "bypass", "rejected", "ws_rejected"] {
        fixture
            .state
            .ws_mode
            .store(usize::from(case == "ws_rejected"), Ordering::SeqCst);
        let mut child =
            tokio::process::Command::new(std::env::current_exe().expect("test executable"));
        child.args([
            "im_runtime::mattermost::tests::proxy_environment_applies_to_rest_and_websocket",
            "--exact",
            "--nocapture",
        ]);
        for name in [
            "HTTP_PROXY",
            "HTTPS_PROXY",
            "ALL_PROXY",
            "NO_PROXY",
            "http_proxy",
            "https_proxy",
            "all_proxy",
            "no_proxy",
        ] {
            child.env_remove(name);
        }
        let proxy = if matches!(case, "bypass" | "rejected") {
            "http://127.0.0.1:0"
        } else {
            fixture.api.site.as_str()
        };
        // The .invalid host is reachable only through the fixture proxy, so a direct connection cannot mask a broken proxy policy.
        let site = if case == "bypass" {
            fixture.api.site.as_str()
        } else {
            "http://cccc-proxy.invalid/sub"
        };
        child
            .env(CASE, case)
            .env("CCCC_MM_PROXY_TEST_SITE", site)
            .env("HTTP_PROXY", proxy)
            .env("HTTPS_PROXY", proxy)
            .env("ALL_PROXY", proxy)
            .env("NO_PROXY", if case == "bypass" { "127.0.0.1" } else { "" });
        let output =
            tokio::time::timeout(Duration::from_secs(20), child.kill_on_drop(true).output())
                .await
                .expect("subprocess timeout")
                .expect("subprocess execution");
        assert!(
            output.status.success(),
            "{case}: {} {}",
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr)
        );
    }
}

#[tokio::test]
async fn forbidden_auxiliary_requests_log_errors_without_losing_text() {
    let fixture = fixture().await;
    fixture.state.forbidden.store(true, Ordering::SeqCst);
    let (_temp, home, group) = scope();
    let reactions = MattermostReactions::new(home.clone(), &group, fixture.api.clone());
    let target = target(true);
    let key = target.key();
    reactions.start(&key, &"p".repeat(26)).await;
    reactions.bind(&key, &"p".repeat(26), "event".into());
    assert_eq!(reactions.active.len(&key), 1);
    let blob = cccc_core::blobs::store(&home, &group, b"synthetic-file").expect("blob");
    let sender = MattermostOutbound::new(home.clone(), &group, fixture.api.clone(), &Map::new());
    let mut event = Event::new("chat.message", &group);
    event.by = "reviewer".into();
    event.data.insert(
        "text".into(),
        json!("Reaction failures must not discard the body"),
    );
    event.data.insert(
        "attachments".into(),
        json!([{"path":blob.path,"title":"test.txt"}]),
    );
    assert!(
        sender
            .send_target(&target, &event)
            .await
            .expect_err("attachment failure")
            .contains("attachments")
    );
    reactions.complete(&key, Some("event"), false).await;
    assert_eq!(reactions.active.len(&key), 0);
    let posts = fixture.state.posts.lock().expect("posts");
    assert_eq!(posts.len(), 2);
    assert_eq!(
        posts[0]["message"],
        "**reviewer**\n\nReaction failures must not discard the body"
    );
    assert!(field(&posts[1], "message").contains("Some attachments could not be sent"));
    assert!(
        posts
            .iter()
            .all(|p| p["root_id"] == target.thread_id && p["file_ids"] == json!([]))
    );
    let log = std::fs::read_to_string(
        GroupStore::new(home)
            .expect("store")
            .state_dir(&group)
            .expect("state")
            .join("im_bridge.log"),
    )
    .expect("log");
    let operations: Vec<String> = log
        .lines()
        .map(|line| {
            let row: Value = serde_json::from_str(line).expect("JSON");
            assert!(field(&row, "error").contains("403"));
            field(&row, "operation").to_owned()
        })
        .collect();
    assert_eq!(
        operations,
        [
            "reaction_start",
            "upload",
            "reaction_cleanup",
            "reaction_finish"
        ]
    );
    assert!(!log.contains("test-token"));
    assert_eq!(fixture.state.uploads.lock().expect("uploads").len(), 1);
    assert_eq!(fixture.state.reactions.lock().expect("reactions").len(), 3);
}

#[tokio::test]
async fn edited_unaddressed_and_bot_posts_are_ignored_and_duplicates_do_not_reply_twice() {
    let fixture = fixture().await;
    let (_temp, home, group) = scope();
    let mut inbound = MattermostInbound::new(
        home.clone(),
        &group,
        DaemonClient::new(home.clone()),
        fixture.api.clone(),
        MattermostReactions::new(home, &group, fixture.api.clone()),
        &Map::new(),
    );
    let mut post = json!({"id":"p".repeat(26),"user_id":"u".repeat(26),"channel_id":"c".repeat(26),"root_id":"","message":"@cccc_bot /help","type":""});
    let wrap = |kind: &str, post: &Value| json!({"event":kind,"data":{"channel_type":"O","post":post.to_string()}});
    inbound
        .handle(&wrap("post_edited", &post))
        .await
        .expect("edit ignored");
    post["message"] = json!("Ordinary chat, no Bot response needed");
    inbound
        .handle(&wrap("posted", &post))
        .await
        .expect("ambient ignored");
    post["message"] = json!("@cccc_bot /help");
    fixture
        .state
        .other_user_is_bot
        .store(true, Ordering::SeqCst);
    inbound
        .handle(&wrap("posted", &post))
        .await
        .expect("other bot ignored");
    assert!(fixture.state.posts.lock().expect("posts").is_empty());
    fixture
        .state
        .other_user_is_bot
        .store(false, Ordering::SeqCst);
    post["user_id"] = json!("v".repeat(26));
    inbound
        .handle(&wrap("posted", &post))
        .await
        .expect("human help");
    inbound
        .handle(&wrap("posted", &post))
        .await
        .expect("duplicate ignored");
    assert_eq!(fixture.state.posts.lock().expect("posts").len(), 1);
    assert_eq!(*fixture.state.downloads.lock().expect("downloads"), 0);
}

#[tokio::test]
async fn foreign_group_blobs_cannot_be_uploaded_and_failed_posts_are_not_retried() {
    let fixture = fixture().await;
    let (_temp, home, group) = scope();
    let other = GroupStore::new(home.clone())
        .expect("store")
        .create("Other", "")
        .expect("other");
    let blob =
        cccc_core::blobs::store(&home, &other.group_id, b"private-other-group").expect("blob");
    let sender = MattermostOutbound::new(home, &group, fixture.api.clone(), &Map::new());
    let mut event = Event::new("chat.message", &group);
    event.by = "reviewer".into();
    event
        .data
        .insert("text".into(), json!("Only this Group's body"));
    event.data.insert(
        "attachments".into(),
        json!([{"path":blob.path,"title":"test.txt"}]),
    );
    assert!(sender.send_target(&target(false), &event).await.is_err());
    assert!(fixture.state.uploads.lock().expect("uploads").is_empty());
    assert_eq!(
        fixture.state.posts.lock().expect("posts")[0]["message"],
        "**reviewer**\n\nOnly this Group's body"
    );
    fixture.state.fail_create.store(true, Ordering::SeqCst);
    assert!(
        fixture
            .api
            .post(&"c".repeat(26), "", "Do not create a duplicate", &[])
            .await
            .expect_err("403")
            .contains("403")
    );
    assert_eq!(fixture.state.failed_posts.load(Ordering::SeqCst), 1);
}

#[tokio::test]
async fn separate_groups_keep_bot_credentials_authorizations_and_output_isolated() {
    use super::super::authorized_chats;
    let first = fixture_for_bot("synthetic-first-token", &"b".repeat(26)).await;
    let second = fixture_for_bot("synthetic-second-token", &"d".repeat(26)).await;
    let (_temp, home, group1) = scope();
    let store = GroupStore::new(home.clone()).expect("store");
    let group2 = store.create("Second", "").expect("group").group_id;
    let chat = "c".repeat(26);
    for (fixture, group, verbose) in [(&first, &group1, false), (&second, &group2, true)] {
        let config = json!({"platform":"mattermost","mattermost_url":fixture.api.site,"bot_token":fixture.api.token});
        let item = json!({"platform":"mattermost","chat_id":chat,"verbose":verbose});
        cccc_core::im_state::update(&store, group, |state| {
            *state = json!({"config":config,"authorized":[item],"subscribers":[item]});
            Ok(())
        })
        .expect("config");
        let saved = cccc_core::im_state::load(&store, group).expect("saved");
        let api = authenticate(saved["config"].as_object().expect("config"))
            .await
            .expect("identity");
        assert_eq!(api.bot_id, fixture.api.bot_id);
        api.socket().await.expect("WS identity");
        let targets = authorized_chats(&home, group, PLATFORM);
        assert_eq!(targets.len(), 1);
        assert_eq!(targets[0].verbose, verbose);
        let sender = MattermostOutbound::new(home.clone(), group, api, &Map::new());
        let mut event = Event::new("chat.message", group);
        event.by = "reviewer".into();
        event.data.insert("text".into(), json!(group));
        sender.send_target(&targets[0], &event).await.expect("send");
    }
    for (fixture, group) in [(&first, &group1), (&second, &group2)] {
        let posts = fixture.state.posts.lock().expect("posts");
        assert_eq!(posts.len(), 1);
        assert_eq!(posts[0]["message"], format!("**reviewer**\n\n{group}"));
    }
    let before_second = cccc_core::im_state::load(&store, &group2).expect("second");
    cccc_core::im_state::update(&store, &group1, |state| {
        state["authorized"] = json!([]);
        state["subscribers"] = json!([]);
        Ok(())
    })
    .expect("revoke first");
    assert!(authorized_chats(&home, &group1, PLATFORM).is_empty());
    assert_eq!(authorized_chats(&home, &group2, PLATFORM).len(), 1);
    assert_eq!(
        cccc_core::im_state::load(&store, &group2).expect("second retained"),
        before_second
    );
    let wrong = json!({"mattermost_url":first.api.site,"bot_token":second.api.token});
    let result = authenticate(wrong.as_object().expect("config")).await;
    assert!(result.err().expect("wrong bot credential").contains("401"));
}

#[tokio::test]
async fn lost_post_response_is_not_retried() {
    use tokio::io::{AsyncBufReadExt, AsyncReadExt, BufReader};
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("listener");
    let site = format!("http://{}", listener.local_addr().expect("address"));
    let bodies = Arc::new(Mutex::new(Vec::new()));
    let received = bodies.clone();
    let server = tokio::spawn(async move {
        loop {
            let (socket, _) = listener.accept().await.expect("accept");
            let mut reader = BufReader::new(socket);
            let mut length = 0;
            loop {
                let mut line = String::new();
                assert!(reader.read_line(&mut line).await.expect("header") > 0);
                if line == "\r\n" {
                    break;
                }
                if let Some(value) = line.to_ascii_lowercase().strip_prefix("content-length:") {
                    length = value.trim().parse::<usize>().expect("length");
                }
            }
            let mut body = vec![0; length];
            reader
                .read_exact(&mut body)
                .await
                .expect("complete request");
            received.lock().expect("bodies").push(body);
            // The server received the complete create request but dropped the response; do not create a duplicate.
            drop(reader);
        }
    });
    let api = MattermostApi {
        http: reqwest::Client::builder()
            .no_proxy()
            .timeout(Duration::from_secs(3))
            .build()
            .expect("client"),
        site,
        token: "synthetic-token".into(),
        bot_id: "b".repeat(26),
        username: "cccc_bot".into(),
        worker: None,
    };
    let result = api.post(&"c".repeat(26), "", "Create once", &[]).await;
    server.abort();
    let _ = server.await;
    let error = result.expect_err("response loss must be reported");
    assert!(!error.contains("synthetic-token"));
    let bodies = bodies.lock().expect("bodies");
    assert_eq!(bodies.len(), 1);
    let body: Value = serde_json::from_slice(&bodies[0]).expect("JSON");
    assert_eq!(body["message"], "Create once");
}

#[tokio::test]
#[ignore = "Requires an authorized test channel; leaves a synthetic long-code thread and makes no model calls"]
async fn live_long_code_is_losslessly_reassembled() {
    let site = std::env::var("CCCC_MM_TEST_SITE").expect("test site");
    let channel = std::env::var("CCCC_MM_TEST_CHANNEL").expect("test channel");
    assert!(valid_id(&channel));
    let token =
        std::fs::read_to_string(std::env::var("CCCC_MM_TEST_TOKEN_FILE").expect("credential file"))
            .expect("credential");
    let config = json!({"mattermost_url":site,"bot_token":token.trim()});
    let api = authenticate(config.as_object().expect("config"))
        .await
        .expect("api");
    let (_temp, home, group) = scope();
    let root = api
        .post(
            &channel,
            "",
            &format!("Long-code chunking check {group} (synthetic protocol, not model output)"),
            &[],
        )
        .await
        .expect("root");
    let text = format!(
        "```rust\n{}\n```\n[Example link](https://example.com)\nEnd🙂",
        "println!(\"中文🙂\");\n".repeat(1300)
    );
    let mut event = Event::new("chat.message", &group);
    event.by = "reviewer".into();
    event.data.insert("sender_title".into(), json!(" "));
    event.data.insert("text".into(), json!(text));
    let sender = MattermostOutbound::new(home, &group, api.clone(), &Map::new());
    sender
        .send_target(
            &AuthorizedChat {
                chat_id: channel,
                thread_id: root.clone(),
                verbose: false,
                relay: crate::im_runtime::RelayMode::Mentions,
            },
            &event,
        )
        .await
        .expect("send");
    let posts = api
        .json(Method::GET, &format!("posts/{root}/thread"), None)
        .await
        .expect("thread");
    let ids: Vec<&str> = posts["order"]
        .as_array()
        .expect("order")
        .iter()
        .rev()
        .filter_map(Value::as_str)
        .filter(|id| *id != root)
        .collect();
    assert!(ids.len() > 1);
    let mut combined = String::new();
    for id in &ids {
        let post = &posts["posts"][*id];
        assert_eq!(post["root_id"], root);
        assert_eq!(post["user_id"], api.bot_id);
        assert!(field(post, "message").chars().count() <= 16_383);
        combined.push_str(field(post, "message"));
    }
    assert_eq!(combined, format!("**reviewer**\n\n{text}"));
    println!(
        "Long-code check root={root} chunks={} chars={} posts={ids:?}",
        ids.len(),
        combined.chars().count()
    );
}

#[tokio::test]
async fn websocket_authentication_failures_are_explicit() {
    let fixture = fixture().await;
    for (mode, expected) in [
        (1, "HTTP 401"),
        (2, "authentication failed"),
        (4, "Invalid Mattermost WebSocket JSON"),
    ] {
        fixture.state.ws_mode.store(mode, Ordering::SeqCst);
        let error = fixture
            .api
            .socket()
            .await
            .expect_err("connection must be rejected")
            .to_string();
        assert!(error.contains(expected), "{error}");
        assert!(!error.contains("test-token"));
    }
}

fn route_app(home: &HomeLayout) -> Router {
    route_context(home).0
}

fn route_context(home: &HomeLayout) -> (Router, Arc<super::super::ImWorkerRegistry>) {
    cccc_core::access_tokens::AccessTokenStore::new(home.clone())
        .expect("tokens")
        .create(
            "test",
            Vec::new(),
            true,
            Some("mattermost-route-test-admin"),
        )
        .expect("test token");
    let (shutdown, _) = tokio::sync::broadcast::channel(1);
    let (app, registry, _, _) = crate::app_with_shutdown(
        home.clone(),
        shutdown,
        crate::WebMode::from_env(),
        None,
        crate::LiveBinding::from_env(),
        crate::new_web_runtime_id(),
    );
    (app, registry)
}

async fn route_request(app: Router, path: &str, body: Option<Value>) -> (StatusCode, Value) {
    use http_body_util::BodyExt;
    use tower::ServiceExt;
    let request = axum::http::Request::builder()
        .method(if body.is_some() {
            Method::POST
        } else {
            Method::GET
        })
        .uri(path)
        .header("authorization", "Bearer mattermost-route-test-admin")
        .header("content-type", "application/json")
        .body(axum::body::Body::from(
            body.map_or(String::new(), |body| body.to_string()),
        ))
        .expect("request");
    let response = app.oneshot(request).await.expect("response");
    let status = response.status();
    let bytes = response
        .into_body()
        .collect()
        .await
        .expect("body")
        .to_bytes();
    (
        status,
        serde_json::from_slice(&bytes).expect("JSON response"),
    )
}

#[tokio::test]
async fn legacy_management_cannot_remove_a_new_mattermost_worker() {
    for action in ["stop", "unset", "set"] {
        for replacement in ["mattermost", "slack"] {
            let (_temp, home, group) = scope();
            let (app, registry) = route_context(&home);
            let store = GroupStore::new(home.clone()).expect("store");
            let body = json!({"group_id":group,"platform":"slack",
                "bot_token":"test-token","app_token":"test-app-token"});
            assert_eq!(
                route_request(app.clone(), "/api/im/set", Some(body.clone()))
                    .await
                    .0,
                StatusCode::OK
            );
            let lock = registry.lifecycle_lock(&group);
            let guard = lock.lock().await;
            let path = format!("/api/im/{action}");
            let mut old = Box::pin(route_request(app, &path, Some(body)));
            assert!(futures_util::poll!(&mut old).is_pending());
            // The old request has reached the lifecycle lock; the lock holder commits the new config and installed worker.
            cccc_core::im_state::update(&store, &group, |state| {
                state["config"]["platform"] = json!(replacement);
                if replacement == "mattermost" {
                    registry.invalidate_start(&group);
                }
                state["running"] = json!(true);
                state["enabled"] = json!(true);
                state["adapter_available"] = json!(true);
                Ok(())
            })
            .expect("replacement");
            let (generation, _) = registry.begin_start_locked(&group);
            let stopped = Arc::new(AtomicBool::new(false));
            let stopped_flag = stopped.clone();
            registry.workers.lock().expect("workers").insert(
                group.clone(),
                super::super::worker(
                    vec![tokio::spawn(std::future::pending())],
                    Arc::new(move || {
                        stopped_flag.store(true, Ordering::SeqCst);
                    }),
                ),
            );
            let before = cccc_core::im_state::load(&store, &group).expect("before");
            drop(guard);
            assert_eq!(old.await.0, StatusCode::OK);
            if replacement == "mattermost" {
                assert!(!stopped.load(Ordering::SeqCst), "{action}");
                assert!(registry.is_generation_current(&group, generation));
                assert!(registry.is_running(&group));
                assert_eq!(
                    cccc_core::im_state::load(&store, &group).expect("after"),
                    before
                );
            } else {
                assert!(stopped.load(Ordering::SeqCst), "legacy {action}");
                assert!(!registry.is_running(&group));
            }
            registry.shutdown().await;
        }
    }
}

#[tokio::test]
async fn legacy_snapshot_cannot_allocate_after_mattermost_save_before_shutdown() {
    let fixture = fixture().await;
    let (_temp, home, group) = scope();
    let (app, registry) = route_context(&home);
    assert_eq!(route_request(app.clone(), "/api/im/set", Some(json!({
        "group_id":group,"platform":"slack","bot_token":"test-token","app_token":"test-app-token"
    }))).await.0, StatusCode::OK);
    let store = GroupStore::new(home.clone()).expect("store");
    let snapshot = cccc_core::im_state::load(&store, &group).expect("snapshot")["config"]
        .as_object()
        .expect("config")
        .clone();
    let (generation, _) = registry.begin_start(&group).await;
    let stopped = Arc::new(AtomicBool::new(false));
    let stopped_flag = Arc::clone(&stopped);
    registry
        .install(
            &group,
            generation,
            super::super::worker(
                vec![tokio::spawn(std::future::pending())],
                Arc::new(move || {
                    stopped_flag.store(true, Ordering::SeqCst);
                }),
            ),
        )
        .await
        .expect("old worker");
    let lock = registry.lifecycle_lock(&group);
    let guard = lock.lock().await;
    // Exercise the actual startup allocation entry point; rejection must precede any external Slack request.
    let mut starting =
        Box::pin(registry.begin_configured_start(&home, &group, &snapshot, false, (None, None)));
    assert!(futures_util::poll!(&mut starting).is_pending());
    let saving = tokio::spawn(route_request(
        app,
        "/api/im/set",
        Some(json!({
            "group_id":group,"platform":"mattermost","mattermost_url":fixture.api.site,"bot_token":"test-token"
        })),
    ));
    tokio::time::timeout(Duration::from_secs(3), async {
        while cccc_core::im_state::load(&store, &group).expect("state")["config"]["platform"]
            != "mattermost"
        {
            tokio::task::yield_now().await;
        }
    })
    .await
    .expect("new config saved before shutdown");
    assert!(!saving.is_finished());
    drop(guard);
    assert!(matches!(starting.await, Err(error) if error.contains("superseded")));
    assert_eq!(saving.await.expect("save").0, StatusCode::OK);
    assert!(stopped.load(Ordering::SeqCst));
    assert!(!registry.is_running(&group));
    assert!(
        !registry
            .generations
            .lock()
            .expect("generation")
            .contains_key(&group)
    );
    assert_eq!(fixture.state.ws_attempts.load(Ordering::SeqCst), 0);
    registry.shutdown().await;
}

#[tokio::test]
async fn legacy_start_allocation_keeps_native_snapshot_and_read_failure_behavior() {
    let (_temp, home, group) = scope();
    let (_, registry) = route_context(&home);
    let store = GroupStore::new(home.clone()).expect("store");
    cccc_core::im_state::update(&store, &group, |state| {
        *state = json!({"config":{"platform":"discord","bot_token":"test-token"},"enabled":false});
        Ok(())
    })
    .expect("legacy config");
    let before = cccc_core::im_state::load(&store, &group).expect("before");
    let document = store.load(&group).expect("group");
    let snapshot = json!({"platform":"slack","bot_token":"old-token"});
    let (generation, previous) = registry
        .begin_configured_start(
            &home,
            &group,
            snapshot.as_object().expect("config"),
            true,
            (None, None),
        )
        .await
        .expect("legacy snapshot is unchanged");
    assert!(previous.is_none());
    assert!(registry.is_generation_current(&group, generation));
    assert_eq!(
        cccc_core::im_state::load(&store, &group).expect("after"),
        before
    );
    assert_eq!(store.load(&group).expect("unchanged group"), document);
    assert!(
        registry
            .begin_configured_start(
                &home,
                "g_missing",
                snapshot.as_object().expect("config"),
                false,
                (None, None)
            )
            .await
            .is_ok()
    );
    let managed = json!({"platform":"mattermost"});
    assert!(
        registry
            .begin_configured_start(
                &home,
                "g_missing",
                managed.as_object().expect("config"),
                false,
                (None, None)
            )
            .await
            .is_err()
    );
    registry.shutdown().await;
}

#[tokio::test]
async fn manual_stop_clears_mattermost_availability_without_changing_legacy_fields() {
    for platform in ["mattermost", "slack"] {
        let fixture = fixture().await;
        let (_temp, home, group) = scope();
        let (app, registry) = route_context(&home);
        assert_eq!(
            route_request(
                app.clone(),
                "/api/im/set",
                Some(json!({
                    "group_id":group,"platform":platform,"mattermost_url":fixture.api.site,
                    "bot_token":"test-token","app_token":"test-app-token"
                }))
            )
            .await
            .0,
            StatusCode::OK
        );
        let store = GroupStore::new(home).expect("store");
        cccc_core::im_state::update(&store, &group, |value| {
            value["adapter_available"] = json!(true);
            value["pid"] = json!(123);
            value["last_error"] = json!("old error");
            Ok(())
        })
        .expect("old state");
        assert_eq!(
            route_request(app, "/api/im/stop", Some(json!({"group_id":group})))
                .await
                .0,
            StatusCode::OK
        );
        let value = cccc_core::im_state::load(&store, &group).expect("state");
        assert_eq!(value["adapter_available"], json!(platform == "slack"));
        assert_eq!(value["running"], json!(false));
        assert_eq!(value["enabled"], json!(false));
        assert!(value["pid"].is_null());
        assert!(value["last_error"].is_null());
        assert!(!registry.is_running(&group));
    }
}

#[tokio::test]
async fn superseded_restore_cannot_overwrite_new_platform() {
    for fail_socket in [false, true] {
        let fixture = fixture().await;
        let (_temp, home, group) = scope();
        let (app, registry) = route_context(&home);
        assert_eq!(route_request(app.clone(), "/api/im/set", Some(json!({
            "group_id":group,"platform":"mattermost","mattermost_url":fixture.api.site,"bot_token":"test-token"
        }))).await.0, StatusCode::OK);
        let store = GroupStore::new(home.clone()).expect("store");
        cccc_core::im_state::update(&store, &group, |state| {
            state["enabled"] = json!(true);
            Ok(())
        })
        .expect("enable restore");
        fixture.state.blocked_identity.store(true, Ordering::SeqCst);
        registry.restore_enabled(home.clone(), DaemonClient::new(home.clone()));
        tokio::time::timeout(
            Duration::from_secs(3),
            fixture.state.identity_entered.notified(),
        )
        .await
        .expect("restore reached identity barrier");
        assert_eq!(route_request(app, "/api/im/set", Some(json!({
            "group_id":group,"platform":"slack","bot_token":"test-token","app_token":"test-app-token"
        }))).await.0, StatusCode::OK);
        let expected = cccc_core::im_state::load(&store, &group).expect("new state");
        if fail_socket {
            fixture.state.ws_mode.store(1, Ordering::SeqCst);
        }
        fixture.state.release_identity.notify_one();
        tokio::time::timeout(Duration::from_secs(3), async {
            while registry
                .restoring
                .lock()
                .expect("restoring")
                .contains(&group)
            {
                tokio::task::yield_now().await;
            }
        })
        .await
        .expect("restore completed");
        assert_eq!(
            cccc_core::im_state::load(&store, &group).expect("state"),
            expected
        );
        assert!(!registry.is_running(&group));
        registry.shutdown().await;
    }
}

#[tokio::test]
async fn failed_final_state_update_removes_only_its_installed_generation() {
    for newer in [false, true] {
        let (_temp, home, group) = scope();
        let (_, registry) = route_context(&home);
        let store = GroupStore::new(home).expect("store");
        let config = json!({"platform":"mattermost"})
            .as_object()
            .expect("config")
            .clone();
        cccc_core::im_state::update(&store, &group, |state| {
            state["config"] = json!(config);
            Ok(())
        })
        .expect("configure");
        let (failed_generation, _) = registry.begin_start(&group).await;
        let generation = if newer {
            registry.begin_start(&group).await.0
        } else {
            failed_generation
        };
        let stopped = Arc::new(AtomicBool::new(false));
        let stop_flag = Arc::clone(&stopped);
        let (closed, disconnected) = tokio::sync::oneshot::channel::<()>();
        registry
            .install(
                &group,
                generation,
                super::super::worker(
                    vec![tokio::spawn(async move {
                        let _closed = closed;
                        std::future::pending::<()>().await;
                    })],
                    Arc::new(move || {
                        stop_flag.store(true, Ordering::SeqCst);
                    }),
                ),
            )
            .await
            .expect("install worker");
        let path = store
            .group_dir(&group)
            .expect("group dir")
            .join("group.yaml");
        let original = std::fs::read(&path).expect("saved config");
        if !newer {
            // Inject the state-file failure after installation without relying on OS permissions or random timing.
            std::fs::write(&path, "[").expect("corrupt only test state");
        }
        let expected = std::fs::read(&path).expect("expected state");
        assert!(
            complete_start(
                &registry,
                &store,
                &group,
                &config,
                failed_generation,
                Ok(())
            )
            .await
            .is_err()
        );
        assert_eq!(std::fs::read(&path).expect("unchanged state"), expected);
        assert_eq!(registry.is_running(&group), newer);
        assert_eq!(registry.is_generation_current(&group, generation), newer);
        assert_eq!(stopped.load(Ordering::SeqCst), !newer);
        if newer {
            assert!(registry.stop(&group).await);
        }
        tokio::time::timeout(Duration::from_secs(3), disconnected)
            .await
            .expect("worker terminated")
            .expect_err("task sender dropped");
        std::fs::write(&path, original).expect("restore test state");
        let (retry, _) = registry.begin_start(&group).await;
        registry
            .install(
                &group,
                retry,
                super::super::worker(
                    vec![tokio::spawn(std::future::pending())],
                    super::super::no_op_stopper(),
                ),
            )
            .await
            .expect("retry install");
        complete_start(&registry, &store, &group, &config, retry, Ok(()))
            .await
            .expect("retry commits");
        assert_eq!(
            cccc_core::im_state::load(&store, &group).expect("retry state")["running"],
            true
        );
        registry.shutdown().await;
    }
}

#[tokio::test]
async fn stale_success_and_error_commits_are_both_discarded() {
    let (_temp, home, group) = scope();
    let registry = super::super::ImWorkerRegistry::new(
        crate::ledger_event_hub::LedgerEventHub::new(home.clone()),
    );
    let store = GroupStore::new(home).expect("store");
    let config = json!({"platform":"mattermost"})
        .as_object()
        .expect("config")
        .clone();
    cccc_core::im_state::update(&store, &group, |state| {
        state["config"] = json!(config);
        Ok(())
    })
    .expect("state");
    let (generation, _) = registry.begin_start(&group).await;
    update_start_state(&registry, &store, &group, &config, generation, None).expect("prepare");
    registry.stop(&group).await;
    let expected = cccc_core::im_state::load(&store, &group).expect("state");
    for result in [Ok(()), Err("old failure".to_owned())] {
        assert!(
            update_start_state(
                &registry,
                &store,
                &group,
                &config,
                generation,
                Some(&result)
            )
            .is_err()
        );
        assert_eq!(
            cccc_core::im_state::load(&store, &group).expect("state"),
            expected
        );
    }
}

#[tokio::test]
async fn permanent_reconnect_authentication_failure_stops_registered_worker() {
    for (mode, expected) in [
        (1, "HTTP 401"),
        (6, "HTTP 403"),
        (2, "authentication failed"),
    ] {
        let fixture = fixture().await;
        fixture.state.ws_mode.store(3, Ordering::SeqCst);
        let (_temp, home, group) = scope();
        let app = route_app(&home);
        let config = json!({"group_id":group,"platform":"mattermost","mattermost_url":fixture.api.site,"bot_token":"test-token"});
        assert_eq!(
            route_request(app.clone(), "/api/im/set", Some(config))
                .await
                .0,
            StatusCode::OK
        );
        assert_eq!(
            route_request(
                app.clone(),
                "/api/im/start",
                Some(json!({"group_id":group}))
            )
            .await
            .0,
            StatusCode::OK
        );
        fixture.state.ws_mode.store(mode, Ordering::SeqCst);
        tokio::time::timeout(Duration::from_secs(9), async {
            loop {
                let (_, state) = route_request(
                    app.clone(),
                    &format!("/api/im/status?group_id={group}"),
                    None,
                )
                .await;
                let state = &state["result"];
                if state["running"] == false
                    && state["last_error"]
                        .as_str()
                        .is_some_and(|error| error.contains(expected))
                {
                    assert_eq!(state["adapter_available"], false);
                    assert!(state["pid"].is_null());
                    break;
                }
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .expect("authentication failure stops native worker");
        let attempts = fixture.state.ws_attempts.load(Ordering::SeqCst);
        tokio::time::sleep(Duration::from_millis(5200)).await;
        assert_eq!(
            fixture.state.ws_attempts.load(Ordering::SeqCst),
            attempts,
            "must not retry immutable credentials"
        );
        assert_eq!(attempts, 2);
        assert_eq!(
            route_request(app, "/api/im/stop", Some(json!({"group_id":group})))
                .await
                .0,
            StatusCode::OK
        );
    }
}

#[tokio::test]
async fn disconnected_socket_reconnects_and_clears_persisted_error() {
    let mut fixture = fixture().await;
    fixture.state.ws_mode.store(3, Ordering::SeqCst);
    let (_temp, home, group) = scope();
    let store = GroupStore::new(home.clone()).expect("store");
    fixture.api.worker = Some(worker_state(&home, &group));
    let socket = fixture.api.socket().await.expect("first connection");
    let (inbound, _receiver) = mpsc::channel(128);
    let task = tokio::spawn(socket_loop(
        home,
        group.clone(),
        fixture.api.clone(),
        socket,
        inbound,
        Duration::from_secs(30),
    ));
    let checked = tokio::time::timeout(Duration::from_secs(10), async {
        loop {
            let state = cccc_core::im_state::load(&store, &group).expect("state");
            if state["last_error"]
                .as_str()
                .is_some_and(|s| s.contains("disconnected"))
            {
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        loop {
            let state = cccc_core::im_state::load(&store, &group).expect("state");
            if fixture.state.ws_connections.load(Ordering::SeqCst) >= 2
                && state["last_error"].is_null()
            {
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await;
    task.abort();
    let _ = task.await;
    checked.expect("log disconnection and clear the error after reconnect");
}

#[tokio::test]
async fn failed_stream_start_and_update_keep_final_message() {
    let fixture = fixture().await;
    let (_temp, home, group) = scope();
    let sender = MattermostOutbound::new(home, &group, fixture.api.clone(), &Map::new());
    let target = target(false);
    fixture.state.fail_create.store(true, Ordering::Relaxed);
    assert!(
        sender
            .send_target(&target, &stream(&group, "start", "Initial post failure"))
            .await
            .is_err()
    );
    fixture.state.fail_create.store(false, Ordering::Relaxed);
    let mut final_event = stream(&group, "end", "Complete result");
    final_event.kind = "chat.message".into();
    sender
        .send_target(&target, &final_event)
        .await
        .expect("fallback after initial post failure");
    sender
        .send_target(&target, &stream(&group, "start", "New stream"))
        .await
        .expect("New stream");
    fixture.state.fail_edit.store(true, Ordering::Relaxed);
    assert!(
        sender
            .send_target(&target, &stream(&group, "update", "Update failure"))
            .await
            .is_err()
    );
    sender
        .send_target(&target, &final_event)
        .await
        .expect("fallback after update failure");
    let posts = fixture.state.posts.lock().expect("posts");
    assert_eq!(posts.len(), 3);
    assert_eq!(posts[0]["message"], "**reviewer**\n\nComplete result");
    assert_eq!(posts[2]["message"], posts[0]["message"]);
}

#[tokio::test]
#[ignore = "Requires an authorized test site and channel; leaves three protocol test posts"]
async fn live_stream_updates_main_and_thread_without_duplicate_final() {
    let site = std::env::var("CCCC_MM_TEST_SITE").expect("test site");
    let channel = std::env::var("CCCC_MM_TEST_CHANNEL").expect("test channel");
    assert!(valid_id(&channel));
    let token_path = std::env::var("CCCC_MM_TEST_TOKEN_FILE").expect("test Bot credential file");
    let token = std::fs::read_to_string(token_path).expect("read test Bot credential");
    let config = json!({"mattermost_url":site,"bot_token":token.trim()});
    let api = authenticate(config.as_object().expect("config"))
        .await
        .expect("test Bot identity");
    let (_temp, home, group) = scope();
    let label = format!("Protocol streaming check {group} (not model output)");
    let root = api
        .post(&channel, "", &label, &[])
        .await
        .expect("test root post");
    let targets = [
        AuthorizedChat {
            chat_id: channel.clone(),
            thread_id: String::new(),
            verbose: false,
            relay: crate::im_runtime::RelayMode::Mentions,
        },
        AuthorizedChat {
            chat_id: channel.clone(),
            thread_id: root.clone(),
            verbose: false,
            relay: crate::im_runtime::RelayMode::Mentions,
        },
    ];
    let sender = MattermostOutbound::new(home, &group, api.clone(), &Map::new());
    let mut post_ids = Vec::new();
    for (op, suffix) in [
        ("start", "Start"),
        ("update", "In progress"),
        ("end", "Done🙂"),
    ] {
        let text = format!("{label}: {suffix}");
        for target in &targets {
            sender
                .send_target(target, &stream(&group, op, &text))
                .await
                .expect("streaming delivery");
        }
        let posts = api
            .json(
                Method::GET,
                &format!("channels/{channel}/posts?per_page=20"),
                None,
            )
            .await
            .expect("read test post");
        for (index, target) in targets.iter().enumerate() {
            let expected = format!("**reviewer**\n\n{text}");
            let matching: Vec<_> = posts["posts"]
                .as_object()
                .expect("post list")
                .values()
                .filter(|post| post["message"] == expected && post["root_id"] == target.thread_id)
                .collect();
            assert_eq!(
                matching.len(),
                1,
                "each target must have one current version"
            );
            let id = field(matching[0], "id").to_owned();
            if op == "start" {
                post_ids.push(id);
            } else {
                assert_eq!(id, post_ids[index]);
            }
        }
    }
    let mut final_event = stream(&group, "end", &format!("{label}: Done🙂"));
    final_event.kind = "chat.message".into();
    for target in &targets {
        sender
            .send_target(target, &final_event)
            .await
            .expect("final message deduplication");
    }
    let posts = api
        .json(
            Method::GET,
            &format!("channels/{channel}/posts?per_page=20"),
            None,
        )
        .await
        .expect("read final post");
    let count = posts["posts"]
        .as_object()
        .expect("post list")
        .values()
        .filter(|post| field(post, "message").contains(&label))
        .count();
    assert_eq!(
        count, 3,
        "retain only the root post and two edited target posts"
    );
}

#[tokio::test]
async fn long_stream_completes_all_posts_once_and_keeps_failed_tail_fallback() {
    for threaded in [false, true] {
        for fail_tail in [false, true] {
            let fixture = fixture().await;
            let (_temp, home, group) = scope();
            let blob = cccc_core::blobs::store(&home, &group, b"final attachment").expect("blob");
            let sender = MattermostOutbound::new(home, &group, fixture.api.clone(), &Map::new());
            let target = target(threaded);
            let raw = "中文🙂".repeat(6000);
            let expected = format!("**reviewer**\n\n{raw}");
            sender
                .send_target(&target, &stream(&group, "start", ""))
                .await
                .expect("start");
            fixture.state.fail_create.store(fail_tail, Ordering::SeqCst);
            assert_eq!(
                sender
                    .send_target(&target, &stream(&group, "end", &raw))
                    .await
                    .is_err(),
                fail_tail
            );
            fixture.state.fail_create.store(false, Ordering::SeqCst);
            let mut final_event = stream(&group, "end", &raw);
            final_event.kind = "chat.message".into();
            final_event.data.insert(
                "attachments".into(),
                json!([{"path":blob.path,"title":"final.txt"}]),
            );
            sender
                .send_target(&target, &final_event)
                .await
                .expect("final and attachment");
            let posts = fixture.state.posts.lock().expect("all posts");
            let all_text = posts
                .iter()
                .map(|post| field(post, "message"))
                .collect::<String>();
            if fail_tail {
                // Keep the full fallback after a tail chunk fails; the edited first chunk remains delivered, with no atomic rollback.
                assert_eq!(
                    all_text,
                    format!("{}{}", field(&posts[0], "message"), expected)
                );
            } else {
                assert_eq!(
                    all_text, expected,
                    "include the edited first post without duplicating its chunk"
                );
            }
            assert!(posts.iter().all(|post| post["root_id"] == target.thread_id
                && field(post, "message").chars().count() <= 16_383));
            assert_eq!(
                posts
                    .iter()
                    .filter(|post| post["file_ids"] == json!(["f".repeat(26)]))
                    .count(),
                1
            );
            assert_eq!(
                fixture.state.uploads.lock().expect("uploads").as_slice(),
                &[b"final attachment".to_vec()]
            );
        }
    }
}

#[tokio::test]
async fn unauthorized_attachments_are_not_downloaded_and_pairing_preserves_thread() {
    let fixture = fixture().await;
    let (_temp, home, group) = scope();
    let reactions = MattermostReactions::new(home.clone(), &group, fixture.api.clone());
    let mut inbound = MattermostInbound::new(
        home.clone(),
        &group,
        DaemonClient::new(home.clone()),
        fixture.api.clone(),
        reactions,
        &Map::new(),
    );
    let post = json!({"id":"p".repeat(26),"user_id":"u".repeat(26),"channel_id":"c".repeat(26),"root_id":"t".repeat(26),"message":"@cccc_bot See attachments","type":"","file_ids":["f".repeat(26)]});
    let event = json!({"event":"posted","data":{"channel_type":"O","post":post.to_string()}});
    inbound.handle(&event).await.expect("unauthorized request");
    assert_eq!(*fixture.state.downloads.lock().expect("downloads"), 0);
    let mut subscribe = post.clone();
    subscribe["id"] = json!("q".repeat(26));
    subscribe["message"] = json!("@cccc_bot /subscribe");
    let event = json!({"event":"posted","data":{"channel_type":"O","post":subscribe.to_string()}});
    inbound.handle(&event).await.expect("pairing request");
    inbound
        .handle(&event)
        .await
        .expect("duplicate pairing request");
    let store = GroupStore::new(home).expect("store");
    let state = cccc_core::im_state::load(&store, &group).expect("state");
    assert_eq!(state["pending"].as_array().expect("pending").len(), 1);
    assert_eq!(state["pending"][0]["thread_id"], "t".repeat(26));
    let posts = fixture.state.posts.lock().expect("posts");
    assert_eq!(posts.len(), 2);
    assert!(posts.iter().all(|p| p["root_id"] == "t".repeat(26)));
}

#[tokio::test]
async fn rejects_redirects_and_retries_only_explicit_rate_rejection() {
    let fixture = fixture().await;
    let error = fixture
        .api
        .json(Method::GET, "test-redirect", None)
        .await
        .expect_err("redirect rejected");
    assert!(error.contains("307"));
    let started = Instant::now();
    let response = fixture
        .api
        .json(Method::GET, "test-rate", None)
        .await
        .expect("rate retry");
    assert_eq!(response["ok"], true);
    assert!(started.elapsed() >= Duration::from_secs(1));
    assert_eq!(*fixture.state.rate_requests.lock().expect("requests"), 2);
}

#[tokio::test]
async fn stale_runtime_errors_and_identity_cannot_mutate_current_state() {
    let mut fixture = fixture().await;
    let (_temp, home, group) = scope();
    let store = GroupStore::new(home.clone()).expect("store");
    let worker = worker_state(&home, &group);
    fixture.api.worker = Some(worker.clone());
    fixture
        .api
        .persist_error(&home, &group, Some("test-token failure"));
    assert_eq!(
        cccc_core::im_state::load(&store, &group).expect("state")["last_error"],
        "[REDACTED] failure"
    );
    // A new startup with the same config must reject stale writes, including error clearing.
    worker
        .generations
        .lock()
        .expect("generations")
        .insert(group.clone(), 2);
    let expected = cccc_core::im_state::load(&store, &group).expect("state");
    for error in [Some("old error"), None] {
        fixture.api.persist_error(&home, &group, error);
    }
    assert!(verify_identity(&home, &group, &fixture.api, &worker.config).is_err());
    assert_eq!(
        cccc_core::im_state::load(&store, &group).expect("state"),
        expected
    );
    assert!(
        !store
            .state_dir(&group)
            .expect("dir")
            .join("mattermost_identity.json")
            .exists()
    );
    // Config changes must independently reject stale state writes without requiring the worker to stop first.
    worker
        .generations
        .lock()
        .expect("generations")
        .insert(group.clone(), 1);
    cccc_core::im_state::update(&store, &group, |s| {
        s["config"] = json!({"platform":"telegram"});
        Ok(())
    })
    .expect("save");
    let expected = cccc_core::im_state::load(&store, &group).expect("state");
    for error in [Some("old error"), None] {
        fixture.api.persist_error(&home, &group, error);
    }
    assert_eq!(
        cccc_core::im_state::load(&store, &group).expect("state"),
        expected
    );
}

#[test]
fn socket_cursor_handles_replies_duplicates_gaps_and_new_connections() {
    let mut cursor = SocketCursor::default();
    assert!(
        cursor
            .accept(&json!({"event":"hello","data":{"connection_id":"s".repeat(26)},"seq":0}))
            .expect("hello")
    );
    assert!(
        !cursor
            .accept(&json!({"seq_reply":1,"status":"OK"}))
            .expect("reply")
    );
    assert!(
        cursor
            .accept(&json!({"event":"status_change","seq":1}))
            .expect("status")
    );
    assert!(
        !cursor
            .accept(&json!({"event":"posted","seq":1}))
            .expect("duplicate")
    );
    assert!(cursor.accept(&json!({"event":"posted","seq":3})).is_err());
    assert_eq!(cursor.next_sequence, 2);
    assert!(
        cursor
            .accept(&json!({"event":"posted","seq":2}))
            .expect("recovered")
    );
    assert!(
        cursor
            .accept(&json!({"event":"hello","data":{"connection_id":"n".repeat(26)},"seq":0}))
            .expect("new hello")
    );
    assert!(cursor.missed_events);
    assert_eq!(cursor.next_sequence, 1);
    assert!(cursor.accept(&json!({"event":"posted"})).is_err());
    assert_eq!(cursor.next_sequence, 1);
    assert!(!SocketCursor::default().missed_events);
}

#[tokio::test]
#[ignore = "Requires an authorized test site and channel; leaves one Bot-authored post and makes no model calls"]
async fn live_native_websocket_recovers_post_sent_while_disconnected() {
    let site = std::env::var("CCCC_MM_TEST_SITE").expect("test site");
    let channel = std::env::var("CCCC_MM_TEST_CHANNEL").expect("test channel");
    let token =
        std::fs::read_to_string(std::env::var("CCCC_MM_TEST_TOKEN_FILE").expect("credential file"))
            .expect("read credential");
    let config = json!({"mattermost_url":site,"bot_token":token.trim()});
    let api = authenticate(config.as_object().expect("config"))
        .await
        .expect("Bot identity");
    let (socket, mut cursor) = api.socket().await.expect("initial connection");
    let connection_id = cursor.connection_id.clone();
    drop(socket);
    let post_id = api
        .post(
            &channel,
            "",
            "CCCC connector protocol test: recover a post sent during disconnection. This post is sent by a test Bot with no model calls.",
            &[],
        )
        .await
        .expect("post during disconnection");
    tokio::time::sleep(Duration::from_secs(5)).await;
    let mut recovered = api.open_socket(&cursor).await.expect("resume connection");
    tokio::time::timeout(Duration::from_secs(20), async {
        while let Some(message) = recovered.next().await {
            match message.expect("event frame") {
                Message::Text(text) => {
                    let event: Value = serde_json::from_str(&text).expect("JSON");
                    if cursor.accept(&event).expect("consecutive sequence")
                        && field(&event, "event") == "posted"
                    {
                        let post: Value =
                            serde_json::from_str(field(&event["data"], "post")).expect("posts");
                        if field(&post, "id") == post_id {
                            return;
                        }
                    }
                }
                Message::Ping(data) => recovered.send(Message::Pong(data)).await.expect("pong"),
                _ => {}
            }
        }
        panic!("connection closed before replay");
    })
    .await
    .expect("replay test post from the actual server");
    assert_eq!(cursor.connection_id, connection_id);
    assert!(!cursor.missed_events);
    recovered.close(None).await.expect("close test connection");
}

#[tokio::test]
async fn lost_recovery_cache_remains_visible_after_later_reconnect() {
    let mut fixture = fixture().await;
    fixture.state.ws_mode.store(10, Ordering::SeqCst);
    let (_temp, home, group) = scope();
    fixture.api.worker = Some(worker_state(&home, &group));
    let store = GroupStore::new(home.clone()).expect("store");
    let socket = fixture.api.socket().await.expect("initial");
    let (sender, _receiver) = mpsc::channel(1);
    let task = tokio::spawn(socket_loop(
        home,
        group.clone(),
        fixture.api.clone(),
        socket,
        sender,
        Duration::from_secs(30),
    ));
    let checked = tokio::time::timeout(Duration::from_secs(15), async {
        loop {
            if fixture.state.ws_connections.load(Ordering::SeqCst) >= 3
                && cccc_core::im_state::load(&store, &group).expect("state")["last_error"]
                    == RECOVERY_GAP
            {
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        let log =
            std::fs::read_to_string(store.state_dir(&group).expect("dir").join("im_bridge.log"))
                .expect("log");
        assert!(log.contains(RECOVERY_GAP));
        assert!(!log.contains("test-token"));
    })
    .await;
    task.abort();
    let _ = task.await;
    checked.expect("loss reported and retained");
}
