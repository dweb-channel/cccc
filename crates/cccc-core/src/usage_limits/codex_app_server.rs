//! The Codex app-server reports account limits as the notification
//! `account/rateLimits/updated` (and as the `account/rateLimits/read` result),
//! with `rateLimits.{primary, secondary}.{usedPercent, windowDurationMins,
//! resetsAt}`. A report may omit a window it did not change; `null` means the
//! account has no such window.

use super::{UsageRecord, UsageReport, UsageWindow, percent, reset_time, window_id};
use serde_json::Value;

pub const SOURCE: &str = "codex_app_server";
pub const NOTIFICATION: &str = "account/rateLimits/updated";

const SLOTS: [(&str, u64); 2] = [("primary", 300), ("secondary", 10_080)];

/// Merge one `rateLimits` object into the Actor's previous Codex report.
/// Returns `None` for a model-specific bucket, which does not describe the
/// account's limits, or when no window is known after the merge.
#[must_use]
pub fn merge(previous: Option<&UsageRecord>, rate_limits: &Value) -> Option<UsageReport> {
    let update = rate_limits.as_object()?;
    match update.get("limitId") {
        None | Some(Value::Null) => {}
        Some(Value::String(id)) if id == "codex" => {}
        Some(_) => return None,
    }
    let previous = previous.filter(|record| record.source == SOURCE);
    let mut windows = Vec::new();
    for (slot, default_minutes) in SLOTS {
        match update.get(slot) {
            // Unchanged: keep what the last report said.
            None => windows.extend(
                previous
                    .into_iter()
                    .flat_map(|record| &record.windows)
                    .filter(|window| window.slot.as_deref() == Some(slot))
                    .cloned(),
            ),
            Some(value) => windows.extend(window(slot, default_minutes, value)),
        }
    }
    let plan = match update.get("planType") {
        None => previous.and_then(|record| record.plan.clone()),
        Some(value) => value
            .as_str()
            .map(str::trim)
            .filter(|plan| !plan.is_empty())
            .map(str::to_owned),
    };
    // Codex names the limit it enforced without saying which window. Unless a
    // window already reports itself full, that is the fullest one.
    let enforced = update
        .get("rateLimitReachedType")
        .and_then(Value::as_str)
        .is_some_and(|kind| !kind.is_empty());
    if enforced && !windows.iter().any(|window| window.reached) {
        let fullest = windows
            .iter()
            .map(|window| window.used_percent)
            .fold(f64::NEG_INFINITY, f64::max);
        for window in &mut windows {
            window.reached = window.used_percent >= fullest;
        }
    }
    if windows.is_empty() {
        return None;
    }
    windows.sort_by_key(|window| (window.window_minutes.unwrap_or(u64::MAX), window.id.clone()));
    Some(UsageReport {
        source: SOURCE,
        windows,
        plan,
    })
}

fn window(slot: &str, default_minutes: u64, value: &Value) -> Option<UsageWindow> {
    let used_percent = percent(value.get("usedPercent")?)?;
    let minutes = match value.get("windowDurationMins") {
        None | Some(Value::Null) => default_minutes,
        Some(minutes) => minutes.as_u64().filter(|minutes| *minutes > 0)?,
    };
    let id = window_id(minutes);
    Some(UsageWindow {
        label_key: id.clone(),
        id,
        window_minutes: Some(minutes),
        used_percent,
        resets_at: value.get("resetsAt").and_then(reset_time),
        reached: used_percent >= 100.0,
        slot: Some(slot.to_owned()),
    })
}
