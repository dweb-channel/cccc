use super::super::{
    AcpClient, AnalystSession, ManagedProtocol, SessionPurpose, WorkspaceBinding,
    acp::{PermissionPolicy, PromptCompletion},
    grok, process,
};
use crate::ops::codex_voice_lifecycle::{
    AnalystLifecycle, AnalystLifecycleEvent, VoiceDelegationAdmission,
};
use cccc_contracts::ActorRuntime;
use cccc_core::HomeLayout;
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashMap};
use std::io;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

#[path = "grok_socket_fixture.rs"]
mod socket_fixture;

const FAKE_SESSION_ID: &str = "01a0623c-19b3-7ec3-b777-95e24279ec67";

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn grok_launch_applies_explicit_model_and_effort_after_new_and_resume() {
    let temp = socket_fixture::tempdir();
    let home = HomeLayout::from_path(temp.path().join("home")).expect("home");
    home.initialize().expect("initialize");
    let executable = temp.path().join("grok");
    std::fs::write(&executable, r#"#!/usr/bin/env python3
import json, signal, sys
from pathlib import Path
if 'leader' in sys.argv:
    while True: signal.pause()
for line in sys.stdin:
    r=json.loads(line); p=r.get('params', {}); method=r['method']
    with open(Path.cwd()/'requests.jsonl','a') as f: f.write(json.dumps(r)+'\n')
    if method == 'initialize': result={'protocolVersion':1,'agentCapabilities':{'loadSession':True}}
    elif method in ['session/new','session/load']: result={'sessionId':'fixture-session'}
    elif method == 'session/set_config_option' and p['value'] == 'unavailable':
        print(json.dumps({'jsonrpc':'2.0','id':r['id'],'error':{'code':-32602,'message':'Unavailable model'}}),flush=True)
        continue
    else: result={}
    print(json.dumps({'jsonrpc':'2.0','id':r['id'],'result':result}),flush=True)
"#).expect("fixture");
    std::fs::set_permissions(&executable, std::fs::Permissions::from_mode(0o700)).expect("mode");
    for resume in [None, Some("fixture-session")] {
        let command = vec![
            executable.to_string_lossy().into_owned(),
            "--model=grok-4.7-build-fast".into(),
            "--reasoning-effort".into(),
            "medium".into(),
        ];
        let launched = launch(
            &home,
            temp.path(),
            &command,
            &BTreeMap::new(),
            resume,
            "profile",
        )
        .await
        .expect("launch");
        stop(launched).await;
        let requests =
            std::fs::read_to_string(temp.path().join("requests.jsonl")).expect("requests");
        let changes: Vec<Value> = requests
            .lines()
            .map(|s| serde_json::from_str::<Value>(s).expect("json"))
            .filter(|r| r["method"] == "session/set_config_option")
            .collect();
        assert_eq!(changes.len(), 2);
        assert_eq!(
            changes[0]["params"],
            json!({"sessionId":"fixture-session","configId":"model","value":"grok-4.7-build-fast"})
        );
        assert_eq!(
            changes[1]["params"],
            json!({"sessionId":"fixture-session","configId":"reasoning_effort","value":"medium"})
        );
        std::fs::remove_file(temp.path().join("requests.jsonl")).expect("clear fixture requests");
    }
    let command = vec![executable.to_string_lossy().into_owned()];
    let launched = launch(
        &home,
        temp.path(),
        &command,
        &BTreeMap::new(),
        Some("fixture-session"),
        "unchanged",
    )
    .await
    .expect("unconfigured launch");
    stop(launched).await;
    let requests = std::fs::read_to_string(temp.path().join("requests.jsonl")).expect("requests");
    assert!(!requests.contains("session/set_config_option"));
    let command = vec![
        executable.to_string_lossy().into_owned(),
        "-m".into(),
        "unavailable".into(),
    ];
    assert!(
        launch(
            &home,
            temp.path(),
            &command,
            &BTreeMap::new(),
            None,
            "rejected"
        )
        .await
        .is_err()
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn voice_admission_falls_back_to_the_native_runtime_after_a_busy_race() {
    let temp = socket_fixture::tempdir();
    let home = HomeLayout::from_path(temp.path().join("cccc-home")).expect("home");
    home.initialize().expect("initialize");
    let workspace = temp.path().join("workspace");
    std::fs::create_dir(&workspace).expect("workspace");
    let executable = fake_grok_busy_once(temp.path());
    let launched = launch(
        &home,
        &workspace,
        &[executable.to_string_lossy().into_owned()],
        &BTreeMap::new(),
        None,
        "generation-voice-busy-race",
    )
    .await
    .expect("managed session");
    let session = Arc::new(analyst_from_grok(
        launched,
        &workspace,
        "generation-voice-busy-race",
    ));
    let lifecycle = AnalystLifecycle::start(Arc::clone(&session));
    let mut events = lifecycle.subscribe();
    let control = match &session.protocol {
        ManagedProtocol::Acp(protocol) => protocol.lifecycle_control(),
        ManagedProtocol::Codex(_)
        | ManagedProtocol::Claude(_)
        | ManagedProtocol::Pi(_)
        | ManagedProtocol::OpenCode(_) => {
            panic!("expected ACP protocol")
        }
    };

    assert_eq!(
        lifecycle
            .admit_voice("voice-busy-race", "preserve this follow-up")
            .await
            .expect("native fallback admission"),
        VoiceDelegationAdmission::NativeInput {
            delegation_id: "voice-busy-race".into(),
            text: "preserve this follow-up".into(),
        }
    );
    assert!(
        control
            .user_text(FAKE_SESSION_ID, "preserve this follow-up")
            .await
            .expect("authoritative native input echo")
    );
    assert!(matches!(
        events.recv().await.expect("Voice turn start"),
        AnalystLifecycleEvent::Started {
            ref receipt,
            origin: crate::ops::codex_voice_lifecycle::AnalystTurnOrigin::Voice,
        } if receipt.delegation_id == "voice-busy-race"
    ));

    control
        .status(FAKE_SESSION_ID, false)
        .await
        .expect("external idle");
    session
        .stop(session.generation())
        .await
        .expect("stop session");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn response_fenced_provider_cannot_silently_complete_before_its_result() {
    let temp = tempfile::tempdir().expect("tempdir");
    let executable = fake_acp_without_user_echo(temp.path(), true);
    let (protocol, process) =
        launch_fake_acp(temp.path(), &executable, PromptCompletion::Response).await;
    let session = Arc::new(fake_analyst_session(protocol, process, temp.path()));
    let lifecycle = AnalystLifecycle::start(Arc::clone(&session));
    let mut events = lifecycle.subscribe();

    let admission = lifecycle
        .admit_voice("delivery-late-result", "owned prompt")
        .await
        .expect("prompt response accepted");
    let VoiceDelegationAdmission::Turn(turn) = admission else {
        panic!("idle Runtime must accept the controlled prompt")
    };
    let result = tokio::time::timeout(Duration::from_secs(2), async {
        loop {
            if let AnalystLifecycleEvent::Completed {
                turn_id,
                status,
                result,
                ..
            } = events.recv().await.expect("lifecycle event")
                && turn_id == turn.turn_id
            {
                break (status, result);
            }
        }
    })
    .await
    .expect("completed lifecycle result");
    assert_eq!(result, ("failed".into(), String::new()));
    assert!(
        tokio::time::timeout(Duration::from_millis(250), events.recv())
            .await
            .is_err(),
        "post-completion output must not be attached to the finished turn"
    );

    session
        .stop(session.generation())
        .await
        .expect("stop fake Analyst");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn provider_specific_bounded_drain_can_preserve_immediately_late_output() {
    let temp = tempfile::tempdir().expect("tempdir");
    let executable = fake_acp_without_user_echo(temp.path(), true);
    let (protocol, process) = launch_fake_acp(
        temp.path(),
        &executable,
        PromptCompletion::BoundedPostResponseDrain,
    )
    .await;
    let mut events = protocol.subscribe();

    let turn_id = protocol
        .start_prompt(FAKE_SESSION_ID, "delivery-late-output", "owned prompt")
        .await
        .expect("prompt response accepted");
    assert_eq!(
        next_method(&mut events, "turn/started").await.message["params"]["turn"]["id"],
        turn_id
    );
    assert_eq!(
        next_method(&mut events, "item/agentMessage/delta")
            .await
            .message["params"]["delta"],
        "late result"
    );
    assert_eq!(
        next_method(&mut events, "turn/completed").await.message["params"]["turn"]["id"],
        turn_id
    );

    protocol.close().await;
    process.stop().expect("stop fake ACP");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn lifecycle_control_updates_the_managed_acp_model() {
    let temp = tempfile::tempdir().expect("tempdir");
    let (executable, observed_request) = fake_acp_config_option(temp.path());
    let (protocol, process) =
        launch_fake_acp(temp.path(), &executable, PromptCompletion::Response).await;

    protocol
        .lifecycle_control()
        .set_config_option(FAKE_SESSION_ID, "model", "anthropic/claude-sonnet-4/high")
        .await
        .expect("update managed ACP model");

    let request: Value = serde_json::from_str(
        &std::fs::read_to_string(observed_request).expect("recorded config request"),
    )
    .expect("config request JSON");
    assert_eq!(request["method"], "session/set_config_option");
    assert_eq!(request["params"]["sessionId"], FAKE_SESSION_ID);
    assert_eq!(request["params"]["configId"], "model");
    assert_eq!(request["params"]["value"], "anthropic/claude-sonnet-4/high");

    protocol.close().await;
    process.stop().expect("stop fake ACP");
}

async fn launch_fake_acp(
    root: &Path,
    executable: &Path,
    prompt_completion: PromptCompletion,
) -> (AcpClient, process::ChildOwner) {
    // These fixtures are shell source, not Runtime executables. Reading them
    // via sh avoids ETXTBSY when another concurrently spawned test process
    // briefly inherits a just-written fixture descriptor before exec.
    let command = ["/bin/sh".into(), executable.to_string_lossy().into_owned()];
    let (process, stdin, stdout) =
        process::spawn_piped(&command, root, &BTreeMap::new(), "fake-acp").expect("spawn fake ACP");
    let protocol = AcpClient::new(
        stdin,
        stdout,
        "generation-fake-acp".into(),
        "opencode",
        PermissionPolicy::Reject,
        prompt_completion,
    )
    .expect("fake ACP client");
    protocol
        .request("initialize", json!({}), Duration::from_secs(2))
        .await
        .expect("initialize fake ACP");
    protocol
        .request("session/new", json!({}), Duration::from_secs(2))
        .await
        .expect("create fake ACP session");
    (protocol, process)
}

fn fake_analyst_session(
    protocol: AcpClient,
    process: process::ChildOwner,
    root: &Path,
) -> AnalystSession {
    AnalystSession {
        binding: WorkspaceBinding {
            root: root.canonicalize().expect("fake Analyst root"),
        },
        generation: "generation-fake-acp".into(),
        runtime: ActorRuntime::Opencode,
        endpoint: String::new(),
        thread_id: FAKE_SESSION_ID.into(),
        remote_tui_prefix: Vec::new(),
        environment: BTreeMap::new(),
        protocol: ManagedProtocol::Acp(protocol),
        process: Some(Arc::new(process)),
        auxiliary_processes: Vec::new(),
        native_tui_command: None,
        cleanup_paths: Vec::new(),
        thread_resumed: false,
        delegations: tokio::sync::Mutex::new(HashMap::new()),
    }
}

fn analyst_from_grok(
    launched: grok::LaunchedGrok,
    workspace: &Path,
    generation: &str,
) -> AnalystSession {
    AnalystSession {
        binding: WorkspaceBinding {
            root: workspace.canonicalize().expect("workspace root"),
        },
        generation: generation.into(),
        runtime: ActorRuntime::Grok,
        endpoint: String::new(),
        thread_id: launched.session_id,
        remote_tui_prefix: Vec::new(),
        environment: BTreeMap::new(),
        protocol: ManagedProtocol::Acp(launched.protocol),
        process: Some(launched.process),
        auxiliary_processes: launched.auxiliary_processes,
        native_tui_command: Some(launched.tui_command),
        cleanup_paths: launched.cleanup_paths,
        thread_resumed: launched.resumed,
        delegations: tokio::sync::Mutex::new(HashMap::new()),
    }
}

async fn launch(
    home: &HomeLayout,
    workspace: &Path,
    command: &[String],
    environment: &BTreeMap<String, String>,
    resume: Option<&str>,
    generation: &str,
) -> io::Result<grok::LaunchedGrok> {
    let prepared = grok::prepare(home, command, environment, generation)?;
    grok::launch(
        prepared,
        workspace,
        environment,
        &[],
        generation,
        SessionPurpose::VoiceAnalyst,
        resume,
    )
    .await
}

async fn next_method(
    events: &mut tokio::sync::broadcast::Receiver<super::super::AnalystEvent>,
    method: &str,
) -> super::super::AnalystEvent {
    loop {
        let event = tokio::time::timeout(Duration::from_secs(2), events.recv())
            .await
            .expect("event timeout")
            .expect("event stream");
        if event.message.get("method").and_then(Value::as_str) == Some(method) {
            return event;
        }
    }
}

async fn stop(launched: grok::LaunchedGrok) {
    launched.protocol.close().await;
    launched.process.stop().expect("stop ACP");
    for process in launched.auxiliary_processes {
        process.stop().expect("stop leader");
    }
    for path in launched.cleanup_paths {
        match std::fs::remove_file(path) {
            Ok(()) => {}
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(error) => panic!("remove socket: {error}"),
        }
    }
}

fn fake_grok_busy_once(root: &Path) -> PathBuf {
    let directory = root.join("busy-once");
    std::fs::create_dir(&directory).expect("fake Grok directory");
    let path = directory.join("grok");
    std::fs::write(
        &path,
        format!(
            r#"#!/bin/sh
case " $* " in
  *" leader "*)
    trap 'exit 0' TERM INT
    while :; do sleep 1; done
    ;;
esac
prompt_count=0
while IFS= read -r line; do
  case "$line" in
    *'"method":"initialize"'*)
      printf '%s\n' '{{"jsonrpc":"2.0","id":1,"result":{{"protocolVersion":1,"agentCapabilities":{{"loadSession":true}}}}}}'
      ;;
    *'"method":"session/new"'*)
      printf '%s\n' '{{"jsonrpc":"2.0","id":2,"result":{{"sessionId":"{FAKE_SESSION_ID}"}}}}'
      ;;
    *'"method":"session/prompt"'*)
      prompt_count=$((prompt_count + 1))
      if [ "$prompt_count" -eq 1 ]; then
        printf '%s\n' '{{"jsonrpc":"2.0","method":"session/update","params":{{"sessionId":"{FAKE_SESSION_ID}","update":{{"sessionUpdate":"agent_message_chunk","content":{{"type":"text","text":"foreign result"}}}}}}}}'
        printf '%s\n' '{{"jsonrpc":"2.0","id":3,"error":{{"code":-32603,"message":"session is busy"}}}}'
      else
        printf '%s\n' '{{"jsonrpc":"2.0","method":"session/update","params":{{"sessionId":"{FAKE_SESSION_ID}","update":{{"sessionUpdate":"user_message_chunk","content":{{"type":"text","text":"retry me"}}}}}}}}'
        printf '%s\n' '{{"jsonrpc":"2.0","id":4,"result":{{"stopReason":"end_turn"}}}}'
      fi
      ;;
  esac
done
"#
        ),
    )
    .expect("fake busy Grok");
    let mut permissions = path.metadata().expect("metadata").permissions();
    permissions.set_mode(0o700);
    std::fs::set_permissions(&path, permissions).expect("executable");
    path
}

fn fake_acp_without_user_echo(root: &Path, response_before_output: bool) -> PathBuf {
    let directory = root.join(if response_before_output {
        "response-before-output"
    } else {
        "output-before-response"
    });
    std::fs::create_dir(&directory).expect("fake ACP directory");
    let path = directory.join("fake-acp");
    let prompt = if response_before_output {
        format!(
            r#"printf '%s\n' '{{"jsonrpc":"2.0","id":3,"result":{{"stopReason":"end_turn"}}}}'
sleep 0.05
printf '%s\n' '{{"jsonrpc":"2.0","method":"session/update","params":{{"sessionId":"{FAKE_SESSION_ID}","update":{{"sessionUpdate":"agent_message_chunk","content":{{"type":"text","text":"late result"}}}}}}}}'"#
        )
    } else {
        format!(
            r#"printf '%s\n' '{{"jsonrpc":"2.0","method":"session/update","params":{{"sessionId":"{FAKE_SESSION_ID}","update":{{"sessionUpdate":"agent_message_chunk","content":{{"type":"text","text":"buffered result"}}}}}}}}'
printf '%s\n' '{{"jsonrpc":"2.0","id":3,"result":{{"stopReason":"end_turn"}}}}'"#
        )
    };
    std::fs::write(
        &path,
        format!(
            r#"#!/bin/sh
while IFS= read -r line; do
  case "$line" in
    *'"method":"initialize"'*)
      printf '%s\n' '{{"jsonrpc":"2.0","id":1,"result":{{"protocolVersion":1}}}}'
      ;;
    *'"method":"session/new"'*)
      printf '%s\n' '{{"jsonrpc":"2.0","id":2,"result":{{"sessionId":"{FAKE_SESSION_ID}"}}}}'
      ;;
    *'"method":"session/prompt"'*)
      {prompt}
      ;;
  esac
done
"#
        ),
    )
    .expect("fake ACP script");
    let mut permissions = path.metadata().expect("metadata").permissions();
    permissions.set_mode(0o700);
    std::fs::set_permissions(&path, permissions).expect("executable");
    path
}

