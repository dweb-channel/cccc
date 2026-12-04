//! Offline Mail-notice delivery and recovery boundaries; no provider CLI is used.
use super::*;
use crate::ops::runtime_delivery::{self, ClaimResult, DeliveryOutcome};
use cccc_contracts::{Actor, ActorRuntime, ActorSubmit, GroupState};
use cccc_core::ledger;
use serde_json::Value;

struct Fixture {
    _temp: tempfile::TempDir,
    home: HomeLayout,
    store: GroupStore,
    group: GroupDoc,
}

impl Fixture {
    fn new() -> Self {
        let temp = tempfile::tempdir().expect("fixture");
        let home = HomeLayout::from_path(temp.path().join("home")).expect("home");
        let store = GroupStore::new(home.clone()).expect("store");
        let group = store.create("repeat Mail", "").expect("group");
        let mut group = cccc_core::group_scope::attach(
            &store,
            &group.group_id,
            cccc_core::scope::detect(temp.path()).expect("scope"),
        )
        .expect("attach");
        group.state = GroupState::Active;
        let mut actor = Actor::new("peer");
        actor.runtime = ActorRuntime::Custom;
        actor.submit = ActorSubmit::Newline;
        actors::add(&mut group, actor).expect("actor");
        group.extra.insert(
            "delivery".into(),
            json!({"mail_notice_after_seconds":1,"mail_notice_idle_after_seconds":0}),
        );
        store.save(&group).expect("save");
        Self {
            _temp: temp,
            home,
            store,
            group,
        }
    }

    fn append(&self, kind: &str, by: &str, data: Value, age: i64) -> Event {
        let mut event = Event::new(kind, &self.group.group_id);
        event.by = by.into();
        event.ts = (chrono::Utc::now() - chrono::Duration::seconds(age)).to_rfc3339();
        event.data = data.as_object().expect("event data").clone();
        ledger::append(
            &self
                .store
                .ledger_path(&self.group.group_id)
                .expect("ledger"),
            &event,
        )
        .expect("append");
        event
    }

    fn mail(&self) -> Event {
        self.append(
            "chat.message",
            "user",
            json!({"to":["peer"],"text":"MAIL_BODY_MUST_STAY_IN_INBOX","message_mode":"mail"}),
            600,
        )
    }

    fn configure(&self, repeat: i64) {
        let response = crate::handle_request(
            &self.home,
            &DaemonRequest {
                v: 1,
                op: "group_settings_update".into(),
                args: json!({"group_id":self.group.group_id,"by":"user","patch":{"mail_notice_repeat_seconds":repeat}})
                    .as_object().expect("settings").clone(),
            },
        );
        assert!(response.ok, "{:?}", response.error);
        assert_eq!(
            response.result["settings"]["mail_notice_repeat_seconds"],
            repeat
        );
    }

    fn notice(&self, mail: &Event, state: Option<&str>) -> Event {
        let actor = &self.group.actors[0];
        let notice = self.append(
            "system.notify",
            "system",
            json!({"kind":"mail_notice","target_actor_id":"peer","title":"Mail waiting",
                "message":"Call cccc_inbox_read when appropriate.","im_visibility":"internal",
                "context":{"actor_id":"peer","actor_created_at":actor.created_at,
                    "source_event_ids":[mail.id],"count":1}}),
            120,
        );
        if let Some(state) = state {
            assert_eq!(
                runtime_delivery::claim(&self.home, &self.group, actor, &notice.id, "pty", false)
                    .expect("claim"),
                ClaimResult::Claimed
            );
            let outcome = match state {
                "accepted" => Some(DeliveryOutcome::Accepted(None)),
                "failed" => Some(DeliveryOutcome::Failed("fixture handoff failed")),
                "claimed" => None,
                _ => panic!("unknown fixture delivery state"),
            };
            if let Some(outcome) = outcome {
                runtime_delivery::append_state(
                    &self.home,
                    &self.group.group_id,
                    "peer",
                    &actor.created_at,
                    &notice.id,
                    "pty",
                    outcome,
                )
                .expect("accepted");
            }
        }
        notice
    }

    fn tick(&self) -> Vec<Event> {
        cccc_core::automation::tick_group_for_delivery_actors(
            &self.home,
            &self.group.group_id,
            true,
            &HashSet::from(["peer".to_owned()]),
        )
        .expect("tick")
        .notifications
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        actor_delivery::shutdown_group(&self.group.group_id);
        let _ = cccc_runtime::stop(&self.group.group_id, "peer");
    }
}

#[test]
fn pending_mail_notices_do_not_accumulate_repeats_and_restart_settles_the_claim() {
    for state in [None, Some("claimed"), Some("failed")] {
        let f = Fixture::new();
        f.configure(60);
        let mail = f.mail();
        let first = f.notice(&mail, state);
        assert!(
            f.tick().is_empty(),
            "a pending {state:?} notice still owns the handoff"
        );
        if state == Some("claimed") {
            assert_eq!(
                runtime_delivery::settle_stranded_claims(&f.home, &f.group).expect("restart"),
                1
            );
            let repeated = f.tick();
            assert_eq!(repeated.len(), 1);
            assert_ne!(repeated[0].id, first.id);
            assert_eq!(
                repeated[0].data["context"]["source_event_ids"],
                json!([mail.id])
            );
            assert!(f.tick().is_empty(), "the new notice has its own handoff");
        }
    }
}
