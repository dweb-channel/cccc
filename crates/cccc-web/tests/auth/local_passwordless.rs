use super::*;
use axum::extract::ConnectInfo;
use cccc_contracts::DaemonRequest;
use serde_json::Map;
use std::net::SocketAddr;

fn peer(address: &str) -> ConnectInfo<SocketAddr> {
    ConnectInfo(address.parse().expect("peer address"))
}

fn local_get(path: &str) -> Request<Body> {
    Request::get(path)
        .header(header::HOST, "127.0.0.1:8848")
        .extension(peer("127.0.0.1:42000"))
        .body(Body::empty())
        .expect("request")
}

async fn response_json(response: axum::response::Response) -> Value {
    let body = response
        .into_body()
        .collect()
        .await
        .expect("body")
        .to_bytes();
    serde_json::from_slice(&body).expect("json")
}

#[tokio::test]
async fn configured_tokens_do_not_hide_the_local_admin_session_projection() {
    let (_temp, home) = home();
    AccessTokenStore::new(home.clone())
        .expect("store")
        .create("configured-admin", Vec::new(), true, None)
        .expect("admin token");
    let app = cccc_web::app(home);

    let session = app
        .clone()
        .oneshot(local_get("/api/v1/web_access/session"))
        .await
        .expect("session response");
    assert_eq!(session.status(), StatusCode::OK);
    let session = response_json(session).await;
    let projection = &session["result"]["web_access_session"];
    assert_eq!(projection["login_active"], true);
    assert_eq!(projection["current_browser_signed_in"], true);
    assert_eq!(projection["access_token_count"], 1);
    assert_eq!(projection["can_access_global_settings"], true);
    assert_eq!(projection["user_id"], "local");
    assert_eq!(projection["is_admin"], true);
    assert_eq!(projection["principal_kind"], "local");

    let ready = app
        .oneshot(local_get(
            "/api/v1/ready?challenge=local-runtime-proof-challenge",
        ))
        .await
        .expect("ready response");
    assert_eq!(ready.status(), StatusCode::OK);
    let ready = response_json(ready).await;
    assert!(ready["result"]["runtime_id"].as_str().is_some());
    assert!(ready["result"]["proof"].as_str().is_some());
}

async fn wait_for_daemon(home: &HomeLayout) {
    for _ in 0..100 {
        if home.daemon_dir().join("ccccd.addr.json").exists() {
            return;
        }
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
    }
    panic!("daemon address was not created");
}

#[tokio::test]
async fn local_first_admin_creation_needs_no_copied_bootstrap_code() {
    let (_temp, home) = home();
    let response = cccc_web::app(home.clone())
        .oneshot(
            Request::post("/api/v1/access-tokens")
                .header(header::HOST, "127.0.0.1:8848")
                .header(header::ORIGIN, "http://127.0.0.1:8848")
                .header(header::CONTENT_TYPE, "application/json")
                .extension(peer("127.0.0.1:42000"))
                .body(Body::from(r#"{"user_id":"owner","is_admin":true}"#))
                .expect("fixture operation"),
        )
        .await
        .expect("fixture operation");
    assert_eq!(response.status(), StatusCode::OK);
    assert!(response.headers().contains_key(header::SET_COOKIE));
    assert_eq!(
        AccessTokenStore::new(home.clone())
            .expect("fixture operation")
            .list()
            .expect("fixture operation")
            .len(),
        1
    );
    assert!(!home.root().join("web_bootstrap_token").exists());
}

#[tokio::test]
async fn remote_or_cross_origin_first_admin_creation_still_requires_bootstrap() {
    for (origin, peer_address, forwarded) in [
        ("http://attacker.example", "127.0.0.1:42000", false),
        ("http://127.0.0.1:8848", "192.0.2.1:42000", false),
        ("http://127.0.0.1:8848", "127.0.0.1:42000", true),
    ] {
        let (_temp, home) = home();
        let mut request = Request::post("/api/v1/access-tokens")
            .header(header::HOST, "127.0.0.1:8848")
            .header(header::ORIGIN, origin)
            .header(header::CONTENT_TYPE, "application/json")
            .extension(peer(peer_address));
        if forwarded {
            request = request.header("x-forwarded-for", "192.0.2.1");
        }
        let response = cccc_web::app(home.clone())
            .oneshot(
                request
                    .body(Body::from(r#"{"user_id":"owner","is_admin":true}"#))
                    .expect("fixture operation"),
            )
            .await
            .expect("fixture operation");
        assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
        assert!(
            AccessTokenStore::new(home)
                .expect("fixture operation")
                .list()
                .expect("fixture operation")
                .is_empty()
        );
    }
}

#[tokio::test]
async fn confirmed_local_account_link_initializes_one_admin_and_binds_browser() {
    let (_temp, home) = home();
    cccc_core::membership::save(
        &home,
        &cccc_core::membership::MembershipState {
            logged_in: true,
            device_id: Some("fixture-device".into()),
            device_token: Some("fixture-device-token".into()),
            account_origin: Some("http://127.0.0.1:9".into()),
            ..Default::default()
        },
    )
    .expect("fixture operation");
    let daemon_home = home.clone();
    let daemon = tokio::spawn(async move { cccc_daemon::run(daemon_home).await });
    wait_for_daemon(&home).await;
    let app = cccc_web::app(home.clone());
    let store = AccessTokenStore::new(home.clone()).expect("fixture operation");
    let mut issued = None;
    for _ in 0..2 {
        let response = app
            .clone()
            .oneshot(
                Request::post("/api/v1/membership/login/poll")
                    .header(header::HOST, "127.0.0.1:8848")
                    .header(header::ORIGIN, "http://127.0.0.1:8848")
                    .extension(peer("127.0.0.1:42000"))
                    .body(Body::empty())
                    .expect("fixture operation"),
            )
            .await
            .expect("fixture operation");
        assert_eq!(response.status(), StatusCode::OK);
        assert!(response.headers().contains_key(header::SET_COOKIE));
        let tokens = store.list().expect("fixture operation");
        assert_eq!(tokens.len(), 1);
        if let Some(previous) = &issued {
            assert_eq!(&tokens[0].token_id(), previous);
        }
        issued = Some(tokens[0].token_id());
    }
    assert!(!home.root().join("web_bootstrap_token").exists());
    let _ = cccc_client::DaemonClient::new(home)
        .call(&DaemonRequest {
            v: 1,
            op: "shutdown".into(),
            args: Map::new(),
        })
        .await;
    daemon
        .await
        .expect("fixture operation")
        .expect("fixture operation");
}
