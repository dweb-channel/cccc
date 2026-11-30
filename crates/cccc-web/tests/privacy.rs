mod auth_support;

use axum::{
    body::Body,
    http::{Request, StatusCode, header},
};
use cccc_contracts::DaemonRequest;
use cccc_core::{HomeLayout, access_tokens::AccessTokenStore};
use http_body_util::BodyExt;
use serde_json::{Value, json};
use tower::ServiceExt;

async fn request(
    app: &axum::Router,
    method: &str,
    token: &str,
    body: Option<Value>,
) -> (StatusCode, Value) {
    let response = app
        .clone()
        .oneshot(
            Request::builder()
                .method(method)
                .uri("/api/v1/privacy")
                .header(header::AUTHORIZATION, format!("Bearer {token}"))
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    body.map_or_else(String::new, |value| value.to_string()),
                ))
                .expect("request"),
        )
        .await
        .expect("response");
    let status = response.status();
    let bytes = response
        .into_body()
        .collect()
        .await
        .expect("body")
        .to_bytes();
    let value = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
    (status, value)
}

#[test]
fn privacy_routes_persist_only_administrator_boolean_updates() {
    const CHILD: &str = "CCCC_TEST_PRIVACY_WEB";
    if std::env::var_os(CHILD).is_none() {
        let temp = tempfile::tempdir().expect("temporary HOME");
        let output = std::process::Command::new(std::env::current_exe().expect("test executable"))
            .args([
                "privacy_routes_persist_only_administrator_boolean_updates",
                "--exact",
                "--nocapture",
            ])
            .env(CHILD, "1")
            .env("HOME", temp.path())
            .env("USERPROFILE", temp.path())
            .env_remove("CCCC_GROUP_ID")
            .env_remove("CCCC_ACTOR_ID")
            .output()
            .expect("isolated process");
        let stdout = String::from_utf8_lossy(&output.stdout);
        assert!(
            output.status.success() && stdout.contains("1 passed; 0 failed"),
            "{stdout}\n{}",
            String::from_utf8_lossy(&output.stderr)
        );
        return;
    }
    tokio::runtime::Runtime::new()
        .expect("runtime")
        .block_on(async {
            let root = std::path::PathBuf::from(std::env::var_os("HOME").expect("isolated HOME"));
            let home = HomeLayout::from_path(root.join("cccc")).expect("home");
            let app = auth_support::authenticated_app(home.clone());
            let nonadmin = AccessTokenStore::new(home.clone())
                .expect("tokens")
                .create("reader", vec![], false, None)
                .expect("non-admin");
            let daemon_home = home.clone();
            let daemon = tokio::spawn(async move { cccc_daemon::run(daemon_home).await });
            let address = cccc_daemon::DaemonPaths::new(home.clone()).address;
            for _ in 0..200 {
                if address.exists() {
                    break;
                }
                tokio::time::sleep(std::time::Duration::from_millis(20)).await;
            }
            assert!(address.exists(), "isolated daemon ready");
            let token = auth_support::TEST_ADMIN_TOKEN;
            let initial = request(&app, "GET", token, None).await;
            assert_eq!(initial.0, StatusCode::OK, "{initial:?}");
            assert_eq!(initial.1["result"]["privacy"]["antigravity_hooks"], false);
            for method in ["GET", "PUT"] {
                let response = request(
                    &app,
                    method,
                    &nonadmin.token,
                    Some(json!({"antigravity_hooks":true})),
                )
                .await;
                assert_eq!(response.0, StatusCode::FORBIDDEN);
                assert_eq!(response.1["error"]["code"], "admin_required");
            }
            for invalid in [
                json!({"antigravity_hooks":"true"}),
                json!({}),
                json!({"antigravity_hooks":true,"by":"worker"}),
            ] {
                assert_eq!(
                    request(&app, "PUT", token, Some(invalid)).await.0,
                    StatusCode::UNPROCESSABLE_ENTITY
                );
            }
            let exhibit =
                auth_support::authenticated_app_with_mode(home.clone(), cccc_web::WebMode::Exhibit);
            assert_eq!(
                request(
                    &exhibit,
                    "PUT",
                    token,
                    Some(json!({"antigravity_hooks":true}))
                )
                .await
                .0,
                StatusCode::FORBIDDEN
            );
            let updated =
                request(&app, "PUT", token, Some(json!({"antigravity_hooks":true}))).await;
            assert_eq!(updated.0, StatusCode::OK);
            assert_eq!(updated.1["result"]["privacy"]["antigravity_hooks"], true);
            assert_eq!(
                request(&app, "GET", token, None).await.1["result"]["privacy"]["antigravity_hooks"],
                true
            );
            let saved: Value = cccc_core::fs::read_yaml(&home.root().join("settings.yaml"))
                .expect("saved settings");
            assert_eq!(saved["privacy"]["antigravity_hooks"], true);
            assert!(
                !root.join(".gemini").exists(),
                "consent alone must not install hooks"
            );
            let _ = cccc_client::DaemonClient::new(home)
                .call(&DaemonRequest {
                    v: 1,
                    op: "shutdown".into(),
                    args: Default::default(),
                })
                .await;
            daemon.await.expect("daemon task").expect("shutdown");
        });
}
cccc_daemon::session_owner_test_entry!();
