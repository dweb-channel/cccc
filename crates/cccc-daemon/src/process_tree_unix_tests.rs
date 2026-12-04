use super::protect_daemon_host;
use cccc_core::HomeLayout;
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

const MODE: &str = "CCCC_UNIX_GROUP_TEST_MODE";
const HOME: &str = "CCCC_UNIX_GROUP_TEST_HOME";
const PIDS: &str = "CCCC_UNIX_GROUP_TEST_PIDS";

#[test]
fn abrupt_daemon_exit_terminates_its_owned_process_groups() {
    if !fixture_pidfds_available() {
        eprintln!("skipping: cannot safely pin fixture processes");
        return;
    }
    let temp = tempfile::tempdir().expect("tempdir");
    let pid_path = temp.path().join("owned.pid");
    let mut host = KillOnDrop(spawn_helper("host", temp.path(), &pid_path));
    let owned = wait_for_pid(&pid_path, &mut host.0);
    let _cleanup = FixtureProcess::pin(owned, host.0.id()).expect("pin owned fixture");
    assert!(process_exists(owned));

    host.0.kill().expect("kill host");
    host.0.wait().expect("reap killed host");

    assert!(
        exits_within(owned, Duration::from_secs(10)),
        "owned process group survived SIGKILL of its daemon"
    );
}

#[test]
#[cfg(target_os = "linux")]
fn next_daemon_terminates_groups_its_killed_watchdog_left_behind() {
    if !fixture_pidfds_available() {
        eprintln!("skipping: cannot safely pin fixture processes");
        return;
    }
    let temp = tempfile::tempdir().expect("tempdir");
    let pid_path = temp.path().join("owned.pid");
    let mut host = KillOnDrop(spawn_helper("host", temp.path(), &pid_path));
    let owned = wait_for_pid(&pid_path, &mut host.0);
    let _cleanup = FixtureProcess::pin(owned, host.0.id()).expect("pin owned fixture");
    let watchdog = watchdog_of(host.0.id());
    let watchdog = FixtureProcess::pin(watchdog as i32, host.0.id()).expect("pin watchdog");

    watchdog.kill().expect("kill pinned watchdog");
    host.0.kill().expect("kill host");
    host.0.wait().expect("reap killed host");
    assert!(
        !exits_within(owned, Duration::from_secs(3)),
        "the killed watchdog cannot have terminated the group"
    );
    assert!(
        process_exists(owned),
        "the group must survive until the restart"
    );

    let done = temp.path().join("restarted");
    let mut restarted = spawn_helper("restart", temp.path(), &done);
    restarted.wait().expect("restarted daemon helper");
    assert!(done.exists(), "restarted helper did not finish");
    assert!(
        exits_within(owned, Duration::from_secs(10)),
        "the next daemon left the recorded group running"
    );
}

#[test]
fn process_group_helper() {
    match std::env::var(MODE).as_deref() {
        Ok("host") => {
            protect_daemon_host(&helper_home()).expect("protect daemon host");
            let (child, _tree) = cccc_runtime::OwnedProcessTree::spawn(
                Command::new("sleep")
                    .arg("60")
                    .stdin(Stdio::null())
                    .stdout(Stdio::null())
                    .stderr(Stdio::null()),
            )
            .expect("spawn owned group");
            std::fs::write(required(PIDS), format!("{}\n", child.id())).expect("publish owned pid");
            std::thread::sleep(Duration::from_secs(300));
        }
        Ok("restart") => {
            protect_daemon_host(&helper_home()).expect("protect restarted daemon host");
            std::fs::write(required(PIDS), b"done").expect("publish restart");
        }
        _ => {}
    }
}

fn spawn_helper(mode: &str, home: &Path, pids: &Path) -> Child {
    Command::new(std::env::current_exe().expect("test executable"))
        .args([
            "process_tree::unix_tests::process_group_helper",
            "--exact",
            "--nocapture",
        ])
        .env(MODE, mode)
        .env(HOME, home.join("home"))
        .env(PIDS, pids)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .expect("spawn daemon host helper")
}

fn helper_home() -> HomeLayout {
    HomeLayout::from_path(required(HOME)).expect("helper home")
}

fn required(name: &str) -> std::path::PathBuf {
    std::env::var_os(name)
        .map(Into::into)
        .unwrap_or_else(|| panic!("missing {name}"))
}

fn wait_for_pid(path: &Path, child: &mut Child) -> i32 {
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        if let Some(pid) = std::fs::read_to_string(path)
            .ok()
            .and_then(|text| text.trim().parse().ok())
        {
            return pid;
        }
        assert!(
            child.try_wait().expect("poll daemon fixture").is_none(),
            "daemon fixture exited before publishing its PID"
        );
        assert!(
            Instant::now() < deadline,
            "{} was not published",
            path.display()
        );
        std::thread::sleep(Duration::from_millis(20));
    }
}

/// The watchdog is the host's `sh` child; the owned group leader is `sleep`.
#[cfg(target_os = "linux")]
fn watchdog_of(host: u32) -> u32 {
    let output = Command::new("pgrep")
        .args(["-P", &host.to_string(), "-x", "sh"])
        .output()
        .expect("pgrep");
    String::from_utf8_lossy(&output.stdout)
        .trim()
        .parse()
        .expect("exactly one watchdog")
}

/// A terminated child of a still-running host stays a zombie until reaped, and a
/// zombie still answers signal 0. Only a process that can still run counts.
fn process_exists(pid: i32) -> bool {
    let output = Command::new("ps")
        .args(["-o", "stat=", "-p", &pid.to_string()])
        .output()
        .expect("ps");
    let state = String::from_utf8_lossy(&output.stdout);
    let state = state.trim();
    !state.is_empty() && !state.starts_with('Z')
}

fn exits_within(pid: i32, timeout: Duration) -> bool {
    let deadline = Instant::now() + timeout;
    while Instant::now() < deadline {
        if !process_exists(pid) {
            return true;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    false
}

/// Stops a helper daemon host even when an assertion fails first.
struct KillOnDrop(Child);

impl Drop for KillOnDrop {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

#[path = "../../test_support/fixture_process.rs"]
mod fixture_process;
use fixture_process::{FixtureProcess, fixture_pidfds_available};
