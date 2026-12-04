use super::*;
use cccc_contracts::DaemonRequest;
use cccc_core::{GroupStore, HomeLayout};
use serde_json::{Map, Value, json};

fn request(group_id: &str, args: Value) -> DaemonRequest {
    let mut args = args.as_object().cloned().expect("args");
    args.insert("group_id".into(), json!(group_id));
    DaemonRequest {
        v: 1,
        op: "task_list".into(),
        args,
    }
}

fn seeded() -> (tempfile::TempDir, HomeLayout, String) {
    let temp = tempfile::tempdir().expect("tempdir");
    let home = HomeLayout::from_path(temp.path().join("home")).expect("home");
    let store = GroupStore::new(home.clone()).expect("store");
    let group = store.create("tasks", "").expect("group");
    let contexts = ContextStore::new(home.clone()).expect("contexts");
    let ops =
        (1..=35)
            .map(|index| {
                json!({
            "op":"task.create",
            "title":format!("planned {index:02}"),
            "assignee":if index % 2 == 0 { Value::String("peer".into()) } else { Value::Null },
        }).as_object().cloned().expect("op")
            })
            .collect::<Vec<Map<String, Value>>>();
    contexts
        .sync(&group.group_id, &ops, None, "user", false)
        .expect("seed");
    (temp, home, group.group_id)
}

#[test]
fn task_pages_apply_filters_before_limiting_and_report_facets_and_batch_counts() {
    let (_temp, home, group_id) = seeded();
    let list = |query| run(&home, &request(&group_id, query)).expect("task list");
    let first = list(json!({"status":"planned","offset":"0","limit":"30"}));
    let second = list(json!({"status":"planned","offset":"30","limit":"30"}));
    assert_eq!(first["count"], 30);
    assert_eq!(first["total_count"], 35);
    assert_eq!(first["has_more"], true);
    assert_eq!(second["count"], 5);
    assert_eq!(second["has_more"], false);
    assert_eq!(first["facets"]["status_counts"]["planned"], 35);
    assert_eq!(first["facets"]["unassigned"], 18);
    assert_eq!(first["tasks"][0]["id"], "T035");

    let filtered = list(json!({"status":"planned","assignee":"peer","query":"planned","limit":10}));
    assert_eq!(filtered["total_count"], 17);
    assert_eq!(filtered["count"], 10);
    assert!(
        filtered["tasks"]
            .as_array()
            .expect("filtered tasks")
            .iter()
            .all(|task| task["assignee"] == "peer")
    );
    let unassigned = list(json!({"status":"planned","attention":"unassigned","limit":30}));
    assert_eq!(unassigned["total_count"], 18);

    let batch = list(
        json!({"statuses":"planned,active,done","query":"planned 01","limit":30,"include_index":true}),
    );
    for (status, count) in [("planned", 1), ("active", 0), ("done", 0)] {
        assert_eq!(batch["pages"][status]["count"], count, "{status}");
    }
    assert_eq!(batch["task_index"].as_array().expect("index").len(), 35);
    assert!(
        batch["tasks_version"]
            .as_str()
            .is_some_and(|version| version.starts_with("tasksv:"))
    );
}

#[test]
fn legacy_listing_and_single_and_batch_id_lookups_preserve_their_shapes() {
    let (_temp, home, group_id) = seeded();
    let list = |query| run(&home, &request(&group_id, query)).expect("task list");
    let listed = list(json!({}));
    assert_eq!(listed["tasks"].as_array().expect("tasks").len(), 35);
    assert!(listed.get("total_count").is_none());
    let exact = list(json!({"task_id":"T001"}));
    assert_eq!(exact["task"]["id"], "T001");
    assert_eq!(exact["delete_info"]["allowed"], true);
    assert!(exact["tasks_version"].as_str().is_some());
    let batch = list(json!({"task_ids":"T003,T001,T404"}));
    let ids = batch["tasks"]
        .as_array()
        .expect("tasks")
        .iter()
        .map(|task| task["id"].as_str().expect("id"))
        .collect::<Vec<_>>();
    assert_eq!(ids, ["T003", "T001"]);
}
