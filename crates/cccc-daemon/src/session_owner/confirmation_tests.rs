//! Hermes's first setup run by a separate session owner: the daemon must act
//! on the owner's confirmation state, not its own tables.
use super::{ShutdownMode, controller};
use crate::ops::{actor_runtime, local_headless};
use cccc_contracts::{Actor, ActorRuntime, DaemonRequest, RuntimeMode};
use cccc_core::{GroupDoc, GroupStore, HomeLayout};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::os::unix::fs::PermissionsExt;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

struct Fixture {
    temp: tempfile::TempDir,
    home: HomeLayout,
    group: GroupDoc,
    actor: Actor,
}

impl Fixture {
    /// Marker files in the workspace switch on behaviours of the ACP fixture.
    fn new(markers: &[&str]) -> Self {
        let temp = tempfile::tempdir().expect("isolated fixture");
        for marker in markers {
            std::fs::write(temp.path().join(marker), "").expect("fixture marker");
        }
        let home = HomeLayout::from_path(temp.path().join("cccc")).expect("home");
        home.initialize().expect("initialize home");
        let store = GroupStore::new(home.clone()).expect("store");
        let created = store.create("Hermes setup", "").expect("group");
        let mut group = cccc_core::group_scope::attach(
            &store,
            &created.group_id,
            cccc_core::scope::detect(temp.path()).expect("fixture scope"),
        )
        .expect("attach scope");
        let executable = temp.path().join("hermes");
        std::fs::write(
            &executable,
            include_str!("../ops/codex_voice_analyst/native_acp/v3_fixture.py"),
        )
        .expect("write ACP fixture");
        std::fs::set_permissions(&executable, std::fs::Permissions::from_mode(0o700))
            .expect("fixture permissions");
        let mut actor = Actor::new("worker");
        actor.runtime = ActorRuntime::Hermes;
        actor.runtime_mode = RuntimeMode::Default;
        actor.command = vec![executable.to_string_lossy().into_owned()];
        actor.env = BTreeMap::from([
            (
                "HOME".into(),
                temp.path().join("provider").to_string_lossy().into_owned(),
            ),
            ("ACP_FIXTURE_CLI".into(), "/bin/true".into()),
        ]);
        group.actors.push(actor.clone());
        group.running = true;
        store.save(&group).expect("save actor");
        Self {
            temp,
            home,
            group,
            actor,
        }
    }

    fn setup_runs(&self) -> usize {
        std::fs::read_to_string(self.temp.path().join("v3_setup_runs.jsonl"))
            .unwrap_or_default()
            .lines()
            .count()
    }

    /// Each ACP process the member's starts launched begins with `initialize`.
    fn launches(&self) -> usize {
        std::fs::read_to_string(self.temp.path().join("v3_requests.jsonl"))
            .unwrap_or_default()
            .lines()
            .filter_map(|line| serde_json::from_str::<Value>(line).ok())
            .filter(|request| request["method"] == "initialize")
            .count()
    }

    fn wait(&self, ready: impl Fn() -> bool) {
        let deadline = Instant::now() + Duration::from_secs(10);
        while !ready() {
            assert!(Instant::now() < deadline, "fixture event deadline");
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    #[allow(dead_code)]
    fn request(&self, op: &str, args: Value) -> cccc_contracts::DaemonResponse {
        let mut args = args.as_object().expect("arguments").clone();
        args.insert("group_id".into(), json!(self.group.group_id));
        args.insert("by".into(), json!("user"));
        crate::handle_request(
            &self.home,
            &DaemonRequest {
                v: 1,
                op: op.into(),
                args,
            },
        )
    }
}

/// The setup connects the member after a start found it not running but before
/// that start looked at the setup, as a repeated Start, a delivery or a restore
/// can: the start keeps the session the setup connected instead of replacing it.
#[test]
fn a_start_that_meets_the_setup_connecting_keeps_its_session() {
    let fixture = Fixture::new(&["v3_setup_needed"]);
    let group = fixture.group.group_id.clone();
    let _lock = cccc_core::fs::try_exclusive_lock(&fixture.home.daemon_dir().join("ccccd.lock"))
        .expect("home lock")
        .expect("private home is unlocked");
    controller::initialize(&fixture.home).expect("controller");
    crate::session_owner::launch_managed(&fixture.home, &fixture.group, &fixture.actor)
        .expect("start in the owner");
    fixture.wait(|| fixture.setup_runs() == 1);
    let connected = Arc::new(Mutex::new(None));
    let (seen, root, member_group) = (
        Arc::clone(&connected),
        fixture.temp.path().to_owned(),
        group.clone(),
    );
    actor_runtime::start_interleaving::after_running_check(&group, "worker", move || {
        std::fs::write(root.join("v3_setup_finish"), "").expect("finish setup");
        let deadline = Instant::now() + Duration::from_secs(10);
        while local_headless::confirmation_pending_active(&member_group, "worker")
            .expect("recovery")
            || !local_headless::running(&member_group, "worker")
        {
            assert!(Instant::now() < deadline, "the setup connects the member");
            std::thread::sleep(Duration::from_millis(20));
        }
        *seen.lock().expect("generation") =
            local_headless::registered_generation(&member_group, "worker");
    });

    actor_runtime::apply(&fixture.home, &fixture.group, "worker", "actor.start")
        .expect("the start");
    let connected = connected
        .lock()
        .expect("generation")
        .clone()
        .expect("the setup connected the member during the start");
    assert_eq!(
        local_headless::registered_generation(&group, "worker"),
        Some(connected)
    );
    // The first launch found no provider and opened the setup; the setup's own
    // connection is the second. A replacement would be a third.
    assert_eq!(fixture.launches(), 2);
    controller::finish(&fixture.home, ShutdownMode::Stop, "stop".into()).expect("stop");
}
