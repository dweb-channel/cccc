use super::{Owner, cells, drain, parse_exec_pragma, shutdown, spawn_cell, validate_source};
use cccc_client::DaemonClient;
use cccc_core::HomeLayout;
use std::time::Duration;

static CODE_CELL_TEST_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

#[test]
fn recovery_advice_checks_prior_effects_before_repeating_a_cell() {
    use std::time::Instant;

    let failed = super::format_response(
        "failed",
        "fixture",
        super::OutputBuffer::new(100),
        Instant::now(),
        "fixture error",
    );
    let advice = failed["recommended_action"].as_str().expect("advice");
    assert!(advice.contains("error_text"));
    assert!(advice.contains("changed state"));
    assert!(advice.contains("before repeating"));
    assert!(!advice.contains("rerun"));

    for status in ["completed", "terminated"] {
        let mut buffer = super::OutputBuffer::new(1);
        buffer.push(serde_json::json!({"type":"text","text":"12345"}));
        let result = super::format_response(status, "fixture", buffer, Instant::now(), "");
        assert_eq!(result["output_truncated"], true, "{status}");
        let advice = result["recommended_action"].as_str().expect("advice");
        assert!(advice.contains("before repeating"), "{status}");
        assert!(advice.contains("read-only"), "{status}");
        assert!(!advice.contains("cell finished"), "{status}");
    }

    let terminated = super::format_response(
        "terminated",
        "fixture",
        super::OutputBuffer::new(100),
        Instant::now(),
        "",
    );
    assert_eq!(terminated["output_truncated"], false);
    let advice = terminated["recommended_action"].as_str().expect("advice");
    assert!(advice.contains("may already have taken effect"));
    assert!(advice.contains("before repeating"));

    let missing = super::missing_response("fixture");
    let advice = missing["recommended_action"].as_str().expect("advice");
    assert!(advice.contains("may already have taken effect"));
    assert!(advice.contains("before repeating"));

    let running = super::format_response(
        "running",
        "fixture",
        super::OutputBuffer::new(100),
        Instant::now(),
        "",
    );
    assert!(
        running["recommended_action"]
            .as_str()
            .expect("running advice")
            .contains("cccc_code_wait")
    );
}

#[test]
fn original_document_resources_bypass_js_and_the_text_budget() {
    use serde_json::json;
    for (mime, suffix) in [
        ("application/pdf", "pdf"),
        (crate::file_read::PPTX_MIME, "pptx"),
    ] {
        let document = json!({"type":"resource","resource":{
            "uri":format!("cccc-file:///fixture.{suffix}"),"mimeType":mime,"blob":"ZG9jdW1lbnQtYnl0ZXM="
        }});
        let mut output = super::OutputBuffer::new(1);
        output.push(json!({"type":"text","text":"1234"}));
        let metadata = super::capture_nested_result(
            &mut output,
            json!({
                "content":[document.clone()],"structuredContent":{"mime_type":mime}
            }),
        )
        .expect("document handoff despite exhausted text budget");
        assert_eq!(metadata["mime_type"], mime);
        assert!(!metadata.to_string().contains("ZG9jdW1lbnQtYnl0ZXM="));
        let envelope = super::tool_result(super::format_response(
            "completed",
            "fixture",
            output,
            std::time::Instant::now(),
            "",
        ));
        assert_eq!(envelope["content"][1], document);
        assert!(
            !envelope["structuredContent"]
                .to_string()
                .contains("ZG9jdW1lbnQtYnl0ZXM=")
        );
        assert!(
            !envelope["content"][0]["text"]
                .as_str()
                .expect("text")
                .contains("ZG9jdW1lbnQtYnl0ZXM=")
        );
    }
}

#[test]
fn pragma_and_source_guards_match_public_contract() {
    let (source, pragma) = parse_exec_pragma(
        "// @exec: {\"yield-time_ms\": 25, \"max_output_tokens\": 99}\ntext('ok')",
    )
    .expect("pragma");
    assert_eq!(source, "text('ok')");
    assert_eq!(pragma["yield-time_ms"], 25);
    assert!(validate_source("const important = 1").is_ok());
    assert!(validate_source(&"x".repeat(super::MAX_SOURCE_CHARS + 1)).is_err());
}

