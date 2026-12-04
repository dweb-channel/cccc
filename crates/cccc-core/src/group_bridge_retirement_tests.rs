use super::*;

fn fixture() -> (tempfile::TempDir, HomeLayout, GroupStore, Event, Value) {
    let temp = tempfile::tempdir().expect("tempdir");
    let home = HomeLayout::from_path(temp.path().join("home")).expect("Home");
    let store = GroupStore::new(home.clone()).expect("store");
    let group = store.create("Retirement fixture", "").expect("Group");
    let mut source = Event::new("chat.message", &group.group_id);
    source.by = "user".into();
    source.scope_key = "original-scope".into();
    source.data = json!({"text":"Keep the original message", "to":["user"]})
        .as_object()
        .expect("data")
        .clone();
    ledger::append(
        &store.ledger_path(&group.group_id).expect("ledger"),
        &source,
    )
    .expect("source");
    let record = json!({
        "operation":"remote_send", "status":"retrying", "attempt":1,
        "registration_id":"registration", "idempotency_key":"same-request",
        "src_group_id":group.group_id, "dst_group_id":"g_remote",
        "source_event_id":source.id,
        "payload":{"credential":"never-project-this","text":"old payload"}
    });
    (temp, home, store, source, record)
}

fn write_records(home: &HomeLayout, values: &[Value]) {
    let records: Map<String, Value> = values
        .iter()
        .enumerate()
        .map(|(i, value)| (i.to_string(), value.clone()))
        .collect();
    fs::write_yaml(&home.root().join(RECEIPTS), &json!({"receipts":records})).expect("receipts");
}

#[test]
fn canonical_confirmation_wins_over_stale_shadow_and_queued_control_is_not_reported_sent() {
    let (_temp, home, store, source, mut record) = fixture();
    settings::update(&home, |settings| {
        settings.extra.insert(
            "group_bridge".into(),
            json!({"deliveries":[record.clone()]}),
        );
        Ok(())
    })
    .expect("shadow");
    record["status"] = json!("sent");
    record["remote_event_id"] = json!("confirmed-target-event");
    let mut cancel = Event::new("chat.reply_cancel", &source.group_id);
    cancel.by = "user".into();
    ledger::append(
        &store.ledger_path(&source.group_id).expect("ledger"),
        &cancel,
    )
    .expect("cancel");
    let control = json!({
        "operation":"reply_request_cancel", "status":"queued", "attempt":0,
        "registration_id":"registration", "idempotency_key":"cancel-request",
        "src_group_id":source.group_id, "dst_group_id":"g_remote",
        "source_event_id":cancel.id, "source_message_event_id":source.id
    });
    write_records(&home, &[record, control]);
    retire(&home).expect("retire");
    assert!(
        !settings::load(&home)
            .expect("settings")
            .extra
            .contains_key("group_bridge")
    );
    let events =
        ledger::read_all(&store.ledger_path(&source.group_id).expect("ledger")).expect("events");
    let receipts: Vec<_> = events
        .iter()
        .filter(|event| event.kind == "chat.cross_group_receipt")
        .collect();
    assert_eq!(receipts.len(), 2);
    assert!(receipts.iter().any(|event| event.data["status"] == "sent"
        && event.data["remote_event_id"] == "confirmed-target-event"));
    assert!(receipts.iter().any(
        |event| event.data["status"] == "failed" && event.data["source_event_id"] == cancel.id
    ));
    assert_eq!(
        events
            .iter()
            .filter(|event| event.kind == "system.notify")
            .count(),
        1
    );
}

#[test]
fn malformed_state_is_retained_without_erasing_credentials_or_history() {
    let (_temp, home, store, source, _) = fixture();
    std::fs::write(home.root().join(RECEIPTS), "not a receipt map").expect("corrupt fixture");
    std::fs::write(home.root().join(RETIRED_FILES[0]), "kept").expect("credentials");
    assert!(retire(&home).is_err());
    assert_eq!(
        std::fs::read_to_string(home.root().join(RECEIPTS)).expect("retained"),
        "not a receipt map"
    );
    assert_eq!(
        std::fs::read_to_string(home.root().join(RETIRED_FILES[0])).expect("retained"),
        "kept"
    );
    assert_eq!(
        ledger::read_all(&store.ledger_path(&source.group_id).expect("ledger")).expect("events"),
        [source]
    );
}

fn finished_early_send(source: &Event) -> Value {
    json!({
        "status":"sent", "ok":true, "attempt":1,
        "registration_id":"early", "idempotency_key":"early-send",
        "src_group_id":source.group_id, "transport":"group_bridge_session",
        "source_event_id":null, "remote_event_id":"remote-event",
        "accepted_at":"2026-08-10T00:00:00Z", "payload":{"text":"old payload"}
    })
}

#[test]
fn a_finished_early_send_with_no_source_message_does_not_hold_retirement_back() {
    let (_temp, home, store, source, _) = fixture();
    for no_source in [Value::Null, json!("")] {
        let mut record = finished_early_send(&source);
        record["source_event_id"] = no_source;
        std::fs::write(home.root().join(RETIRED_FILES[0]), "old").expect("credentials");
        write_records(&home, &[record]);

        retire(&home).expect("retire");

        assert!(
            RETIRED_FILES
                .iter()
                .all(|file| !home.root().join(file).exists())
        );
    }
    assert_eq!(
        ledger::read_all(&store.ledger_path(&source.group_id).expect("ledger")).expect("events"),
        [source]
    );
}
