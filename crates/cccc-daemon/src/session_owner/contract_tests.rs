//! Owner contract 1 as its owners and daemons write it. A release that still
//! takes over contract 1 owners must read and write these messages unchanged:
//! an owner kept from an earlier release keeps its own code until it stops.

use super::protocol::Response;
use serde::{Serialize, de::DeserializeOwned};
use serde_json::Value;

const SNAPSHOT: &str = include_str!("fixtures/contract1/snapshot.json");

/// Read a message with this release's types and write it again. Contract 1
/// needs the same JSON back, so a lost, changed or added field fails.
fn reread<T: Serialize + DeserializeOwned>(written: &Value) -> Result<T, String> {
    let message: T = serde_json::from_value(written.clone()).map_err(|error| error.to_string())?;
    let again = serde_json::to_value(&message).map_err(|error| error.to_string())?;
    if again == *written {
        Ok(message)
    } else {
        Err(format!("written {written}\nread back as {again}"))
    }
}

fn json(text: &str) -> Value {
    serde_json::from_str(text).expect("contract 1 message")
}

/// The check above has to notice a type that no longer reads a field, a field
/// that a contract 1 owner never sends, and a renamed variant.
#[test]
fn a_changed_reader_is_noticed() {
    let mut lost = json(SNAPSHOT);
    lost["actors"][0]["ready_for_mail_notice_v2"] = Value::Bool(true);
    assert!(reread::<Response>(&lost).is_err());
    let mut missing = json(SNAPSHOT);
    missing["actors"][0]
        .as_object_mut()
        .expect("member")
        .remove("provider_exited");
    assert!(reread::<Response>(&missing).is_err());
    let mut renamed = json(SNAPSHOT);
    let terminal = renamed["actors"][2]["owner"]["identity"]["Pty"].take();
    renamed["actors"][2]["owner"]["identity"] = serde_json::json!({ "Terminal": terminal });
    assert!(reread::<Response>(&renamed).is_err());
}
