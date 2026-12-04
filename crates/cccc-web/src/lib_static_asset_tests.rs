use super::*;

#[tokio::test]
async fn absent_api_routes_and_mutations_do_not_return_a_successful_spa_page() {
    for path in [
        "/api/v1/missing",
        "/api/group-bridge/session/send",
        "/mcp/group-bridge",
    ] {
        let response = static_asset(axum::http::Method::POST, path.parse().expect("URI")).await;
        assert_eq!(response.status(), StatusCode::NOT_FOUND, "{path}");
        assert_eq!(response.headers()[header::CONTENT_TYPE], "application/json");
    }
    let response = static_asset(axum::http::Method::POST, "/workspace".parse().expect("URI")).await;
    assert_eq!(response.status(), StatusCode::METHOD_NOT_ALLOWED);
}
