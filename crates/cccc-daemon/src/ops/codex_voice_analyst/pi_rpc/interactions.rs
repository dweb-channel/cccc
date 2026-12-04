use serde_json::{Value, json};
use std::io;

pub(super) fn dialog(record: &Value) -> bool {
    record["type"] == "extension_ui_request"
        && matches!(
            record["method"].as_str(),
            Some("select" | "confirm" | "input" | "editor")
        )
}

pub(super) fn metadata(record: &Value, token: &str) -> io::Result<Value> {
    if !record["id"].is_string() || !record["title"].is_string() {
        return Err(invalid());
    }
    let method = record["method"].as_str().ok_or_else(invalid)?;
    if method == "select"
        && !record["options"]
            .as_array()
            .is_some_and(|options| !options.is_empty() && options.iter().all(Value::is_string))
    {
        return Err(invalid());
    }
    Ok(
        json!({"request_id":token,"kind":format!("pi_{method}"),"title":record["title"],
        "message":record["message"],"options":record["options"],"placeholder":record["placeholder"],"prefill":record["prefill"]}),
    )
}

pub(super) fn response(record: &Value, reply: &Value) -> io::Result<Value> {
    if !reply.is_object() || serde_json::to_vec(reply).map_err(io::Error::other)?.len() > 64 * 1024
    {
        return Err(invalid());
    }
    let mut response = json!({"type":"extension_ui_response","id":record["id"]});
    if reply["cancelled"] == true {
        response["cancelled"] = json!(true);
        return Ok(response);
    }
    match record["method"].as_str() {
        Some("confirm") => {
            response["confirmed"] = json!(reply["confirmed"].as_bool().ok_or_else(invalid)?)
        }
        Some("select") => {
            let value = reply["value"].as_str().ok_or_else(invalid)?;
            if !record["options"]
                .as_array()
                .is_some_and(|options| options.iter().any(|option| option.as_str() == Some(value)))
            {
                return Err(invalid());
            }
            response["value"] = json!(value);
        }
        Some("input" | "editor") => {
            response["value"] = json!(reply["value"].as_str().ok_or_else(invalid)?)
        }
        _ => return Err(invalid()),
    }
    Ok(response)
}

fn invalid() -> io::Error {
    io::Error::new(
        io::ErrorKind::InvalidInput,
        "Answer does not match the pending Pi interaction",
    )
}
