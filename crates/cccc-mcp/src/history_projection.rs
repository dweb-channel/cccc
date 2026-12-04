use serde_json::{Map, Value};

/// An exact `cccc_message_history` read (`event_id`) already shows the message
/// as the Actor receives it in `delivery_text`. Return its event once, as
/// `message`, and omit a chat `text`/`insight` or notice `message` only when
/// that complete value appears in `delivery_text`. Mark omitted fields, and
/// keep everything the rendering leaves out or abbreviates.
pub(crate) fn apply(
    tool_name: &str,
    result: &mut Map<String, Value>,
    arguments: &Map<String, Value>,
) {
    let exact_read = arguments
        .get("event_id")
        .and_then(Value::as_str)
        .is_some_and(|event_id| !event_id.trim().is_empty());
    if tool_name != "cccc_message_history" || !exact_read || !result.contains_key("delivery_text") {
        return;
    }
    let mut event = match result.get_mut("messages").and_then(Value::as_array_mut) {
        Some(messages) if matches!(messages.as_slice(), [Value::Object(_)]) => messages.remove(0),
        _ => return,
    };
    let delivery_text = result
        .get("delivery_text")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let is_chat = event.get("kind").and_then(Value::as_str) == Some("chat.message");
    let is_notice = event.get("kind").and_then(Value::as_str) == Some("system.notify");
    let mut omitted = Vec::new();
    if !delivery_text.is_empty()
        && is_chat
        && let Some(data) = event.get_mut("data").and_then(Value::as_object_mut)
    {
        // Compare the values as the renderer shows them: text without its
        // trailing line breaks and insight in its normalized form.
        if data
            .get("text")
            .and_then(Value::as_str)
            .is_some_and(|text| delivery_text.contains(text.trim_end_matches(['\r', '\n'])))
        {
            data.remove("text");
            omitted.push("text");
        }
        if cccc_core::peer_insight::normalize(data.get("insight"))
            .ok()
            .flatten()
            .is_some_and(|insight| delivery_text.contains(&insight))
        {
            data.remove("insight");
            omitted.push("insight");
        }
    } else if !delivery_text.is_empty()
        && is_notice
        && let Some(data) = event.get_mut("data").and_then(Value::as_object_mut)
        && data
            .get("message")
            .and_then(Value::as_str)
            .is_some_and(|message| !message.is_empty() && delivery_text.contains(message))
    {
        data.remove("message");
        omitted.push("message");
    }
    result.remove("messages");
    result.remove("has_more");
    result.insert("message".into(), event);
    if !omitted.is_empty() {
        result.insert(
            "mcp_omitted_fields".into(),
            serde_json::json!({"message":omitted}),
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const TEXT: &str =
        "Check the dependency boundary before the local patch.\nKeep the API stable.";
    fn object(value: Value) -> Map<String, Value> {
        value.as_object().cloned().expect("object")
    }

    fn exact() -> Map<String, Value> {
        object(json!({"group_id":"g_test","event_id":"e1"}))
    }

    fn chat_event(data: Value) -> Value {
        json!({
            "v":1,"id":"e1","ts":"2026-10-28T01:45:03.676332Z","kind":"chat.message",
            "group_id":"g_test","scope_key":"s_project","by":"connect:inst1","data":data
        })
    }

    fn result(event: Value, delivery_text: Value) -> Map<String, Value> {
        object(json!({"messages":[event],"has_more":false,"delivery_text":delivery_text}))
    }

    #[test]
    fn system_notice_omits_only_the_complete_rendered_message() {
        let mut event = chat_event(json!({
            "kind":"info","title":"Notice","message":TEXT,
            "context":{"source_event_ids":["e0"]}
        }));
        event["kind"] = json!("system.notify");
        let mut projected = result(
            event.clone(),
            json!(format!("[cccc] SYSTEM: Notice\n{TEXT}")),
        );

        apply("cccc_message_history", &mut projected, &exact());

        event["data"]
            .as_object_mut()
            .expect("data")
            .remove("message");
        assert_eq!(projected["message"], event);
        assert_eq!(
            projected["mcp_omitted_fields"]["message"],
            json!(["message"])
        );
        let payload = serde_json::to_string(&projected).expect("payload");
        let encoded = serde_json::to_string(TEXT).expect("encoded");
        assert_eq!(payload.matches(encoded.trim_matches('"')).count(), 1);
    }
}
