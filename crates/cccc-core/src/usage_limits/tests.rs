use super::*;
use crate::{GroupStore, HomeLayout};
use chrono::{Duration, TimeZone, Utc};
use serde_json::json;

fn at(seconds: i64) -> DateTime<Utc> {
    Utc.timestamp_opt(seconds, 0).single().expect("time")
}

fn group_home() -> (tempfile::TempDir, HomeLayout, String) {
    let temp = tempfile::tempdir().expect("tempdir");
    let home = HomeLayout::from_path(temp.path().join("home")).expect("home");
    let group = GroupStore::new(home.clone())
        .expect("store")
        .create("usage", "")
        .expect("group");
    (temp, home, group.group_id)
}

#[test]
fn claude_status_line_windows_are_normalized_shortest_first() {
    // Captured from Claude Code 2.1.331's status line input (`--bg` session).
    let payload = json!({
        "session_id": "s",
        "rate_limits": {
            "seven_day": {"used_percentage": 27, "resets_at": 1_796_565_600},
            "five_hour": {"used_percentage": 39, "resets_at": 1_796_055_000}
        }
    });
    let report = claude_statusline::parse(&payload).expect("report");
    assert_eq!(report.source, "claude_statusline");
    assert_eq!(report.plan, None);
    let ids = report
        .windows
        .iter()
        .map(|w| w.id.as_str())
        .collect::<Vec<_>>();
    assert_eq!(ids, ["five_hour", "seven_day"]);
    assert_eq!(report.windows[0].window_minutes, Some(300));
    assert!((report.windows[0].used_percent - 39.0).abs() < f64::EPSILON);
    assert_eq!(
        report.windows[0].resets_at.as_deref(),
        Some("2026-11-30T16:10:00Z")
    );
    assert!(!report.windows[0].reached);
    assert_eq!(status_line(&report.windows), "5h 39% \u{b7} 7d 27%");
}

#[test]
fn claude_status_line_without_limits_or_with_partial_windows_never_guesses() {
    // Before the first model response Claude sends no `rate_limits` at all.
    assert_eq!(claude_statusline::parse(&json!({"session_id":"s"})), None);
    assert_eq!(claude_statusline::parse(&json!({"rate_limits":{}})), None);
    assert_eq!(
        claude_statusline::parse(&json!({"rate_limits":{"five_hour":{"resets_at":1}}})),
        None,
        "a window without a percentage is not reported"
    );
    let partial = claude_statusline::parse(&json!({"rate_limits":{
        "five_hour": {"used_percentage": 100},
        "seven_day": {"used_percentage": "high"},
        "../escape": {"used_percentage": 3}
    }}))
    .expect("one usable window");
    assert_eq!(partial.windows.len(), 1);
    assert_eq!(partial.windows[0].id, "five_hour");
    assert_eq!(partial.windows[0].resets_at, None);
    assert!(partial.windows[0].reached, "100% is the limit reached");
}

#[test]
fn codex_rate_limit_notification_is_normalized_and_merged() {
    // Shape returned by codex-cli 0.169.1 `account/rateLimits/read` and sent
    // as `account/rateLimits/updated`.
    let first = json!({
        "limitId": "codex",
        "primary": {"usedPercent": 62, "windowDurationMins": 10080, "resetsAt": 1_796_044_009},
        "secondary": null,
        "planType": "pro",
        "rateLimitReachedType": null
    });
    let report = codex_app_server::merge(None, &first).expect("report");
    assert_eq!(report.source, "codex_app_server");
    assert_eq!(report.plan.as_deref(), Some("pro"));
    assert_eq!(report.windows.len(), 1);
    assert_eq!(report.windows[0].id, "seven_day");
    assert_eq!(report.windows[0].label_key, "seven_day");

    let previous = UsageRecord {
        v: 1,
        group_id: "g_test".into(),
        actor_id: "peer".into(),
        source: report.source.into(),
        windows: report.windows,
        plan: report.plan,
        updated_at: "2026-11-30T00:00:00Z".into(),
    };
    // A report that omits a window keeps it; one that names a new one adds it.
    let next = codex_app_server::merge(
        Some(&previous),
        &json!({"secondary": {"usedPercent": 12.5, "windowDurationMins": 300}}),
    )
    .expect("merged");
    let ids = next
        .windows
        .iter()
        .map(|w| w.id.as_str())
        .collect::<Vec<_>>();
    assert_eq!(ids, ["five_hour", "seven_day"]);
    assert_eq!(next.plan.as_deref(), Some("pro"));
    // `null` removes a window the account no longer has.
    let removed =
        codex_app_server::merge(Some(&previous), &json!({"primary": null})).map(|r| r.windows);
    assert_eq!(removed, None);
}

