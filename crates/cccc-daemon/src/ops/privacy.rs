use super::operation::{Operation, Policy::GlobalWrite};
use crate::dispatch::{OpError, OpResult, object};
use cccc_contracts::DaemonRequest;
use cccc_core::HomeLayout;
use serde_json::{Value, json};

pub(super) fn resolve_operation(request: &DaemonRequest) -> Option<Operation> {
    match request.op.as_str() {
        "privacy_get" | "privacy_update" => Some(Operation::new(GlobalWrite, handle)),
        _ => None,
    }
}

fn handle(home: &HomeLayout, request: &DaemonRequest) -> OpResult {
    if request.args.get("by").and_then(Value::as_str) != Some("user")
        || [
            "_cccc_native_binding",
            "_cccc_native_source_binding",
            "_cccc_web_binding",
        ]
        .iter()
        .any(|key| request.args.contains_key(*key))
    {
        return Err(OpError::new(
            "permission_denied",
            "only the user may manage privacy settings",
        ));
    }
    let privacy = if request.op == "privacy_update" {
        let enabled = request
            .args
            .get("antigravity_hooks")
            .and_then(Value::as_bool)
            .ok_or_else(|| OpError::invalid("antigravity_hooks must be true or false"))?;
        cccc_core::privacy::update(home, enabled)
    } else {
        cccc_core::privacy::load(home)
    }
    .map_err(OpError::io)?;
    object(json!({"privacy":privacy}))
}
