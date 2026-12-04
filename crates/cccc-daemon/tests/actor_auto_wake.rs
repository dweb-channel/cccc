#![cfg(unix)]

use cccc_client::DaemonClient;
use cccc_contracts::{DaemonRequest, DaemonResponse};
use cccc_core::{HomeLayout, ledger};
use serde_json::{Map, Value, json};
use std::time::Duration;

static DAEMON_TEST_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

#[tokio::test]
async fn broadcast_delivers_to_enabled_actors_without_reenabling_disabled_recipients() {
    let _guard = DAEMON_TEST_LOCK.lock().await;
    let (temp, daemon, client, group_id) = setup("broadcast-disabled-recipient", false).await;
    call(
        &client,
        "actor_add",
        json!({
            "group_id":group_id,"actor_id":"peer2","runtime":"custom",
            "submit":"newline","command":["sh","-c","sleep 30"],"by":"user"
        }),
    )
    .await;
    call(
        &client,
        "actor_stop",
        json!({"group_id":group_id,"actor_id":"peer2","by":"user"}),
    )
    .await;
    call(
        &client,
        "group_settings_update",
        json!({"group_id":group_id,"by":"user","patch":{"default_send_to":"broadcast"}}),
    )
    .await;
    let home = HomeLayout::from_path(temp.path().join("rust-home")).expect("home");
    let store = cccc_core::GroupStore::new(home).expect("store");
    let ledger_path = group_ledger_path(&temp, &group_id);
    for (by, mode, to) in [
        ("peer1", "send", json!(["@all"])),
        ("user", "mail", json!(["@all"])),
        ("user", "send", json!(["@all"])),
        ("user", "send", json!([])),
    ] {
        let sent = call(
            &client,
            "send",
            json!({"group_id":group_id,"by":by,"to":to,"text":"broadcast","message_mode":mode}),
        )
        .await;
        let source_id = sent.result["event"]["id"].as_str().expect("event id");
        assert_eq!(sent.result["event"]["data"]["to"], json!(["@all"]));
        if by == "user" && mode == "send" {
            wait_for_accepted_delivery(&ledger_path, source_id).await;
        }
        let group = store.load(&group_id).expect("persisted group");
        let disabled = group
            .actors
            .iter()
            .find(|actor| actor.id == "peer2")
            .expect("peer2");
        assert!(!disabled.enabled, "{by} {mode} to={to}");
        let actors = call(
            &client,
            "actor_list",
            json!({"group_id":group_id,"by":"user"}),
        )
        .await;
        let disabled = actors.result["actors"]
            .as_array()
            .expect("actors")
            .iter()
            .find(|actor| actor["id"] == "peer2")
            .expect("peer2 status");
        assert_eq!(disabled["running"], false);
        let events = ledger::read_all(&ledger_path).expect("ledger");
        let source = events
            .iter()
            .find(|event| event.id == source_id)
            .expect("source event");
        assert!(
            cccc_core::inbox::is_for_actor(&group, source, "peer2"),
            "logical audience retained"
        );
        assert!(!events.iter().any(|event| {
            event.kind == "runtime.delivery"
                && event.data["source_event_id"] == source_id
                && event.data["actor_id"] == "peer2"
                && matches!(event.data["state"].as_str(), Some("claimed" | "accepted"))
        }));
    }
    shutdown(&client, daemon).await;
}

