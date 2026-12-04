//! `cccc actor new-session` forwards `actor_new_session` to the daemon with the
//! same argument names as `cccc actor restart`, prints the full result on
//! success (including `runtime_confirmation_required`) and fails non-zero on a
//! daemon error. The daemon here is a stand-in over a unix socket.
#![cfg(unix)]

use cccc_contracts::DaemonRequest;
use cccc_core::HomeLayout;
use serde_json::{Value, json};
use std::io::Write;
use std::process::Stdio;
use tokio::sync::mpsc;

/// Bind a stand-in daemon on a unix socket, pointing the client at it through
/// the address file. Each request line is answered by `reply` and recorded.
fn stand_in(home: &HomeLayout, reply: Value) -> mpsc::UnboundedReceiver<DaemonRequest> {
    std::fs::create_dir_all(home.daemon_dir()).expect("daemon directory");
    let socket = home.daemon_dir().join("stand-in.sock");
    let listener = std::os::unix::net::UnixListener::bind(&socket).expect("stand-in");
    std::fs::write(
        cccc_client::address_path(home),
        json!({"v":1,"transport":"unix","path":socket,"pid":std::process::id(),
            "version":"stand-in","ts":"2026-11-09T00:00:00Z"})
        .to_string(),
    )
    .expect("stand-in address");
    let (send, recv) = mpsc::unbounded_channel();
    let reply = serde_json::to_string(&reply).expect("reply") + "\n";
    std::thread::spawn(move || {
        while let Ok((stream, _)) = listener.accept() {
            let send = send.clone();
            let reply = reply.clone();
            std::thread::spawn(move || {
                let (mut read, mut write) = (stream.try_clone().expect("clone"), stream);
                let mut line = String::new();
                let mut reader = std::io::BufReader::new(&mut read);
                while std::io::BufRead::read_line(&mut reader, &mut line).unwrap_or(0) > 0 {
                    let request: DaemonRequest =
                        serde_json::from_str(line.trim()).expect("request");
                    let _ = send.send(request);
                    if write.write_all(reply.as_bytes()).is_err() {
                        break;
                    }
                    line.clear();
                }
            });
        }
    });
    recv
}

fn run(home: &HomeLayout, args: &[&str]) -> std::process::Output {
    let mut command = std::process::Command::new(env!("CARGO_BIN_EXE_cccc"));
    // An inherited CCCC_GROUP_ID would override active.json, e.g. inside a CCCC agent.
    for (key, _) in std::env::vars().filter(|(key, _)| key.starts_with("CCCC_")) {
        command.env_remove(key);
    }
    command
        .args(args)
        .env("CCCC_HOME", home.root())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .output()
        .expect("cccc run")
}

#[test]
fn a_daemon_error_fails_and_reports_it() {
    let temp = tempfile::tempdir().expect("tempdir");
    let home = HomeLayout::from_path(temp.path().join("home")).expect("home");
    home.initialize().expect("initialize");
    let reply =
        json!({"v":1,"ok":false,"error":{"code":"actor_not_found","message":"no such actor"}});
    let _requests = stand_in(&home, reply);
    let output = run(
        &home,
        &["actor", "new-session", "ghost", "--group", "g_test"],
    );
    assert!(!output.status.success(), "expected failure");
    let stderr = String::from_utf8(output.stderr).expect("stderr");
    assert!(stderr.contains("actor_not_found"), "{stderr}");
}