fn fake_acp_config_option(root: &Path) -> (PathBuf, PathBuf) {
    let directory = root.join("config-option");
    std::fs::create_dir(&directory).expect("fake ACP directory");
    let path = directory.join("fake-acp");
    let observed_request = directory.join("request.json");
    std::fs::write(
        &path,
        format!(
            r#"#!/bin/sh
while IFS= read -r line; do
  case "$line" in
    *'"method":"initialize"'*)
      printf '%s\n' '{{"jsonrpc":"2.0","id":1,"result":{{"protocolVersion":1}}}}'
      ;;
    *'"method":"session/new"'*)
      printf '%s\n' '{{"jsonrpc":"2.0","id":2,"result":{{"sessionId":"{FAKE_SESSION_ID}"}}}}'
      ;;
    *'"method":"session/set_config_option"'*)
      printf '%s\n' "$line" > '{}'
      printf '%s\n' '{{"jsonrpc":"2.0","id":3,"result":{{}}}}'
      ;;
  esac
done
"#,
            observed_request.display(),
        ),
    )
    .expect("fake config ACP script");
    let mut permissions = path.metadata().expect("metadata").permissions();
    permissions.set_mode(0o700);
    std::fs::set_permissions(&path, permissions).expect("executable");
    (path, observed_request)
}

// Reuse the transport fixtures for the ordered OpenCode/Kilo observer.
#[path = "session_stream.rs"]
mod session_stream;
