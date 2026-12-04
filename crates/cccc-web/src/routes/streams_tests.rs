use super::*;
use crate::{browser_surface, im_runtime, ledger_event_hub};
use axum::response::IntoResponse;
use cccc_client::DaemonClient;
use cccc_core::{GroupStore, HomeLayout, ledger};
use futures_util::StreamExt;
use std::sync::Arc;
use std::time::Duration;

fn local_principal() -> Principal {
    Principal {
        user_id: "local".into(),
        allowed_groups: Vec::new(),
        is_admin: true,
        raw_token: String::new(),
    }
}

fn test_state(home: HomeLayout) -> AppState {
    let ledger_events = ledger_event_hub::LedgerEventHub::new(home.clone());
    AppState {
        client: DaemonClient::new(home.clone()),
        browser_surfaces: Arc::new(browser_surface::BrowserSurfaces::default()),
        connect_frames: Arc::new(crate::connect_frames::ConnectFrames::default()),
        connect_http: crate::connect_frames::HttpClients::new().map_err(|error| error.to_string()),
        codex_voice: Arc::new(crate::codex_voice::CodexVoiceSessions::default()),
        ledger_events: ledger_events.clone(),
        im_workers: Arc::new(im_runtime::ImWorkerRegistry::new(ledger_events)),
        shutdown: broadcast::channel(1).0,
        restart: None,
        live_binding: crate::LiveBinding::from_env(),
        runtime_id: "web_test".into(),
        runtime_proof_key: "proof_test".into(),
        web_mode: crate::WebMode::Normal,
        exhibit_allow_terminal: false,
        push: Default::default(),
        home,
    }
}

#[tokio::test]
async fn reconnect_skips_stale_actor_activity_but_keeps_durable_and_live_events() {
    let temp = tempfile::tempdir().expect("tempdir");
    let home = HomeLayout::from_path(temp.path().join("home")).expect("home");
    let store = GroupStore::new(home.clone()).expect("store");
    let group = store.create("SSE activity replay", "").expect("group");
    let path = store.ledger_path(&group.group_id).expect("ledger path");
    let cursor = cccc_contracts::Event::new("chat.message", &group.group_id);
    ledger::append(&path, &cursor).expect("cursor");

    let missed_activity = cccc_contracts::Event::new("actor.activity", &group.group_id);
    ledger::append(&path, &missed_activity).expect("missed activity");
    let durable_event = cccc_contracts::Event::new("chat.message", &group.group_id);
    ledger::append(&path, &durable_event).expect("durable event");

    let mut headers = HeaderMap::new();
    headers.insert(
        HeaderName::from_static("last-event-id"),
        cursor.id.parse().expect("header value"),
    );
    let response = group_events(
        State(test_state(home)),
        Path(group.group_id.clone()),
        headers,
        Extension(local_principal()),
        Query(ResourceFrameQuery::default()),
    )
    .await
    .expect("group stream")
    .into_response();
    let mut body = response.into_body().into_data_stream();
    let mut replayed = String::new();
    while !replayed.contains(&durable_event.id) {
        let chunk = tokio::time::timeout(Duration::from_secs(2), body.next())
            .await
            .expect("SSE replay timeout")
            .expect("SSE body ended")
            .expect("SSE body chunk");
        replayed.push_str(std::str::from_utf8(&chunk).expect("SSE is UTF-8"));
    }
    assert!(!replayed.contains(&missed_activity.id));

    let live_activity = cccc_contracts::Event::new("actor.activity", &group.group_id);
    ledger::append(&path, &live_activity).expect("live activity");
    let mut live = String::new();
    while !live.contains(&live_activity.id) {
        let chunk = tokio::time::timeout(Duration::from_secs(2), body.next())
            .await
            .expect("live SSE timeout")
            .expect("SSE body ended")
            .expect("SSE body chunk");
        live.push_str(std::str::from_utf8(&chunk).expect("SSE is UTF-8"));
    }
}