#[tokio::test]
async fn directed_message_restarts_an_actor_after_unexpected_process_exit() {
    let _guard = DAEMON_TEST_LOCK.lock().await;
    let (temp, daemon, client, group_id) = setup("crash-auto-wake-test", false).await;
    call(
        &client,
        "actor_update",
        json!({
            "group_id":group_id,
            "actor_id":"peer1",
            "patch":{"command":["sh","-c","sleep 1; exit 17"]},
            "by":"user"
        }),
    )
    .await;
    call(
        &client,
        "actor_restart",
        json!({"group_id":group_id,"actor_id":"peer1","by":"user"}),
    )
    .await;

    let ledger_path = group_ledger_path(&temp, &group_id);
    wait_until_async(|| async {
        let actors = raw_call(
            &client,
            "actor_list",
            json!({"group_id":group_id,"by":"user"}),
        )
        .await;
        let exit_recorded = ledger::read_all(&ledger_path).is_ok_and(|events| {
            events.iter().any(|event| {
                event.kind == "actor.stop"
                    && event.data["actor_id"] == "peer1"
                    && event.data["reason"] == "process_exit"
            })
        });
        exit_recorded
            && actors.ok
            && actors.result["actors"][0]["enabled"] == true
            && actors.result["actors"][0]["running"] == false
    })
    .await;

    call(
        &client,
        "actor_update",
        json!({
            "group_id":group_id,
            "actor_id":"peer1",
            "patch":{"command":["sh","-c","stty -echo; while IFS= read -r line; do printf 'RECOVERED:%s\\n' \"$line\"; done"]},
            "by":"user"
        }),
    )
    .await;
    let sent = call(
        &client,
        "send",
        json!({"group_id":group_id,"by":"user","to":["peer1"],"text":"wake after crash","message_mode":"send"}),
    )
    .await;
    let source_event_id = sent.result["event"]["id"]
        .as_str()
        .expect("source event id")
        .to_owned();
    wait_for_accepted_delivery(&ledger_path, &source_event_id).await;
    let actors = call(
        &client,
        "actor_list",
        json!({"group_id":group_id,"by":"user"}),
    )
    .await;
    assert_eq!(actors.result["actors"][0]["enabled"], true);
    assert_eq!(actors.result["actors"][0]["running"], true);

    shutdown(&client, daemon).await;
    drop(temp);
}

#[tokio::test]
async fn a_member_that_cannot_stay_up_stops_being_restarted_and_its_messages_fail() {
    let _guard = DAEMON_TEST_LOCK.lock().await;
    let (temp, daemon, client, group_id) = setup("start-limit-test", false).await;
    add_sender(&client, &group_id).await;
    let starts = temp.path().join("starts");
    use_command(
        &client,
        &group_id,
        &format!("echo started >> {}; exit 7", starts.display()),
    )
    .await;
    let ledger_path = group_ledger_path(&temp, &group_id);

    // The second waits behind the first: both share one set of starts.
    let first = send(&client, &group_id, "first").await;
    let from_agent = send_from_agent(&client, &group_id).await;
    let second = from_agent.result["event"]["id"]
        .as_str()
        .expect("agent message")
        .to_owned();
    let reason = wait_for_delivery_state(&ledger_path, &first, "failed").await;
    assert!(reason.contains("then retry"), "{reason}");
    wait_for_delivery_state(&ledger_path, &second, "failed").await;
    let used = start_count(&starts);
    assert!((1..=6).contains(&used), "{used} starts");

    // The sender's notice and the recipient's retry state are independent observations.
    // Waiting for notification delivery must not delay the later message's fresh attempt.
    let later_attempt = async {
        tokio::time::sleep(Duration::from_secs(6)).await;
        assert_eq!(start_count(&starts), used, "restarted after giving up");
        let third = send(&client, &group_id, "third").await;
        wait_for_delivery_state(&ledger_path, &third, "failed").await;
        let later = start_count(&starts) - used;
        assert!((1..=6).contains(&later), "{later} starts");
        third
    };
    let ((), third) = tokio::join!(assert_failure_notice(&ledger_path, &second), later_attempt);

    // A repaired member receives what failed, without anyone resending it.
    use_command(
        &client,
        &group_id,
        "stty -echo; while IFS= read -r line; do :; done",
    )
    .await;
    call(
        &client,
        "actor_start",
        json!({"group_id":group_id,"actor_id":"peer1","by":"user"}),
    )
    .await;
    for source in [&first, &second, &third] {
        wait_for_delivery_state(&ledger_path, source, "accepted").await;
    }

    shutdown(&client, daemon).await;
    drop(temp);
}

