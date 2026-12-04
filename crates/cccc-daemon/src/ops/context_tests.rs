use super::context::sync;
use cccc_contracts::DaemonRequest;
use cccc_core::context::ContextStore;
use cccc_core::{GroupStore, HomeLayout};
use serde_json::{Value, json};

fn seeded() -> (tempfile::TempDir, HomeLayout, String) {
    let temp = tempfile::tempdir().expect("tempdir");
    let home = HomeLayout::from_path(temp.path().join("home")).expect("home");
    let store = GroupStore::new(home.clone()).expect("store");
    let mut group = store.create("holders", "").expect("group");
    group.actors.push(cccc_contracts::Actor::new("foreman-1"));
    group.actors.push(cccc_contracts::Actor::new("peer-1"));
    store.save(&group).expect("save group");
    (temp, home, group.group_id)
}

fn sync_request(group_id: &str, ops: Value, by: &str) -> DaemonRequest {
    DaemonRequest {
        v: 1,
        op: "context_sync".into(),
        args: json!({"group_id":group_id,"ops":ops,"by":by})
            .as_object()
            .cloned()
            .expect("args"),
    }
}

fn create_op(extra: Value) -> Value {
    let mut op = json!({"op":"task.create","title":"holder test"});
    if let Some(fields) = extra.as_object() {
        for (key, value) in fields {
            op[key] = value.clone();
        }
    }
    op
}

#[test]
fn task_create_validates_holders_against_the_same_group_roster() {
    let (_temp, home, group_id) = seeded();
    let create = |fields| {
        sync(
            &home,
            &sync_request(&group_id, json!([create_op(fields)]), "user"),
        )
    };

    for assignee in [json!("peer-1"), json!("user"), Value::Null, json!("")] {
        let result = create(json!({"assignee":assignee}));
        assert!(result.is_ok(), "assignee {assignee}: {result:?}");
    }

    let refused = |fields: Value| {
        let error = create(fields.clone()).expect_err("invalid task holder");
        assert_eq!(error.code, "invalid_args", "{fields}");
        error.message
    };
    let unknown = refused(json!({"assignee":"not-a-member"}));
    assert!(!unknown.contains("not-a-member"), "{unknown}");
    for valid in ["foreman-1", "peer-1", "user"] {
        assert!(unknown.contains(valid), "{unknown}");
    }
    refused(json!({"handoff_to":"ghost"}));
    let numeric = refused(json!({"assignee":42}));
    assert!(
        numeric.contains("valid: foreman-1, peer-1, user"),
        "{numeric}"
    );
}

fn seed_legacy_task(home: &HomeLayout, group_id: &str) -> String {
    // A legacy ledger may already hold assignees nobody validates; writes happened
    // before the rule. Seed one through the core store, which carries no membership rule.
    let contexts = ContextStore::new(home.clone()).expect("contexts");
    let ops = vec![
        json!({"op":"task.create","title":"legacy","assignee":"gone-member"})
            .as_object()
            .cloned()
            .expect("op"),
    ];
    let result = contexts
        .sync(group_id, &ops, None, "user", false)
        .expect("seed legacy");
    result.context.tasks[0]["id"]
        .as_str()
        .expect("id")
        .to_owned()
}

#[test]
fn legacy_holder_can_be_roundtripped_or_corrected_but_not_replaced_by_another_unknown_member() {
    let (_temp, home, group_id) = seeded();
    let task_id = seed_legacy_task(&home, &group_id);
    let update = |fields: Value| {
        let mut op = json!({"op":"task.update","task_id":task_id});
        op.as_object_mut()
            .expect("task operation")
            .extend(fields.as_object().expect("fields").clone());
        sync(&home, &sync_request(&group_id, json!([op]), "user"))
    };

    update(json!({"title":"renamed","assignee":"gone-member"})).expect("round-trip legacy holder");
    let error = update(json!({"assignee":"other-ghost"})).expect_err("new unknown holder");
    assert_eq!(error.code, "invalid_args");
    for assignee in ["", "peer-1"] {
        let result = update(json!({"assignee":assignee}));
        assert!(
            result.is_ok(),
            "correcting legacy holder to {assignee:?}: {result:?}"
        );
    }
}

#[test]
fn replayed_create_returns_original_despite_retired_holder() {
    let (_temp, home, group_id) = seeded();
    sync(
        &home,
        &sync_request(
            &group_id,
            json!([create_op(
                json!({"assignee":"peer-1","client_request_id":" req-1 "})
            )]),
            "user",
        ),
    )
    .expect("first create");
    let contexts = ContextStore::new(home.clone()).expect("contexts");
    let original_id = contexts
        .load(&group_id)
        .expect("load")
        .tasks
        .iter()
        .find(|task| task.get("client_request_id").and_then(Value::as_str) == Some("req-1"))
        .and_then(|task| task.get("id").and_then(Value::as_str))
        .expect("original task")
        .to_owned();
    // The member retires; the replay writes nothing and must stay valid.
    let store = GroupStore::new(home.clone()).expect("store");
    let mut group = store.load(&group_id).expect("group");
    group.actors.retain(|actor| actor.id != "peer-1");
    store.save(&group).expect("save");
    sync(
        &home,
        &sync_request(
            &group_id,
            json!([create_op(
                json!({"assignee":"peer-1","client_request_id":" req-1 "})
            )]),
            "user",
        ),
    )
    .expect("replay must succeed even though the assignee retired");
    let after = contexts.load(&group_id).expect("load");
    let matching = after
        .tasks
        .iter()
        .filter(|task| task.get("client_request_id").and_then(Value::as_str) == Some("req-1"))
        .count();
    assert_eq!(matching, 1, "replay must not write a second task");
    let still = after
        .tasks
        .iter()
        .find(|task| task.get("id").and_then(Value::as_str) == Some(original_id.as_str()));
    assert!(still.is_some(), "original task survives");
}

#[test]
fn peer_rules_are_unchanged() {
    let (_temp, home, group_id) = seeded();
    // A peer may still not create a task assigned to somebody else, and the
    // permission error must win over the membership error.
    let error = sync(
        &home,
        &sync_request(
            &group_id,
            json!([create_op(json!({"assignee":"foreman-1"}))]),
            "peer-1",
        ),
    )
    .expect_err("peer assigning to another member must fail");
    assert_eq!(error.code, "permission_denied");
    // A peer assigning to itself passes both rules.
    let result = sync(
        &home,
        &sync_request(
            &group_id,
            json!([create_op(json!({"assignee":"peer-1"}))]),
            "peer-1",
        ),
    );
    assert!(result.is_ok(), "peer self-assignment must pass: {result:?}");
}
