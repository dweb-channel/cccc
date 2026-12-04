use super::*;
use serde_json::json;

fn row(group_id: &str, title: &str, state: &str, running: bool, count: u64) -> Value {
    json!({
        "group_id": group_id,
        "title": title,
        "state": state,
        "running": running,
        "desired_running": running,
        "runtime_status": {"running_actor_count": count, "runtime_running": running},
    })
}

#[test]
fn group_rows_report_observed_and_unobserved_lifecycle_states() {
    assert!(summary(&json!({"title":"no id"})).is_none());
    let unobserved = |state: &str| {
        json!({"group_id":"g","state":state,"desired_running":true,
        "runtime_status":{"lifecycle_state":state,"available":false}})
    };
    for (value, status, count) in [
        (
            row("g1", "a", "paused", true, 2),
            GroupStatus::Paused,
            Some(2),
        ),
        (
            row("g2", "b", "paused", false, 0),
            GroupStatus::Paused,
            Some(0),
        ),
        (
            row("g3", "c", "active", false, 0),
            GroupStatus::Offline,
            Some(0),
        ),
        (row("g4", "d", "idle", true, 1), GroupStatus::Idle, Some(1)),
        (
            row("g5", "e", "active", true, 3),
            GroupStatus::Running,
            Some(3),
        ),
        (
            row("g6", "f", "stopped", false, 0),
            GroupStatus::Stopped,
            Some(0),
        ),
        (
            row("g8", "h", "stopped", true, 1),
            GroupStatus::Stopped,
            Some(1),
        ),
        (
            row("g9", "i", "idle", false, 0),
            GroupStatus::Offline,
            Some(0),
        ),
        (
            row("g7", "empty", "active", false, 0),
            GroupStatus::Offline,
            Some(0),
        ),
        (
            row("g8", "stopped", "stopped", true, 1),
            GroupStatus::Stopped,
            Some(1),
        ),
        (unobserved("active"), GroupStatus::Unknown, None),
        (unobserved("idle"), GroupStatus::Unknown, None),
        (unobserved("paused"), GroupStatus::Paused, None),
        (unobserved("stopped"), GroupStatus::Stopped, None),
        (json!({"group_id":"g_bare"}), GroupStatus::Offline, Some(0)),
    ] {
        let group = summary(&value).expect("group summary");
        assert_eq!(group.status, status, "{value}");
        assert_eq!(
            group.state,
            value["state"].as_str().unwrap_or("active"),
            "{value}"
        );
        assert_eq!(group.running_actors, count, "{value}");
        assert_eq!(
            group.name(),
            value["title"]
                .as_str()
                .unwrap_or_else(|| value["group_id"].as_str().expect("id")),
            "{value}"
        );
    }
    assert_eq!(GroupStatus::Unknown.label(), "Unknown");
}

#[test]
fn member_reads_for_another_group_replace_instead_of_mixing() {
    let now = Instant::now();
    let one = |id: &str| Member {
        id: id.into(),
        runtime: "Codex".into(),
        role: "peer".into(),
        native: false,
        state: MemberState::Running,
        startup_generation: String::new(),
    };
    let mut list = MemberList::default();
    assert!(list.may_have_native(), "unknown members may be native");
    list.record("g1", Ok(vec![one("a")]), now);
    assert!(!list.may_have_native());
    list.record("g1", Err("slow".into()), now);
    assert_eq!(
        list.members.len(),
        1,
        "a failed read keeps the last members"
    );
    assert!(list.may_have_native(), "the members may have changed since");
    list.record("g2", Err("slow".into()), now);
    assert_eq!(list.group_id, "g2");
    assert!(list.members.is_empty(), "g1's members never show as g2's");
    assert_eq!(list.last_ok, None);
}

fn startup_member(manual: bool, generation: &str) -> Value {
    json!({
        "id": "qoder", "title": "", "runtime": "qoder", "role": "peer",
        "enabled": true, "running": true, "external_session_id": "",
        "runtime_startup_input": {"generation": generation, "manual_release": manual},
    })
}

#[test]
fn manual_and_absent_startup_evidence_select_the_member_state_immediately() {
    let mut absent = startup_member(false, "g1");
    absent
        .as_object_mut()
        .expect("actor")
        .remove("runtime_startup_input");
    for (value, state, generation) in [
        (
            startup_member(true, "g1"),
            MemberState::StartupWaiting,
            "g1",
        ),
        (absent, MemberState::Running, ""),
    ] {
        let member = member(&value).expect("startup member");
        assert_eq!(member.state, state, "{value}");
        assert_eq!(member.startup_generation, generation, "{value}");
    }
}

#[test]
fn startup_grace_follows_the_generation_even_when_switching_groups() {
    let start = Instant::now();
    for (case, switch, next, expected) in [
        ("same generation", false, "g1", MemberState::StartupWaiting),
        ("new generation", false, "g2", MemberState::Running),
        (
            "same generation after visiting another group",
            true,
            "g1",
            MemberState::StartupWaiting,
        ),
    ] {
        let mut list = MemberList::default();
        let read = |generation: &str| {
            Ok(vec![
                member(&startup_member(false, generation)).expect("startup member"),
            ])
        };
        list.record("g1", read("g1"), start);
        assert_eq!(
            list.members[0].state,
            MemberState::Running,
            "{case}: fresh wait"
        );
        if switch {
            list.record("g2", Ok(vec![]), start + std::time::Duration::from_secs(1));
            assert_eq!(list.group_id, "g2", "{case}");
        }
        list.record("g1", read(next), start + STARTUP_WAIT_SHOWN_AFTER);
        assert_eq!(list.members[0].state, expected, "{case}");
    }
}
