use cccc_contracts::{Actor, ActorRuntime, RunnerKind};

#[test]
fn managed_launch_preserves_errors_and_reports_task_failure() {
    let error = super::run_managed_launch(async {
        Err::<(), _>(std::io::Error::new(
            std::io::ErrorKind::PermissionDenied,
            "launch rejected",
        ))
    })
    .expect_err("provider launch failure");
    assert_eq!(error.kind(), std::io::ErrorKind::PermissionDenied);
    assert_eq!(error.to_string(), "launch rejected");

    let error = super::run_managed_launch::<_, ()>(async { panic!("fixture launch panic") })
        .expect_err("launch task failure");
    assert!(
        error
            .to_string()
            .contains("managed Agent launch task failed")
    );
    assert_eq!(
        super::run_managed_launch(async { Ok(42) }).expect("next launch"),
        42
    );
}

#[cfg(unix)]
mod structured_admission {
    use crate::ops::{actor_delivery, local_headless, runtime_delivery};
    use cccc_contracts::{Actor, ActorRuntime, Event, RuntimeMode};
    use cccc_core::{GroupDoc, GroupStore, HomeLayout};
    use serde_json::{Value, json};
    use std::collections::BTreeMap;
    use std::os::unix::fs::PermissionsExt;
    use std::time::{Duration, Instant};

    const SECRET: &str = "synthetic-admission-credential";

    struct Fixture {
        temp: tempfile::TempDir,
        home: HomeLayout,
        group: GroupDoc,
    }

    impl Fixture {
        fn new() -> Self {
            Self::with_runtime(ActorRuntime::Kiro)
        }

        fn with_runtime(runtime: ActorRuntime) -> Self {
            Self::with_markers(runtime, &[])
        }

        /// Marker files in the workspace switch on fixture behaviours that
        /// must be in place before the provider starts.
        fn with_markers(runtime: ActorRuntime, markers: &[&str]) -> Self {
            let mode = if runtime == ActorRuntime::Opencode {
                RuntimeMode::Default
            } else {
                RuntimeMode::Acp
            };
            Self::build(runtime, mode, markers)
        }

        fn build(runtime: ActorRuntime, mode: RuntimeMode, markers: &[&str]) -> Self {
            let (fixture, actor) = Self::unstarted(runtime, mode, markers);
            local_headless::start(&fixture.home, &fixture.group, &actor)
                .expect("start owned fixture");
            fixture
        }

        fn unstarted(runtime: ActorRuntime, mode: RuntimeMode, markers: &[&str]) -> (Self, Actor) {
            let temp = tempfile::tempdir().expect("isolated admission fixture");
            for marker in markers {
                std::fs::write(temp.path().join(marker), "").expect("fixture marker");
            }
            let home = HomeLayout::from_path(temp.path().join("cccc")).expect("home");
            home.initialize().expect("initialize home");
            std::fs::write(temp.path().join("AGENTS.md"), "initial instructions")
                .expect("initial instruction file");
            let store = GroupStore::new(home.clone()).expect("store");
            let group = store.create("ACP admission diagnostic", "").expect("group");
            let mut group = cccc_core::group_scope::attach(
                &store,
                &group.group_id,
                cccc_core::scope::detect(temp.path()).expect("fixture scope"),
            )
            .expect("attach scope");
            let opencode = runtime == ActorRuntime::Opencode;
            let executable = temp.path().join(match runtime {
                ActorRuntime::Opencode => "opencode",
                ActorRuntime::Hermes => "hermes",
                ActorRuntime::Kimi => "kimi",
                ActorRuntime::Qoder => "qoder",
                ActorRuntime::Vibe => "vibe-acp",
                _ => "kiro-cli",
            });
            std::fs::write(
                &executable,
                if opencode {
                    include_str!("../codex_voice_analyst/tests/opencode_v2_fixture.py")
                } else {
                    include_str!("../codex_voice_analyst/native_acp/v3_fixture.py")
                },
            )
            .expect("write ACP fixture");
            std::fs::set_permissions(&executable, std::fs::Permissions::from_mode(0o700))
                .expect("fixture permissions");
            let mut actor = Actor::new("worker");
            actor.runtime = runtime;
            actor.runtime_mode = mode;
            actor.command = vec![executable.to_string_lossy().into_owned()];
            actor.env = BTreeMap::from([
                ("AAAA_OVERLAPPING_SECRET".into(), "synthetic".into()),
                (
                    "HOME".into(),
                    temp.path().join("provider").to_string_lossy().into_owned(),
                ),
                (
                    "CODEX_HOME".into(),
                    temp.path().join("codex").to_string_lossy().into_owned(),
                ),
                ("ACP_FIXTURE_CLI".into(), "/bin/true".into()),
                ("CCCC_TEST_ADMISSION_SECRET".into(), SECRET.into()),
                (
                    "OPENCODE_FIXTURE_DIR".into(),
                    temp.path()
                        .join("opencode-events")
                        .to_string_lossy()
                        .into_owned(),
                ),
            ]);
            group.actors.push(actor.clone());
            store.save(&group).expect("save actor");
            (Self { temp, home, group }, actor)
        }

        fn put_launcher_on_path(&mut self, actor: &mut Actor) {
            let ambient_path = std::env::var_os("PATH").unwrap_or_default();
            let fixture_path = std::env::join_paths(
                std::iter::once(self.temp.path().to_path_buf())
                    .chain(std::env::split_paths(&ambient_path)),
            )
            .expect("fixture PATH");
            actor.env.insert(
                "PATH".into(),
                fixture_path.into_string().expect("Unicode fixture PATH"),
            );
            self.group.actors[0] = actor.clone();
            GroupStore::new(self.home.clone())
                .expect("store")
                .save(&self.group)
                .expect("save fixture launcher");
        }

