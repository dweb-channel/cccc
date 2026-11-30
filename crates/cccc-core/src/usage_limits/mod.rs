//! Subscription usage limits an Actor's runtime reported for its account.
//!
//! Each provider turns its own report into the same normalized windows, so a
//! reader never needs to know which runtime produced them. Records are kept
//! per Actor under `groups/<group_id>/state/usage_limits/`, written by
//! whichever process observed the report (the daemon, a session owner, or the
//! `cccc runtime usage-statusline` command Claude runs) and read by the daemon's
//! Actor projections. Nothing here is estimated: a runtime without a provider,
//! or one that has not reported yet, simply has no record.

pub mod claude_statusline;
pub mod codex_app_server;
mod store;
#[cfg(test)]
mod tests;

use chrono::{DateTime, SecondsFormat, TimeZone, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

pub use store::{read, record, record_now, record_path};

/// A report must stay unchanged this long before an identical one is written
/// again only to refresh its observation time.
pub const REFRESH_INTERVAL_SECONDS: i64 = 60;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct UsageWindow {
    /// Stable identifier: `five_hour`, `seven_day`, `thirty_day`, or
    /// `window_<minutes>m` for another length.
    pub id: String,
    /// The label a client looks up; equal to `id` for the known windows.
    pub label_key: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub window_minutes: Option<u64>,
    pub used_percent: f64,
    /// RFC 3339 UTC.
    #[serde(default)]
    pub resets_at: Option<String>,
    pub reached: bool,
    /// The provider's own position for this window, so a partial report can
    /// replace exactly the window it names. Not part of any projection.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub slot: Option<String>,
}

/// One normalized report, before it is bound to an Actor.
#[derive(Debug, Clone, PartialEq)]
pub struct UsageReport {
    pub source: &'static str,
    pub windows: Vec<UsageWindow>,
    pub plan: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct UsageRecord {
    pub v: u32,
    pub group_id: String,
    pub actor_id: String,
    pub source: String,
    pub windows: Vec<UsageWindow>,
    #[serde(default)]
    pub plan: Option<String>,
    /// When the runtime last reported these values (RFC 3339 UTC).
    pub updated_at: String,
}

/// The window a known length belongs to.
#[must_use]
pub fn window_id(minutes: u64) -> String {
    match minutes {
        300 => "five_hour".into(),
        10_080 => "seven_day".into(),
        43_200 => "thirty_day".into(),
        other => format!("window_{other}m"),
    }
}

#[must_use]
pub fn window_minutes(id: &str) -> Option<u64> {
    match id {
        "five_hour" => Some(300),
        "seven_day" => Some(10_080),
        "thirty_day" => Some(43_200),
        _ => None,
    }
}

/// A finite percentage, never negative. Values above 100 are kept: a
/// provider can report usage past its limit.
pub(crate) fn percent(value: &Value) -> Option<f64> {
    let number = value.as_f64()?;
    number.is_finite().then(|| number.max(0.0))
}

/// Epoch seconds (or an RFC 3339 string) as RFC 3339 UTC.
pub(crate) fn reset_time(value: &Value) -> Option<String> {
    let at = if let Some(seconds) = value.as_i64() {
        Utc.timestamp_opt(seconds, 0).single()?
    } else if let Some(seconds) = value.as_f64().filter(|seconds| seconds.is_finite()) {
        // A reset time is whole seconds; the fraction is dropped.
        Utc.timestamp_opt(seconds.trunc() as i64, 0).single()?
    } else {
        DateTime::parse_from_rfc3339(value.as_str()?)
            .ok()?
            .with_timezone(&Utc)
    };
    (at.timestamp() > 0).then(|| at.to_rfc3339_opts(SecondsFormat::Secs, true))
}

fn parse_time(value: &str) -> Option<DateTime<Utc>> {
    DateTime::parse_from_rfc3339(value)
        .ok()
        .map(|time| time.with_timezone(&Utc))
}

/// The record as clients read it. A window whose reset time has passed is
/// marked `stale`: the reported usage belonged to a period that has ended, so
/// it no longer counts as reached. The current usage is not guessed.
#[must_use]
pub fn projection(record: &UsageRecord, now: DateTime<Utc>) -> Value {
    let windows = record
        .windows
        .iter()
        .map(|window| {
            let stale = window
                .resets_at
                .as_deref()
                .and_then(parse_time)
                .is_some_and(|reset| reset <= now);
            json!({
                "id": window.id,
                "label_key": window.label_key,
                "window_minutes": window.window_minutes,
                "used_percent": window.used_percent,
                "resets_at": window.resets_at,
                "reached": window.reached && !stale,
                "stale": stale,
            })
        })
        .collect::<Vec<_>>();
    json!({
        "windows": windows,
        "plan": record.plan,
        "source": record.source,
        "updated_at": record.updated_at,
    })
}

/// A short line for a terminal status bar, such as `5h 39% · 7d 27%`.
#[must_use]
pub fn status_line(windows: &[UsageWindow]) -> String {
    windows
        .iter()
        .map(|window| {
            let label = match window.window_minutes {
                Some(minutes) if minutes % 1_440 == 0 => format!("{}d", minutes / 1_440),
                Some(minutes) if minutes % 60 == 0 => format!("{}h", minutes / 60),
                Some(minutes) => format!("{minutes}m"),
                None => window.id.clone(),
            };
            format!("{label} {:.0}%", window.used_percent)
        })
        .collect::<Vec<_>>()
        .join(" \u{b7} ")
}
