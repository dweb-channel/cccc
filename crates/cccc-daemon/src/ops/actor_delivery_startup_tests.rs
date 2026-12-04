//! Offline PTY fixtures for ready input and the early paste-mode startup race.
//! They do not establish provider receipt or completion of login/trust dialogs.
use super::*;
use cccc_contracts::{DaemonRequest, Event, RunnerKind};
use cccc_core::{GroupStore, HomeLayout};
use std::collections::BTreeMap;

#[test]
fn antigravity_delivers_automatically_without_terminal_labels_after_restart() {
    let narrow = captured_startup("narrow");
    exercise_startup(
        &[
            (&narrow, false),
            ("\x1b[2J\x1b[HAn entirely different UI\r\n>", false),
        ],
        Some(ActorRuntime::Antigravity),
    );
}

#[test]
fn antigravity_first_payload_survives_early_input_mode_during_initialization() {
    let wide = captured_startup("wide");
    exercise_startup(
        &[("Initializing a native terminal", true), (&wide, true)],
        None,
    );
}

#[test]
fn copilot_native_delivery_survives_saved_acp_mode() {
    exercise_pending_acp_mode(ActorRuntime::Copilot);
}

#[test]
fn devin_native_delivery_survives_saved_acp_mode() {
    exercise_pending_acp_mode(ActorRuntime::Devin);
}

#[test]
fn kimi_native_delivery_survives_saved_acp_mode() {
    exercise_pending_acp_mode(ActorRuntime::Kimi);
}

#[test]
fn auggie_native_delivery_survives_saved_acp_mode() {
    exercise_pending_acp_mode(ActorRuntime::Auggie);
}

#[test]
fn kiro_native_delivery_survives_saved_acp_mode() {
    exercise_pending_acp_mode(ActorRuntime::Kiro);
}
#[test]
fn droid_native_delivery_survives_saved_acp_mode() {
    exercise_pending_acp_mode(ActorRuntime::Droid);
}

fn exercise_pending_acp_mode(runtime: ActorRuntime) {
    // Copilot exercises a second native generation with ACP already saved. Each other
    // native adapter still runs its own two observable submissions in a real PTY.
    let native = ("Native fixture\r\n>", false);
    if runtime == ActorRuntime::Copilot {
        exercise_startup(&[native, native], Some(runtime));
    } else {
        exercise_startup(&[native], Some(runtime));
    }
}

fn captured_startup(layout: &str) -> String {
    let frames: serde_json::Value =
        serde_json::from_str(include_str!("fixtures/antigravity_ready_1_2_2.json"))
            .expect("captured native frames");
    frames[layout].as_str().expect("captured layout").to_owned()
}