async fn assert_failure_notice(ledger_path: &std::path::Path, from_agent: &str) {
    let notices = || {
        ledger::read_all(ledger_path)
            .expect("ledger")
            .into_iter()
            .filter(|event| event.kind == "system.notify" && event.data["kind"] == "error")
            .collect::<Vec<_>>()
    };

    // The Group's maintenance sends it, on a five-second tick.
    let deadline = tokio::time::Instant::now() + Duration::from_secs(15);
    while notices().is_empty() {
        assert!(tokio::time::Instant::now() < deadline, "no notice");
        tokio::time::sleep(Duration::from_millis(50)).await;
    }

    let notices = notices();
    assert_eq!(notices.len(), 1, "{notices:?}");
    assert_eq!(notices[0].data["target_actor_id"], "sender");
    assert_eq!(notices[0].data["related_event_id"], from_agent);
    assert_eq!(notices[0].data["title"], "Delivery to peer1 failed");
    let text = notices[0].data["message"].as_str().expect("notice text");
    assert!(text.contains(from_agent), "{text}");

    // A notice is an ordinary delivery: it starts the sender and reaches it.
    wait_until(|| {
        ledger::read_all(ledger_path)
            .expect("ledger")
            .iter()
            .any(|event| {
                event.kind == "runtime.delivery"
                    && event.data["source_event_id"] == notices[0].id
                    && event.data["actor_id"] == "sender"
                    && event.data["state"] == "accepted"
            })
    })
    .await;
}

#[tokio::test]
async fn an_agent_is_told_at_once_that_its_recipient_is_stopped() {
    let _guard = DAEMON_TEST_LOCK.lock().await;
    let (temp, daemon, client, group_id) = setup("stopped-recipient-test", false).await;
    add_sender(&client, &group_id).await;
    stop_peer(&client, &group_id).await;

    let sent = send_from_agent(&client, &group_id).await;
    assert_eq!(
        sent.result["send_recipient_advisories"],
        json!([{"actor_id":"peer1","reasons":["disabled"]}])
    );
    assert!(
        sent.result["send_advisory"]
            .as_str()
            .is_some_and(|note| note.contains("does not enable a disabled Actor"))
    );

    // It is not lost: the user's Start delivers it.
    call(
        &client,
        "actor_start",
        json!({"group_id":group_id,"actor_id":"peer1","by":"user"}),
    )
    .await;
    let source = sent.result["event"]["id"]
        .as_str()
        .expect("source event id");
    wait_for_accepted_delivery(&group_ledger_path(&temp, &group_id), source).await;

    // A running recipient and the user's own message need no such word.
    let running = send_from_agent(&client, &group_id).await;
    assert_eq!(running.result.get("send_recipient_advisories"), None);
    stop_peer(&client, &group_id).await;
    let from_user = call(
        &client,
        "send",
        json!({"group_id":group_id,"by":"user","to":["peer1"],"text":"hi","message_mode":"send"}),
    )
    .await;
    assert_eq!(from_user.result.get("send_recipient_advisories"), None);

    shutdown(&client, daemon).await;
    drop(temp);
}

#[tokio::test]
async fn a_resumed_group_delivers_the_missing_source_before_a_later_send() {
    if !cccc_daemon::session_owner::platform_supported() {
        return;
    }
    let _guard = DAEMON_TEST_LOCK.lock().await;
    let (temp, daemon, client, group_id) = setup("resume-owner-gap", false).await;
    let socket = owner_socket(&temp);
    let held = socket.with_file_name("held.sock");
    let path = group_ledger_path(&temp, &group_id);
    std::fs::rename(&socket, &held).expect("hide owner socket");
    let first = send(&client, &group_id, "first during outage").await;
    for state in ["paused", "active"] {
        call(
            &client,
            "group_set_state",
            json!({"group_id":group_id,"state":state,"by":"user"}),
        )
        .await;
    }
    assert!(delivery_states(&path, &first).is_empty());
    std::fs::rename(held, socket).expect("restore owner socket");
    let second = send(&client, &group_id, "second after resume").await;
    wait_for_delivery_state(&path, &second, "accepted").await;
    wait_for_delivery_state(&path, &first, "accepted").await;
    let sources = ledger::read_all(&path)
        .expect("read delivery order")
        .into_iter()
        .filter(|event| {
            event.kind == "runtime.delivery"
                && event.data["actor_id"] == "peer1"
                && event.data["state"] == "claimed"
        })
        .filter_map(|event| event.data["source_event_id"].as_str().map(str::to_owned))
        .filter(|id| id == &first || id == &second)
        .collect::<Vec<_>>();
    assert_eq!(sources, [first, second], "claim both once in ledger order");
    shutdown(&client, daemon).await;
}

