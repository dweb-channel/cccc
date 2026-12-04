//! A Web Model has no process to stop: what ends in a switch is its turn and its
//! route. These run through real dispatch; no browser or provider is involved.
use super::*;
use cccc_core::{integration_state, web_model_connectors as connectors};

const BROWSER: &str = "web_model_browser";

/// On Unix, a child spawned by a concurrently running test can keep an
/// inherited copy of the lock's descriptor until it execs, and the flock
/// with it, so a released lock can stay busy until that copy closes.
fn after_browser_work(mut attempt: impl FnMut() -> DaemonResponse) -> DaemonResponse {
    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        let response = attempt();
        let busy = response
            .error
            .as_ref()
            .is_some_and(|error| error.code == "actor_browser_busy");
        if !busy || Instant::now() >= deadline {
            return response;
        }
        std::thread::sleep(Duration::from_millis(10));
    }
}

impl Fixture {
    /// `x` as a running browser Web Model, ready to claim work.
    fn browser_member(&self) {
        self.mutate(|doc| {
            doc.running = true;
            let actor = &mut doc.actors[0];
            actor.runtime = ActorRuntime::WebModel;
            actor.runner = cccc_contracts::RunnerKind::Headless;
            actor.command.clear();
            actor.env.clear();
            actor.normalize_runtime_constraints();
        });
    }

    fn message(&self, text: &str) -> Event {
        let path = self.store().ledger_path(&self.group_id).expect("ledger");
        let mut message = Event::new("chat.message", &self.group_id);
        message.by = "user".into();
        message.data.insert("text".into(), json!(text));
        message.data.insert("to".into(), json!(["x"]));
        message.data.insert("message_mode".into(), json!("send"));
        ledger::append(&path, &message).expect("message");
        message
    }

    fn wait_next(&self, extra: Value) -> serde_json::Map<String, Value> {
        let mut args = json!({"actor_id": "x", "by": "x", "transport": BROWSER});
        args.as_object_mut()
            .expect("args")
            .extend(extra.as_object().cloned().expect("extra"));
        let response = self.request("runtime_wait_next_turn", args);
        assert!(response.ok, "{:?}", response.error);
        response.result
    }

    fn claim(&self) -> Value {
        let wait = self.wait_next(json!({}));
        assert_eq!(wait["status"], "work_available", "{wait:?}");
        wait["turn"].clone()
    }

    /// The durable mark a browser writes before it submits a claimed turn.
    fn fence(&self, turn: &Value) {
        let store = self.store();
        integration_state::group_update(
            &store,
            &self.group_id,
            "web_model_browser_targets",
            |targets| {
                targets["x"] = json!({
                    "last_delivery_turn_id": turn["turn_id"],
                    "last_delivery_status": "submitting",
                });
                Ok(())
            },
        )
        .expect("target");
    }

    fn record(&self, turn: &Value, state: &str) -> DaemonResponse {
        self.request(
            "web_model_browser_delivery_record",
            json!({
                "actor_id": "x",
                "by": "x",
                "turn_id": turn["turn_id"],
                "event_ids": turn["event_ids"],
                "delivery_id": "delivery",
                "browser_delivery": {"state": state, "detail": "test", "provider": "chatgpt"},
            }),
        )
    }

    fn active_turn(&self) -> String {
        crate::ops::runtime_state::actor_state(&self.home, &self.group_id, "x").expect("state")
            ["active_turn_id"]
            .as_str()
            .unwrap_or_default()
            .to_owned()
    }

    /// The messages waiting for `x`, leaving out the switch's own handoff.
    pub(super) fn pending(&self) -> Vec<String> {
        let group = self.group();
        let actor = actors::find(&group, "x").expect("member");
        runtime_delivery::pending_sources(&self.home, &group, actor, 20)
            .expect("pending")
            .into_iter()
            .filter(|event| event.kind == "chat.message")
            .map(|event| event.id)
            .collect()
    }