        fn requests(&self) -> Vec<Value> {
            std::fs::read_to_string(self.temp.path().join("v3_requests.jsonl"))
                .expect("fixture requests")
                .lines()
                .map(|line| serde_json::from_str(line).expect("request"))
                .collect()
        }

        /// The arguments of each setup the member's terminal ran.
        fn setup_runs(&self) -> Vec<Value> {
            std::fs::read_to_string(self.temp.path().join("v3_setup_runs.jsonl"))
                .unwrap_or_default()
                .lines()
                .map(|line| serde_json::from_str(line).expect("setup run"))
                .collect()
        }

        fn send(&self, text: &str) -> Event {
            self.send_expecting_queue(text, 1)
        }

        fn send_expecting_queue(&self, text: &str, expected: usize) -> Event {
            let mut event = Event::new("chat.message", &self.group.group_id);
            event.by = "user".into();
            event.data = json!({"text":text,"to":["worker"],"message_mode":"send"})
                .as_object()
                .expect("message fields")
                .clone();
            let store = GroupStore::new(self.home.clone()).expect("store");
            cccc_core::ledger::append(
                &store.ledger_path(&self.group.group_id).expect("ledger"),
                &event,
            )
            .expect("source event");
            assert_eq!(
                actor_delivery::dispatch(&self.home, &self.group, &event).queued,
                expected,
                "queued deliveries for {text}"
            );
            event
        }

        fn wait(&self, ready: impl Fn() -> bool) {
            let deadline = Instant::now() + Duration::from_secs(4);
            while !ready() {
                assert!(Instant::now() < deadline, "fixture event deadline");
                std::thread::sleep(Duration::from_millis(10));
            }
        }

        fn journal(&self) -> Vec<Value> {
            let path = GroupStore::new(self.home.clone())
                .expect("store")
                .state_dir(&self.group.group_id)
                .expect("state")
                .join("headless/events.jsonl");
            std::fs::read_to_string(path)
                .expect("headless journal")
                .lines()
                .map(|line| serde_json::from_str(line).expect("journal event"))
                .collect()
        }

        fn outcome(&self, event: &Event) -> Option<String> {
            runtime_delivery::latest_state(&self.home, &self.group.group_id, "worker", &event.id)
                .expect("delivery state")
                .map(|(state, _)| state)
        }

