mod auth_support;
#[allow(dead_code)]
mod workspace_support;

use axum::body::{Body, to_bytes};
use axum::http::{Request, StatusCode, header};
use cccc_core::{GroupStore, Scope, access_tokens::AccessTokenStore, group_scope};
use tower::ServiceExt;
use workspace_support::{Fixture, fixture};

fn content_url(fixture: &Fixture, path: &str) -> String {
    let query = url::form_urlencoded::Serializer::new(String::new())
        .append_pair("scope_key", "scope_repo")
        .append_pair(
            "scope_url",
            &fixture
                .repo
                .canonicalize()
                .expect("scope")
                .to_string_lossy(),
        )
        .append_pair("path", path)
        .finish();
    format!(
        "/api/v1/groups/{}/workspace/content?{query}",
        fixture.group_id
    )
}

async fn get(
    app: &axum::Router,
    request: axum::http::request::Builder,
) -> axum::response::Response {
    app.clone()
        .oneshot(request.body(Body::empty()).expect("request"))
        .await
        .expect("response")
}

#[tokio::test]
async fn ranges_reject_unsatisfiable_requests_and_if_range_restarts_changed_files() {
    let fixture = fixture();
    std::fs::write(fixture.repo.join("clip.mp4"), b"0123456789").expect("video");
    let app = auth_support::authenticated_app(fixture.home.clone());
    let url = content_url(&fixture, "clip.mp4");
    for range in ["bytes=10-", "bytes=8-2", "bytes=0-1,5-6"] {
        let response = get(&app, Request::get(&url).header(header::RANGE, range)).await;
        assert_eq!(
            response.status(),
            StatusCode::RANGE_NOT_SATISFIABLE,
            "{range}"
        );
        assert_eq!(response.headers()[header::CONTENT_RANGE], "bytes */10");
    }
    let response = get(
        &app,
        Request::get(&url)
            .header(header::RANGE, "bytes=2-3")
            .header(header::IF_RANGE, "Thu, 01 Jan 1970 00:00:00 GMT"),
    )
    .await;
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(
        to_bytes(response.into_body(), 10).await.expect("body"),
        "0123456789"
    );
    std::fs::write(fixture.repo.join("empty.mp4"), []).expect("empty");
    let response = get(&app, Request::get(content_url(&fixture, "empty.mp4"))).await;
    assert_eq!(response.headers()[header::CONTENT_LENGTH], "0");
}

#[tokio::test]
async fn enforces_group_permissions_exhibit_and_connect_frame_on_every_request() {
    let fixture = fixture();
    let app = auth_support::authenticated_app(fixture.home.clone());
    let tokens = AccessTokenStore::new(fixture.home.clone()).expect("tokens");
    tokens
        .create(
            "limited",
            vec!["g_unrelated".into()],
            false,
            Some("workspace-limited-fixture"),
        )
        .expect("limited token");
    let url = content_url(&fixture, "src/lib.rs");
    let response = get(
        &app,
        Request::get(&url).header(header::AUTHORIZATION, "Bearer workspace-limited-fixture"),
    )
    .await;
    assert_eq!(response.status(), StatusCode::FORBIDDEN);
    let response = get(
        &app,
        Request::get(&url).header(header::AUTHORIZATION, "Bearer invalid-fixture"),
    )
    .await;
    assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
    let response = get(
        &app,
        Request::get(format!("{url}&connect_frame=revoked-frame")),
    )
    .await;
    assert_eq!(response.status(), StatusCode::FORBIDDEN);
    let app =
        auth_support::authenticated_app_with_mode(fixture.home.clone(), cccc_web::WebMode::Exhibit);
    assert_eq!(
        get(&app, Request::get(&url)).await.status(),
        StatusCode::FORBIDDEN
    );
}

#[tokio::test]
async fn rejects_stale_scope_and_path_escape_including_later_range_requests() {
    let fixture = fixture();
    let app = auth_support::authenticated_app(fixture.home.clone());
    for path in ["../secret.txt", "/etc/passwd", "src", "missing.png"] {
        assert!(
            get(&app, Request::get(content_url(&fixture, path)))
                .await
                .status()
                .is_client_error()
        );
    }
    let url = content_url(&fixture, "src/lib.rs");
    assert_eq!(get(&app, Request::get(&url)).await.status(), StatusCode::OK);
    let other = fixture.repo.join("other");
    std::fs::create_dir_all(other.join("src")).expect("other");
    std::fs::write(other.join("src/lib.rs"), "must not leak").expect("other file");
    let store = GroupStore::new(fixture.home.clone()).expect("store");
    group_scope::attach(
        &store,
        &fixture.group_id,
        Scope {
            scope_key: "scope_other".into(),
            url: other.to_string_lossy().into_owned(),
            label: "other".into(),
            git_remote: String::new(),
        },
    )
    .expect("attach");
    let response = get(&app, Request::get(&url).header(header::RANGE, "bytes=0-3")).await;
    assert_eq!(response.status(), StatusCode::CONFLICT);
    assert_eq!(
        get(
            &app,
            Request::get(url.replace("scope_key=scope_repo", "scope_key="))
        )
        .await
        .status(),
        StatusCode::BAD_REQUEST
    );
}

#[cfg(unix)]
#[tokio::test]
async fn confines_symlinks_and_preserves_literal_posix_filenames() {
    let fixture = fixture();
    std::os::unix::fs::symlink("/etc/passwd", fixture.repo.join("escape.png")).expect("symlink");
    std::fs::write(fixture.repo.join("literal\\name.png"), b"literal").expect("literal");
    std::os::unix::fs::symlink("literal\\name.png", fixture.repo.join("alias.png")).expect("alias");
    let app = auth_support::authenticated_app(fixture.home.clone());
    assert_eq!(
        get(&app, Request::get(content_url(&fixture, "escape.png")))
            .await
            .status(),
        StatusCode::FORBIDDEN
    );
    for path in ["literal\\name.png", "alias.png"] {
        let response = get(&app, Request::get(content_url(&fixture, path))).await;
        assert_eq!(
            to_bytes(response.into_body(), 10).await.expect("body"),
            "literal"
        );
    }
}
