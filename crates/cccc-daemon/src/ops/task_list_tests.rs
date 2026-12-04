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

#[test]
fn attention_facets_and_filters_ignore_completed_history() {
    let tasks = [
        json!({"id":"T001","status":"active","blocked_by":["T000"]}),
        json!({"id":"T002","status":"done","blocked_by":["T000"]}),
    ]
    .map(|value| value.as_object().cloned().expect("task"));

    let facets = super::task_list_query::facets(&tasks);

    assert_eq!(facets["blocked"], 1);
    assert!(super::task_list_query::matches_task(
        &tasks[0],
        None,
        Some("blocked"),
        "",
        ""
    ));
    assert!(!super::task_list_query::matches_task(
        &tasks[1],
        None,
        Some("blocked"),
        "",
        ""
    ));
}

#[test]
fn completed_dependencies_stop_blocking_every_task_list_shape_without_rewriting_links() {
    let temp = tempfile::tempdir().expect("home");
    let home = HomeLayout::from_path(temp.path().join("home")).expect("home");
    let groups = GroupStore::new(home.clone()).expect("groups");
    let group = groups.create("dependency state", "").expect("group");
    let contexts = ContextStore::new(home.clone()).expect("contexts");
    let ops = [
        json!({"op":"task.create","title":"prerequisite"}),
        json!({"op":"task.create","title":"dependent","blocked_by":["T001"],"open_blocked_by":[]}),
    ]
    .map(|op| op.as_object().expect("op").clone());
    contexts
        .sync(&group.group_id, &ops, None, "user", false)
        .expect("create");
    let first = run(
        &home,
        &request(&group.group_id, json!({"attention":"blocked","limit":10})),
    )
    .expect("blocked");
    assert_eq!(first["total_count"], 1);
    assert_eq!(first["tasks"][0]["open_blocked_by"], json!(["T001"]));
    let finish = [json!({"op":"task.move","task_id":"T001","status":"done"})
        .as_object()
        .expect("move")
        .clone()];
    contexts
        .sync(&group.group_id, &finish, None, "user", false)
        .expect("finish blocker");
    let stored = contexts.load(&group.group_id).expect("stored");
    let version = contexts.tasks_version(&stored);
    for args in [
        json!({"attention":"blocked","limit":10}),
        json!({"attention":"blocked","statuses":"planned,active","limit":10}),
    ] {
        let result = run(&home, &request(&group.group_id, args)).expect("filtered");
        assert_eq!(result["facets"]["blocked"], 0);
        if let Some(pages) = result.get("pages") {
            assert_eq!(pages["planned"]["total_count"], 0);
            assert_eq!(pages["active"]["total_count"], 0);
        } else {
            assert_eq!(result["total_count"], 0);
        }
    }
    for args in [
        json!({"task_id":"T002"}),
        json!({"task_ids":"T002"}),
        json!({"limit":10}),
    ] {
        let result = run(&home, &request(&group.group_id, args)).expect("task read");
        let task = if let Some(task) = result.get("task") {
            task
        } else {
            result["tasks"]
                .as_array()
                .expect("tasks")
                .iter()
                .find(|task| task["id"] == "T002")
                .expect("dependent")
        };
        assert_eq!(task["blocked_by"], json!(["T001"]));
        assert_eq!(task["open_blocked_by"], json!([]));
        assert_eq!(result["tasks_version"], version);
    }
    let after = contexts
        .load(&group.group_id)
        .expect("read unchanged store");
    assert_eq!(after.tasks, stored.tasks);
    assert!(
        after
            .tasks
            .iter()
            .all(|task| !task.contains_key("open_blocked_by"))
    );
}
