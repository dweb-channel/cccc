use super::*;

pub(super) fn configured() -> Fixture {
    let f = Fixture::new();
    crate::settings::update(&f.home, |settings| {
        settings.remote_access.extend(
            serde_json::json!({
                "enabled":true,"provider":"manual","web_public_url":"https://relay.example.test/ui/"
            })
            .as_object()
            .expect("settings")
            .clone(),
        );
        Ok(())
    })
    .expect("public settings");
    register_relay(
        &f.home,
        "gateway",
        "127.0.0.1:3456".parse().expect("local relay"),
    )
    .expect("owned relay");
    set_relay_enabled(&f.home, true).expect("explicit relay opt-in");
    f
}

#[path = "relay_authority_tests.rs"]
mod authority;

#[test]
fn public_relay_addresses_require_a_secure_origin_and_transport_disable_keeps_device_grants() {
    for value in [
        "http://remote.example/",
        "https://user:password@remote.example/",
        "https://remote.example/?token=private",
        "https://remote.example/prefix",
        "https://remote.example/#fragment",
    ] {
        assert!(normalize_relay_url(value).is_err(), "{value}");
    }
    assert_eq!(
        normalize_relay_url("https://remote.example/ui/").expect("Web URL"),
        "https://remote.example/"
    );
    assert_eq!(
        normalize_relay_url("http://127.0.0.1:3456/").expect("isolated loopback relay"),
        "http://127.0.0.1:3456/"
    );
    let f = configured();
    let peer = f.pair("node");
    crate::settings::update(&f.home, |settings| {
        settings
            .remote_access
            .insert("enabled".into(), serde_json::json!(false));
        Ok(())
    })
    .expect("disable remote route");
    assert!(
        relay_public_url(&f.home)
            .expect("no public relay")
            .is_none()
    );
    assert!(authorize_relay(&f.home, "gateway", "node", None).is_err());
    assert!(relay_authorities(&f.home, "gateway").is_err());
    assert!(unregister_relay(&f.home, "wrong-owner").is_err());
    unregister_relay(&f.home, "gateway").expect("release stopped loopback relay");
    crate::settings::update(&f.home, |settings| {
        settings
            .remote_access
            .insert("enabled".into(), serde_json::json!(true));
        Ok(())
    })
    .expect("restore public route before starting a new loopback relay");
    let status = relay_status(&f.home).expect("waiting for relay");
    assert!(status.enabled && status.public_url.is_some() && !status.effective);
    assert!(relay_address(&f.home).expect("no stale address").is_none());
    assert!(relay_authorities(&f.home, "gateway").is_err());
    assert_eq!(
        create_invite(&f.home).expect("direct ticket").v,
        SESSION_NODE_PROTOCOL
    );
    assert_eq!(
        pair(&f.home, "gateway", "node", "Laptop", None)
            .expect("direct grant remains valid")
            .grant_id,
        peer.grant_id
    );
}
