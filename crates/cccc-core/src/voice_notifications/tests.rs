use super::*;
use cccc_contracts::ActorRuntime;
use serde_json::json;

#[test]
fn a_chet_handoff_reply_is_visible_to_voice_but_not_claimed_by_its_old_consumer() {
    for scenario in 0..3 {
        let f = Fixture::new();
        let mut group = f.store.load(&f.group).expect("group");
        group.actors[0].generation = "worker-generation".into();
        f.store.save(&group).expect("save actor");
        let mut added = Event::new("actor.add", &f.group);
        added.data.insert("actor".into(), json!(group.actors[0]));
        f.append(&added);
        let mut parent = f.event(
            crate::actors::CHET_SERVICE_PRINCIPAL,
            "worker",
            "Investigate",
            None,
        );
        parent.data.insert(
            cccc_contracts::chet::GROUP_AUTHOR_GENERATION_FIELD.into(),
            json!(crate::connect_groups::generation(&group)),
        );
        let token = "c".repeat(32);
        register_origin(&f.home, &token, "analyst", "thread", ActorRuntime::Codex).expect("origin");
        register_request(&f.home, &token, &parent).expect("service request intent");
        f.append(&parent);
        let reply = f.event(
            "worker",
            crate::actors::CHET_SERVICE_PRINCIPAL,
            "Result",
            Some(&parent.id),
        );
        f.append(&reply);
        let source = f.reference(&reply);
        // Viewing and scanning can each happen before the GroupInput owner binds.
        if scenario == 0 {
            mark_viewed(&f.home, std::slice::from_ref(&source)).expect("viewed");
        }
        if scenario != 1 {
            scan(&f.home).expect("scan first");
            assert!(
                reserve(&f.home, &source, "other-owner")
                    .expect("old consumer")
                    .is_none(),
                "the old Voice consumer cannot claim a Chet input before its owner binds"
            );
        }
        let input = cccc_contracts::chet::GroupInput {
            group_id: f.group.clone(),
            group_generation: crate::connect_groups::generation(&group),
            event_id: reply.id.clone(),
            sender: cccc_contracts::chet::GroupInputSender::Actor {
                actor_id: "worker".into(),
                actor_generation: "worker-generation".into(),
            },
            reply_to: Some(parent.id.clone()),
        };
        assert_eq!(
            reserve_chet_input(&f.home, &input, "analyst").expect("bind"),
            Some(source.clone())
        );
        if scenario == 1 {
            scan(&f.home).expect("scan after binding");
        }
        let current = snapshot(&f.home).expect("snapshot");
        assert_eq!(current.messages.len(), 1);
        assert_eq!(current.messages[0].kind, VoiceMessageKind::RequestReply);
        assert_eq!(current.viewed.contains(&source), scenario == 0);
        assert!(
            reserve(&f.home, &source, "analyst")
                .expect("reserve")
                .is_none(),
            "the Voice consumer must not execute a Chet-owned input"
        );
        assert_eq!(
            reserve_chet_input(&f.home, &input, "other").expect("other owner"),
            None
        );
        accepted(&f.home, &source, "analyst").expect("admission");
        processed(
            &f.home,
            &[source.correlation_id()],
            "analyst",
            "turn",
            "Chet summary",
        )
        .expect("group result");
        processed(
            &f.home,
            &[source.correlation_id()],
            "analyst",
            "turn",
            "Chet summary",
        )
        .expect("duplicate observation");
        assert_eq!(snapshot(&f.home).expect("results").results.len(), 1);
        if scenario == 2 {
            group.generation = "replacement".into();
            f.store.save(&group).expect("replace group");
        }
        let result = reserve_output(&f.home, "analyst:turn", "call")
            .expect("reserve output")
            .expect("result");
        let spoken = prepare_output(&f.home, &result.id, "call").expect("prepare");
        if scenario == 1 {
            assert!(spoken.expect("speech").contains("Chet summary"));
        } else {
            assert!(
                spoken.is_none(),
                "viewed or replaced sources must not be spoken"
            );
        }
    }
}

