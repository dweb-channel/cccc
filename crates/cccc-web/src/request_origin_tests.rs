use super::*;
use axum::http::{HeaderMap, HeaderValue, header};

fn headers() -> HeaderMap {
    HeaderMap::from_iter([
        (header::HOST, HeaderValue::from_static("cccc.example")),
        (
            header::HeaderName::from_static("x-forwarded-proto"),
            HeaderValue::from_static("https"),
        ),
    ])
}

#[test]
fn referer_is_an_allowed_fallback() {
    let mut request = headers();
    request.insert(
        header::REFERER,
        HeaderValue::from_static("https://cccc.example/ui/settings"),
    );
    assert!(
        source_origin(&request)
            .is_some_and(|origin| { origin_allowed_with_proxy(&request, &origin, true) })
    );
}

#[test]
fn forwarded_header_is_supported_when_legacy_headers_are_absent() {
    let request = HeaderMap::from_iter([
        (header::HOST, HeaderValue::from_static("127.0.0.1:8848")),
        (
            header::HeaderName::from_static("forwarded"),
            HeaderValue::from_static("for=192.0.2.1;proto=https;host=\"cccc.example\""),
        ),
    ]);
    assert_eq!(
        served_origin_with_proxy(&request, true).as_deref(),
        Some("https://cccc.example")
    );
}
