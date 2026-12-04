use super::*;

#[test]
fn revoked_enrollments_release_slots_without_reusing_consumed_tickets() {
    let f = Fixture::new();
    let mut tickets = Vec::new();
    for index in 0..32 {
        let node = format!("retired-{index}");
        let ticket = create_invite(&f.home).expect("ticket");
        pair(
            &f.home,
            "gateway",
            &node,
            &node,
            Some((&ticket.invite_id, &ticket.secret)),
        )
        .expect("enroll");
        revoke(&f.home, &node).expect("revoke");
        tickets.push((node, ticket));
    }
    assert_eq!(
        peers(&f.home)
            .expect("peers")
            .iter()
            .filter(|peer| peer.enabled)
            .count(),
        0
    );
    f.pair("new-device");
    assert_eq!(
        peers(&f.home)
            .expect("peers")
            .iter()
            .filter(|peer| peer.enabled)
            .count(),
        1
    );
    for (node, ticket) in tickets {
        assert!(pair(&f.home, "gateway", &node, &node, None).is_err());
        assert!(
            pair(
                &f.home,
                "gateway",
                &node,
                &node,
                Some((&ticket.invite_id, &ticket.secret))
            )
            .is_err()
        );
        assert!(set_connected(&f.home, "gateway", &node, true).is_err());
    }
}

#[test]
fn bounded_history_eviction_cannot_restore_a_revoked_grant_or_source() {
    let f = Fixture::new();
    let ticket = create_invite(&f.home).expect("ticket");
    let first = pair(
        &f.home,
        "gateway",
        "oldest",
        "Oldest",
        Some((&ticket.invite_id, &ticket.secret)),
    )
    .expect("first grant");
    let old_source = f.sources("oldest").remove(0);
    revoke(&f.home, "oldest").expect("revoke");
    for index in 0..40 {
        let node = format!("retired-{index}");
        f.pair(&node);
        f.sources(&node);
        revoke(&f.home, &node).expect("revoke");
    }
    let state = store::read(&f.home).expect("persisted history");
    assert_eq!(state.peers.len(), 32);
    assert_eq!(state.peers.values().filter(|peer| peer.enabled).count(), 0);
    assert!(!state.peers.contains_key("oldest"));
    assert_eq!(state.sources.len(), 32);
    assert!(!state.sources.contains_key(&old_source.source.source_id));
    for node in ["oldest", "retired-39"] {
        assert!(pair(&f.home, "gateway", node, node, None).is_err());
        assert!(
            pair(
                &f.home,
                "gateway",
                node,
                node,
                Some((&ticket.invite_id, &ticket.secret))
            )
            .is_err()
        );
        assert!(set_connected(&f.home, "gateway", node, true).is_err());
    }
    let replacement = f.pair("oldest");
    assert_ne!(replacement.grant_id, first.grant_id);
    assert!(source(&f.home, &old_source.source.source_id).is_err());
    let new_source = f.sources("oldest").remove(0);
    assert_ne!(new_source.source.source_id, old_source.source.source_id);
    assert!(source(&f.home, &new_source.source.source_id).is_ok());
    assert_eq!(
        pair(&f.home, "gateway", "oldest", "Oldest", None)
            .expect("resume new grant")
            .grant_id,
        replacement.grant_id
    );
}

#[test]
fn upgrade_discards_development_tickets_without_revoking_device_grants() {
    let f = Fixture::new();
    let peer = f.pair("existing");
    let ticket = create_invite(&f.home).expect("pending ticket fixture");
    let path = store::directory(&f.home).join("state.json");
    let mut stored: serde_json::Value = crate::fs::read_json(&path).expect("stored state");
    let object = stored.as_object_mut().expect("state object");
    let mut old = object.remove("pairing_tickets").expect("new ticket key");
    old[&ticket.invite_id]["expected_node_id"] = serde_json::json!("selected-device");
    object.insert("invites".into(), old);
    crate::fs::write_secret_json(&path, &stored).expect("previous development state");

    assert!(
        store::read(&f.home)
            .expect("read persisted grants")
            .invites
            .is_empty()
    );
    assert_eq!(
        pair(&f.home, "gateway", "existing", "Laptop", None)
            .expect("resume from stored grant")
            .grant_id,
        peer.grant_id
    );
    assert_eq!(
        create_invite(&f.home).expect("new ticket").endpoint_id,
        "hub"
    );
}