#[test]
fn result_completion_order_survives_reopen_duplicates_and_generation_changes() {
    let f = Fixture::new();
    f.subscribe(NotificationScope::ToUser);
    let first_source = f.event("worker", "user", "Earlier source", None);
    let second_source = f.event("worker", "user", "Later source", None);
    f.append(&first_source);
    f.append(&second_source);
    scan(&f.home).expect("scan");
    // Completion order differs from both source arrival and random turn-ID order.
    for (source, turn, text) in [
        (f.reference(&second_source), "z-first", "Started"),
        (f.reference(&first_source), "a-second", "Finished"),
    ] {
        reserve(&f.home, &source, "z-analyst").expect("reserve");
        processed(&f.home, &[source.correlation_id()], "z-analyst", turn, text).expect("completed");
    }
    let before = snapshot(&f.home).expect("before duplicate").results;
    let next_sequence = read(&f.home)
        .expect("sequence before duplicate")
        .next_sequence;
    processed(
        &f.home,
        &[f.reference(&second_source).correlation_id()],
        "z-analyst",
        "z-first",
        "Duplicate must not replace or reorder this result",
    )
    .expect("idempotent completion");
    assert_eq!(snapshot(&f.home).expect("after duplicate").results, before);
    assert_eq!(
        read(&f.home)
            .expect("sequence after duplicate")
            .next_sequence,
        next_sequence
    );
    let next = f.event("worker", "user", "New generation", None);
    f.append(&next);
    scan(&f.home).expect("scan new result");
    let source = f.reference(&next);
    reserve(&f.home, &source, "a-restarted-analyst").expect("new Analyst");
    processed(
        &f.home,
        &[source.correlation_id()],
        "a-restarted-analyst",
        "a-new",
        "Follow-up",
    )
    .expect("new generation completion");
    let reopened = HomeLayout::from_path(f.home.root()).expect("reopen state");
    let results = snapshot(&reopened)
        .expect("catch up after Voice restarts")
        .results;
    assert_eq!(
        results.iter().map(|r| r.text.as_str()).collect::<Vec<_>>(),
        ["Started", "Finished", "Follow-up"]
    );
    assert!(
        results
            .windows(2)
            .all(|pair| pair[0].sequence < pair[1].sequence)
    );
    for result in results {
        reserve_output(&reopened, &result.id, "next-call")
            .expect("reserve in order")
            .expect("available");
        output_submitted(&reopened, &result.id, "next-call").expect("submitted");
    }
    assert!(
        snapshot(&reopened)
            .expect("submitted")
            .results
            .iter()
            .all(|r| r.output_submitted)
    );
}

#[test]
fn result_sequence_exhaustion_is_atomic_and_does_not_break_duplicate_completion() {
    let f = Fixture::new();
    f.subscribe(NotificationScope::ToUser);
    let first = f.event("worker", "user", "Completed", None);
    let second = f.event("worker", "user", "Pending", None);
    f.append(&first);
    f.append(&second);
    scan(&f.home).expect("scan");
    let first_id = f.reference(&first).correlation_id();
    let second_id = f.reference(&second).correlation_id();
    for event in [&first, &second] {
        reserve(&f.home, &f.reference(event), "analyst").expect("reserve");
    }
    processed(
        &f.home,
        std::slice::from_ref(&first_id),
        "analyst",
        "first",
        "Completed",
    )
    .expect("first completion");
    let mut state = read(&f.home).expect("state");
    state.next_sequence = u64::MAX;
    let path = f.home.root().join("state/codex_voice/notifications.json");
    fs::write_secret_json(&path, &state).expect("exhausted sequence fixture");
    processed(&f.home, &[first_id], "analyst", "first", "Duplicate")
        .expect("duplicate needs no sequence");
    let before = std::fs::read(&path).expect("before failed completion");
    assert!(processed(&f.home, &[second_id], "analyst", "second", "Pending").is_err());
    assert_eq!(
        std::fs::read(&path).expect("after failed completion"),
        before
    );
    let state = snapshot(&f.home).expect("snapshot");
    assert_eq!(state.results.len(), 1);
    assert!(!state.messages[1].processed);
}