    fn transport(&self, event: &Event) -> String {
        runtime_delivery::latest_state(&self.home, &self.group_id, "x", &event.id)
            .expect("state")
            .expect("delivery")
            .1
    }

    /// A pairing bound for the member's current generation.
    fn bound_route(&self) {
        connectors::configure_provider(&self.home, "chatgpt_web").expect("shared");
        let shared = connectors::load(&self.home).expect("store");
        let id = shared[0]["connector_id"].as_str().expect("id").to_owned();
        let generation = actors::generation_identity(&self.actor());
        let pairing =
            connectors::begin_pairing(&self.home, &id, &self.group_id, "x", &generation, false)
                .expect("pairing");
        connectors::accept_pairing(
            &self.home,
            &id,
            pairing["code"].as_str().expect("code"),
            "session",
        )
        .expect("accepted");
        connectors::confirm_pairing(
            &self.home,
            &id,
            &self.group_id,
            "x",
            &generation,
            pairing["pairing_id"].as_str().expect("pairing id"),
            "https://chatgpt.com/c/old-conversation",
        )
        .expect("bound");
    }

    fn has_route(&self) -> bool {
        connectors::load(&self.home)
            .expect("store")
            .iter()
            .any(|c| {
                c["bindings"]
                    .as_object()
                    .is_some_and(|bindings| bindings.values().any(|b| b["actor_id"] == "x"))
            })
    }
}

fn to_codex() -> Value {
    json!({"kind": "managed", "start": false, "patch": {"runtime": "codex"}})
}

#[test]
fn a_fenced_browser_turn_stays_ambiguous_through_switch_and_late_reports() {
    let fixture = Fixture::new();
    fixture.browser_member();
    let message = fixture.message("past the fence");
    let turn = fixture.claim();
    fixture.fence(&turn);
    fixture.switch(to_codex());

    assert_eq!(fixture.active_turn(), "");
    assert_eq!(fixture.transport(&message), BROWSER);
    assert_eq!(
        fixture.delivery_state(&message).as_deref(),
        Some("ambiguous")
    );
    assert!(fixture.pending().is_empty());

    assert_eq!(
        code(fixture.record(&turn, "submitted")),
        "invalid_actor_runtime"
    );
    let completion = fixture.request(
        "runtime_complete_turn",
        json!({
            "actor_id": "x",
            "by": "x",
            "turn_id": turn["turn_id"],
            "event_ids": turn["event_ids"],
            "status": "done",
        }),
    );
    assert!(!completion.ok);
    assert_eq!(
        fixture.delivery_state(&message).as_deref(),
        Some("ambiguous")
    );
    assert!(fixture.pending().is_empty());
}

#[test]
fn a_switch_answers_busy_while_browser_work_runs_and_changes_nothing() {
    let fixture = Fixture::new();
    fixture.browser_member();
    let message = fixture.message("in flight");
    fixture.claim();
    let before = fixture.actor();
    let lock = connectors::browser_work_lock(&fixture.home, &fixture.group_id, "x");
    let work = cccc_core::fs::try_exclusive_lock(&lock)
        .expect("lock")
        .expect("free");

    assert_eq!(fixture.refused(to_codex()), "actor_browser_busy");

    assert_eq!(fixture.actor(), before);
    assert!(!fixture.active_turn().is_empty());
    assert_eq!(fixture.delivery_state(&message).as_deref(), Some("claimed"));
    drop(work);
    let switched = after_browser_work(|| fixture.try_switch(to_codex(), json!({})));
    assert!(switched.ok, "{:?}", switched.error);
    assert_eq!(fixture.actor().runtime, ActorRuntime::Codex);
}