fn owner_socket(temp: &tempfile::TempDir) -> std::path::PathBuf {
    let owners = temp.path().join("rust-home/daemon/session-owners");
    let mut sockets = std::fs::read_dir(owners)
        .expect("session owner directory")
        .map(|entry| entry.expect("owner").path().join("control.sock"))
        .filter(|path| path.exists());
    let socket = sockets.next().expect("member owner socket");
    assert!(sockets.next().is_none(), "fixture has a single owner");
    socket
}

fn delivery_states(path: &std::path::Path, source: &str) -> Vec<String> {
    ledger::read_all(path)
        .expect("ledger")
        .into_iter()
        .filter(|event| {
            event.kind == "runtime.delivery"
                && event.data["source_event_id"] == source
                && event.data["actor_id"] == "peer1"
        })
        .map(|event| event.data["state"].as_str().expect("state").to_owned())
        .collect()
}

#[tokio::test]
async fn a_short_outage_heals_while_messages_keep_arriving() {
    let _guard = DAEMON_TEST_LOCK.lock().await;
    let (temp, daemon, client, group_id) = setup("short-outage-test", false).await;
    let ready = temp.path().join("ready");
    use_command(
        &client,
        &group_id,
        &format!(
            "[ -e {} ] || exit 1; stty -echo; while IFS= read -r line; do :; done",
            ready.display()
        ),
    )
    .await;

    let mut sources = Vec::new();
    for index in 0..6 {
        sources.push(send(&client, &group_id, &format!("message {index}")).await);
        tokio::time::sleep(Duration::from_millis(400)).await;
    }
    std::fs::write(&ready, b"").expect("program returns");

    let ledger_path = group_ledger_path(&temp, &group_id);
    for source in &sources {
        wait_for_delivery_state(&ledger_path, source, "accepted").await;
    }

    shutdown(&client, daemon).await;
    drop(temp);
}

