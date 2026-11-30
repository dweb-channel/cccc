use super::observe_managed_message;
use cccc_contracts::{Actor, DaemonRequest};
use cccc_core::{GroupDoc, GroupStore, HomeLayout, usage_limits};
use serde_json::{Map, Value, json};

fn fixture(actor_ids: &[&str]) -> (tempfile::TempDir, HomeLayout, GroupDoc) {
    let temp = tempfile::tempdir().expect("tempdir");
    let home = HomeLayout::from_path(temp.path().join("home")).expect("home");
    home.initialize().expect("initialize");
    let store = GroupStore::new(home.clone()).expect("store");
    let mut group = store.create("usage", "").expect("group");
    for id in actor_ids {
        group.actors.push(Actor::new(*id));
    }
    store.save(&group).expect("save");
    (temp, home, group)
}

fn listed(home: &HomeLayout, group: &GroupDoc) -> Vec<Value> {
    let request = DaemonRequest {
        v: 1,
        op: "actor_list".into(),
        args: Map::new(),
    };
    super::super::actor_listing::list(home, group, &request).expect("actor_list")
}

#[test]
fn codex_rate_limit_notifications_reach_actor_list_for_that_actor_only() {
    let (_temp, home, group) = fixture(&["codex-1", "other"]);
    let notification = json!({
        "method": "account/rateLimits/updated",
        "params": {"rateLimits": {
            "limitId": "codex",
            "primary": {"usedPercent": 62, "windowDurationMins": 10080, "resetsAt": 4_102_444_800_i64},
            "secondary": null,
            "planType": "pro"
        }}
    });
    assert!(observe_managed_message(
        &home,
        &group.group_id,
        "codex-1",
        &notification
    ));
    assert!(!observe_managed_message(
        &home,
        &group.group_id,
        "codex-1",
        &json!({"method":"turn/completed","params":{}})
    ));

    let actors = listed(&home, &group);
    let usage = &actors[0]["usage_limits"];
    assert_eq!(usage["source"], "codex_app_server");
    assert_eq!(usage["plan"], "pro");
    assert_eq!(usage["windows"][0]["id"], "seven_day");
    assert_eq!(usage["windows"][0]["label_key"], "seven_day");
    assert_eq!(usage["windows"][0]["used_percent"], 62.0);
    assert_eq!(usage["windows"][0]["resets_at"], "2100-01-01T00:00:00Z");
    assert_eq!(usage["windows"][0]["reached"], false);
    assert_eq!(usage["windows"][0]["stale"], false);
    assert!(usage["updated_at"].is_string());
    // A member whose runtime never reported has no usage, not a guess.
    assert!(
        actors[1]
            .as_object()
            .expect("row")
            .contains_key("usage_limits")
    );
    assert_eq!(actors[1]["usage_limits"], Value::Null);
}

#[test]
fn a_model_bucket_notification_is_consumed_without_recording() {
    let (_temp, home, group) = fixture(&["codex-1"]);
    let bucket = json!({
        "method": "account/rateLimits/updated",
        "params": {"rateLimits": {"limitId": "codex-mini", "primary": {"usedPercent": 99}}}
    });
    assert!(observe_managed_message(
        &home,
        &group.group_id,
        "codex-1",
        &bucket
    ));
    assert_eq!(usage_limits::read(&home, &group.group_id, "codex-1"), None);
}

#[cfg(unix)]
#[test]
fn a_new_usage_report_publishes_actor_activity_without_a_state_change() {
    use cccc_contracts::RunnerKind;
    use cccc_core::ledger;
    use std::collections::BTreeMap;

    let (temp, home, mut group) = fixture(&[]);
    let store = GroupStore::new(home.clone()).expect("store");
    let mut actor = Actor::new("peer");
    actor.runner = RunnerKind::Pty;
    group.actors.push(actor);
    store.save(&group).expect("save");
    cccc_runtime::start(cccc_runtime::LaunchSpec {
        group_id: group.group_id.clone(),
        actor_id: "peer".into(),
        runner: RunnerKind::Pty,
        command: vec!["sh".into(), "-c".into(), "sleep 5".into()],
        cwd: temp.path().into(),
        env: BTreeMap::new(),
        cols: 80,
        rows: 24,
    })
    .expect("runtime");
    let mut publisher = super::super::actor_activity::Publisher::default();
    publisher.tick(&home).expect("initial tick");
    publisher.tick(&home).expect("unchanged tick");
    let report = usage_limits::claude_statusline::parse(
        &json!({"rate_limits":{"five_hour":{"used_percentage":100}}}),
    )
    .expect("report");
    usage_limits::record_now(&home, &group.group_id, "peer", report).expect("record");
    publisher.tick(&home).expect("usage tick");
    publisher.tick(&home).expect("stable tick");
    let _ = cccc_runtime::stop(&group.group_id, "peer");

    let events = ledger::read_all(&store.ledger_path(&group.group_id).expect("ledger"))
        .expect("events")
        .into_iter()
        .filter(|event| event.kind == "actor.activity")
        .collect::<Vec<_>>();
    assert_eq!(
        events.len(),
        2,
        "one initial snapshot, one for the new report"
    );
    assert_eq!(events[0].data["actors"][0]["usage_limits"], Value::Null);
    let usage = &events[1].data["actors"][0]["usage_limits"];
    assert_eq!(usage["source"], "claude_statusline");
    assert_eq!(usage["windows"][0]["reached"], true);
}