        fn request(&self, op: &str, mut args: Value) -> cccc_contracts::DaemonResponse {
            args["group_id"] = json!(self.group.group_id);
            crate::handle_request(
                &self.home,
                &cccc_contracts::DaemonRequest {
                    v: 1,
                    op: op.into(),
                    args: args.as_object().expect("arguments").clone(),
                },
            )
        }
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            actor_delivery::shutdown_actor(&self.group.group_id, "worker");
            let _ = local_headless::stop(&self.group.group_id, "worker");
        }
    }

    fn run_with_isolated_launcher(marker: &str, test: &str) -> bool {
        if std::env::var_os(marker).is_some() {
            return false;
        }
        let temp = tempfile::tempdir().expect("isolated Actor launcher");
        let launcher = temp.path().join("cccc");
        std::fs::write(&launcher, "#!/bin/sh\nexit 1\n").expect("offline MCP launcher");
        std::fs::set_permissions(&launcher, std::fs::Permissions::from_mode(0o700))
            .expect("launcher executable");
        let output = std::process::Command::new(std::env::current_exe().expect("test binary"))
            .args([
                "--exact",
                &format!(
                    "{}::{test}",
                    module_path!().split_once("::").expect("test path").1
                ),
                "--nocapture",
            ])
            .env(marker, "1")
            .env("CCCC_LAUNCHER_PATH", launcher)
            .env("HOME", temp.path().join("home"))
            .env("CCCC_HOME", temp.path().join("cccc-home"))
            .env("CODEX_HOME", temp.path().join("codex"))
            .output()
            .expect("Actor fixture child");
        let stdout = String::from_utf8_lossy(&output.stdout);
        let stderr = String::from_utf8_lossy(&output.stderr);
        assert!(
            output.status.success()
                && stdout
                    .lines()
                    .any(|line| line.starts_with("test result: ok. 1 passed;")),
            "Actor fixture failed or did not run:\n{stdout}\n{stderr}"
        );

        true
    }

    #[test]
    fn kimi_acp_inherited_command_upgrade_loads_the_attempted_session_once() {
        if run_with_isolated_launcher(
            "KIMI_ACTOR_UPGRADE_FIXTURE_CHILD",
            "kimi_acp_inherited_command_upgrade_loads_the_attempted_session_once",
        ) {
            return;
        }
        let upgrades: [(&[&str], bool, bool); 3] = [
            (&[], false, true),
            (&["kimi", "--auto"], false, false),
            (&[], true, false),
        ];
        for (command, change_home, should_resume) in upgrades {
            let (mut fixture, mut actor) =
                Fixture::unstarted(ActorRuntime::Kimi, RuntimeMode::Acp, &[]);
            // The v0.4.62 supervisor resolved the empty command to this exact argv.
            actor.command = vec!["kimi".into(), "--yolo".into()];
            fixture.put_launcher_on_path(&mut actor);
            let control = |fixture: &Fixture, op| {
                let response = fixture.request(op, json!({"actor_id":actor.id,"by":"user"}));
                assert!(response.ok, "{op}: {:?}", response.error);
            };
            let group_id = fixture.group.group_id.clone();
            let receipt = crate::ops::runtime_session::native_acp::receipt_path(
                &fixture.home,
                &group_id,
                &actor.id,
                ActorRuntime::Kimi,
            )
            .expect("Kimi ACP receipt path");
            let saved = || cccc_core::fs::read_json::<Value>(&receipt).expect("read ACP receipt");

            control(&fixture, "actor_start");
            let first = fixture.send("BEFORE_KIMI_UPGRADE");
            fixture.wait(|| fixture.outcome(&first).as_deref() == Some("accepted"));
            control(&fixture, "actor_stop");
            let old = saved();
            assert_eq!(old["attempted"], true);

            let mut patch = json!({"command":command});
            if change_home {
                let mut environment = actor.env.clone();
                environment.insert(
                    "KIMI_CODE_HOME".into(),
                    fixture
                        .temp
                        .path()
                        .join("other-provider")
                        .to_string_lossy()
                        .into_owned(),
                );
                patch["env"] = json!(environment);
            }
            let updated = fixture.request(
                "actor_update",
                json!({"actor_id":actor.id,"by":"user","patch":patch}),
            );
            assert!(updated.ok, "{:?}", updated.error);
            let at_restart = fixture.requests().len();
            control(&fixture, "actor_start");
            fixture.group = GroupStore::new(fixture.home.clone())
                .expect("store")
                .load(&group_id)
                .expect("restarted group");
            let new = saved();
            let current_id = &new["provider_session_id"];
            assert_eq!(current_id == &old["provider_session_id"], should_resume);
            assert_ne!(new["identity"], old["identity"]);
            let requests = fixture.requests();
            let launch = &requests[at_restart..];
            assert_eq!(
                launch[1]["method"],
                if should_resume {
                    "session/load"
                } else {
                    "session/new"
                }
            );
            if should_resume {
                assert_eq!(launch[1]["params"]["sessionId"], *current_id);
                assert!(new["replaced"].is_null());
            }
            assert_eq!(launch[2]["method"], "session/set_mode");
            assert_eq!(launch[2]["params"]["modeId"], "auto");
            assert_eq!(launch[2]["params"]["sessionId"], *current_id);

            let second = fixture.send("AFTER_KIMI_UPGRADE");
            fixture.wait(|| fixture.outcome(&second).as_deref() == Some("accepted"));
            let requests = fixture.requests();
            let prompts = requests
                .iter()
                .filter(|request| request["method"] == "session/prompt")
                .collect::<Vec<_>>();
            assert_eq!(prompts.len(), 2);
            assert!(prompts[0].to_string().contains("BEFORE_KIMI_UPGRADE"));
            assert!(prompts[1].to_string().contains("AFTER_KIMI_UPGRADE"));
            assert_eq!(prompts[1]["params"]["sessionId"], *current_id);
        }
    }

    #[test]
    fn qoder_login_refusal_pauses_delivery_until_the_user_retries() {
        check_authentication_pause_and_retry(
            ActorRuntime::Qoder,
            "v3_qoder_needs_login",
            "qoder_login_required",
            "qoder login",
        );
    }

    #[test]
    fn vibe_credential_refusal_pauses_delivery_until_the_user_retries() {
        check_authentication_pause_and_retry(
            ActorRuntime::Vibe,
            "v3_vibe_needs_credentials",
            "vibe_credentials_required",
            "vibe-acp --setup",
        );
    }

    fn check_authentication_pause_and_retry(
        runtime: ActorRuntime,
        marker: &str,
        code: &str,
        instruction: &str,
    ) {
        let (mut fixture, mut actor) = Fixture::unstarted(runtime, RuntimeMode::Acp, &[marker]);
        // An omitted command is resolved by the supervisor on every start.
        // Keep the provider on the actor's private PATH so this exercises that path.
        actor.command.clear();
        fixture.put_launcher_on_path(&mut actor);
        let store = GroupStore::new(fixture.home.clone()).expect("store");
        let group_id = &fixture.group.group_id;
        let receipt = crate::ops::runtime_session::native_acp::receipt_path(
            &fixture.home,
            group_id,
            &actor.id,
            runtime,
        )
        .expect("ACP receipt path");
        assert!(!receipt.exists());

        let event = fixture.send("PENDING_BEFORE_LOGIN");
        fixture.wait(|| fixture.outcome(&event).as_deref() == Some("failed"));
        assert!(!local_headless::running(group_id, &actor.id));
        let ledger_path = store.ledger_path(group_id).expect("ledger path");
        let events = cccc_core::ledger::read_all(&ledger_path).expect("delivery state");
        let failure = events
            .iter()
            .rfind(|row| row.kind == "runtime.delivery" && row.data["source_event_id"] == event.id)
            .expect("login refusal written to the ledger");
        assert_eq!(failure.data["retryable"], true);
        assert!(!events.iter().any(|row| row.kind == "system.notify"));
        let paused = fixture.request("actor_list", json!({}));
        assert!(paused.ok, "{:?}", paused.error);
        assert_eq!(
            paused.result["actors"][0]["runtime_confirmation_paused"],
            true
        );
        assert_eq!(
            paused.result["actors"][0]["runtime_confirmation_pause_reason"],
            code
        );
        let second = fixture.send_expecting_queue("PENDING_DURING_LOGIN_PAUSE", 0);
        assert_eq!(fixture.outcome(&second), None);
        assert_eq!(
            fixture
                .journal()
                .iter()
                .filter(
                    |row| row["type"] == "headless.session.exited" && row["data"]["reason"] == code
                )
                .count(),
            1,
        );
        let paused = crate::ops::actor_runtime::apply(
            &fixture.home,
            &fixture.group,
            &actor.id,
            "actor.start",
        )
        .expect_err("automatic start stays paused");
        assert_eq!(paused.code, code);
        assert!(paused.message.contains(instruction));
        let requests = fixture.requests();
        assert_eq!(
            requests
                .iter()
                .filter(|request| request["method"] == "session/new")
                .count(),
            1
        );
        assert!(
            !requests
                .iter()
                .any(|request| request["method"] == "session/prompt")
        );
        assert!(!receipt.exists());

        // The fixture can now accept a session. The normal explicit Start path
        // redispatches both pending messages to that session once.
        std::fs::remove_file(fixture.temp.path().join(marker)).expect("admit the fixture session");
        let started = fixture.request("actor_start", json!({"actor_id":actor.id,"by":"user"}));
        assert!(started.ok, "{:?}", started.error);
        assert_eq!(
            started.result["actor"]["runtime_confirmation_paused"],
            false
        );
        assert_eq!(
            started.result["actor"]["runtime_confirmation_pause_reason"],
            Value::Null
        );
        fixture.wait(|| {
            fixture.outcome(&event).as_deref() == Some("accepted")
                && fixture.outcome(&second).as_deref() == Some("accepted")
        });
        let requests = fixture.requests();
        let setup = requests
            .iter()
            .rfind(|req| req["method"] == "session/new")
            .expect("session establishment");
        assert_eq!(setup["params"]["mcpServers"][0]["name"], "cccc");
        assert_eq!(
            requests
                .iter()
                .filter(|req| req["method"] == "session/prompt")
                .count(),
            2
        );
        assert_eq!(
            requests
                .iter()
                .filter(|req| req["method"] == "session/new")
                .count(),
            2
        );
        assert!(receipt.exists());
    }

    #[test]
    fn qoder_login_pause_reports_the_effective_profile_after_start_rollback() {
        use cccc_core::profiles::ProfileStore;
        let (fixture, actor) = Fixture::unstarted(
            ActorRuntime::Qoder,
            RuntimeMode::Acp,
            &["v3_qoder_needs_login"],
        );
        let profile = ProfileStore::new(fixture.home.clone())
            .expect("profiles")
            .upsert(
                json!({"name":"Qoder fixture","runtime":"qoder","runtime_mode":"acp","command":actor.command,
                    "env":{"ACP_FIXTURE_CLI":"/bin/true"}})
                .as_object()
                .expect("profile")
                .clone(),
                None,
            )
            .expect("save Qoder profile");
        GroupStore::new(fixture.home.clone())
            .expect("store")
            .mutate(&fixture.group.group_id, |group| {
                let member = &mut group.actors[0];
                member.runtime = ActorRuntime::Custom;
                member.profile_id = profile["id"].as_str().expect("profile id").to_owned();
                member.normalize_runtime_constraints();
                Ok(())
            })
            .expect("save member with an earlier profile snapshot");

        let started = fixture.request("actor_start", json!({"actor_id":actor.id,"by":"user"}));
        assert_eq!(
            started.error.expect("sign-in refusal").code,
            "qoder_login_required"
        );
        let result = fixture.request("actor_list", json!({})).result;
        let row = &result["actors"][0];
        assert_eq!(row["runtime"], "custom");
        assert_eq!(row["runtime_confirmation_paused"], true);
        assert_eq!(
            row["runtime_confirmation_pause_reason"],
            "qoder_login_required"
        );
    }

    #[test]
    fn qoder_failed_restart_or_new_session_keeps_the_sign_in_error_and_saved_session() {
        for op in ["actor_restart", "actor_new_session"] {
            let fixture = Fixture::with_markers(ActorRuntime::Qoder, &[]);
            let event = fixture.send("ORIGINAL_SESSION_TURN");
            fixture.wait(|| fixture.outcome(&event).as_deref() == Some("accepted"));
            let group = &fixture.group.group_id;
            let receipt = || {
                crate::ops::runtime_session::snapshot(&fixture.home, group, "worker")
                    .expect("read receipt")
                    .expect("saved receipt")
            };
            let before = receipt();
            assert_eq!(before["attempted"], true);
            std::fs::write(fixture.temp.path().join("v3_qoder_needs_login"), "")
                .expect("require sign-in");
            let response = fixture.request(op, json!({"actor_id":"worker","by":"user"}));
            let error = response.error.expect("sign-in refusal");
            assert_eq!(error.code, "qoder_login_required", "{op}");
            assert_eq!(error.details["previous_runtime_stopped"], true);
            assert!(!local_headless::running(group, "worker"));
            assert_eq!(receipt(), before, "{op} must keep the saved conversation");
            let rows = fixture.request("actor_list", json!({})).result;
            assert_eq!(
                rows["actors"][0]["runtime_confirmation_pause_reason"],
                "qoder_login_required"
            );
        }
    }

    #[test]
    fn switching_out_of_acp_does_not_keep_the_preview_authentication_pause() {
        let (fixture, actor) = Fixture::unstarted(
            ActorRuntime::Vibe,
            RuntimeMode::Acp,
            &["v3_vibe_needs_credentials"],
        );
        let refused = fixture.request("actor_start", json!({"actor_id":actor.id,"by":"user"}));
        assert_eq!(
            refused.error.expect("credential refusal").code,
            "vibe_credentials_required"
        );
        let updated = fixture.request(
            "actor_update",
            json!({"actor_id":actor.id,"by":"user","patch":{"runtime_mode":"default","command":[]}}),
        );
        assert!(updated.error.is_none(), "{:?}", updated.error);
        let result = fixture.request("actor_list", json!({})).result;
        let row = &result["actors"][0];
        assert_eq!(row["runner_effective"], "pty");
        assert_eq!(row["runtime_confirmation_paused"], false);
        assert!(row["runtime_confirmation_pause_reason"].is_null());
    }

    #[test]
    fn prepared_managed_input_stays_bound_to_its_validated_generation() {
        use std::sync::atomic::{AtomicBool, Ordering};

        let fixture = Fixture::new();
        let actor = &fixture.group.actors[0];
        let generation = || {
            local_headless::registered_generation(&fixture.group.group_id, &actor.id)
                .expect("registered managed holder")
                .0
        };
        let old = generation();
        local_headless::stop(&fixture.group.group_id, &actor.id).expect("stop old holder");
        local_headless::start(&fixture.home, &fixture.group, actor).expect("start replacement");
        let current = generation();
        assert_ne!(current, old);
        let cancelled = AtomicBool::new(false);
        let started = AtomicBool::new(false);
        let event = Event::new("chat.message", &fixture.group.group_id);
        let submit = |generation| {
            local_headless::submit_prepared(
                &fixture.home,
                &fixture.group,
                actor,
                generation,
                std::slice::from_ref(&event),
                "GENERATION_BOUND_INPUT",
                &cancelled,
                &started,
            )
        };
        assert!(matches!(
            submit(&old),
            local_headless::BatchSubmission::Deferred
        ));
        assert!(!started.load(Ordering::Acquire));
        assert!(
            !fixture
                .requests()
                .iter()
                .any(|request| request.to_string().contains("GENERATION_BOUND_INPUT"))
        );

        assert!(matches!(
            submit(&current),
            local_headless::BatchSubmission::Accepted(_)
        ));
        assert!(started.load(Ordering::Acquire));
        assert_eq!(
            fixture
                .requests()
                .iter()
                .filter(|request| request.to_string().contains("GENERATION_BOUND_INPUT"))
                .count(),
            1
        );
    }

    #[test]
    fn opencode_actor_delivery_uses_ordinary_input_on_its_bound_session() {
        if run_with_isolated_launcher(
            "OPENCODE_ACTOR_FIXTURE_CHILD",
            "opencode_actor_delivery_uses_ordinary_input_on_its_bound_session",
        ) {
            return;
        }
        let fixture = Fixture::with_runtime(ActorRuntime::Opencode);
        let event = fixture.send("OPENCODE_ACTOR_DELIVERY");
        fixture.wait(|| fixture.outcome(&event).as_deref() == Some("accepted"));
        let root = fixture.temp.path().join("opencode-events");
        let requests = std::fs::read_to_string(root.join("requests.jsonl"))
            .expect("HTTP admission trace")
            .lines()
            .map(|line| serde_json::from_str::<Value>(line).expect("request"))
            .collect::<Vec<_>>();
        assert_eq!(requests.len(), 1);
        assert_eq!(requests[0]["sessionID"], "ses_chet_fixture");
        assert!(requests[0].get("delivery").is_none());
        assert!(
            requests[0]["text"]
                .as_str()
                .expect("Actor HTTP request text")
                .contains("OPENCODE_ACTOR_DELIVERY")
        );
        assert!(
            !root.join("terminal-inputs.jsonl").exists(),
            "Actor input uses HTTP, not its viewer"
        );
    }

    #[test]
    fn cancel_reaches_a_written_prompt_and_an_idle_cancel_keeps_the_session() {
        let fixture = Fixture::new();
        let group = fixture.group.group_id.clone();
        let generation =
            local_headless::structured_state(&group, "worker").expect("running")["generation"]
                .as_str()
                .expect("generation")
                .to_owned();
        let requests = || {
            std::fs::read_to_string(fixture.temp.path().join("v3_requests.jsonl"))
                .unwrap_or_default()
        };
        let working = || {
            local_headless::structured_state(&group, "worker").expect("running")["working"]
                .as_bool()
                .expect("working")
        };
        assert!(!working(), "an idle session offers no cancel");
        assert!(
            !local_headless::cancel_turn(&group, "worker", &generation).expect("idle cancel"),
            "an idle session has nothing to cancel"
        );
        let delayed = fixture.send("DELAY_RECEIPT");
        fixture.wait(|| requests().contains("DELAY_RECEIPT"));
        // The provider has reported nothing, yet the written prompt is shown as
        // work the cancel control can stop.
        fixture.wait(working);
        assert!(
            !fixture
                .journal()
                .iter()
                .any(|item| item["type"] == "headless.turn.started"),
            "the provider has not started the turn"
        );
        assert!(
            local_headless::cancel_turn(&group, "worker", &generation).expect("cancel"),
            "a written prompt is cancellable before the provider reports it started"
        );
        fixture.wait(|| requests().contains("session/cancel"));
        // The provider ends it as cancelled: delivered, then cancelled, as a
        // started turn's cancel is recorded.
        fixture.wait(|| fixture.outcome(&delayed).as_deref() == Some("accepted"));
        fixture.wait(|| {
            fixture
                .journal()
                .iter()
                .any(|item| item["type"] == "headless.turn.cancelled")
        });
        fixture.wait(|| !working());
        let next = fixture.send("AFTER_CANCEL");
        fixture.wait(|| fixture.outcome(&next).as_deref() == Some("accepted"));
        let state = local_headless::structured_state(&group, "worker").expect("same owner");
        assert_eq!(state["running"], true);
        assert_eq!(state["generation"], generation.as_str());
    }

    /// A requested cancel alone does not confirm that a turn was cancelled. An
    /// error or a missing stop reason after it fails the turn with that reason;
    /// an end_turn answer stays cancelled, because some agents answer a cancel
    /// that way.
    #[test]
    fn a_cancel_records_an_error_or_missing_stop_reason_as_a_failure() {
        for (prompt, kind, reason) in [
            (
                "KEEP_OPEN UNKNOWN_AFTER_CANCEL",
                "headless.turn.failed",
                Some("unknown_execution"),
            ),
            (
                "KEEP_OPEN EMPTY_AFTER_CANCEL",
                "headless.turn.failed",
                Some("without a stop reason"),
            ),
            (
                "KEEP_OPEN END_AFTER_CANCEL",
                "headless.turn.cancelled",
                None,
            ),
        ] {
            let fixture = Fixture::new();
            let group = fixture.group.group_id.clone();
            let generation =
                local_headless::structured_state(&group, "worker").expect("running")["generation"]
                    .as_str()
                    .expect("generation")
                    .to_owned();
            let event = fixture.send(prompt);
            fixture.wait(|| fixture.outcome(&event).as_deref() == Some("accepted"));
            assert!(
                local_headless::cancel_turn(&group, "worker", &generation).expect("cancel"),
                "{prompt}: the open turn is cancellable"
            );
            fixture.wait(|| fixture.journal().iter().any(|item| item["type"] == kind));
            let journal = fixture.journal();
            let settled: Vec<_> = journal
                .iter()
                .filter_map(|item| item["type"].as_str())
                .filter(|kind| {
                    matches!(
                        *kind,
                        "headless.turn.failed"
                            | "headless.turn.cancelled"
                            | "headless.turn.completed"
                    )
                })
                .collect();
            assert_eq!(settled, [kind], "{prompt}: settled once, as {kind}");
            if let Some(reason) = reason {
                let failed = journal
                    .iter()
                    .find(|item| item["type"] == kind)
                    .expect("failed turn");
                assert!(
                    failed["data"]["error"]
                        .as_str()
                        .is_some_and(|error| error.contains(reason)),
                    "{prompt}: the provider's reason is kept: {failed}"
                );
            }
            let next = fixture.send("AFTER_CANCEL");
            fixture.wait(|| fixture.outcome(&next).as_deref() == Some("accepted"));
        }
    }

    /// A Hermes profile without a provider advertises only its own setup. The
    /// member's terminal runs it while messages wait; when it exits the member
    /// connects once, opens its own terminal and gets them.
    #[test]
    fn hermes_first_setup_runs_in_the_member_terminal_and_connects_once_it_exits() {
        let fixture = Fixture::build(
            ActorRuntime::Hermes,
            RuntimeMode::Default,
            &["v3_setup_needed"],
        );
        let group = fixture.group.group_id.clone();
        let root = fixture.temp.path().to_path_buf();
        fixture.wait(|| !fixture.setup_runs().is_empty());
        assert_eq!(fixture.setup_runs(), [json!(["acp", "--setup"])]);
        assert!(local_headless::confirmation_terminal_owns(&group, "worker").expect("owner"));
        assert!(local_headless::confirmation_pending_active(&group, "worker").expect("recovery"));
        assert!(!local_headless::running(&group, "worker"));
        let event = fixture.send("AFTER_SETUP");
        std::fs::write(root.join("v3_setup_finish"), "").expect("finish the setup");
        fixture.wait(|| fixture.outcome(&event).as_deref() == Some("accepted"));
        assert!(local_headless::running(&group, "worker"));
        fixture.wait(|| root.join("v3_viewer_ready").exists());
        let requests = fixture.requests();
        // One session refused before the setup, one created after it.
        assert_eq!(
            requests
                .iter()
                .filter(|request| request["method"] == "session/new")
                .count(),
            2
        );
        assert_eq!(
            requests
                .iter()
                .filter(|request| request["method"] == "session/prompt"
                    && request.to_string().contains("AFTER_SETUP"))
                .count(),
            1
        );
        assert_eq!(fixture.setup_runs().len(), 1);
        assert!(!local_headless::confirmation_paused(&group, "worker").expect("pause"));
    }

    /// A Hermes that stopped reading leaves the protocol loop blocked on its
    /// write; stop must still end within its deadlines and say the cancel was
    /// never confirmed.
    #[test]
    fn stopping_a_hermes_that_stopped_reading_is_bounded_and_unconfirmed() {
        let fixture = Fixture::with_markers(ActorRuntime::Hermes, &["v3_stall_stdin"]);
        let group = fixture.group.group_id.clone();
        // 480 KiB exceeds Darwin's 64 KiB pipe while leaving room for the ACP
        // JSON envelope below 1 MiB instead of relying on an oversized frame.
        let event = fixture.send(&"STALLED PROMPT ".repeat(32 * 1024));
        fixture.wait(|| fixture.outcome(&event).as_deref() == Some("claimed"));
        // The prompt write cannot finish; give it time to fill the pipe.
        std::thread::sleep(Duration::from_millis(300));
        assert_eq!(fixture.outcome(&event).as_deref(), Some("claimed"));
        // A prompt still being written is nothing a cancel could reach yet.
        assert_eq!(
            local_headless::structured_state(&group, "worker").expect("running")["working"],
            false
        );
        actor_delivery::shutdown_actor(&group, "worker");
        let started = Instant::now();
        local_headless::stop(&group, "worker").expect("stop a stalled Hermes");
        assert!(
            started.elapsed() < Duration::from_secs(8),
            "stop is bounded"
        );
        let journal = fixture.journal();
        let stopped = journal
            .iter()
            .rfind(|item| item["type"] == "headless.session.stopped")
            .expect("stopped event");
        assert_eq!(stopped["data"]["interrupt"]["acp"], "unconfirmed");
    }

    #[test]
    fn instruction_change_before_first_delivery_is_retried_after_unconfirmed_admission() {
        let fixture = Fixture::new();
        std::fs::write(
            fixture.temp.path().join("AGENTS.md"),
            "updated instructions",
        )
        .expect("update instruction file");

        let uncertain = fixture.send("REJECT_BEFORE_RECEIPT");
        fixture.wait(|| fixture.outcome(&uncertain).as_deref() == Some("ambiguous"));
        let accepted = fixture.send("AFTER_UNCONFIRMED_ADMISSION");
        fixture.wait(|| fixture.outcome(&accepted).as_deref() == Some("accepted"));
        let later = fixture.send("AFTER_CONFIRMED_ADMISSION");
        fixture.wait(|| fixture.outcome(&later).as_deref() == Some("accepted"));

        let requests = std::fs::read_to_string(fixture.temp.path().join("v3_requests.jsonl"))
            .expect("fixture requests");
        let prompts = requests
            .lines()
            .map(|line| serde_json::from_str::<Value>(line).expect("request"))
            .filter(|request| request["method"] == "session/prompt")
            .filter_map(|request| {
                request["params"]["prompt"][0]["text"]
                    .as_str()
                    .map(str::to_owned)
            })
            .collect::<Vec<_>>();
        let prompt = |needle: &str| {
            prompts
                .iter()
                .find(|text| text.contains(needle))
                .unwrap_or_else(|| panic!("missing prompt: {needle}"))
        };
        assert!(prompt("REJECT_BEFORE_RECEIPT").contains("INSTRUCTION FILES CHANGED"));
        assert!(prompt("AFTER_UNCONFIRMED_ADMISSION").contains("INSTRUCTION FILES CHANGED"));
        assert!(!prompt("AFTER_CONFIRMED_ADMISSION").contains("INSTRUCTION FILES CHANGED"));
    }
}

