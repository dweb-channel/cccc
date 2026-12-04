use super::*;
use axum::response::IntoResponse;
use cccc_core::HomeLayout;
use tower::ServiceExt;

fn fixture() -> (tempfile::TempDir, AppState) {
    let temp = tempfile::tempdir().expect("tempdir");
    let home = HomeLayout::from_path(temp.path().join("home")).expect("home");
    home.initialize().expect("initialize home");
    let dir = cccc_core::web_mods::mods_dir(&home).join("glass");
    std::fs::create_dir_all(&dir).expect("mod dir");
    std::fs::write(
        dir.join("mod.json"),
        r#"{"id":"glass","name":"Glass","version":"1","api":1,"style":"style.css","script":"main.js"}"#,
    )
    .expect("manifest");
    std::fs::write(dir.join("style.css"), "body{color:red}").expect("style");
    std::fs::create_dir(dir.join("assets")).expect("assets");
    std::fs::write(dir.join("main.js"), "").expect("script fixture");
    std::fs::write(dir.join("assets/page.html"), "").expect("document fixture");
    std::fs::write(dir.join("assets/icon.svg"), "<svg/>").expect("icon");
    std::fs::write(home.root().join("secret.txt"), "secret").expect("secret");
    (temp, crate::test_state(home))
}

async fn body_text(response: Response<axum::body::Body>) -> String {
    let bytes = axum::body::to_bytes(response.into_body(), usize::MAX)
        .await
        .expect("body");
    String::from_utf8(bytes.to_vec()).expect("utf8")
}

#[tokio::test]
async fn only_an_admin_can_change_the_instance_style_through_the_router() {
    use axum::body::Body;
    use axum::http::{Method, Request, StatusCode};
    let (_temp, state) = fixture();
    let tokens =
        cccc_core::access_tokens::AccessTokenStore::new(state.home.clone()).expect("token store");
    let admin = tokens.create("admin", vec![], true, None).expect("admin");
    let viewer = tokens
        .create("viewer", vec!["g_one".into()], false, None)
        .expect("viewer");
    let router = crate::app(state.home.clone());
    let file = "/api/v1/web_mods/files/glass/style.css";
    let toggle = "/api/v1/web_mods/glass/enabled";
    for (method, path, token, expected) in [
        (Method::GET, file, None, StatusCode::UNAUTHORIZED),
        (Method::GET, file, Some(&viewer.token), StatusCode::OK),
        (
            Method::PUT,
            toggle,
            Some(&viewer.token),
            StatusCode::FORBIDDEN,
        ),
        (Method::PUT, toggle, Some(&admin.token), StatusCode::OK),
    ] {
        let mut request = Request::builder().method(method.clone()).uri(path);
        if let Some(token) = token {
            request = request.header(header::AUTHORIZATION, format!("Bearer {token}"));
        }
        let body = if method == Method::PUT {
            request = request.header(header::CONTENT_TYPE, "application/json");
            Body::from(r#"{"enabled":true}"#)
        } else {
            Body::empty()
        };
        let response = router
            .clone()
            .oneshot(request.body(body).expect("request"))
            .await
            .expect("route");
        assert_eq!(response.status(), expected, "{method} {path}");
        assert_eq!(
            cccc_core::web_mods::list(&state.home).expect("mods")[0].enabled,
            method == Method::PUT && expected == StatusCode::OK
        );
    }
}

#[tokio::test]
async fn lists_mods_and_switches_one_on_and_off() {
    let (_temp, state) = fixture();
    let listed = list_mods(State(state.clone())).await.expect("list").0;
    assert_eq!(listed["result"]["api"], 1);
    assert_eq!(listed["result"]["mods"][0]["id"], "glass");
    assert_eq!(listed["result"]["mods"][0]["enabled"], false);
    let before = listed["result"]["revision"].clone();

    let enabled = set_enabled(
        State(state.clone()),
        Path("glass".into()),
        Json(json!({"enabled": true})),
    )
    .await
    .expect("enable")
    .0;
    assert_eq!(enabled["result"]["mods"][0]["enabled"], true);
    assert_ne!(enabled["result"]["revision"], before);

    assert!(
        set_enabled(
            State(state.clone()),
            Path("glass".into()),
            Json(json!({"enabled": "yes"}))
        )
        .await
        .is_err()
    );
    assert!(
        set_enabled(
            State(state),
            Path("missing".into()),
            Json(json!({"enabled": true}))
        )
        .await
        .is_err()
    );
}

#[tokio::test]
async fn serves_a_mods_files_as_their_type_and_nothing_outside_it() {
    let (_temp, state) = fixture();
    let response = mod_file(
        State(state.clone()),
        Path(("glass".into(), "style.css".into())),
    )
    .await
    .expect("style");
    assert!(
        response.headers()["content-type"]
            .to_str()
            .expect("type")
            .starts_with("text/css")
    );
    assert_eq!(response.headers()["cache-control"], "no-cache");
    assert_eq!(body_text(response).await, "body{color:red}");
    let svg = mod_file(
        State(state.clone()),
        Path(("glass".into(), "assets/icon.svg".into())),
    )
    .await
    .expect("SVG asset");
    assert_eq!(svg.headers()[header::CONTENT_TYPE], "image/svg+xml");
    assert!(
        svg.headers()[header::CONTENT_SECURITY_POLICY]
            .to_str()
            .expect("policy")
            .contains("sandbox")
    );

    for (id, path) in [
        ("glass", "../../secret.txt"),
        ("glass", "../style.css"),
        ("..", "secret.txt"),
        ("glass", "missing.css"),
        ("glass", "main.js"),
        ("glass", "assets/page.html"),
        ("glass", "mod.json"),
    ] {
        let refused = mod_file(State(state.clone()), Path((id.into(), path.into())))
            .await
            .expect_err(&format!("{id}/{path} is refused"));
        assert_eq!(
            refused.into_response().status(),
            axum::http::StatusCode::NOT_FOUND
        );
    }
}
