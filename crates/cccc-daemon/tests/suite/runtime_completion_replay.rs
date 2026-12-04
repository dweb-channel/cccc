use cccc_core::{HomeLayout, inbox};
use serde_json::{Value, json};

use super::runtime_completion::{call, completion_args, next_turn, setup};

#[test]
fn replay_of_a_does_not_modify_newer_active_turn_b_or_its_cursor() {
    let temp = tempfile::tempdir().expect("tempdir");
    let home = HomeLayout::from_path(temp.path().join("home")).expect("home");
    let group_id = setup(&home);
    let turn_a = next_turn(&home, &group_id);
    let args_a = completion_args(&group_id, &turn_a, "delivery-a");
    call(&home, "runtime_complete_turn", args_a.clone());
    call(
        &home,
        "send",
        json!({"group_id":group_id,"by":"user","to":["web1"],"text":"turn b","message_mode":"send"}),
    );
    let turn_b = next_turn(&home, &group_id);
    let state_before = runtime(&home, &group_id);
    let cursor_before = cursor(&home, &group_id);

    let replay = call(&home, "runtime_complete_turn", args_a);

    assert_eq!(replay.result["delivery_id"], "delivery-a");
    assert_eq!(runtime(&home, &group_id), state_before);
    assert_eq!(
        runtime(&home, &group_id)["active_turn_id"],
        turn_b["turn_id"]
    );
    assert_eq!(cursor(&home, &group_id), cursor_before);
}

fn runtime(home: &HomeLayout, group_id: &str) -> Value {
    call(
        home,
        "headless_status",
        json!({"group_id":group_id,"actor_id":"web1"}),
    )
    .result["state"]
        .clone()
}

fn cursor(home: &HomeLayout, group_id: &str) -> Option<String> {
    inbox::cursor(home, group_id, "web1").expect("cursor")
}