#[tokio::test]
async fn mail_result_names_recipients_that_cannot_act_on_it_yet() {
    let _guard = DAEMON_TEST_LOCK.lock().await;
    let (temp, daemon, client, group_id) = setup("mail-recipient-advisories", false).await;
    // peer2 and the DeepSeek agent are enabled but have never been started.
    call(
        &client,
        "actor_add",
        json!({
            "group_id":group_id,"actor_id":"peer2","runtime":"custom",
            "submit":"newline","command":["sh","-c","sleep 30"],"by":"user"
        }),
    )
    .await;
    call(
        &client,
        "actor_add",
        json!({"group_id":group_id,"actor_id":"deep","runtime":"deepseek","by":"user"}),
    )
    .await;
    let mail = |to: Value, extra: Value| {
        let mut args = json!({
            "group_id":group_id,"by":"user","to":to,"text":"handoff","message_mode":"mail"
        });
        args.as_object_mut()
            .expect("args")
            .extend(extra.as_object().cloned().unwrap_or_default());
        args
    };
    let advisories =
        |response: &DaemonResponse| response.result.get("mail_recipient_advisories").cloned();

    let running = call(&client, "send", mail(json!(["peer1"]), json!({}))).await;
    assert_eq!(advisories(&running), None);
    assert_eq!(running.result.get("mail_advisory"), None);

    let idle = call(&client, "send", mail(json!(["peer2"]), json!({}))).await;
    assert_eq!(
        advisories(&idle),
        Some(json!([{"actor_id":"peer2","reasons":["not_running"]}]))
    );
    assert!(
        idle.result["mail_advisory"]
            .as_str()
            .is_some_and(|note| note.contains("Writing Mail does not start an Actor"))
    );
    // DeepSeek runs in a process CCCC supervises, so its state is reported too.
    let deep = call(&client, "send", mail(json!(["deep"]), json!({}))).await;
    assert_eq!(
        advisories(&deep),
        Some(json!([{"actor_id":"deep","reasons":["not_running"]}]))
    );
    let both = call(&client, "send", mail(json!(["peer1", "peer2"]), json!({}))).await;
    assert_eq!(
        advisories(&both),
        Some(json!([{"actor_id":"peer2","reasons":["not_running"]}]))
    );
    // A broadcast names nobody, so it reports nobody.
    let broadcast = call(&client, "send", mail(json!(["@all"]), json!({}))).await;
    assert_eq!(advisories(&broadcast), None);

    // Mail sent as a reply reports the same way.
    let question = call(
        &client,
        "send",
        json!({"group_id":group_id,"by":"peer1","to":["user"],"text":"who takes this?","message_mode":"send"}),
    )
    .await;
    let reply = call(
        &client,
        "reply",
        json!({
            "group_id":group_id,"by":"user","reply_to":question.result["event"]["id"],
            "to":["peer2"],"text":"peer2 does","message_mode":"mail"
        }),
    )
    .await;
    assert_eq!(
        advisories(&reply),
        Some(json!([{"actor_id":"peer2","reasons":["not_running"]}]))
    );

    // A replayed request returns its original event without a fresh check.
    let first = call(
        &client,
        "send",
        mail(json!(["peer2"]), json!({"client_id":"mail-1"})),
    )
    .await;
    assert!(advisories(&first).is_some());
    let replay = call(
        &client,
        "send",
        mail(json!(["peer2"]), json!({"client_id":"mail-1"})),
    )
    .await;
    assert_eq!(replay.result["duplicate"], true);
    assert_eq!(replay.result["event"]["id"], first.result["event"]["id"]);
    assert_eq!(advisories(&replay), None);

    call(
        &client,
        "actor_stop",
        json!({"group_id":group_id,"actor_id":"peer2","by":"user"}),
    )
    .await;
    let disabled = call(&client, "send", mail(json!(["peer2"]), json!({}))).await;
    assert_eq!(
        advisories(&disabled),
        Some(json!([{"actor_id":"peer2","reasons":["disabled"]}]))
    );

    call(
        &client,
        "group_set_state",
        json!({"group_id":group_id,"state":"paused","by":"user"}),
    )
    .await;
    let paused = call(&client, "send", mail(json!(["peer1", "peer2"]), json!({}))).await;
    assert_eq!(
        advisories(&paused),
        Some(json!([
            {"actor_id":"peer1","reasons":["group_paused"]},
            {"actor_id":"peer2","reasons":["disabled","group_paused"]}
        ]))
    );

    // Reporting changes nothing: no delivery, and the Group stays paused.
    let events = ledger::read_all(&group_ledger_path(&temp, &group_id)).expect("ledger");
    assert!(
        !events
            .iter()
            .any(|event| { event.kind == "runtime.delivery" && event.data["actor_id"] == "peer2" })
    );
    let group = call(
        &client,
        "group_show",
        json!({"group_id":group_id,"by":"user"}),
    )
    .await;
    assert_eq!(group.result["group"]["state"], "paused");

    shutdown(&client, daemon).await;
    drop(temp);
}