#[test]
fn output_crash_is_not_replay_but_positive_unsent_observation_is_releasable() {
    let f = Fixture::new();
    f.subscribe(NotificationScope::ToUser);
    let event = f.event("worker", "user", "Result", None);
    f.append(&event);
    scan(&f.home).expect("scan");
    let source = f.reference(&event);
    reserve(&f.home, &source, "analyst").expect("handoff");
    processed(
        &f.home,
        &[source.correlation_id(), "user-question".into()],
        "analyst",
        "turn",
        "Answer",
    )
    .expect("mixed result");
    let result = reserve_output(&f.home, "analyst:turn", "call-1")
        .expect("output")
        .expect("reserved");
    assert!(result.user_answer);
    assert!(
        reserve_output(&f.home, &result.id, "call-2")
            .expect("restart")
            .is_none()
    );
    assert!(output_submitted(&f.home, &result.id, "call-2").is_err());
    output_not_submitted(&f.home, std::slice::from_ref(&result.id), "call-1")
        .expect("known unsent");
    assert!(
        reserve_output(&f.home, &result.id, "call-2")
            .expect("new call")
            .is_some()
    );
    output_submitted(&f.home, &result.id, "call-2").expect("browser submission");
    assert!(snapshot(&f.home).expect("snapshot").messages[0].attempted);
    assert_eq!(
        public_snapshot(&f.home).expect("UI")["unconfirmed_count"],
        0
    );
}

#[test]
fn attachment_only_is_eligible_but_bridge_copy_and_runtime_events_are_not() {
    let f = Fixture::new();
    f.subscribe(NotificationScope::AllChat);
    let mut attachment = f.event("worker", "user", "", None);
    attachment.data.insert(
        "attachments".into(),
        json!([{"name":"report.pdf","path":"private"}]),
    );
    f.append(&attachment);
    let mut copy = f.event("worker", "user", "Source copy", None);
    copy.data.insert("dst_group_id".into(), json!("another"));
    f.append(&copy);
    let mut status = f.event("worker", "user", "Status", None);
    status.kind = "runtime.status".into();
    f.append(&status);
    scan(&f.home).expect("scan");
    assert_eq!(
        snapshot(&f.home)
            .expect("snapshot")
            .messages
            .iter()
            .map(|n| n.source.clone())
            .collect::<Vec<_>>(),
        [f.reference(&attachment)]
    );
}

#[test]
fn capacity_failure_keeps_the_cursor_and_all_pending_sources() {
    let f = Fixture::new();
    f.subscribe(NotificationScope::ToUser);
    let path = f.home.root().join("state/codex_voice/notifications.json");
    let mut state = read(&f.home).expect("state");
    for index in 0..MAX_REFERENCES {
        state.viewed.insert(VoiceMessageRef {
            group_id: f.group.clone(),
            event_id: format!("capacity-fixture-{index}"),
        });
    }
    fs::write_secret_json(&path, &state).expect("full storage fixture");
    let before = std::fs::read(&path).expect("before");
    let event = f.event("worker", "user", "Must not be skipped", None);
    f.append(&event);
    assert_eq!(
        scan(&f.home).expect_err("capacity").kind(),
        io::ErrorKind::StorageFull
    );
    assert_eq!(std::fs::read(&path).expect("after"), before);
    // Once space is available, the same event is read, not skipped by a partial cursor commit.
    state.viewed.clear();
    fs::write_secret_json(&path, &state).expect("release fixture capacity");
    scan(&f.home).expect("retry scan");
    assert_eq!(
        snapshot(&f.home).expect("snapshot").messages[0].source,
        f.reference(&event)
    );
}

#[test]
fn switching_analyst_keeps_accepted_unfinished_sources_explicitly_unconfirmed() {
    let f = Fixture::new();
    let request = f.source();
    f.append(&request);
    let reply = f.event("worker", "user", "Progress", Some(&request.id));
    f.append(&reply);
    scan(&f.home).expect("scan");
    let source = f.reference(&reply);
    reserve(&f.home, &source, "generation").expect("reserve");
    accepted(&f.home, &source, "generation").expect("accepted");
    assert_eq!(
        public_snapshot(&f.home).expect("before")["unconfirmed_count"],
        0
    );
    register_origin(
        &f.home,
        &"b".repeat(32),
        "replacement",
        "new-thread",
        ActorRuntime::Grok,
    )
    .expect("new Analyst");
    assert_eq!(
        public_snapshot(&f.home).expect("after")["unconfirmed_count"],
        1
    );
    assert!(
        reserve(&f.home, &source, "replacement")
            .expect("no replay")
            .is_none()
    );
    let public = public_snapshot(&f.home).expect("public").to_string();
    assert!(!public.contains("Progress"));
    assert!(!public.contains(&"b".repeat(32)));
}