#[cfg(target_os = "linux")]
mod launch_lifetime {
    use super::super::run_managed_launch;
    use cccc_runtime::OwnedProcessTree;
    use std::io::{BufRead, BufReader, Write};
    use std::process::{Child, Command, Stdio};
    use std::sync::mpsc::{self, Receiver};
    use std::time::Duration;

    const FIXTURE_ENV: &str = "CCCC_TEST_MANAGED_PARENT_DEATH";
    const FIXTURE_TEST: &str =
        "ops::local_headless::supervisor_managed_tests::launch_lifetime::parent_bound_child";

    #[test]
    fn parent_bound_child() {
        if std::env::var_os(FIXTURE_ENV).is_none() {
            return;
        }
        nix::sys::prctl::set_pdeathsig(nix::sys::signal::Signal::SIGTERM)
            .expect("bind fixture to its spawning thread, like Grok ACP");
        println!("\nCCCC_CHILD_READY");
        for line in std::io::stdin().lock().lines() {
            match line.expect("fixture input").as_str() {
                "ping" => println!("CCCC_CHILD_PONG"),
                "stop" => return,
                other => panic!("unexpected fixture input: {other}"),
            }
        }
    }

    struct Probe {
        child: Child,
        tree: OwnedProcessTree,
        lines: Receiver<String>,
    }

