use axum::Json;
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use cccc_core::access_tokens::{AccessToken, AccessTokenStore, token_id};
use percent_encoding::{AsciiSet, CONTROLS, utf8_percent_encode};
use serde_json::{Value, json};

use crate::AppState;

pub fn mask(token: &AccessToken) -> Value {
    let raw = &token.token;
    let characters = raw.chars().collect::<Vec<_>>();
    let preview = if characters.len() > 8 {
        format!(
            "{}...{}",
            characters[..4].iter().collect::<String>(),
            characters[characters.len() - 4..]
                .iter()
                .collect::<String>()
        )
    } else {
        "****".into()
    };
    json!({"token_id":token_id(raw),"token_preview":preview,"user_id":token.user_id,"allowed_groups":token.allowed_groups,"is_admin":token.is_admin,"created_at":token.created_at,"updated_at":token.updated_at})
}

pub fn store(state: &AppState) -> std::io::Result<AccessTokenStore> {
    AccessTokenStore::new(state.home.clone())
}

pub fn clean_groups(groups: Vec<String>) -> Vec<String> {
    let mut output = Vec::new();
    for group in groups {
        let group = group.trim().to_owned();
        if !group.is_empty() && !output.contains(&group) {
            output.push(group);
        }
    }
    output
}

pub fn valid_id(id: &str) -> bool {
    id.len() == 16 && id.bytes().all(|byte| byte.is_ascii_hexdigit())
}

pub fn cookie_name(state: &AppState, headers: &HeaderMap) -> String {
    let origin = crate::request_origin::served_origin(state, headers);
    cookie_name_for_origin(origin.as_deref())
}

fn cookie_name_for_origin(origin: Option<&str>) -> String {
    // Cookies already isolate hostnames but, unlike browser storage, not ports.
    // Use the served origin's scheme/port so forwarded instances cannot overwrite
    // each other's credentials. No persistent second instance identity is needed.
    let url = origin.and_then(|origin| url::Url::parse(origin).ok());
    let secure = url.as_ref().is_some_and(|url| url.scheme() == "https");
    let port = url.and_then(|url| url.port_or_known_default()).unwrap_or(0);
    if secure {
        format!("__Host-cccc_access_{port}")
    } else {
        format!("cccc_access_{port}")
    }
}

pub fn cookie(token: &str, secure: bool, name: &str) -> String {
    let policy = if secure {
        "SameSite=None; Secure; Partitioned"
    } else {
        "SameSite=Lax"
    };
    let encoded = utf8_percent_encode(token, COOKIE_VALUE_ENCODE_SET);
    format!("{name}={encoded}; Path=/; HttpOnly; Max-Age={WEB_SESSION_MAX_AGE_SECONDS}; {policy}")
}

pub fn expired_cookie(secure: bool, name: &str) -> String {
    cookie("", secure, name).replace(
        &format!("Max-Age={WEB_SESSION_MAX_AGE_SECONDS}"),
        "Max-Age=0",
    )
}

const WEB_SESSION_MAX_AGE_SECONDS: u64 = 30 * 24 * 60 * 60;

const COOKIE_VALUE_ENCODE_SET: &AsciiSet = &CONTROLS
    .add(b' ')
    .add(b'"')
    .add(b',')
    .add(b';')
    .add(b'\\')
    .add(b'%');

pub fn server_error(error_value: impl std::fmt::Display) -> Response {
    tracing::error!(error = %error_value, "failed to access CCCC access token store");
    error(
        StatusCode::INTERNAL_SERVER_ERROR,
        "access_token_store_error",
        "access token store is unavailable",
    )
}

pub fn error(status: StatusCode, code: &str, message: &str) -> Response {
    (
        status,
        Json(json!({"ok":false,"error":{"code":code,"message":message,"details":{}}})),
    )
        .into_response()
}