fn exercise_startup(cycles: &[(&str, bool)], pending_acp: Option<ActorRuntime>) {
    let temp = tempfile::tempdir().expect("fixture");
    let home = HomeLayout::from_path(temp.path().join("home")).expect("home");
    let store = GroupStore::new(home.clone()).expect("store");
    let mut group = store.create("startup", "").expect("group");
    let mut actor = Actor::new("agy");
    actor.runtime = pending_acp.unwrap_or(ActorRuntime::Antigravity);
    group.actors.push(actor.clone());
    store.save(&group).expect("save");
    let script = temp.path().join("terminal.py");
    std::fs::write(
        &script,
        r#"
import os,sys,tty,pathlib,json,time,select
root=pathlib.Path(sys.argv[1]);tty.setraw(0)
os.write(1,b'\x1b[?2004h'+(root/'prompt.ansi').read_bytes())
(root/'ready').touch()
# Some native TUIs enable paste mode before mounting the conversation input.
# Deliberately discard startup input, like the reported native initialization.
if sys.argv[2] == 'slow':
 deadline=time.monotonic()+0.8
 while time.monotonic()<deadline:
  if select.select([0],[],[],0.01)[0]:os.read(0,65536)
buf=b''
while True:
 data=os.read(0,65536)
 if not data:break
 buf+=data
 while b'\r' in buf:
  text,buf=buf.split(b'\r',1)
  if not text:continue
  with (root/'received').open('a') as f:f.write(json.dumps(text.decode())+'\n')
"#,
    )
    .expect("write fixture");
    let mut preamble = String::new();
    let cancelled = AtomicBool::new(false);
    for (cycle, &(prompt, slow_start)) in cycles.iter().enumerate() {
        std::fs::write(temp.path().join("prompt.ansi"), prompt).expect("prompt frame");
        if cycle > 0 {
            std::fs::remove_file(temp.path().join("ready")).expect("clear fixture signal");
            std::fs::remove_file(temp.path().join("received")).expect("clear fixture input");
        }
        let terminal = cccc_runtime::start(cccc_runtime::LaunchSpec {
            group_id: group.group_id.clone(),
            actor_id: actor.id.clone(),
            runner: RunnerKind::Pty,
            command: vec![
                "python3".into(),
                script.to_string_lossy().into_owned(),
                temp.path().to_string_lossy().into_owned(),
                if slow_start { "slow" } else { "ready" }.into(),
            ],
            cwd: temp.path().to_path_buf(),
            env: BTreeMap::new(),
            cols: 120,
            rows: 40,
        })
        .expect("start fixture");
        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            wait_for(|| temp.path().join("ready").exists());
            assert!(
                !temp.path().join("received").exists(),
                "idle startup submits no prompt"
            );
            if pending_acp.is_some() {
                let response = crate::handle_request(
                    &home,
                    &DaemonRequest {
                        v: 1,
                        op: "actor_update".into(),
                        args: serde_json::json!({
                            "group_id":group.group_id,
                            "actor_id":actor.id,
                            "runtime_mode":"acp",
                            "by":"user"
                        })
                        .as_object()
                        .expect("update arguments")
                        .clone(),
                    },
                );
                assert!(response.ok, "{:?}", response.error);
                group = store.load(&group.group_id).expect("saved ACP settings");
                actor = group.actors[0].clone();
                assert_eq!(actor.runtime_mode, cccc_contracts::RuntimeMode::Acp);
                assert_eq!(
                    cccc_runtime::status(&group.group_id, &actor.id)
                        .expect("native status")
                        .pid,
                    terminal.pid,
                    "saving mode must not replace the native terminal"
                );
                assert!(
                    !crate::ops::local_headless::running(&group.group_id, &actor.id),
                    "saving mode must not launch ACP"
                );
            }
            let mut event = Event::new("chat.message", &group.group_id);
            event.by = "user".into();
            event.data =
                serde_json::json!({"to":["agy"],"text":"FIRST_TASK","message_mode":"send"})
                    .as_object()
                    .expect("event data")
                    .clone();
            let job = DeliveryJob {
                home: home.clone(),
                group: group.clone(),
                actor: actor.clone(),
                event,
                claimed: true,
                transport: "pty",
            };
            assert!(
                matches!(
                    process_batch(&mut vec![job.clone()], &mut preamble, &cancelled),
                    super::BatchOutcome::Delivered
                ),
                "first task must be delivered without a Web attachment or confirmation"
            );
            assert_eq!(
                crate::ops::runtime_delivery::latest_state(
                    &home,
                    &group.group_id,
                    &actor.id,
                    &job.event.id
                )
                .expect("delivery state")
                .expect("native receipt"),
                ("accepted".into(), "pty".into()),
                "delivery must describe the running native surface"
            );
            let mut second = job;
            second.event.id = uuid::Uuid::new_v4().simple().to_string();
            second
                .event
                .data
                .insert("text".into(), "SECOND_TASK".into());
            assert!(matches!(
                process_batch(&mut vec![second], &mut preamble, &cancelled),
                super::BatchOutcome::Delivered
            ));
            wait_for(|| {
                std::fs::read_to_string(temp.path().join("received"))
                    .is_ok_and(|text| text.lines().count() >= 2)
            });
            let lines = std::fs::read_to_string(temp.path().join("received")).expect("read input");
            let messages: Vec<String> = lines
                .lines()
                .map(|line| serde_json::from_str(line).expect("input record"))
                .collect();
            assert_eq!(
                messages.len(),
                2,
                "one submission per task after start or restart"
            );
            if actor.runtime == ActorRuntime::Antigravity {
                assert!(!messages[0].contains("MCP setup request"));
            }
            assert_eq!(messages[0].matches("[CCCC] You are agy").count(), 1);
            assert!(messages[0].contains("cccc_bootstrap"));
            assert!(messages[0].contains("FIRST_TASK"));
            assert!(messages[0].find("cccc_bootstrap") < messages[0].find("FIRST_TASK"));
            assert!(!messages[1].contains("MCP setup request"));
            assert!(!messages[1].contains("[CCCC] You are agy"));
            if actor.runtime == ActorRuntime::Antigravity {
                assert!(messages[1].contains("Otherwise continue without repeating bootstrap"));
            }
            assert!(messages[1].contains("SECOND_TASK"));
        }));
        cccc_runtime::stop(&group.group_id, &actor.id).expect("stop fixture");
        if let Err(error) = result {
            std::panic::resume_unwind(error);
        }
    }
}