#[tokio::test]
async fn directed_message_resumes_a_paused_group_and_stopped_actor() {
    let _guard = DAEMON_TEST_LOCK.lock().await;
    let (temp, daemon, client, group_id) = setup("actor-start-recovery", false).await;
    call(
        &client,
        "group_set_state",
        json!({"group_id":group_id,"state":"paused","by":"user"}),
    )
    .await;
    call(
        &client,
        "actor_stop",
        json!({"group_id":group_id,"actor_id":"peer1","by":"user"}),
    )
    .await;
    let sent = call(
        &client,
        "send",
        json!({"group_id":group_id,"by":"user","to":["peer1"],"text":"message-A","message_mode":"send"}),
    )
    .await;
    let sent_event_id = sent.result["event"]["id"]
        .as_str()
        .expect("sent event id")
        .to_owned();
    wait_for_accepted_delivery(&group_ledger_path(&temp, &group_id), &sent_event_id).await;
    let group = call(
        &client,
        "group_show",
        json!({"group_id":group_id,"by":"user"}),
    )
    .await;
    assert_eq!(group.result["group"]["state"], "active");
    assert_eq!(group.result["group"]["actors"][0]["enabled"], true);
    assert_eq!(group.result["group"]["actors"][0]["running"], true);

    shutdown(&client, daemon).await;
    drop(temp);
}

async fn setup(
    title: &str,
    reads_delivery: bool,
) -> (
    tempfile::TempDir,
    tokio::task::JoinHandle<anyhow::Result<()>>,
    DaemonClient,
    String,
) {
    let temp = tempfile::tempdir().expect("tempdir");
    let home = HomeLayout::from_path(temp.path().join("rust-home")).expect("home");
    home.initialize().expect("initialize");
    let daemon = tokio::spawn(cccc_daemon::run(home.clone()));
    wait_until(|| cccc_daemon::DaemonPaths::new(home.clone()).address.exists()).await;
    let client = DaemonClient::new(home.clone());
    let created = call(&client, "group_create", json!({"title":title,"by":"user"})).await;
    let group_id = created.result["group"]["group_id"]
        .as_str()
        .expect("group id")
        .to_owned();
    let workspace = temp.path().join("workspace");
    std::fs::create_dir(&workspace).expect("workspace");
    call(
        &client,
        "attach",
        json!({"group_id":group_id,"path":workspace,"by":"user"}),
    )
    .await;
    let command = if reads_delivery {
        "stty -echo; IFS= read -r preamble; IFS= read -r message; printf 'PREAMBLE:%s\\nMESSAGE:%s' \"$preamble\" \"$message\"; sleep 2"
    } else {
        "sleep 30"
    };
    call(
        &client,
        "actor_add",
        json!({
            "group_id":group_id,
            "actor_id":"peer1",
            "runtime":"custom",
            "submit":"newline",
            "command":["sh","-c",command],
            "by":"user"
        }),
    )
    .await;
    call(
        &client,
        "actor_start",
        json!({"group_id":group_id,"actor_id":"peer1","by":"user"}),
    )
    .await;
    if reads_delivery {
        call(
            &client,
            "actor_stop",
            json!({"group_id":group_id,"actor_id":"peer1","by":"user"}),
        )
        .await;
    }
    (temp, daemon, client, group_id)
}

async fn shutdown(client: &DaemonClient, daemon: tokio::task::JoinHandle<anyhow::Result<()>>) {
    call(client, "shutdown", json!({})).await;
    tokio::time::timeout(Duration::from_secs(5), daemon)
        .await
        .expect("daemon shutdown timeout")
        .expect("daemon task")
        .expect("daemon result");
}

async fn call(client: &DaemonClient, op: &str, args: Value) -> DaemonResponse {
    let response = raw_call(client, op, args).await;
    assert!(response.ok, "{op}: {:?}", response.error);
    response
}

async fn raw_call(client: &DaemonClient, op: &str, args: Value) -> DaemonResponse {
    client
        .call(&DaemonRequest {
            v: 1,
            op: op.into(),
            args: args.as_object().cloned().unwrap_or_else(Map::new),
        })
        .await
        .expect("daemon request")
}

