//! Claude Code passes its subscription limits to a configured status line
//! command (Claude Code 2.1.80 and later), as
//! `rate_limits.<window>.{used_percentage, resets_at}` with `resets_at` in epoch
//! seconds. The object is absent until the session's first model response.

use super::{UsageReport, UsageWindow, percent, reset_time, window_minutes};
use serde_json::Value;

pub const SOURCE: &str = "claude_statusline";

/// The status line input's limits, or `None` when it carries none. A window
/// without a usable percentage is left out rather than guessed.
#[must_use]
pub fn parse(payload: &Value) -> Option<UsageReport> {
    let limits = payload.get("rate_limits")?.as_object()?;
    let mut windows = limits
        .iter()
        .filter_map(|(id, value)| window(id, value))
        .collect::<Vec<_>>();
    if windows.is_empty() {
        return None;
    }
    // Shortest window first, so the five-hour limit leads.
    windows.sort_by_key(|window| (window.window_minutes.unwrap_or(u64::MAX), window.id.clone()));
    Some(UsageReport {
        source: SOURCE,
        windows,
        plan: None,
    })
}

fn window(id: &str, value: &Value) -> Option<UsageWindow> {
    let valid_id = !id.is_empty()
        && id.len() <= 64
        && id
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'_');
    if !valid_id {
        return None;
    }
    let used_percent = percent(value.get("used_percentage")?)?;
    Some(UsageWindow {
        id: id.to_owned(),
        label_key: id.to_owned(),
        window_minutes: window_minutes(id),
        used_percent,
        resets_at: value.get("resets_at").and_then(reset_time),
        reached: used_percent >= 100.0,
        slot: None,
    })
}
