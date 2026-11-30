use crate::{
    AppState,
    api::{self, ApiResult, object},
};
use axum::{Json, Router, extract::State, routing::get};
use serde::Deserialize;
use serde_json::json;

pub fn routes() -> Router<AppState> {
    Router::new().route("/api/v1/privacy", get(read).put(update))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Update {
    antigravity_hooks: bool,
}

async fn read(State(state): State<AppState>) -> ApiResult {
    api::call(&state, "privacy_get", object(json!({"by":"user"}))).await
}
async fn update(State(state): State<AppState>, Json(body): Json<Update>) -> ApiResult {
    api::call(
        &state,
        "privacy_update",
        object(json!({"by":"user","antigravity_hooks":body.antigravity_hooks})),
    )
    .await
}