#[tokio::test]
async fn shared_runtime_is_sandboxed_and_persists_actor_store() {
    let _guard = CODE_CELL_TEST_LOCK.lock().await;
    if !node_available().await {
        return;
    }
    let temp = tempfile::tempdir().expect("temp dir");
    let home = HomeLayout::from_path(temp.path().join("home")).expect("home");
    let client = DaemonClient::new(home.clone());
    let owner = Owner {
        binding: None,
        generation: String::new(),
        home: home.root().to_path_buf(),
        group_id: "g_test".into(),
        actor_id: "peer1".into(),
    };
    let (first_id, first) = spawn_cell(
        temp.path(),
        owner.clone(),
        r#"text([typeof process, typeof require, typeof fetch].join(",")); store("answer", {value: 42});"#,
        Vec::new(),
        5_000,
    )
    .await
    .expect("first cell");
    cells().lock().await.insert(first_id.clone(), first.clone());
    let first_result = drain(&home, &client, &first_id, first, 5_000, 10_000)
        .await
        .expect("first result");
    assert_eq!(first_result["status"], "completed");
    assert_eq!(first_result["output"], "undefined,undefined,undefined");

    let (second_id, second) = spawn_cell(
        temp.path(),
        owner,
        r#"text(JSON.stringify(load("answer")));"#,
        Vec::new(),
        5_000,
    )
    .await
    .expect("second cell");
    cells()
        .lock()
        .await
        .insert(second_id.clone(), second.clone());
    let second_result = drain(&home, &client, &second_id, second, 5_000, 10_000)
        .await
        .expect("second result");
    assert_eq!(second_result["status"], "completed");
    assert_eq!(second_result["output"], r#"{"value":42}"#);
}

#[tokio::test]
async fn shutdown_terminates_running_cells_for_the_home() {
    let _guard = CODE_CELL_TEST_LOCK.lock().await;
    if !node_available().await {
        return;
    }
    let temp = tempfile::tempdir().expect("temp dir");
    let home = HomeLayout::from_path(temp.path().join("home")).expect("home");
    let owner = Owner {
        binding: None,
        generation: String::new(),
        home: home.root().to_path_buf(),
        group_id: "g_shutdown".into(),
        actor_id: "peer1".into(),
    };
    let (cell_id, cell) = spawn_cell(
        temp.path(),
        owner,
        "await new Promise((resolve) => setTimeout(resolve, 60_000));",
        Vec::new(),
        5_000,
    )
    .await
    .expect("running cell");
    cells().lock().await.insert(cell_id.clone(), cell.clone());

    shutdown(&home).await;

    assert!(!cells().lock().await.contains_key(&cell_id));
    assert!(
        cell.process
            .lock()
            .await
            .try_wait()
            .expect("child status")
            .is_some()
    );
}

async fn node_available() -> bool {
    tokio::process::Command::new("node")
        .arg("--version")
        .output()
        .await
        .is_ok()
}

#[tokio::test]
async fn nested_management_preserves_target_and_authenticated_caller() {
    if crate::lib_tests::isolate_embedded_daemon_test(concat!(
        module_path!(),
        "::",
        "nested_management_preserves_target_and_authenticated_caller"
    )) {
        return;
    }
    use cccc_contracts::{Actor, ActorRuntime, DaemonRequest};
    use cccc_core::GroupStore;
    use serde_json::json;

    let temp = tempfile::tempdir().expect("temp");
    let home = HomeLayout::from_path(temp.path().join("home")).expect("home");
    let store = GroupStore::new(home.clone()).expect("store");
    let mut group = store.create("nested management", "").expect("group");
    for id in ["alpha", "beta"] {
        let mut actor = Actor::new(id);
        actor.runtime = ActorRuntime::WebModel;
        actor.enabled = true;
        cccc_core::actors::add(&mut group, actor).expect("actor");
    }
    store.save(&group).expect("save");
    let owner = Owner {
        home: home.root().into(),
        group_id: group.group_id.clone(),
        actor_id: "alpha".into(),
        generation: group.actors[0].generation.clone(),
        binding: None,
    };
    let daemon_home = home.clone();
    let daemon = tokio::spawn(async move { cccc_daemon::run(daemon_home).await });
    let client = DaemonClient::new(home.clone());
    tokio::time::timeout(Duration::from_secs(5), async {
        while client
            .call(&DaemonRequest {
                v: 1,
                op: "ping".into(),
                args: Default::default(),
            })
            .await
            .is_err()
        {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .expect("daemon ready");

    let result = super::call_nested(&home, &client, &owner, "cccc_capability_use", Some(&json!({
        "tool_name":"cccc_actor", "tool_arguments":{"action":"stop", "actor_id":"beta", "by":"user"}
    }))).await;
    let saved = store.load(&group.group_id).expect("saved actors");
    // Also ensure nested arguments cannot elevate a peer to user authority.
    let peer = Owner {
        actor_id: "beta".into(),
        generation: group.actors[1].generation.clone(),
        ..owner
    };
    let denied = super::call_nested(&home, &client, &peer, "cccc_capability_use", Some(&json!({
        "tool_name":"cccc_actor", "tool_arguments":{"action":"stop", "actor_id":"alpha", "by":"user"}
    }))).await;
    daemon.abort();
    let _ = daemon.await;
    result.expect("foreman may stop peer");
    assert!(saved.actors[0].enabled, "caller alpha must remain enabled");
    assert!(
        !saved.actors[1].enabled,
        "explicit target beta must be stopped"
    );
    assert!(
        denied.is_err(),
        "peer cannot impersonate user in nested calls"
    );
}

#[tokio::test]
async fn dots_nested_owner_keeps_task_identity_and_rejects_late_work() {
    if crate::lib_tests::isolate_embedded_daemon_test(concat!(
        module_path!(),
        "::",
        "dots_nested_owner_keeps_task_identity_and_rejects_late_work"
    )) {
        return;
    }
    use cccc_contracts::{Actor, ActorRuntime, DaemonRequest, GroupState};
    use cccc_core::{GroupStore, web_model_connectors as bindings};
    use serde_json::json;
    let temp = tempfile::tempdir().expect("fixture");
    let home = HomeLayout::from_path(temp.path().join("home")).expect("home");
    let store = GroupStore::new(home.clone()).expect("store");
    let mut group = store.create("Dots nested", "").expect("group");
    let mut actor = Actor::new("dots");
    actor.runtime = ActorRuntime::ChatgptDots;
    actor.enabled = true;
    cccc_core::actors::add(&mut group, actor).expect("actor");
    store.save(&group).expect("save");
    let configured = bindings::configure(&home).expect("configure");
    let id = configured["connector"]["connector_id"]
        .as_str()
        .expect("id");
    let bound = bindings::bind_dots(
        &home,
        id,
        &group.group_id,
        "dots",
        &group.actors[0].generation,
    )
    .expect("bind");
    let daemon_home = home.clone();
    let daemon = tokio::spawn(async move { cccc_daemon::run(daemon_home).await });
    let client = DaemonClient::new(home.clone());
    tokio::time::timeout(Duration::from_secs(5), async {
        while client
            .call(&DaemonRequest {
                v: 1,
                op: "ping".into(),
                args: Default::default(),
            })
            .await
            .is_err()
        {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("daemon ready");
    store
        .mutate(&group.group_id, |group| {
            group.running = true;
            group.state = GroupState::Active;
            group.extra.insert(
                "runtime_states".into(),
                json!({"dots":{"active_turn_id":"turn-one","active_event_ids":["source-one"]}}),
            );
            Ok(())
        })
        .expect("active turn");
    bindings::dots_update(&home,id,|connector| {
        connector["dots"]["wake"] = json!({"event_id":"wake-one","state":"claimed"});
        connector["dots"]["execution"] = json!({"epoch":connector["dots"]["epoch"],"event_id":"wake-one",
            "turn_id":"turn-one","event_ids":["source-one"],"state":"active"});
        Ok(())
    }).expect("execution");
    let connector = bindings::load(&home).expect("load").remove(0);
    let token = bindings::dots_wake_token(&connector, &bound, "wake-one").expect("token");
    let binding =
        bindings::dots_binding_for_token(&connector, &token, "cccc_code_exec").expect("task route");
    let mut args = json!({"group_id":group.group_id,"by":"dots","_cccc_web_binding":binding});
    let owner = super::resolve_owner(&home, args.as_object().expect("args")).expect("owner");
    args["_cccc_web_binding"]["last_activity_at"] = json!("later");
    assert_eq!(
        owner,
        super::resolve_owner(&home, args.as_object().expect("args")).expect("same task")
    );
    args["_cccc_web_binding"]["dots_wake_id"] = json!("wake-two");
    let changed =
        super::resolve_owner(&home, args.as_object().expect("args")).expect("new task owner");
    let initial = super::call_nested(
        &home,
        &client,
        &owner,
        "cccc_context_get",
        Some(&json!({"detail":"summary"})),
    )
    .await;
    bindings::dots_invalidate(&home, &group.group_id, "dots").expect("retire old cloud work");
    let late = super::call_nested(&home, &client, &owner, "cccc_context_get", None).await;
    client
        .call(&DaemonRequest {
            v: 1,
            op: "shutdown".into(),
            args: Default::default(),
        })
        .await
        .expect("owned shutdown");
    tokio::time::timeout(Duration::from_secs(5), daemon)
        .await
        .expect("shutdown")
        .expect("join")
        .expect("daemon");
    initial.expect("nested call must retain the complete current Dots authority");
    assert_ne!(
        owner, changed,
        "code_wait ownership must distinguish tasks of the same Actor"
    );
    assert!(
        late.is_err(),
        "old nested work must not borrow a newer execution epoch"
    );
}