#[test]
fn codex_model_buckets_are_ignored_and_reached_type_marks_the_fullest_window() {
    assert_eq!(
        codex_app_server::merge(
            None,
            &json!({"limitId":"gpt-5-codex-mini","primary":{"usedPercent":99}})
        ),
        None
    );
    let enforced = codex_app_server::merge(
        None,
        &json!({
            "primary": {"usedPercent": 97, "windowDurationMins": 300},
            "secondary": {"usedPercent": 40, "windowDurationMins": 10080},
            "rateLimitReachedType": "rate_limit_reached"
        }),
    )
    .expect("report");
    let reached = enforced
        .windows
        .iter()
        .map(|w| (w.id.as_str(), w.reached))
        .collect::<Vec<_>>();
    assert_eq!(reached, [("five_hour", true), ("seven_day", false)]);
}

#[test]
fn projection_marks_windows_whose_period_ended_as_stale_not_reached() {
    let record = UsageRecord {
        v: 1,
        group_id: "g_test".into(),
        actor_id: "peer".into(),
        source: "claude_statusline".into(),
        windows: vec![
            UsageWindow {
                id: "five_hour".into(),
                label_key: "five_hour".into(),
                window_minutes: Some(300),
                used_percent: 100.0,
                resets_at: Some("2026-11-30T10:00:00Z".into()),
                reached: true,
                slot: None,
            },
            UsageWindow {
                id: "seven_day".into(),
                label_key: "seven_day".into(),
                window_minutes: Some(10_080),
                used_percent: 100.0,
                resets_at: Some("2026-12-03T10:00:00Z".into()),
                reached: true,
                slot: Some("secondary".into()),
            },
        ],
        plan: None,
        updated_at: "2026-11-30T09:00:00Z".into(),
    };
    let now = Utc
        .with_ymd_and_hms(2026, 11, 30, 11, 0, 0)
        .single()
        .expect("now");
    let value = projection(&record, now);
    assert_eq!(value["source"], "claude_statusline");
    assert_eq!(value["updated_at"], "2026-11-30T09:00:00Z");
    assert_eq!(value["windows"][0]["stale"], true);
    assert_eq!(value["windows"][0]["reached"], false);
    assert_eq!(value["windows"][1]["stale"], false);
    assert_eq!(value["windows"][1]["reached"], true);
    assert!(value["windows"][1].get("slot").is_none());
}

#[test]
fn records_are_throttled_per_actor_and_refused_for_unknown_groups() {
    let (_temp, home, group_id) = group_home();
    let report = || {
        claude_statusline::parse(&json!({"rate_limits":{"five_hour":{"used_percentage":5}}}))
            .expect("report")
    };
    let start = at(1_800_000_000);
    assert!(record(&home, &group_id, "peer", report(), start).expect("first"));
    assert!(
        !record(
            &home,
            &group_id,
            "peer",
            report(),
            start + Duration::seconds(10)
        )
        .expect("same report soon after")
    );
    let stored = read(&home, &group_id, "peer").expect("stored");
    assert_eq!(stored.updated_at, "2027-01-15T08:00:00Z");
    assert!(
        record(
            &home,
            &group_id,
            "peer",
            report(),
            start + Duration::seconds(REFRESH_INTERVAL_SECONDS)
        )
        .expect("refresh")
    );
    let changed =
        claude_statusline::parse(&json!({"rate_limits":{"five_hour":{"used_percentage":6}}}))
            .expect("changed");
    assert!(
        record(
            &home,
            &group_id,
            "peer",
            changed,
            start + Duration::seconds(61)
        )
        .expect("new")
    );
    assert_eq!(
        read(&home, &group_id, "other"),
        None,
        "records are per Actor"
    );

    assert!(record(&home, "g_missing", "peer", report(), start).is_err());
    assert!(!home.groups_dir().join("g_missing").exists());
    assert!(record(&home, "../g_x", "peer", report(), start).is_err());
}
