use cccc_contracts::{DaemonAddress, DaemonRequest, DaemonResponse, Transport};
use serde_json::{Map, Value, json};

#[test]
fn published_wire_examples_match_native_messages() -> serde_json::Result<()> {
    let request: Value = serde_json::from_str(include_str!("fixtures/ipc-request.json"))?;
    let responses: [Value; 2] = serde_json::from_str(include_str!("fixtures/ipc-responses.json"))?;
    let descriptor: Value = serde_json::from_str(include_str!("fixtures/ipc-address.json"))?;

    let ping: DaemonRequest = serde_json::from_value(json!({"op":"ping"}))?;
    assert_eq!(serde_json::to_value(ping)?, request);

    let success = DaemonResponse::success(Map::from_iter([("ipc_v".to_owned(), json!(1))]));
    let failure = DaemonResponse::failure("unknown_op", "Unknown operation");
    for (message, example) in [(success, &responses[0]), (failure, &responses[1])] {
        assert_eq!(serde_json::to_value(&message)?, *example);
        assert_eq!(
            serde_json::from_value::<DaemonResponse>(example.clone())?,
            message
        );
    }

    let address: DaemonAddress = serde_json::from_value(descriptor.clone())?;
    assert_eq!(address.transport, Transport::Unix);
    assert!(!address.path.is_empty());
    assert_eq!(serde_json::to_value(address)?, descriptor);
    Ok(())
}

#[test]
fn v1_receivers_reject_unknown_envelope_versions_and_preserve_legacy_defaults()
-> serde_json::Result<()> {
    let mut address: Value = serde_json::from_str(include_str!("fixtures/ipc-address.json"))?;
    for version in [0, 2, 255] {
        assert!(serde_json::from_value::<DaemonRequest>(json!({"op":"ping","v":version})).is_err());
        assert!(serde_json::from_value::<DaemonResponse>(json!({"ok":true,"v":version})).is_err());
        address["v"] = json!(version);
        assert!(serde_json::from_value::<DaemonAddress>(address.clone()).is_err());
    }
    let future: DaemonRequest =
        serde_json::from_value(json!({"op":"future_operation","args":{"future":true}}))?;
    assert_eq!(future.v, 1);
    assert_eq!(future.args["future"], true);
    let legacy: DaemonResponse = serde_json::from_value(json!({"ok":true,"error":null}))?;
    assert_eq!(legacy, DaemonResponse::success(Map::new()));
    Ok(())
}
