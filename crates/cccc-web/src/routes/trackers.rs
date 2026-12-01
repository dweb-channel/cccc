use crate::{
    AppState,
    api::{ApiResult, call},
};
use axum::extract::{Path, Query, State};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::{Map, Value, json};

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/v1/groups/{group_id}/trackers/list", get(list))
        .route("/api/v1/groups/{group_id}/trackers/import", post(import))
        .route("/api/v1/groups/{group_id}/trackers/refresh", post(refresh))
        .route(
            "/api/v1/groups/{group_id}/trackers/settings",
            get(settings).put(save),
        )
}

fn args(group: String, fields: Value) -> Map<String, Value> {
    let mut args = fields.as_object().cloned().unwrap_or_default();
    args.insert("group_id".into(), json!(group));
    args.insert("by".into(), json!("user"));
    args
}

#[derive(serde::Serialize, Deserialize)]
struct List {
    provider: String,
    query: Option<String>,
    cursor: Option<String>,
}

async fn list(
    State(state): State<AppState>,
    Path(group): Path<String>,
    Query(query): Query<List>,
) -> ApiResult {
    call(&state, "tracker_list", args(group, json!(query))).await
}

#[derive(serde::Serialize, Deserialize)]
struct Import {
    provider: String,
    instance: String,
    key: String,
}

async fn import(
    State(state): State<AppState>,
    Path(group): Path<String>,
    Json(issue): Json<Import>,
) -> ApiResult {
    call(&state, "tracker_import", args(group, json!(issue))).await
}

#[derive(serde::Serialize, Deserialize)]
struct Refresh {
    task_id: String,
    if_task_rev: u64,
}

async fn refresh(
    State(state): State<AppState>,
    Path(group): Path<String>,
    Json(refresh_input): Json<Refresh>,
) -> ApiResult {
    call(&state, "tracker_refresh", args(group, json!(refresh_input))).await
}

async fn settings(State(state): State<AppState>, Path(group): Path<String>) -> ApiResult {
    call(&state, "tracker_settings_get", args(group, Value::Null)).await
}

async fn save(
    State(state): State<AppState>,
    Path(group): Path<String>,
    Json(body): Json<Map<String, Value>>,
) -> ApiResult {
    // Forward only connection fields. In particular, never accept a caller/binding from JSON.
    let fields = body
        .into_iter()
        .filter(|(k, _)| matches!(k.as_str(), "github_repo" | "jira"))
        .collect();
    call(
        &state,
        "tracker_settings_set",
        args(group, Value::Object(fields)),
    )
    .await
}