#[test]
fn changed_policy_and_deleted_group_are_rechecked_after_analyst_handoff() {
    let f = Fixture::new();
    f.subscribe(NotificationScope::ToUser);
    let event = f.event("worker", "user", "Background", None);
    f.append(&event);
    scan(&f.home).expect("scan");
    let source = f.reference(&event);
    reserve(&f.home, &source, "analyst").expect("reserve");
    let ids = [source.correlation_id()];
    processed(&f.home, &ids, "analyst", "turn", "Background").expect("processed");
    f.subscribe(NotificationScope::Off);
    assert!(
        speakable_sources(&f.home, &ids)
            .expect("scope check")
            .is_empty()
    );
    assert_eq!(
        snapshot(&f.home)
            .expect("accepted source retained")
            .messages
            .len(),
        1
    );
    f.store.delete(&f.group).expect("delete fixture Group");
    assert!(
        speakable_sources(&f.home, &ids)
            .expect("source check")
            .is_empty()
    );
    scan(&f.home).expect("retire deleted Group references");
    let state = snapshot(&f.home).expect("retired");
    assert!(state.messages.is_empty() && state.results.is_empty());
    let replacement = f
        .store
        .create("Voice test", "")
        .expect("same name, new Group");
    assert!(!state.preferences.groups.contains_key(&replacement.group_id));
}

struct Fixture {
    _dir: tempfile::TempDir,
    home: HomeLayout,
    store: GroupStore,
    group: String,
}

impl Fixture {
    fn new() -> Self {
        let dir = tempfile::tempdir().expect("temp home");
        let home = HomeLayout::from_path(dir.path()).expect("home");
        let store = GroupStore::new(home.clone()).expect("store");
        let mut group = store.create("Voice test", "").expect("group");
        group.actors =
            vec![serde_json::from_value(json!({"id":"worker","runtime":"codex"})).expect("actor")];
        store.save(&group).expect("save group");
        Self {
            _dir: dir,
            home,
            store,
            group: group.group_id,
        }
    }
    fn event(&self, by: &str, to: &str, text: &str, reply_to: Option<&str>) -> Event {
        let mut event = Event::new("chat.message", &self.group);
        event.by = by.into();
        event.data = json!({"to":[to],"text":text,"reply_to":reply_to})
            .as_object()
            .expect("object")
            .clone();
        event
    }
    fn append(&self, event: &Event) {
        ledger::append(&self.store.ledger_path(&self.group).expect("path"), event).expect("append");
    }
    fn subscribe(&self, scope: NotificationScope) {
        let mut prefs = preferences(&self.home).expect("preferences");
        prefs.groups.insert(self.group.clone(), scope);
        save_preferences(&self.home, prefs).expect("save preferences");
    }
    fn reference(&self, event: &Event) -> VoiceMessageRef {
        VoiceMessageRef {
            group_id: self.group.clone(),
            event_id: event.id.clone(),
        }
    }
    fn source(&self) -> Event {
        let source = self.event("user", "worker", "Investigate", None);
        let token = "a".repeat(32);
        register_origin(
            &self.home,
            &token,
            "generation",
            "thread",
            ActorRuntime::Codex,
        )
        .expect("origin");
        register_request(&self.home, &token, &source).expect("request intent");
        source
    }
}

#[test]
fn save_boundaries_exclude_history_and_newly_added_categories() {
    let f = Fixture::new();
    f.append(&f.event("worker", "user", "Historical", None));
    f.subscribe(NotificationScope::ToUser);
    let old_peer = f.event("worker", "peer", "Not subscribed yet", None);
    f.append(&old_peer);
    let requested = f.event("worker", "user", "Already subscribed category", None);
    f.append(&requested);
    f.subscribe(NotificationScope::AllChat);
    let new_peer = f.event("worker", "peer", "New category", None);
    f.append(&new_peer);
    scan(&f.home).expect("scan");
    let keys = snapshot(&f.home)
        .expect("snapshot")
        .messages
        .into_iter()
        .map(|n| n.source.event_id)
        .collect::<BTreeSet<_>>();
    assert_eq!(keys, BTreeSet::from([requested.id, new_peer.id]));
}