    impl Probe {
        fn spawn() -> std::io::Result<Self> {
            let (mut child, tree) = OwnedProcessTree::spawn(
                Command::new(std::env::current_exe()?)
                    .args(["--exact", FIXTURE_TEST, "--nocapture"])
                    .env(FIXTURE_ENV, "1")
                    .stdin(Stdio::piped())
                    .stdout(Stdio::piped()),
            )?;
            let stdout = child.stdout.take().expect("fixture stdout");
            let (sender, lines) = mpsc::channel();
            std::thread::spawn(move || {
                for line in BufReader::new(stdout).lines() {
                    let Ok(line) = line else { break };
                    if sender.send(line).is_err() {
                        break;
                    }
                }
            });
            let probe = Self { child, tree, lines };
            probe.expect_line("CCCC_CHILD_READY");
            Ok(probe)
        }

        fn expect_line(&self, expected: &str) {
            let deadline = std::time::Instant::now() + Duration::from_secs(5);
            loop {
                let line = self
                    .lines
                    .recv_timeout(deadline.saturating_duration_since(std::time::Instant::now()))
                    .expect("managed child must remain connected after the launch caller exits");
                if line == expected {
                    return;
                }
            }
        }

        fn send(&mut self, line: &str) {
            writeln!(self.child.stdin.as_mut().expect("fixture stdin"), "{line}")
                .expect("managed child must accept input after the launch caller exits");
        }
    }

