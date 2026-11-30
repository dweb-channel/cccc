use super::{Owner, handle};
use cccc_core::{GroupStore, HomeLayout, usage_limits};

fn fixture() -> (tempfile::TempDir, HomeLayout, String) {
    let temp = tempfile::tempdir().expect("tempdir");
    let home = HomeLayout::from_path(temp.path().join("home")).expect("home");
    let group = GroupStore::new(home.clone())
        .expect("store")
        .create("usage", "")
        .expect("group");
    (temp, home, group.group_id)
}

#[test]
fn status_line_input_is_recorded_for_its_own_actor_only() {
    let (_temp, home, group_id) = fixture();
    let owner = Owner::new(home.clone(), &group_id, "claude-1");
    let input = br#"{"session_id":"s","rate_limits":{
        "five_hour":{"used_percentage":39,"resets_at":1796055000},
        "seven_day":{"used_percentage":27,"resets_at":1796565600}}}"#;
    let line = handle(Some(&owner), input);
    assert_eq!(line, "5h 39% \u{b7} 7d 27%");

    let record = usage_limits::read(&home, &group_id, "claude-1").expect("recorded");
    assert_eq!(record.source, "claude_statusline");
    assert_eq!(record.actor_id, "claude-1");
    assert_eq!(record.windows.len(), 2);
    assert_eq!(usage_limits::read(&home, &group_id, "peer"), None);
}

#[test]
fn malformed_or_limitless_input_records_nothing_and_prints_an_empty_line() {
    let (_temp, home, group_id) = fixture();
    let owner = Owner::new(home.clone(), &group_id, "claude-1");
    for input in [
        &b"not json"[..],
        br#"{"session_id":"s"}"#,
        br#"{"rate_limits":{"five_hour":{"used_percentage":"lots"}}}"#,
        b"",
    ] {
        assert_eq!(handle(Some(&owner), input), "");
    }
    assert_eq!(usage_limits::read(&home, &group_id, "claude-1"), None);
    // Without an owner the line is still printed, and nothing is written.
    let line = handle(
        None,
        br#"{"rate_limits":{"five_hour":{"used_percentage":1}}}"#,
    );
    assert_eq!(line, "5h 1%");
}

#[cfg(unix)]
#[test]
fn the_users_own_status_line_is_shown_with_the_same_input() {
    let output = super::forward("read line; printf 'mine:%s' \"$line\"", b"payload\n");
    assert_eq!(output.as_deref(), Some("mine:payload"));
    assert_eq!(super::forward("exit 3", b""), None);
}