#[test]
fn reserved_unknown_handoff_survives_restart_and_cannot_be_automatically_replayed() {
    let f = Fixture::new();
    f.subscribe(NotificationScope::ToUser);
    let event = f.event("worker", "user", "Only once", None);
    f.append(&event);
    scan(&f.home).expect("scan");
    let source = f.reference(&event);
    assert!(
        reserve(&f.home, &source, "old-generation")
            .expect("reserve")
            .is_some()
    );
    // Simulate a crash before acceptance observation: a new generation must not guess.
    assert!(
        reserve(
            &HomeLayout::from_path(f.home.root()).expect("reopened home"),
            &source,
            "new-generation"
        )
        .expect("recover")
        .is_none()
    );
    assert!(accepted(&f.home, &source, "new-generation").is_err());
    assert!(
        !snapshot(&f.home).expect("snapshot").messages[0]
            .handoff
            .as_ref()
            .expect("handoff")
            .accepted
    );
}

#[test]
fn stale_revision_and_invalid_source_are_atomic_failures() {
    let f = Fixture::new();
    let stale = preferences(&f.home).expect("initial");
    f.subscribe(NotificationScope::ToUser);
    assert_eq!(
        save_preferences(&f.home, stale)
            .expect_err("conflict")
            .kind(),
        io::ErrorKind::AlreadyExists
    );
    let before =
        std::fs::read(f.home.root().join("state/codex_voice/notifications.json")).expect("state");
    assert!(
        mark_viewed(
            &f.home,
            &[VoiceMessageRef {
                group_id: f.group.clone(),
                event_id: "missing".into()
            }]
        )
        .is_err()
    );
    assert_eq!(
        std::fs::read(f.home.root().join("state/codex_voice/notifications.json")).expect("state"),
        before
    );
}

#[test]
fn speech_keeps_host_source_names_and_detailed_material_through_preflight() {
    let f = Fixture::new();
    f.subscribe(NotificationScope::AllChat);
    let details =
        "长春 25°C，体感 26°C，17–26°C；湿度 63%，东南风 8 km/h，来源 wttr.in；尚未独立核验。";
    let mut event = f.event("worker", "user", details, None);
    event.data.insert("sender_title".into(), json!("管理员"));
    event.data.insert(
        "attachments".into(),
        json!([{"name":"weather.pdf","path":"secret-fixture-path"}]),
    );
    f.append(&event);
    let prompt =
        notification_prompt(&f.home, &event, VoiceVerbosity::Detailed).expect("Analyst input");
    let source: serde_json::Value = serde_json::from_str(
        prompt
            .split("Source JSON:\n")
            .nth(1)
            .expect("source JSON section"),
    )
    .expect("source data");
    assert_eq!(source["group_name"], "Voice test");
    assert_eq!(source["sender_name"], "管理员");
    assert_eq!(source["text"], details);
    assert!(
        prompt.contains("numbers and units") && prompt.contains("incoming Actor notifications")
    );
    assert!(!prompt.contains("secret-fixture-path"));
    scan(&f.home).expect("scan");
    let source_ref = f.reference(&event);
    reserve(&f.home, &source_ref, "analyst").expect("reserve");
    processed(
        &f.home,
        &[source_ref.correlation_id()],
        "analyst",
        "turn",
        details,
    )
    .expect("result");
    reserve_output(&f.home, "analyst:turn", "call").expect("output");
    // Removing/renaming the Actor must not replace the historical sender snapshot.
    let mut group = f.store.load(&f.group).expect("group");
    group.actors.clear();
    f.store.save(&group).expect("removed actor");
    let text = prepare_output(&f.home, "analyst:turn", "call")
        .expect("prepare")
        .expect("speech");
    assert!(text.contains("Voice test") && text.contains("管理员"));
    assert!(
        text.ends_with(details),
        "material text stays intact, not a second summary"
    );
    assert!(!text.contains("Briefly summarize"));
    mark_viewed(&f.home, &[source_ref]).expect("viewed");
    assert!(
        prepare_output(&f.home, "analyst:turn", "call")
            .expect("recheck")
            .is_none()
    );
}