    impl Drop for Probe {
        fn drop(&mut self) {
            let _ = self.tree.terminate();
            let _ = self.child.wait();
        }
    }

    #[test]
    fn managed_process_survives_its_launch_caller_and_still_stops() {
        for inside_async_runtime in [false, true] {
            let mut probe = std::thread::spawn(move || {
                let launch = || {
                    run_managed_launch(async {
                        // Spawning after an await must also use a daemon-lifetime thread.
                        tokio::time::sleep(Duration::from_millis(1)).await;
                        Probe::spawn()
                    })
                    .expect("launch managed child")
                };
                if inside_async_runtime {
                    tokio::runtime::Builder::new_current_thread()
                        .enable_all()
                        .build()
                        .expect("caller runtime")
                        .block_on(async { launch() })
                } else {
                    launch()
                }
            })
            .join()
            .expect("launch caller exits");
            probe.send("ping");
            probe.expect_line("CCCC_CHILD_PONG");
            probe.send("stop");
            let deadline = std::time::Instant::now() + Duration::from_secs(5);
            loop {
                if let Some(status) = probe
                    .tree
                    .try_wait(|| probe.child.try_wait())
                    .expect("poll stopped child")
                {
                    assert!(status.success(), "explicit stop must complete normally");
                    break;
                }
                assert!(
                    std::time::Instant::now() < deadline,
                    "managed child failed to stop"
                );
                std::thread::sleep(Duration::from_millis(10));
            }
        }
    }
}