fn group_ledger_path(temp: &tempfile::TempDir, group_id: &str) -> std::path::PathBuf {
    temp.path()
        .join("rust-home/groups")
        .join(group_id)
        .join("ledger.jsonl")
}

async fn stop_peer(client: &DaemonClient, group_id: &str) {
    call(
        client,
        "actor_stop",
        json!({"group_id":group_id,"actor_id":"peer1","by":"user"}),
    )
    .await;
}

async fn add_sender(client: &DaemonClient, group_id: &str) {
    call(
        client,
        "actor_add",
        json!({
            "group_id":group_id,"actor_id":"sender","runtime":"custom",
            "submit":"newline","command":["sh","-c","sleep 30"],"by":"user"
        }),
    )
    .await;
}

async fn send_from_agent(client: &DaemonClient, group_id: &str) -> DaemonResponse {
    call(
        client,
        "send",
        json!({"group_id":group_id,"by":"sender","to":["peer1"],"text":"hello","message_mode":"send"}),
    )
    .await
}

/// Leave peer1 not running, with `script` as what a start will run.
async fn use_command(client: &DaemonClient, group_id: &str, script: &str) {
    stop_peer(client, group_id).await;
    call(
        client,
        "actor_update",
        json!({
            "group_id":group_id,"actor_id":"peer1",
            "patch":{"command":["sh","-c",script]},"by":"user"
        }),
    )
    .await;
}

async fn send(client: &DaemonClient, group_id: &str, text: &str) -> String {
    let sent = call(
        client,
        "send",
        json!({"group_id":group_id,"by":"user","to":["peer1"],"text":text,"message_mode":"send"}),
    )
    .await;
    sent.result["event"]["id"]
        .as_str()
        .expect("source event id")
        .to_owned()
}

fn start_count(path: &std::path::Path) -> usize {
    std::fs::read_to_string(path).map_or(0, |text| text.lines().count())
}

/// Waits out a wake's terminal writes; returns the state's reason.
async fn wait_for_delivery_state(
    ledger_path: &std::path::Path,
    source_event_id: &str,
    state: &str,
) -> String {
    let deadline = tokio::time::Instant::now() + Duration::from_secs(30);
    loop {
        let latest = ledger::read_all(ledger_path)
            .expect("ledger")
            .into_iter()
            .rev()
            .find(|event| {
                event.kind == "runtime.delivery"
                    && event.data["source_event_id"] == source_event_id
                    && event.data["actor_id"] == "peer1"
            });
        // A confirmed non-write is an intermediate retryable failure. These
        // callers wait for the worker's final failure, after its wake budget.
        if let Some(event) = latest.as_ref().filter(|event| {
            event.data["state"] == state
                && !(state == "failed" && event.data.get("retryable") == Some(&Value::Bool(true)))
        }) {
            return event.data["reason"].as_str().unwrap_or_default().to_owned();
        }
        assert!(
            tokio::time::Instant::now() < deadline,
            "delivery never reached {state}: {:?}",
            latest.map(|event| event.data)
        );
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

async fn wait_for_accepted_delivery(ledger_path: &std::path::Path, source_event_id: &str) {
    wait_until_async(|| async {
        ledger::read_all(ledger_path).is_ok_and(|events| {
            events.iter().any(|event| {
                event.kind == "runtime.delivery"
                    && event.data["source_event_id"] == source_event_id
                    && event.data["actor_id"] == "peer1"
                    && event.data["state"] == "accepted"
            })
        })
    })
    .await;
}

async fn wait_until(mut condition: impl FnMut() -> bool) {
    let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
    while !condition() {
        assert!(
            tokio::time::Instant::now() < deadline,
            "condition timed out"
        );
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

async fn wait_until_async<F, Fut>(mut condition: F)
where
    F: FnMut() -> Fut,
    Fut: std::future::Future<Output = bool>,
{
    let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
    while !condition().await {
        assert!(
            tokio::time::Instant::now() < deadline,
            "condition timed out"
        );
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

cccc_daemon::session_owner_test_entry!();
