//! Subscription usage limits on the Actor read surfaces.
//!
//! Providers record normalized reports through `cccc_core::usage_limits`;
//! this module projects them onto `actor_list` and `actor.activity` rows as
//! `usage_limits`, and captures the reports that arrive on a managed
//! session's protocol stream.

pub(crate) mod claude_statusline;
#[cfg(test)]
mod tests;

use cccc_core::HomeLayout;
use cccc_core::usage_limits::{self, codex_app_server};
use serde_json::Value;

/// The Actor's `usage_limits` field: its last normalized report, or null when
/// its runtime has not reported one.
pub(crate) fn actor_field(home: &HomeLayout, group_id: &str, actor_id: &str) -> Value {
    usage_limits::read(home, group_id, actor_id).map_or(Value::Null, |record| {
        usage_limits::projection(&record, chrono::Utc::now())
    })
}

/// A short key that changes whenever the projected report does.
pub(crate) fn fingerprint(field: &Value) -> String {
    field
        .get("updated_at")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_owned()
}

/// Record a usage report a managed session announced. Returns true when the
/// message was one, so it needs no further handling.
pub(crate) fn observe_managed_message(
    home: &HomeLayout,
    group_id: &str,
    actor_id: &str,
    message: &Value,
) -> bool {
    if message.get("method").and_then(Value::as_str) != Some(codex_app_server::NOTIFICATION) {
        return false;
    }
    let previous = usage_limits::read(home, group_id, actor_id);
    if let Some(report) = message
        .pointer("/params/rateLimits")
        .and_then(|limits| codex_app_server::merge(previous.as_ref(), limits))
        && let Err(error) = usage_limits::record_now(home, group_id, actor_id, report)
    {
        tracing::debug!(%error, group_id, actor_id, "failed to record usage limits");
    }
    true
}
