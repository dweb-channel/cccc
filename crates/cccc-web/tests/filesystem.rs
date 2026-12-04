mod auth_support;
use axum::body::Body;
use axum::http::{Request, StatusCode, header};
use cccc_core::HomeLayout;
use http_body_util::BodyExt;
use percent_encoding::{NON_ALPHANUMERIC, utf8_percent_encode};
use serde_json::Value;
use tower::ServiceExt;

async fn get(app: axum::Router, path: &str, token: Option<&str>) -> (StatusCode, Value) {
    let mut request = Request::get(path);
    if let Some(token) = token {
        request = request.header(header::AUTHORIZATION, format!("Bearer {token}"));
    }
    let response = app
        .oneshot(request.body(Body::empty()).expect("request"))
        .await
        .expect("response");
    let status = response.status();
    let body = response
        .into_body()
        .collect()
        .await
        .expect("body")
        .to_bytes();
    (status, serde_json::from_slice(&body).expect("json"))
}

#[tokio::test]
async fn filesystem_list_expands_home_and_reports_path_errors() {
    let temp = tempfile::tempdir().expect("tempdir");
    let home = HomeLayout::from_path(temp.path().join("home")).expect("home");
    let app = auth_support::authenticated_app(home);

    let (status, payload) = get(app.clone(), "/api/v1/fs/list?path=~", None).await;
    assert_eq!(status, StatusCode::OK);
    assert!(
        payload["result"]["path"]
            .as_str()
            .is_some_and(|path| path.starts_with('/'))
    );
    assert!(payload["result"]["parent"].is_string() || payload["result"]["parent"].is_null());
    assert!(payload["result"]["items"].is_array());

    let missing = temp.path().join("missing");
    let url = format!(
        "/api/v1/fs/list?path={}",
        utf8_percent_encode(&missing.to_string_lossy(), NON_ALPHANUMERIC)
    );
    let (status, payload) = get(app.clone(), &url, None).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert_eq!(payload["error"]["code"], "NOT_FOUND");

    let file = temp.path().join("file.txt");
    std::fs::write(&file, "x").expect("file");
    let url = format!(
        "/api/v1/fs/list?path={}",
        utf8_percent_encode(&file.to_string_lossy(), NON_ALPHANUMERIC)
    );
    let (status, payload) = get(app, &url, None).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(payload["error"]["code"], "NOT_DIR");
}