#[track_caller]
fn wait_for(ready: impl FnMut() -> bool) {
    wait_for_timeout(Duration::from_secs(3), ready);
}

#[track_caller]
fn wait_for_timeout(timeout: Duration, mut ready: impl FnMut() -> bool) {
    let deadline = std::time::Instant::now() + timeout;
    while !ready() {
        assert!(std::time::Instant::now() < deadline, "fixture timed out");
        std::thread::sleep(Duration::from_millis(10));
    }
}

#[test]
fn a_closed_startup_terminal_holds_claimed_mail_until_explicit_start() {
    use cccc_core::ledger;
    use serde_json::{Value, json};

    let temp = tempfile::tempdir().expect("fixture");
    let home = HomeLayout::from_path(temp.path().join("home")).expect("home");
    let store = GroupStore::new(home.clone()).expect("store");
    let group = store.create("startup retry", "").expect("group");
    let mut group = cccc_core::group_scope::attach(
        &store,
        &group.group_id,
        cccc_core::scope::detect(temp.path()).expect("fixture scope"),
    )
    .expect("attach scope");
    let mut actor = Actor::new("worker");
    actor.runtime = ActorRuntime::Copilot;
    actor.command = vec![
        "/bin/sh".into(),
        "-c".into(),
        "stty raw -echo; exec cat > received".into(),
    ];
    group.state = GroupState::Active;
    group.actors.push(actor.clone());
    store.save(&group).expect("save group");
    let old = cccc_runtime::start_actor_with_history(
        cccc_runtime::LaunchSpec {
            group_id: group.group_id.clone(),
            actor_id: actor.id.clone(),
            runner: RunnerKind::Pty,
            command: vec!["/bin/sh".into(), "-c".into(),
                "stty raw -echo; printf '\\033[?2004hWorkspace Trust Required\\r\\n'; touch prompt; dd bs=1 count=1 of=choice 2>/dev/null".into()],
            cwd: temp.path().into(),
            env: BTreeMap::new(),
            cols: 80,
            rows: 24,
        },
        cccc_runtime::HistoryConfig {
            path: temp.path().join("terminal.pty"),
            max_bytes: 65536,
            hot_bytes: 8192,
            persist: false,
        },
        cccc_runtime::ActorLaunch { runtime: ActorRuntime::Copilot, submit: actor.submit },
    ).expect("start terminal with startup prompt");
    let call = |op: &str, extra: Value| {
        let mut args = extra.as_object().expect("arguments").clone();
        args.extend([
            ("by".into(), json!("user")),
            ("group_id".into(), json!(group.group_id)),
            ("actor_id".into(), json!(actor.id)),
        ]);
        crate::handle_request(
            &home,
            &DaemonRequest {
                v: 1,
                op: op.into(),
                args,
            },
        )
    };
    let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        wait_for(|| temp.path().join("prompt").exists());
        let mut mail = Event::new("chat.message", &group.group_id);
        mail.by = "user".into();
        mail.data = json!({"to":[actor.id], "message_mode":"mail", "text":"STARTUP_MAIL_ONCE"})
            .as_object()
            .expect("mail")
            .clone();
        let ledger_path = store.ledger_path(&group.group_id).expect("ledger path");
        ledger::append(&ledger_path, &mail).expect("append mail");
        let claim = call(
            "message_deliver",
            json!({"source_event_id":mail.id,"actor_ids":[actor.id]}),
        );
        assert!(claim.ok, "{:?}", claim.error);
        assert_eq!(claim.result["delivery_state"], "claimed");
        assert!(
            std::fs::read(temp.path().join("choice"))
                .unwrap_or_default()
                .is_empty(),
            "the startup prompt has not received a byte"
        );
        cccc_runtime::write(&group.group_id, &actor.id, b"q").expect("user rejects prompt");
        wait_for(|| {
            cccc_runtime::status(&group.group_id, &actor.id).is_ok_and(|status| !status.running)
        });
        assert_eq!(
            std::fs::read(temp.path().join("choice")).expect("choice"),
            b"q"
        );

        let exited = actor_runtime::reap_exited().expect("reap");
        assert!(
            exited
                .iter()
                .any(|status| status.group_id == group.group_id
                    && status.started_at == old.started_at)
        );
        assert!(
            !actor_runtime::reap_exited()
                .expect("reap again")
                .iter()
                .any(|status| status.group_id == group.group_id)
        );
        let saved = call("actor_update", json!({"patch":{"runtime":"custom"}}));
        assert!(saved.ok, "{:?}", saved.error);
        let saved_group = store.load(&group.group_id).expect("saved settings");
        assert_eq!(saved_group.actors[0].runtime, ActorRuntime::Custom);
        // The actual startup exit is observable before exit reconciliation.
        // Saving next-launch settings is not an explicit lifecycle retry.
        let automated = actor_runtime::apply(&home, &saved_group, &actor.id, "actor.start");
        assert_eq!(
            automated
                .expect_err("automatic start must wait for user")
                .code,
            "runtime_confirmation_paused"
        );
        assert!(!temp.path().join("received").exists());

        let retried = call("actor_start", json!({}));
        assert!(retried.ok, "{:?}", retried.error);
        let new = cccc_runtime::status(&group.group_id, &actor.id).expect("replacement");
        assert_ne!(new.started_at, old.started_at);
        // Custom submissions pace both the preamble and the business input.
        wait_for_timeout(Duration::from_secs(10), || {
            crate::ops::runtime_delivery::latest_state(&home, &group.group_id, &actor.id, &mail.id)
                .expect("latest delivery state")
                .is_some_and(|state| state.0 == "accepted")
        });
        wait_for(|| {
            std::fs::read_to_string(temp.path().join("received"))
                .is_ok_and(|text| text.contains("STARTUP_MAIL_ONCE"))
        });
        let stopped = call("actor_stop", json!({}));
        assert!(stopped.ok, "{:?}", stopped.error);
        let received = std::fs::read_to_string(temp.path().join("received")).expect("received");
        assert_eq!(received.matches("STARTUP_MAIL_ONCE").count(), 1);
        let stale = call("actor_terminal_ready", json!({"generation":new.started_at}));
        assert!(!stale.ok);
        assert_eq!(
            stale.error.expect("stale release").code,
            "runtime_session_changed"
        );
    }));
    crate::ops::actor_delivery::shutdown_actor(&group.group_id, &actor.id);
    let _ = cccc_runtime::stop(&group.group_id, &actor.id);
    if let Err(error) = result {
        std::panic::resume_unwind(error);
    }
}
