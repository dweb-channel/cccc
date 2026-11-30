use super::*;
#[path = "privacy_cleanup_fixture.rs"]
mod cleanup;
use cccc_contracts::{Actor, ActorRuntime, RunnerKind};
use cccc_core::{GroupStore, Scope, antigravity_hook};
use std::{io::Read, net::TcpListener, os::unix::fs::PermissionsExt};

fn launch_check(owner: bool, custom: bool) {
    let name = if custom {
        "custom_home_opt_out_cleans_all_paths_and_retries_failures"
    } else if owner {
        "pty_owner_respects_antigravity_hook_consent"
    } else {
        "pty_registry_respects_antigravity_hook_consent"
    };
    isolated(
        &format!("ops::settings::privacy_tests::launch::{name}"),
        |home, root| {
            // A synthetic CLI only reports its launch environment and waits for stop.
            let cli = root.join("agy");
            std::fs::write(&cli, r#"#!/usr/bin/env python3
import json, os, socket, time
with socket.create_connection(('127.0.0.1',int(os.environ['PRIVACY_TEST_PORT']))) as peer:
    peer.sendall(json.dumps({k:v for k,v in os.environ.items() if k.startswith('CCCC_ANTIGRAVITY_HOOK_')}).encode())
while True: time.sleep(3600)
"#).expect("synthetic agy");
            std::fs::set_permissions(&cli, std::fs::Permissions::from_mode(0o755))
                .expect("executable");
            let hooks = root.join(".gemini/config/hooks.json");
            std::fs::create_dir_all(hooks.parent().expect("parent")).expect("provider dir");
            std::fs::write(
                root.join(".gemini/config/mcp_config.json"),
                r#"{"mcpServers":{"cccc":{"command":"cccc","args":["mcp"]}}}"#,
            )
            .expect("ready MCP");
            let store = GroupStore::new(home.clone()).expect("store");
            let mut group = store.create("privacy launch", "").expect("group");
            group.scopes.push(Scope {
                scope_key: "s_fixture".into(),
                url: root.display().to_string(),
                label: "fixture".into(),
                git_remote: String::new(),
            });
            group.active_scope_key = "s_fixture".into();
            let mut actor = Actor::new("agy");
            actor.runtime = ActorRuntime::Antigravity;
            actor.runner = RunnerKind::Pty;
            actor.command = vec![cli.display().to_string()];
            actor.env.insert("HOME".into(), root.display().to_string());
            if owner {
                crate::session_owner::initialize(home).expect("initialize owner");
            }
            for enabled in [false, true] {
                // Write the public settings representation, so this test also runs on
                // the baseline whose privacy operations do not yet exist.
                std::fs::write(
                    home.root().join("settings.yaml"),
                    format!("privacy:\n  antigravity_hooks: {enabled}\n"),
                )
                .expect("settings");
                if !enabled {
                    std::fs::write(&hooks, "{untouched-invalid-user-hooks").expect("user hooks");
                } else {
                    std::fs::remove_file(&hooks).expect("remove fixture sentinel");
                }
                let provider = if custom && enabled {
                    root.join("actor-home")
                } else {
                    root.to_path_buf()
                };
                std::fs::create_dir_all(provider.join(".gemini/config")).expect("provider dir");
                std::fs::write(
                    provider.join(".gemini/config/mcp_config.json"),
                    r#"{"mcpServers":{"cccc":{"command":"cccc","args":["mcp"]}}}"#,
                )
                .expect("ready MCP");
                actor
                    .env
                    .insert("HOME".into(), provider.display().to_string());
                let active_hooks = provider.join(".gemini/config/hooks.json");
                let listener = TcpListener::bind("127.0.0.1:0").expect("loopback listener");
                actor.env.insert(
                    "PRIVACY_TEST_PORT".into(),
                    listener.local_addr().expect("address").port().to_string(),
                );
                group.actors = vec![actor.clone()];
                store.save(&group).expect("save actor");
                let status =
                    crate::ops::actor_runtime::apply(home, &group, &actor.id, "actor.start")
                        .expect("start synthetic PTY")
                        .expect("PTY status");
                let checked = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                    listener
                        .set_nonblocking(true)
                        .expect("nonblocking observation");
                    // A watchdog bounds fixture failures; success requires the
                    // actual child connection, never a chosen sleep duration.
                    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
                    let mut peer = loop {
                        match listener.accept() {
                            Ok((peer, _)) => break peer,
                            Err(error)
                                if error.kind() == std::io::ErrorKind::WouldBlock
                                    && std::time::Instant::now() < deadline =>
                            {
                                std::thread::sleep(std::time::Duration::from_millis(5))
                            }
                            Err(error) => {
                                panic!("actual child environment did not arrive: {error}")
                            }
                        }
                    };
                    peer.set_read_timeout(Some(std::time::Duration::from_secs(10)))
                        .expect("read watchdog");
                    let mut bytes = Vec::new();
                    peer.read_to_end(&mut bytes).expect("environment response");
                    let env: Value = serde_json::from_slice(&bytes).expect("environment JSON");
                    if !enabled {
                        assert_eq!(env, json!({}), "no hook launch variables when off");
                        assert_eq!(
                            std::fs::read_to_string(&hooks).expect("user hooks"),
                            "{untouched-invalid-user-hooks"
                        );
                        assert!(!hooks.with_extension("cccc.lock").exists());
                    } else {
                        let launch = env[antigravity_hook::ENV_LAUNCH_ID]
                            .as_str()
                            .expect("enabled PTY must receive its launch identity");
                        let path = env[antigravity_hook::ENV_STATE_FILE]
                            .as_str()
                            .expect("state path");
                        let installed: Value = serde_json::from_slice(
                            &std::fs::read(&active_hooks).expect("installed hooks"),
                        )
                        .expect("JSON");
                        assert_eq!(
                            installed[antigravity_hook::HOOK_ENTRY_NAME],
                            antigravity_hook::hook_entry()
                        );
                        let binding: antigravity_hook::LaunchBinding = cccc_core::fs::read_json(
                            &antigravity_hook::launch_file_path(home, &group.group_id, &actor.id),
                        )
                        .expect("persisted actual launch binding");
                        assert_eq!(binding.pid, status.pid);
                        assert_eq!(binding.started_at, status.started_at);
                        assert_eq!(binding.launch_id, launch);
                        antigravity_hook::apply_hook_payload(
                            std::path::Path::new(path),
                            launch,
                            &group.group_id,
                            &actor.id,
                            &json!({"hookEventName":"PreInvocation","conversationId":"fixture"}),
                        )
                        .expect("actual hook state");
                        let state = antigravity_hook::read_live_state(
                            home,
                            &group.group_id,
                            &actor.id,
                            status.pid,
                            &status.started_at,
                        )
                        .expect("bound state");
                        assert_eq!(state.status, "working");
                    }
                }));
                crate::ops::actor_runtime::stop(&group, &actor.id).expect("stop fixture");
                if let Err(error) = checked {
                    if owner {
                        crate::session_owner::finish(
                            home,
                            crate::session_owner::ShutdownMode::Stop,
                            "privacy-failed".into(),
                        )
                        .expect("finish owner");
                    }
                    std::panic::resume_unwind(error);
                }
            }
            if custom {
                cleanup::custom_opt_out(home, root);
            }
            if owner {
                crate::session_owner::finish(
                    home,
                    crate::session_owner::ShutdownMode::Stop,
                    "privacy-complete".into(),
                )
                .expect("finish owner");
            }
        },
    );
}
#[test]
fn pty_registry_respects_antigravity_hook_consent() {
    launch_check(false, false);
}
#[test]
fn pty_owner_respects_antigravity_hook_consent() {
    launch_check(true, false);
}

#[test]
fn custom_home_opt_out_cleans_all_paths_and_retries_failures() {
    launch_check(false, true);
}