#[cfg(unix)]
#[test]
fn managed_terminal_submit_key_io_error_after_payload_is_unconfirmed_without_retry() {
    use super::BatchSubmission;
    use super::supervisor::{reconcile_owner_submission, submit_managed_terminal_input};
    use cccc_contracts::ActorSubmit;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::time::{Duration, Instant};

    let temp = tempfile::tempdir().expect("isolated pty fixture");
    let ready = temp.path().join("ready");
    let out = temp.path().join("out");
    let group_id = format!("g_partial_pty_{}", std::process::id());
    let mut actor = Actor::new("managed-viewer");
    actor.runtime = ActorRuntime::Custom;
    actor.submit = ActorSubmit::Enter;

    // 0-byte control: before any PTY exists, submission defers with started=false.
    let cancelled = AtomicBool::new(false);
    let started = AtomicBool::new(false);
    let absent = submit_managed_terminal_input(&group_id, &actor, "hello", &cancelled, &started);
    assert_eq!(absent, BatchSubmission::Deferred);
    assert!(!started.load(Ordering::Acquire));
    assert_eq!(
        reconcile_owner_submission(Some(absent), started.load(Ordering::Acquire)),
        BatchSubmission::Deferred
    );

    // Real PTY that reads the 5-byte payload then exits before the submit key is written,
    // forcing a post-payload I/O failure while cancelled stays false.
    let mut env = std::collections::BTreeMap::new();
    env.insert("READY".into(), ready.to_string_lossy().into_owned());
    env.insert("OUT".into(), out.to_string_lossy().into_owned());
    cccc_runtime::start(cccc_runtime::LaunchSpec {
        group_id: group_id.clone(),
        actor_id: actor.id.clone(),
        runner: RunnerKind::Pty,
        command: vec![
            "sh".into(),
            "-c".into(),
            "stty raw -echo; touch \"$READY\"; dd bs=1 count=5 of=\"$OUT\" 2>/dev/null; exit 0"
                .into(),
        ],
        cwd: temp.path().into(),
        env,
        cols: 80,
        rows: 24,
    })
    .expect("start real pty");
    struct Cleanup(String, String);
    impl Drop for Cleanup {
        fn drop(&mut self) {
            let _ = cccc_runtime::stop(&self.0, &self.1);
        }
    }
    let _cleanup = Cleanup(group_id.clone(), actor.id.clone());

    let deadline = Instant::now() + Duration::from_secs(3);
    while !ready.exists() && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(5));
    }
    assert!(ready.exists(), "pty fixture did not become ready");

    // 0-byte pre-write rejection on a live PTY (empty trimmed input -> NotWritten):
    // started resets to false so owner reconciliation keeps Deferred.
    let pre_write = submit_managed_terminal_input(&group_id, &actor, "\r\n", &cancelled, &started);
    assert_eq!(pre_write, BatchSubmission::Deferred);
    assert!(!started.load(Ordering::Acquire));
    assert_eq!(
        reconcile_owner_submission(Some(pre_write), started.load(Ordering::Acquire)),
        BatchSubmission::Deferred
    );

    // Payload is written and received, then submit-key write fails after process exit.
    let outcome = submit_managed_terminal_input(&group_id, &actor, "hello", &cancelled, &started);
    assert!(!cancelled.load(Ordering::Acquire));
    assert_eq!(
        std::fs::read_to_string(&out).expect("payload reached pty"),
        "hello"
    );
    assert_eq!(
        outcome,
        BatchSubmission::Unconfirmed,
        "post-payload submit-key failure must not collapse into Deferred retry"
    );
    assert!(started.load(Ordering::Acquire));
}
#[cfg(unix)]
#[test]
fn managed_owner_acceptance_keeps_the_wire_outcome_and_optional_evidence() {
    use super::BatchSubmission;
    use cccc_contracts::event::DeliveryEvidence;
    use serde_json::json;

    let old = json!({"backend":"managed","outcome":"Accepted","started":true});
    assert_eq!(
        BatchSubmission::from_owner_result(&old),
        Some(BatchSubmission::Accepted(None))
    );
    for evidence in [
        DeliveryEvidence::TerminalWritten,
        DeliveryEvidence::ChannelAccepted,
    ] {
        let accepted = BatchSubmission::Accepted(Some(evidence));
        let result = accepted.owner_result(true);
        assert_eq!(result["outcome"], "Accepted");
        assert_eq!(result["delivery_evidence"], json!(evidence));
        assert_eq!(BatchSubmission::from_owner_result(&result), Some(accepted));
    }
}
