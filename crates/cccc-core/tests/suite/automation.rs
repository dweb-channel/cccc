// Included by the crate-level integration test harness.
use cccc_contracts::{Actor, Event, GroupState};
use cccc_core::{GroupStore, HomeLayout, actors, automation, ledger};
use serde_json::json;
use std::collections::HashSet;

#[test]
fn canonical_interval_rule_starts_its_clock_and_emits_once_when_due() {
    let temp = tempfile::tempdir().expect("tempdir");
    let home = HomeLayout::from_path(temp.path().join("home")).expect("home");
    let store = GroupStore::new(home.clone()).expect("store");
    let group = store.create("automation", "").expect("group");
    store
        .mutate(&group.group_id, |group| {
            actors::add(group, Actor::new("peer"))?;
            group.automation = json!({
                "version":1,
                "rules":[{
                    "id":"reminder","enabled":true,"to":["@all"],
                    "trigger":{"kind":"interval","every_seconds":3600},
                    "action":{"kind":"notify","message":"check in"}
                }]
            })
            .as_object()
            .cloned()
            .expect("object");
            Ok(())
        })
        .expect("automation config");

    let first = automation::tick(&home).expect("first tick");
    assert!(first.notifications.is_empty());
    let state_path = store
        .state_dir(&group.group_id)
        .expect("state dir")
        .join("automation.json");
    let mut state: serde_json::Value =
        cccc_core::fs::read_json(&state_path).expect("automation state");
    state["rules"]["reminder"]["last_fired_at"] = json!("2020-01-01T00:00:00Z");
    cccc_core::fs::write_json(&state_path, &state).expect("due state");

    let due = automation::tick(&home).expect("due tick");
    assert_eq!(due.notifications.len(), 1);
    assert_eq!(due.notifications[0].data["message"], "check in");
    let repeated = automation::tick(&home).expect("repeated tick");
    assert!(repeated.notifications.is_empty());
}

#[test]
fn mail_arriving_before_batch_closure_shares_the_existing_notice() {
    let temp = tempfile::tempdir().expect("tempdir");
    let home = HomeLayout::from_path(temp.path().join("home")).expect("home");
    let store = GroupStore::new(home.clone()).expect("store");
    let group = store.create("evolving mail batch", "").expect("group");
    store
        .mutate(&group.group_id, |group| {
            group.state = GroupState::Active;
            actors::add(group, Actor::new("peer"))?;
            group
                .extra
                .insert("delivery".into(), json!({"mail_notice_after_seconds":1}));
            Ok(())
        })
        .expect("delivery settings");
    let ledger_path = store.ledger_path(&group.group_id).expect("ledger");
    let append_mail = |text: &str| {
        let mut event = Event::new("chat.message", &group.group_id);
        event.by = "user".into();
        event.ts = "2020-01-01T00:00:00Z".into();
        event.data = json!({"text":text,"to":["peer"],"message_mode":"mail"})
            .as_object()
            .cloned()
            .expect("mail data");
        ledger::append(&ledger_path, &event).expect("append mail");
        event
    };
    let append_reply = |source: &Event| {
        let mut event = Event::new("chat.message", &group.group_id);
        event.by = "peer".into();
        event.data = json!({
            "text":"handled","to":["user"],"message_mode":"send","reply_to":source.id
        })
        .as_object()
        .cloned()
        .expect("reply data");
        ledger::append(&ledger_path, &event).expect("append reply");
    };
    let eligible = HashSet::from(["peer".to_owned()]);

    let first = append_mail("first batch item");
    let initial =
        automation::tick_group_for_delivery_actors(&home, &group.group_id, true, &eligible)
            .expect("initial notice");
    assert_eq!(initial.notifications.len(), 1);

    let joined = append_mail("joined before closure");
    append_reply(&first);
    let same_batch =
        automation::tick_group_for_delivery_actors(&home, &group.group_id, true, &eligible)
            .expect("same batch tick");
    assert!(
        same_batch.notifications.is_empty(),
        "Mail that arrived before the original batch closed must not create another prompt"
    );

    append_reply(&joined);
    let next = append_mail("next batch item");
    let next_batch =
        automation::tick_group_for_delivery_actors(&home, &group.group_id, true, &eligible)
            .expect("next batch notice");
    assert_eq!(next_batch.notifications.len(), 1);
    assert_eq!(
        next_batch.notifications[0].data["context"]["source_event_ids"],
        json!([next.id])
    );
}