#[test]
fn removing_a_member_or_its_group_waits_for_browser_work() {
    let fixture = Fixture::new();
    fixture.browser_member();
    let lock = connectors::browser_work_lock(&fixture.home, &fixture.group_id, "x");
    let work = cccc_core::fs::try_exclusive_lock(&lock)
        .expect("lock")
        .expect("free");
    let group_id = fixture.group_id.clone();

    for (op, args) in [
        ("actor_remove", json!({"actor_id": "x"})),
        ("group_delete", json!({})),
        ("group_reset", json!({"confirm": group_id})),
    ] {
        assert_eq!(
            code(fixture.request(op, args)),
            "actor_browser_busy",
            "{op}"
        );
    }
    assert_eq!(fixture.actor().runtime, ActorRuntime::WebModel);

    drop(work);
    let deleted = after_browser_work(|| fixture.request("group_delete", json!({})));
    assert!(deleted.ok, "{:?}", deleted.error);
    assert!(!lock.parent().expect("locks of the Group").exists());
}

#[test]
fn leaving_a_web_model_retires_its_route_and_its_target() {
    let fixture = Fixture::new();
    fixture.browser_member();
    fixture.bound_route();
    let turn = fixture.message("for the old route");
    let claimed = fixture.claim();
    fixture.fence(&claimed);
    assert!(fixture.has_route());

    let result = fixture.switch(to_codex());

    assert_eq!(result["completion"], "done");
    assert!(!fixture.has_route());
    let targets = fixture.group().extra["web_model_browser_targets"].clone();
    assert!(targets.get("x").is_none(), "{targets}");
    assert_eq!(fixture.delivery_state(&turn).as_deref(), Some("ambiguous"));
}

#[test]
fn a_save_cannot_take_the_route_from_a_turn_still_using_it() {
    let fixture = Fixture::new();
    fixture.browser_member();
    fixture.bound_route();
    fixture.message("in progress");
    let turn = fixture.claim();
    let update = json!({"actor_id": "x", "patch": {"runtime": "codex"}});

    assert_eq!(
        code(fixture.request("actor_update", update.clone())),
        "delivery_unresolved"
    );
    assert_eq!(fixture.actor().runtime, ActorRuntime::WebModel);
    assert!(fixture.has_route());

    assert!(fixture.record(&turn, "submitted").ok);
    let completion = fixture.request(
        "runtime_complete_turn",
        json!({
            "actor_id": "x",
            "by": "x",
            "turn_id": turn["turn_id"],
            "event_ids": turn["event_ids"],
            "status": "done",
            "delivery_id": "delivery",
        }),
    );
    assert!(completion.ok, "{:?}", completion.error);
    let saved = fixture.request("actor_update", update);
    assert!(saved.ok, "{:?}", saved.error);
    assert!(!fixture.has_route());
}

#[test]
fn a_staged_batch_comes_back_whole_whatever_the_request_or_the_queue_says() {
    let fixture = Fixture::new();
    fixture.browser_member();
    let first = fixture.message("first");
    let second = fixture.message("second");
    let turn = fixture.claim();
    fixture.message("arrived after the claim");
    let resume = json!({"limit": 1, "resume_turn_id": turn["turn_id"]});

    let resumed = fixture.wait_next(resume.clone());

    assert_eq!(resumed["status"], "work_available", "{resumed:?}");
    assert_eq!(resumed["turn"]["turn_id"], turn["turn_id"]);
    assert_eq!(resumed["turn"]["event_ids"], json!([first.id, second.id]));
    assert_eq!(
        fixture.wait_next(json!({"resume_turn_id": "another"}))["status"],
        "turn_in_progress"
    );
    // Only the browser that staged it takes it back; a pull would claim its draft.
    assert_eq!(
        fixture.wait_next(json!({
            "transport": "web_model_pull", "resume_turn_id": turn["turn_id"]
        }))["status"],
        "turn_in_progress"
    );

    // Once part of it has left the claim, this is no longer the batch staged.
    runtime_delivery::append_state(
        &fixture.home,
        &fixture.group_id,
        "x",
        &fixture.actor().created_at,
        &first.id,
        BROWSER,
        DeliveryOutcome::Ambiguous("settled"),
    )
    .expect("settled");
    assert_eq!(fixture.wait_next(resume)["status"], "turn_in_progress");
    assert_eq!(fixture.active_turn(), turn["turn_id"].as_str().expect("id"));
}
